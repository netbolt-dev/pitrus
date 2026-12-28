// A repository written as an agent writes it, for the tests of the format and of its verification: an installation
// with its master key and certification key, agents that the interface certified, chains with their sealed key,
// backups and segments encrypted and indexed, and the agents' states.

import { ageStreamEncryption } from "../encryption/age-stream-encryption.js";
import type { KeyPair } from "../encryption/keys.js";
import { bytesOf, streamOf } from "../encryption/streams.test-support.js";
import { lineage, logPosition } from "../seams/engine.js";
import { timeRange } from "../seams/values.js";
import { MemoryObjectStorage } from "../testing/memory-object-storage.js";
import { certifyAgent, deriveCertificationKey } from "../trust/certification.js";
import { SigningKey } from "../trust/signing-keys.js";
import { type AgentState, writeAgentState } from "./agent-state.js";
import {
  type ChainHeader,
  type ChainIndex,
  ChainIndexWriter,
  type IndexEntry,
  type UploadedObject,
} from "./chain-index.js";
import { measuredStream } from "./digest.js";
import {
  agentId,
  type AgentId,
  agentKey,
  backupKey,
  basisKey,
  chainId,
  type ChainId,
  currentSegmentKey,
  databaseId,
  type DatabaseId,
  sealedKeyKey,
  segmentKey,
  stateKey,
} from "./layout.js";
import { sealChainKey } from "./objects.js";

export const encryption = ageStreamEncryption;

/** An instant some minutes after the start of the tests' day. */
export function at(minutes: number): Date {
  return new Date(Date.UTC(2026, 11, 19, 10, 0, 0) + minutes * 60_000);
}

/** The lineage of the tests' chains. */
export const LINEAGE = lineage("1");

/** Bytes of a given length that differ from one object to the next. */
export function contentOf(length: number, seed: number): Uint8Array {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    bytes[i] = (i * 7 + seed * 13 + (i >>> 8)) & 0xff;
  }
  return bytes;
}

/** An installation: its storage, its master key, its certification key. */
export class TestInstallation {
  readonly storage = new MemoryObjectStorage();

  private constructor(
    readonly master: KeyPair,
    readonly certificationKey: SigningKey,
  ) {}

  static async create(): Promise<TestInstallation> {
    const master = await encryption.generateKeyPair();
    return new TestInstallation(master, deriveCertificationKey(master.privateKey));
  }

  /** Installs an agent: creates its signing key and stores its certificate. */
  async installAgent(id: string, signingKey = SigningKey.generate()): Promise<TestAgent> {
    const agent = agentId(id);
    await this.storage.put(
      agentKey(agent),
      certifyAgent({ agent, signingKey: signingKey.verifyingKey, issued: at(0) }, this.certificationKey),
    );
    return new TestAgent(this, agent, signingKey);
  }
}

/** An agent, which writes its chains and its state. */
export class TestAgent {
  readonly chains: TestChain[] = [];
  #sequence = 0;

  constructor(
    readonly installation: TestInstallation,
    readonly id: AgentId,
    readonly signingKey: SigningKey,
  ) {}

  /** Starts a chain: creates its key pair, seals its private key to the master key and stores it. */
  async startChain(database: string, chain: string, header: Partial<ChainHeader> = {}): Promise<TestChain> {
    const keys = await encryption.generateKeyPair();
    const ids = { agent: this.id, database: databaseId(database), chain: chainId(chain) };
    const sealed = await sealChainKey(encryption, keys.privateKey, this.installation.master.publicKey);
    const { stream, measure } = measuredStream(streamOf(sealed));
    await this.installation.storage.put(sealedKeyKey(ids.agent, ids.database, ids.chain), stream);
    const writer = ChainIndexWriter.start(
      ids,
      {
        engine: { name: "fake", version: "1" },
        lineage: LINEAGE,
        chainKey: keys.publicKey,
        sealedKey: await measure,
        ...header,
      },
      this.signingKey,
    );
    const testChain = new TestChain(this, ids.database, ids.chain, keys, writer);
    this.chains.push(testChain);
    return testChain;
  }

  /** Writes the agent's state, with the chains it keeps and the number of parts of each index. */
  async writeState(written: Date): Promise<AgentState> {
    this.#sequence += 1;
    const databases = [...new Set(this.chains.map((chain) => chain.database))].map((database) => ({
      database,
      chains: this.chains
        .filter((chain) => chain.database === database)
        .map((chain) => ({ chain: chain.id, parts: chain.index?.parts ?? 0 })),
      lastUpload: written,
    }));
    const state: AgentState = { agent: this.id, sequence: this.#sequence, written, databases };
    await this.installation.storage.put(stateKey(this.id, this.#sequence), writeAgentState(state, this.signingKey));
    return state;
  }
}

/** A chain of an agent, which uploads its objects and indexes them. */
export class TestChain {
  #pending: IndexEntry[] = [];
  index: ChainIndex | undefined;
  /** The plaintext of each object it uploaded, by key. */
  readonly plaintexts = new Map<string, Uint8Array>();

  constructor(
    readonly agent: TestAgent,
    readonly database: DatabaseId,
    readonly id: ChainId,
    readonly keys: KeyPair,
    readonly writer: ChainIndexWriter,
  ) {}

  /** Encrypts and uploads an object with this chain's key, as the agent does, and measures what it stored. */
  async #upload(key: string, plaintext: Uint8Array, encryptedWith: TestChain): Promise<UploadedObject> {
    const encrypted = await encryption.encrypt(streamOf(plaintext, 4096), [encryptedWith.keys.publicKey]);
    const { stream, measure } = measuredStream(encrypted);
    await this.agent.installation.storage.put(key, stream);
    this.plaintexts.set(key, plaintext);
    return { ...(await measure), encryptedWith: encryptedWith.id };
  }

  /** Uploads a backup of the chain, number 0 being the full one, and its basis. */
  async uploadBackup(number: number, plaintext: Uint8Array, minutes: number): Promise<void> {
    const { id: agent } = this.agent;
    const uploaded = await this.#upload(backupKey(agent, this.database, this.id, number), plaintext, this);
    this.#pending.push({
      place: "backup",
      number,
      kind: number === 0 ? "full" : "incremental",
      form: "physical",
      start: logPosition(`0/${String(minutes)}00`),
      end: logPosition(`0/${String(minutes)}50`),
      times: timeRange(at(minutes), at(minutes + 1)),
      ...uploaded,
    });
    const basis = await this.#upload(basisKey(agent, this.database, this.id, number), contentOf(100, number), this);
    this.#pending.push({ place: "basis", number, ...basis });
  }

  /**
   * Uploads a segment, complete or as an upload of the current segment, encrypted with the key of this chain or of a
   * later one.
   */
  async uploadSegment(
    name: string,
    plaintext: Uint8Array,
    minutes: number,
    options: { readonly encryptedWith?: TestChain; readonly upload?: number } = {},
  ): Promise<IndexEntry> {
    const { id: agent } = this.agent;
    const encryptedWith = options.encryptedWith ?? this;
    const key =
      options.upload === undefined
        ? segmentKey(agent, this.database, LINEAGE, name, encryptedWith.id)
        : currentSegmentKey(agent, this.database, LINEAGE, name, encryptedWith.id, options.upload);
    const uploaded = await this.#upload(key, plaintext, encryptedWith);
    const segment = {
      name,
      start: logPosition(`1/${name}`),
      end: logPosition(`1/${name}/${String(plaintext.length)}`),
      received: timeRange(at(minutes), at(minutes + 1)),
      changes: timeRange(at(minutes), at(minutes)),
      ...uploaded,
    };
    const entry: IndexEntry =
      options.upload === undefined
        ? { place: "segment", ...segment }
        : { place: "current-segment", upload: options.upload, ...segment };
    this.#pending.push(entry);
    return entry;
  }

  /**
   * Lists an object another chain's index already lists, without uploading it again: a segment that extends both
   * chains is one object, which is never written twice.
   */
  list(entry: IndexEntry, plaintexts: ReadonlyMap<string, Uint8Array>): void {
    this.#pending.push(entry);
    for (const [key, plaintext] of plaintexts) {
      this.plaintexts.set(key, plaintext);
    }
  }

  /** Writes and stores the next part of the index, with what was uploaded since the last one. */
  async commit(minutes: number, closed = false): Promise<string> {
    const part = this.writer.write(this.#pending, at(minutes), closed);
    this.#pending = [];
    this.index = this.writer.index;
    await this.agent.installation.storage.put(part.key, part.bytes);
    return part.key;
  }
}

/** The value, which the test knows is there: fails the test otherwise. */
export function defined<T>(value: T | undefined): T {
  if (value === undefined) {
    throw new Error("Expected a value.");
  }
  return value;
}

/** Reads a stream to its end, or gives its error. */
export async function settle(stream: ReadableStream<Uint8Array>): Promise<Uint8Array | Error> {
  try {
    return await bytesOf(stream);
  } catch (error) {
    if (error instanceof Error) {
      return error;
    }
    throw error;
  }
}
