// An agent with one database and one chain, written in a repository as the agent writes them, for the tests that read
// a repository through the monitoring: the monitoring's own, and the return on its feet of the tool data.

import {
  agentId,
  agentKey,
  backupKey,
  basisKey,
  certifyAgent,
  chainId,
  ChainIndexWriter,
  databaseId,
  type IndexEntry,
  lineage,
  logPosition,
  type ObjectStorage,
  parseDigest,
  type PublicKey,
  sealedKeyKey,
  segmentKey,
  SigningKey,
  stateKey,
  timeRange,
  writeAgentState,
} from "@pitrus/core";
import { FakeEngine } from "@pitrus/core/testing";

export const CHAIN_AGENT = agentId("agent-1");
export const CHAIN_DATABASE = databaseId("orders");
export const CHAIN_LINEAGE = lineage("1");
const DIGEST = parseDigest(`sha256:${"ab".repeat(32)}`);

/** The engine the chain is written for. */
export const chainEngine = new FakeEngine({ versions: ["1"] });

/** A position of the log of the chain's lineage. */
export const chainPosition = (at: number) => logPosition(`${CHAIN_LINEAGE}/${String(at).padStart(12, "0")}`);

/**
 * Writes the agent, certified by the certification key, and its chain: a full backup from an hour before `now` to 58
 * minutes before, then a segment a minute up to a minute before, and its state a minute before. Its restore window is
 * from 58 minutes before `now` to a minute before.
 */
export async function writeAgentWithAChain(options: {
  readonly storage: ObjectStorage;
  readonly certificationKey: SigningKey;
  readonly chainKey: PublicKey;
  readonly now: Date;
  readonly signingKey?: SigningKey;
}): Promise<{ segments: string[] }> {
  const { storage, now } = options;
  const signingKey = options.signingKey ?? SigningKey.generate();
  const before = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
  const put = (key: string) => storage.put(key, new Uint8Array([1, 2, 3]));
  await storage.put(
    agentKey(CHAIN_AGENT),
    certifyAgent(
      { agent: CHAIN_AGENT, signingKey: signingKey.verifyingKey, issued: before(120) },
      options.certificationKey,
    ),
  );
  const chain = chainId("c1");
  const object = { size: 3, digest: DIGEST, encryptedWith: chain };
  await put(sealedKeyKey(CHAIN_AGENT, CHAIN_DATABASE, chain));
  const entries: IndexEntry[] = [
    {
      place: "backup",
      number: 0,
      kind: "full",
      form: "physical",
      start: chainPosition(0),
      end: chainPosition(5),
      times: timeRange(before(60), before(58)),
      ...object,
    },
    { place: "basis", number: 0, ...object },
  ];
  await put(backupKey(CHAIN_AGENT, CHAIN_DATABASE, chain, 0));
  await put(basisKey(CHAIN_AGENT, CHAIN_DATABASE, chain, 0));
  const segments: string[] = [];
  for (let minute = 0; minute < 59; minute++) {
    const name = `seg-${String(minute).padStart(6, "0")}`;
    const key = segmentKey(CHAIN_AGENT, CHAIN_DATABASE, CHAIN_LINEAGE, name, chain);
    await put(key);
    segments.push(key);
    const received = timeRange(before(60 - minute), before(59 - minute));
    entries.push({
      place: "segment",
      name,
      start: chainPosition(minute * 10),
      end: chainPosition(minute * 10 + 10),
      received,
      changes: received,
      ...object,
    });
  }
  const writer = ChainIndexWriter.start(
    { agent: CHAIN_AGENT, database: CHAIN_DATABASE, chain },
    {
      engine: { name: chainEngine.name, version: "1" },
      lineage: CHAIN_LINEAGE,
      chainKey: options.chainKey,
      sealedKey: { size: 3, digest: DIGEST },
      databaseName: "Orders",
    },
    signingKey,
  );
  const part = writer.write(entries, before(1));
  await storage.put(part.key, part.bytes);
  await storage.put(
    stateKey(CHAIN_AGENT, 1),
    writeAgentState(
      {
        agent: CHAIN_AGENT,
        sequence: 1,
        written: before(1),
        databases: [
          { database: CHAIN_DATABASE, chains: [{ chain, parts: 1 }], lastUpload: before(1), uploadLagSeconds: 4 },
        ],
      },
      signingKey,
    ),
  );
  return { segments };
}
