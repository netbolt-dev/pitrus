// The verification of a whole repository, as a repository takeover runs it (glossary: repository takeover): from the
// certification key alone, it checks the certificate of each agent, then the agent's state and indexes with the
// agent's certified key, then each object against its index. It trusts no object before the document that lists it
// has verified, and reports every object that no verified document lists as unlisted, never used
// (docs/adr/0008-repository-format.md, docs/adr/0009-certify-agents-with-a-key-derived-from-the-master-key.md).

import { publicKeyOf } from "../encryption/age-stream-encryption.js";
import type { PrivateKey } from "../encryption/keys.js";
import type { StreamEncryption } from "../encryption/stream-encryption.js";
import { type AgentCertificate, readAgentCertificate } from "../trust/certification.js";
import type { VerifyingKey } from "../trust/signing-keys.js";
import { type AgentState, findAgentState } from "./agent-state.js";
import {
  type ChainIndex,
  listedObjects,
  type ObjectRecord,
  continueChainIndex,
  type IndexReading,
  readChainIndex,
  type StoredIndexPart,
} from "./chain-index.js";
import { digestOf, type Sha256Factory } from "./digest.js";
import { RepositoryError, type RepositoryIssueKind } from "./errors.js";
import {
  agentId,
  type AgentId,
  agentKey,
  chainId,
  type ChainId,
  databaseId,
  type DatabaseId,
  INTERFACE_FOLDER,
  RESTORES_FOLDER,
  STORAGE_TRIAL_KEY,
  indexPartKey,
  indexPartNumber,
} from "./layout.js";
import type { ObjectStorage } from "./object-storage.js";
import { openVerifiedObject, readVerifiedObject, unsealChainKey } from "./objects.js";
import { readDocumentBytes, readSignedDocument } from "./signed-document.js";

/**
 * What a verification saw, which the next one compares with to notice a document rolled back to an older version:
 * the sequence of each agent's state, and the number of parts of each chain's index, by `<agent>/<database>/<chain>`.
 * The interface stores it between verifications; a takeover starts without it.
 */
export interface RepositoryProgress {
  readonly states: Readonly<Record<string, number>>;
  readonly indexes: Readonly<Record<string, number>>;
}

/** What a verification is given. */
export interface VerificationOptions {
  /** The certification public key, derived from the master key: the only key the verification starts from. */
  readonly certificationKey: VerifyingKey;
  /**
   * The master private key, in the browser only (docs/adr/0007): with it, the verification also opens each chain's
   * sealed key and checks it against the chain's public key, so that every chain is known to be restorable.
   */
  readonly master?: { readonly key: PrivateKey; readonly encryption: StreamEncryption };
  /**
   * How objects are checked: `digest` reads each one to its end (the default); `size` only compares the size the
   * storage reports, without downloading; `listed` only checks that the listing of the storage, which the verification
   * reads anyway, holds it, without a request per object, for a watch that runs often (docs/adr/0023).
   */
  readonly objects?: "digest" | "size" | "listed";
  /** What the previous verification saw. */
  readonly known?: RepositoryProgress;
  /**
   * Indexes an earlier verification gave, from `VerifiedAgent.chains`. The parts of each are not read again: once the
   * stored part at its head is found unchanged and signed by the agent's current key, only the parts after it are
   * read (`continueChainIndex`). Otherwise the index is read from its first part.
   */
  readonly indexes?: readonly ChainIndex[];
  /** The SHA-256 implementation; @noble/hashes by default. */
  readonly sha256?: Sha256Factory;
}

/** A problem the verification found. */
export interface RepositoryIssue {
  readonly kind: RepositoryIssueKind;
  readonly key: string;
  readonly message: string;
}

/** An agent whose certificate verified, with what of it verified. */
export interface VerifiedAgent {
  readonly agent: AgentId;
  readonly certificate: AgentCertificate;
  readonly state?: AgentState;
  /** The indexes of its chains, each made of the parts that verified. */
  readonly chains: readonly ChainIndex[];
}

/** The result of a verification. */
export interface RepositoryReport {
  readonly agents: readonly VerifiedAgent[];
  /** What is refused, missing or rolled back; empty when the whole repository verified. */
  readonly issues: readonly RepositoryIssue[];
  /**
   * The keys that no verified document lists, never used: objects of an agent without a valid certificate, uploads
   * of the current segment that a later one replaced and that await deletion, or objects someone else wrote.
   * The tool backups, under `interface/`, the inputs of the restores, under `restores/`, and the states of a certified
   * agent older than its newest (docs/adr/0061), are not checked here.
   */
  readonly unlisted: readonly string[];
  /** What this verification saw, to give the next one. */
  readonly progress: RepositoryProgress;
}

function chainPath(agent: AgentId, database: DatabaseId, chain: ChainId): string {
  return `${agent}/${database}/${chain}`;
}

function issueOf(error: unknown): RepositoryIssue {
  if (error instanceof RepositoryError) {
    return { kind: error.kind, key: error.key, message: error.message };
  }
  throw error;
}

async function collect(keys: AsyncIterable<string>): Promise<string[]> {
  const collected: string[] = [];
  for await (const key of keys) {
    collected.push(key);
  }
  return collected;
}

const INDEX_PART_KEY = /^([^/]+)\/chains\/([^/]+)\/index\/([^/]+)$/u;

/** The parts of the indexes of an agent's chains, found by listing, grouped by chain and sorted by number. */
function indexPartsByChain(
  agent: AgentId,
  keys: readonly string[],
): Map<string, { database: DatabaseId; chain: ChainId; parts: { number: number; key: string }[] }> {
  const chains = new Map<string, { database: DatabaseId; chain: ChainId; parts: { number: number; key: string }[] }>();
  for (const key of keys) {
    const match = INDEX_PART_KEY.exec(key.slice(agent.length + 1));
    if (match === null) {
      continue;
    }
    const [, databaseText = "", chainText = "", partText = ""] = match;
    let database: DatabaseId;
    let chain: ChainId;
    try {
      database = databaseId(databaseText);
      chain = chainId(chainText);
    } catch {
      continue;
    }
    const number = indexPartNumber(partText);
    if (number === undefined) {
      continue;
    }
    const path = chainPath(agent, database, chain);
    const entry = chains.get(path) ?? { database, chain, parts: [] };
    entry.parts.push({ number, key });
    chains.set(path, entry);
  }
  for (const entry of chains.values()) {
    entry.parts.sort((a, b) => a.number - b.number);
  }
  return chains;
}

/** Reads the parts of an index in order, stopping at the first one missing: the reading reports the gap. */
async function readParts(storage: ObjectStorage, parts: Iterable<{ key: string }>): Promise<StoredIndexPart[]> {
  const stored: StoredIndexPart[] = [];
  for (const part of parts) {
    const bytes = await readDocumentBytes(storage, part.key);
    if (bytes === undefined) {
      break;
    }
    stored.push({ key: part.key, bytes });
  }
  return stored;
}

/** What identifies a chain's index, and the key that signs its parts. */
interface IndexOwner {
  readonly agent: AgentId;
  readonly database: DatabaseId;
  readonly chain: ChainId;
  readonly key: VerifyingKey;
}

/**
 * Reads a chain's index: from part 0, or from an index an earlier verification gave, when the part at its head is
 * still stored unchanged and its signature verifies with the agent's current key, which then vouches for every part
 * before it. Gives how many of the listed parts the reading reached.
 */
async function readIndex(
  storage: ObjectStorage,
  parts: readonly { number: number; key: string }[],
  cached: ChainIndex | undefined,
  owner: IndexOwner,
): Promise<{ read: number; reading: IndexReading }> {
  const headKey = cached === undefined ? undefined : parts[cached.parts - 1]?.key;
  if (cached !== undefined && headKey === indexPartKey(owner.agent, owner.database, owner.chain, cached.parts - 1)) {
    const head = await readDocumentBytes(storage, headKey);
    if (head !== undefined && digestOf(head) === cached.head && signedBy(head, headKey, owner.key)) {
      const stored = await readParts(storage, parts.slice(cached.parts));
      return { read: cached.parts + stored.length, reading: continueChainIndex(cached, stored, owner.key) };
    }
  }
  const stored = await readParts(storage, parts);
  const identity = { agent: owner.agent, database: owner.database, chain: owner.chain };
  return { read: stored.length, reading: readChainIndex(stored, identity, owner.key) };
}

function signedBy(bytes: Uint8Array, key: string, signingKey: VerifyingKey): boolean {
  try {
    readSignedDocument(bytes, "index-part", signingKey, key);
    return true;
  } catch (error) {
    if (error instanceof RepositoryError) {
      return false;
    }
    throw error;
  }
}

function* partKeys(owner: IndexOwner, from: number, to: number): Generator<{ key: string }> {
  for (let part = from; part < to; part++) {
    yield { key: indexPartKey(owner.agent, owner.database, owner.chain, part) };
  }
}

/**
 * Whether the parts of an index that the listing lacks, up to `count`, are stored after all. The agent writes while
 * the repository is read: a part stored once the listing went past its index, then the state that counts it, read
 * after the listing, look like an index rolled back. So what the listing lacks is read by its key before anything is
 * reported: the parts must follow `index`, the index as the listing holds it, and verify. The first one missing ends
 * the reading: an index rolled back costs one request.
 */
async function storedSinceListing(
  storage: ObjectStorage,
  index: ChainIndex | undefined,
  count: number,
  owner: IndexOwner,
): Promise<boolean> {
  const stored = await readParts(storage, partKeys(owner, index?.parts ?? 0, count));
  const identity = { agent: owner.agent, database: owner.database, chain: owner.chain };
  const reading =
    index === undefined ? readChainIndex(stored, identity, owner.key) : continueChainIndex(index, stored, owner.key);
  return (reading.index?.parts ?? 0) >= count;
}

/** Whether `later` is `chain` or follows it, by the `previousChain` each index records. */
function follows(later: ChainIndex, chain: ChainIndex, byChain: ReadonlyMap<string, ChainIndex>): boolean {
  let current: ChainIndex | undefined = later;
  for (let steps = 0; current !== undefined && steps <= byChain.size; steps++) {
    if (current.chain === chain.chain) {
      return true;
    }
    current =
      current.previousChain === undefined ? undefined : byChain.get(`${chain.database}/${current.previousChain}`);
  }
  return false;
}

async function checkObject(
  storage: ObjectStorage,
  record: ObjectRecord,
  options: VerificationOptions,
  listed: ReadonlySet<string>,
): Promise<RepositoryIssue | undefined> {
  try {
    if (options.objects === "listed") {
      if (!listed.has(record.key)) {
        throw new RepositoryError("missing-object", record.key, "The object its index lists is missing.");
      }
      return undefined;
    }
    if (options.objects === "size") {
      const stat = await storage.stat(record.key);
      if (stat === undefined) {
        throw new RepositoryError("missing-object", record.key, "The object its index lists is missing.");
      }
      if (stat.size !== record.size) {
        throw new RepositoryError("size-mismatch", record.key, "The object's size differs from its index's.");
      }
      return undefined;
    }
    const object = await openVerifiedObject(storage, record, options.sha256 ? { sha256: options.sha256 } : {});
    const reader = object.content.getReader();
    for (;;) {
      const { done } = await reader.read();
      if (done) {
        return undefined;
      }
    }
  } catch (error) {
    return issueOf(error);
  }
}

async function checkChainKey(
  storage: ObjectStorage,
  index: ChainIndex,
  master: NonNullable<VerificationOptions["master"]>,
  options: VerificationOptions,
): Promise<RepositoryIssue | undefined> {
  let sealed: Uint8Array;
  try {
    sealed = await readVerifiedObject(storage, index.sealedKeyObject, options.sha256 ? { sha256: options.sha256 } : {});
  } catch (error) {
    // Reported with the other objects.
    issueOf(error);
    return undefined;
  }
  try {
    const opened = await unsealChainKey(master.encryption, sealed, master.key);
    if ((await publicKeyOf(opened)) === index.chainKey) {
      return undefined;
    }
  } catch {
    // Reported below, without the message of the decryption.
  }
  return {
    kind: "chain-key-mismatch",
    key: index.sealedKeyObject.key,
    message: `The chain's sealed key does not open with the master key, or does not match the chain's public key (${index.sealedKeyObject.key})`,
  };
}

/**
 * Verifies a whole repository from the certification key, and the master key if given. Nothing is trusted before the
 * document that lists it verified: an agent's documents only once its certificate did, an object only once a
 * verified index lists it.
 *
 * - An agent whose certificate does not verify is reported, and none of its objects is used.
 * - A chain's index is read part by part; the reading stops at the first part refused, and the parts before it stay.
 * - Each object an index lists is checked; one that is missing, or differs, is reported.
 * - An index or a state older than what the previous verification saw, or than what the agent's state records, is
 *   reported as rolled back, once the parts the listing lacks were looked for by their keys: the agent may have stored
 *   them since. The report then keeps the index as the listing holds it, whose objects it can check; the next
 *   verification reads the rest.
 *
 * Read errors of the storage itself (network, access) are not issues: they reject the verification.
 */
export async function verifyRepository(
  storage: ObjectStorage,
  options: VerificationOptions,
): Promise<RepositoryReport> {
  const issues: RepositoryIssue[] = [];
  const trusted = new Set<string>();
  // The state objects of the agents whose certificate verified, of which only the newest is read.
  const stateObjects = new Set<string>();
  const agents: VerifiedAgent[] = [];
  const states: Record<string, number> = { ...options.known?.states };
  const indexes: Record<string, number> = { ...options.known?.indexes };

  const keys = await collect(storage.list(""));
  const listed = new Set(keys);
  const byFolder = new Map<string, string[]>();
  for (const key of keys) {
    const folder = key.split("/", 1)[0] ?? "";
    const folderKeys = byFolder.get(folder);
    if (folderKeys === undefined) {
      byFolder.set(folder, [key]);
    } else {
      folderKeys.push(key);
    }
  }
  const cached = new Map(
    (options.indexes ?? []).map((index) => [chainPath(index.agent, index.database, index.chain), index]),
  );
  byFolder.delete(INTERFACE_FOLDER);
  byFolder.delete(RESTORES_FOLDER);

  for (const [folder, agentKeys] of byFolder) {
    let agent: AgentId;
    try {
      agent = agentId(folder);
    } catch {
      continue;
    }

    // The certificate first: nothing else of the agent is read before it verified.
    let certificate: AgentCertificate;
    try {
      const bytes = await readDocumentBytes(storage, agentKey(agent));
      if (bytes === undefined) {
        throw new RepositoryError("uncertified-agent", agentKey(agent), "The agent has no certificate.");
      }
      certificate = readAgentCertificate(bytes, options.certificationKey, agent);
    } catch (error) {
      issues.push(issueOf(error));
      continue;
    }
    trusted.add(agentKey(agent));

    // The newest state, from the keys of the listing (docs/adr/0061): the older ones are neither read nor unlisted.
    const reading = await findAgentState(storage, agent, certificate.signingKey, { keys: agentKeys });
    for (const key of reading.keys) stateObjects.add(key);
    for (const refusal of reading.refusals) issues.push(issueOf(refusal));
    const state: AgentState | undefined = reading.state;
    if (state !== undefined && reading.key !== undefined) {
      trusted.add(reading.key);
      const seen = options.known?.states[agent];
      if (seen !== undefined && state.sequence < seen) {
        issues.push({
          kind: "rolled-back",
          key: reading.key,
          message: `The agent's state is older than one already seen (${reading.key})`,
        });
      }
      states[agent] = Math.max(seen ?? 0, state.sequence);
    }

    const chains: ChainIndex[] = [];
    const found = indexPartsByChain(agent, agentKeys);
    for (const [path, { database, chain, parts }] of found) {
      const owner: IndexOwner = { agent, database, chain, key: certificate.signingKey };
      let read: number;
      let reading: IndexReading;
      try {
        ({ read, reading } = await readIndex(storage, parts, cached.get(path), owner));
      } catch (error) {
        issues.push(issueOf(error));
        continue;
      }
      if (reading.refusal !== undefined) {
        issues.push(issueOf(reading.refusal));
      }
      const index = reading.index;
      if (index === undefined) {
        continue;
      }
      chains.push(index);
      for (let part = 0; part < index.parts; part++) {
        trusted.add(indexPartKey(agent, database, chain, part));
      }
      if (reading.refusal === undefined && read < parts.length) {
        // Only when the parts listed run past the first one missing, which the reading did not see.
        issues.push({
          kind: "missing-object",
          key: parts[read]?.key ?? path,
          message: "An index part is missing before later ones.",
        });
      }
      const seen = Math.max(
        options.known?.indexes[path] ?? 0,
        cached.get(path)?.parts ?? 0,
        state?.databases.find((entry) => entry.database === database)?.chains.find((entry) => entry.chain === chain)
          ?.parts ?? 0,
      );
      // A part refused, or listed and gone, already explains the shortfall: only what the listing lacks is looked for.
      const readWhole = reading.refusal === undefined && read === parts.length;
      if (index.parts < seen && !(readWhole && (await storedSinceListing(storage, index, seen, owner)))) {
        issues.push({
          kind: "rolled-back",
          key: parts[0]?.key ?? path,
          message: `The chain's index has fewer parts than already seen or recorded in the agent's state (${path})`,
        });
      }
      indexes[path] = Math.max(seen, index.parts);
    }

    // Chains the state or the previous verification knows, whose index is gone.
    const recorded = new Map(
      state?.databases.flatMap(({ database, chains: kept }) =>
        kept.map(({ chain, parts }) => [chainPath(agent, database, chain), { database, chain, parts }] as const),
      ),
    );
    const expected = new Set<string>([
      ...Object.keys(options.known?.indexes ?? {}).filter((path) => path.startsWith(`${agent}/`)),
      ...recorded.keys(),
    ]);
    const readPaths = new Set(chains.map((index) => chainPath(index.agent, index.database, index.chain)));
    for (const path of expected) {
      if (readPaths.has(path)) continue;
      // A chain the listing holds no part of, which the state counts: the agent may have started it since.
      const started = found.has(path) ? undefined : recorded.get(path);
      if (started !== undefined) {
        const { database, chain, parts } = started;
        const owner: IndexOwner = { agent, database, chain, key: certificate.signingKey };
        if (await storedSinceListing(storage, undefined, parts, owner)) {
          indexes[path] = Math.max(options.known?.indexes[path] ?? 0, parts);
          continue;
        }
      }
      issues.push({ kind: "missing-index", key: path, message: `The chain's index is gone (${path})` });
    }

    // The objects the indexes list, each once.
    const checked = new Map<string, ObjectRecord>();
    const byChain = new Map(chains.map((index) => [`${index.database}/${index.chain}`, index]));
    for (const index of chains) {
      for (const object of listedObjects(index)) {
        const earlier = checked.get(object.key);
        if (earlier?.digest === object.digest && earlier.size === object.size) {
          continue;
        }
        checked.set(object.key, object);
        trusted.add(object.key);
        const issue = await checkObject(storage, object, options, listed);
        if (issue !== undefined) {
          issues.push(issue);
        }
        if ("encryptedWith" in object) {
          const encryptedWith = byChain.get(`${index.database}/${object.encryptedWith}`);
          if (encryptedWith === undefined) {
            issues.push({
              kind: "unknown-chain-key",
              key: object.key,
              message: `The object is encrypted with the key of a chain that has no verified index (${object.key})`,
            });
          } else if (!follows(encryptedWith, index, byChain)) {
            issues.push({
              kind: "invalid-document",
              key: object.key,
              message: `The object is encrypted with the key of a chain that is neither its own nor a later one (${object.key})`,
            });
          }
        }
      }
      if (options.master !== undefined) {
        const issue = await checkChainKey(storage, index, options.master, options);
        if (issue !== undefined) {
          issues.push(issue);
        }
      }
    }

    agents.push({ agent, certificate, ...(state === undefined ? {} : { state }), chains });
  }

  // Agents the previous verification saw, whose folder is gone or holds no certificate any more.
  const knownAgents = new Set([
    ...Object.keys(options.known?.states ?? {}),
    ...Object.keys(options.known?.indexes ?? {}).map((path) => path.split("/", 1)[0] ?? ""),
  ]);
  for (const agent of knownAgents) {
    if (!byFolder.has(agent)) {
      issues.push({
        kind: "missing-object",
        key: agent,
        message: `The documents of an agent already seen are gone (${agent})`,
      });
      for (const path of Object.keys(options.known?.indexes ?? {}).filter((known) => known.startsWith(`${agent}/`))) {
        issues.push({ kind: "missing-index", key: path, message: `The chain's index is gone (${path})` });
      }
    }
  }

  return {
    agents,
    issues,
    unlisted: keys.filter(
      (key) =>
        !trusted.has(key) &&
        !stateObjects.has(key) &&
        key !== STORAGE_TRIAL_KEY &&
        !key.startsWith(`${INTERFACE_FOLDER}/`) &&
        !key.startsWith(`${RESTORES_FOLDER}/`),
    ),
    progress: { states, indexes },
  };
}
