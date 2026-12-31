import {
  AccessDeniedError,
  ageStreamEncryption,
  agentId,
  agentKey,
  backupKey,
  basisKey,
  certifyAgent,
  type ChainId,
  chainId,
  ChainIndexWriter,
  type DatabaseId,
  databaseId,
  DEFAULT_BACKUP_SCHEDULE,
  deriveCertificationKey,
  erasedAfterDays,
  type IndexEntry,
  indexPartKey,
  type KeyPair,
  lifecycleGuide,
  lineage,
  logPosition,
  parseDigest,
  sealedKeyKey,
  segmentKey,
  SigningKey,
  firstLayoutStateKey,
  isStateKey,
  stateKey,
  type StorageInspection,
  timeRange,
  writeAgentState,
} from "@pitrus/core";
import { FakeEngine, MemoryObjectStorage } from "@pitrus/core/testing";
import { S3StorageError } from "@pitrus/storage-s3";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Database } from "../database/database.js";
import { DATABASE as TOOL_DATA } from "../database/database.module.js";
import { agents, monitoring as monitoring_, protectedDatabases } from "../database/schema.js";
import { AuditLogService } from "../audit/audit-log.service.js";

import {
  code,
  confirmed,
  createAccountKey,
  createMasterKey,
  firstAdmin,
  type Admin,
} from "../keys/keys.test-support.js";
import type { MonitoringPorts } from "../monitoring/monitoring.ports.js";
import { MonitoringService } from "../monitoring/monitoring.service.js";
import { app, clock, startServerWith, stopServer } from "../server.test-support.js";
import { SettingsService } from "../settings/settings.service.js";
import {
  INSPECTION_WHILE_MISMATCHED,
  MISMATCH_ALERTS_AFTER,
  RETENTION_EVERY,
  RETENTION_GRACE,
  RetentionService,
} from "./retention.service.js";

// The retention of the interface against a repository written in memory as an agent writes it (docs/adr/0035): what
// it deletes when Pitrus deletes, and when it deletes nothing; what it tells the monitoring of the absences; what a
// change of the retention would delete, and the confirmation it then asks for.

const AGENT = agentId("agent-1");
const DATABASE = databaseId("orders");
/** Another database of the agent, which the tests keep for less than the first. */
const SHORT = databaseId("clients");
const LINEAGE = lineage("1");
const DIGEST = parseDigest(`sha256:${"ab".repeat(32)}`);
const DAY = 86_400_000;
const engine = new FakeEngine({ versions: ["1"] });
const chainKey = await ageStreamEncryption.generateKeyPair();

const storage = { current: new MemoryObjectStorage() };
/** What the check of the key finds, as the test sets it. */
let found: Omit<StorageInspection, "checkedAt"> = {};
let inspections = 0;
let inspectionFails = false;
const ports: MonitoringPorts = {
  storage: () => storage.current,
  inspect: (_access, _rule, now) => {
    inspections += 1;
    if (inspectionFails) return Promise.reject(new Error("The storage could not be reached."));
    return Promise.resolve({ ...found, checkedAt: now });
  },
  send: () => Promise.resolve(),
  engine: (name) => (name === engine.name ? engine : undefined),
};

let admin: Admin;
let master: KeyPair;
let signingKey: SigningKey;

beforeEach(async () => {
  storage.current = new MemoryObjectStorage();
  found = { deletes: true, erases: false, versioning: "enabled" };
  inspections = 0;
  inspectionFails = false;
  signingKey = SigningKey.generate();
  await startServerWith(ports);
  admin = await firstAdmin();
  master = await createMasterKey(admin, await createAccountKey(admin));
});
afterEach(stopServer);

const ACTOR = { account: { id: "account-test", name: "Test" }, ipAddress: "127.0.0.1" };
const STORAGE = {
  endpoint: "https://storage.invalid",
  region: "test",
  bucket: "bucket",
  prefix: "pitrus",
  pathStyle: true,
  accessKeyId: "access",
  secretAccessKey: "secret-key-of-the-storage",
} as const;

/** The path of the installation in its bucket, typed when Pitrus cannot tell which databases a change deletes from. */
const PATH = `${STORAGE.bucket}/${STORAGE.prefix}`;

async function configure(retention: "lifecycle_rules" | "pitrus_deletes" | "keep_everything", keepDays = 1) {
  await app.get(SettingsService).setStorage(ACTOR, { ...STORAGE, retention, keepDays });
}

function retention(): RetentionService {
  return app.get(RetentionService);
}

function monitoring(): MonitoringService {
  return app.get(MonitoringService);
}

function before(minutes: number): Date {
  return new Date(clock.now().getTime() - minutes * 60_000);
}

const position = (at: number) => logPosition(`${LINEAGE}/${String(at).padStart(12, "0")}`);

/**
 * Writes a chain as the agent writes it: a full backup from `from` minutes before now, two minutes long, then
 * `segments` segments a minute each, its index written a minute after the last; closed or not. Returns its keys.
 */
async function writeChain(options: {
  readonly chain: ChainId;
  readonly from: number;
  readonly segments: number;
  readonly firstPosition: number;
  readonly closed: boolean;
  readonly database?: DatabaseId;
}): Promise<string[]> {
  const { chain, from, database = DATABASE } = options;
  const keys: string[] = [];
  const put = async (key: string) => {
    await storage.current.put(key, new Uint8Array([1, 2, 3]));
    keys.push(key);
  };
  const object = { size: 3, digest: DIGEST, encryptedWith: chain };
  await put(sealedKeyKey(AGENT, database, chain));
  const start = options.firstPosition;
  const entries: IndexEntry[] = [
    {
      place: "backup",
      number: 0,
      kind: "full",
      form: "physical",
      start: position(start),
      end: position(start + 5),
      times: timeRange(before(from), before(from - 2)),
      ...object,
    },
    { place: "basis", number: 0, ...object },
  ];
  await put(backupKey(AGENT, database, chain, 0));
  await put(basisKey(AGENT, database, chain, 0));
  for (let minute = 0; minute < options.segments; minute++) {
    const name = `seg-${String(start + minute).padStart(6, "0")}`;
    await put(segmentKey(AGENT, database, LINEAGE, name, chain));
    const received = timeRange(before(from - 2 - minute), before(from - 3 - minute));
    entries.push({
      place: "segment",
      name,
      start: position(start + minute * 10),
      end: position(start + minute * 10 + 10),
      received,
      changes: received,
      ...object,
    });
  }
  const writer = ChainIndexWriter.start(
    { agent: AGENT, database, chain },
    {
      engine: { name: engine.name, version: "1" },
      lineage: LINEAGE,
      chainKey: chainKey.publicKey,
      sealedKey: { size: 3, digest: DIGEST },
      databaseName: database === DATABASE ? "Orders" : "Clients",
    },
    signingKey,
  );
  const part = writer.write(entries, before(from - 3 - options.segments), options.closed);
  await storage.current.put(part.key, part.bytes);
  keys.push(part.key);
  return keys;
}

/** Deletes every state of the agent, as the storage seen without them. */
async function deleteStates(): Promise<void> {
  const keys: string[] = [];
  for await (const key of storage.current.list(firstLayoutStateKey(AGENT))) keys.push(key);
  for (const key of keys.filter((one) => isStateKey(AGENT, one))) await storage.current.delete(key);
}

/** Writes the agent, certified, and its state naming the chains given. */
async function writeAgent(chains: readonly ChainId[], others: readonly ChainId[] = []): Promise<void> {
  await storage.current.put(
    agentKey(AGENT),
    certifyAgent(
      { agent: AGENT, signingKey: signingKey.verifyingKey, issued: before(10 * 24 * 60) },
      deriveCertificationKey(master.privateKey),
    ),
  );
  const sequence = Math.floor(clock.now().getTime() / 1000);
  await storage.current.put(
    stateKey(AGENT, sequence),
    writeAgentState(
      {
        agent: AGENT,
        sequence,
        written: before(1),
        databases: [
          { database: DATABASE, chains },
          { database: SHORT, chains: others },
        ]
          .filter(({ database, chains: given }) => database === DATABASE || given.length > 0)
          .map(({ database, chains: given }) => ({
            database,
            chains: given.map((chain) => ({ chain, parts: 1 })),
            lastUpload: before(1),
            uploadLagSeconds: 4,
          })),
      },
      signingKey,
    ),
  );
}

const OLD = chainId("c-old");
const NEW = chainId("c-new");

/** An old chain, closed two days ago, and the current one, open since an hour: with a day kept, the old one goes. */
async function twoChains(): Promise<{ old: string[]; current: string[] }> {
  const old = await writeChain({ chain: OLD, from: 2 * 24 * 60 + 60, segments: 10, firstPosition: 0, closed: true });
  const current = await writeChain({ chain: NEW, from: 60, segments: 50, firstPosition: 1000, closed: false });
  await writeAgent([OLD, NEW]);
  return { old, current };
}

/** A storage that fails to delete a key given, or calls a test's hook before each deletion. */
class FailingStorage extends MemoryObjectStorage {
  failOn: string | undefined;
  failWith: Error = new Error("The storage failed.");
  beforeDelete: ((key: string) => Promise<void>) | undefined;
  override async delete(key: string): Promise<void> {
    await this.beforeDelete?.(key);
    if (key === this.failOn) throw this.failWith;
    return super.delete(key);
  }
}

/** The registry's agent and its database, protected, as the procedures write them. */
function registered(state: "protected" | "abandoned"): void {
  const tool = app.get<Database>(TOOL_DATA);
  const at = clock.now().toISOString();
  tool
    .insert(agents)
    .values({
      id: AGENT,
      resourceName: `pitrus-agent-${AGENT}`,
      serverRef: "server-1",
      serverName: "server",
      verifyingKey: "unused",
      image: "registry.test/pitrus/agent:1",
      state: "installed",
      createdAt: at,
      updatedAt: at,
    })
    .run();
  tool
    .insert(protectedDatabases)
    .values({
      id: DATABASE,
      agentId: AGENT,
      platformRef: "orders-ref",
      name: "orders",
      engine: engine.name,
      version: "1",
      host: "orders",
      port: 5432,
      replicationUser: "pitrus",
      passwordGeneration: 0,
      state,
      createdAt: at,
      updatedAt: at,
    })
    .run();
}

/** The second database of the agent, protected too. */
function registeredShort(): void {
  const at = clock.now().toISOString();
  app
    .get<Database>(TOOL_DATA)
    .insert(protectedDatabases)
    .values({
      id: SHORT,
      agentId: AGENT,
      platformRef: "clients-ref",
      name: "clients",
      engine: engine.name,
      version: "1",
      host: "clients",
      port: 5432,
      replicationUser: "pitrus",
      passwordGeneration: 0,
      state: "protected",
      createdAt: at,
      updatedAt: at,
    })
    .run();
}

/** An only chain, closed two days ago: of a database still protected, it stays. */
async function onlyChain(): Promise<string[]> {
  const keys = await writeChain({ chain: OLD, from: 2 * 24 * 60 + 60, segments: 10, firstPosition: 0, closed: true });
  await writeAgent([OLD]);
  return keys;
}

async function present(keys: readonly string[]): Promise<string[]> {
  const listed = new Set<string>();
  for await (const key of storage.current.list("")) listed.add(key);
  return keys.filter((key) => listed.has(key));
}

describe("the retention, when Pitrus deletes", () => {
  it("deletes nothing in the 24 hours after the choice, then the chains the kept duration lets go", async () => {
    await configure("pitrus_deletes");
    clock.advance(23 * 60 * 60_000);
    const { old, current } = await twoChains();

    await monitoring().check();
    expect(await present(old)).toEqual(old);
    expect(retention().status().deletingFrom).toEqual(new Date(clock.now().getTime() + 60 * 60_000));

    clock.advance(60 * 60_000);
    await writeAgent([OLD, NEW]);
    await monitoring().check();

    expect(await present(old)).toEqual([]);
    expect(await present(current)).toEqual(current);
    const status = retention().status();
    expect(status.lastRunAt).toEqual(clock.now());
    expect(status.failure).toBeUndefined();
  });

  it("explains the chain it deleted to the monitoring, which neither shows nor alerts on it", async () => {
    await configure("pitrus_deletes");
    clock.advance(DAY);
    await twoChains();
    await monitoring().check();
    // The agent has not noticed yet: its state still names the chain deleted.
    clock.advance(60_000);
    await writeAgent([OLD, NEW]);

    const snapshot = await monitoring().check();

    expect(snapshot.watch?.issues).toEqual([]);
    expect(snapshot.alerts.filter((alert) => alert.kind === "repository-damaged")).toEqual([]);
    expect(snapshot.watch?.agents[0]?.databases[0]?.window?.ranges.length).toBe(1);

    expect(deletedChains()).toEqual([`${AGENT}/${DATABASE}/${OLD}`]);

    // Once the agent forgot it, so does the record of the chains deleted.
    clock.advance(60_000);
    await writeAgent([NEW]);
    expect((await monitoring().check()).watch?.issues).toEqual([]);
    expect(deletedChains()).toEqual([]);
  });

  it("deletes once a day", async () => {
    await configure("pitrus_deletes");
    clock.advance(DAY);
    await writeChain({ chain: NEW, from: 60, segments: 50, firstPosition: 1000, closed: false });
    await writeAgent([NEW]);
    await monitoring().check();
    const first = retention().status().lastRunAt;
    expect(first).toEqual(clock.now());

    clock.advance(RETENTION_EVERY - 60_000);
    await writeAgent([NEW]);
    await monitoring().check();
    expect(retention().status().lastRunAt).toEqual(first);

    clock.advance(60_000);
    await writeAgent([NEW]);
    await monitoring().check();
    expect(retention().status().lastRunAt).toEqual(clock.now());
  });

  it("deletes nothing with a key that may not delete, and says so", async () => {
    found = { deletes: false };
    await configure("pitrus_deletes");
    clock.advance(DAY);
    const { old } = await twoChains();

    await monitoring().check();

    expect(await present(old)).toEqual(old);
    expect(retention().status().failure).toBe("refused");
    expect(retention().historyUnprotected()).toBe(true);
  });

  it("deletes nothing past an old chain left open, and names its database", async () => {
    await configure("pitrus_deletes");
    clock.advance(DAY);
    const old = await writeChain({ chain: OLD, from: 2 * 24 * 60 + 60, segments: 10, firstPosition: 0, closed: false });
    await writeChain({ chain: NEW, from: 60, segments: 50, firstPosition: 1000, closed: false });
    await writeAgent([OLD, NEW]);

    await monitoring().check();

    expect(await present(old)).toEqual(old);
    expect(retention().status().blocked).toEqual([{ agent: AGENT, database: DATABASE, chains: [OLD] }]);
  });
});

describe("the retention, when Pitrus deletes, cut short or changed", () => {
  it("resumes a deletion cut short between the parts of an index, and explains what it left", async () => {
    const failing = new FailingStorage();
    storage.current = failing;
    await configure("pitrus_deletes");
    clock.advance(DAY);
    // An old chain of two parts, the second closing it; the current one, open.
    const writer = ChainIndexWriter.start(
      { agent: AGENT, database: DATABASE, chain: OLD },
      {
        engine: { name: engine.name, version: "1" },
        lineage: LINEAGE,
        chainKey: chainKey.publicKey,
        sealedKey: { size: 3, digest: DIGEST },
        databaseName: "Orders",
      },
      signingKey,
    );
    const object = { size: 3, digest: DIGEST, encryptedWith: OLD };
    await failing.put(sealedKeyKey(AGENT, DATABASE, OLD), new Uint8Array([1, 2, 3]));
    await failing.put(backupKey(AGENT, DATABASE, OLD, 0), new Uint8Array([1, 2, 3]));
    await failing.put(basisKey(AGENT, DATABASE, OLD, 0), new Uint8Array([1, 2, 3]));
    const from = 3 * 24 * 60;
    const part0 = writer.write(
      [
        {
          place: "backup",
          number: 0,
          kind: "full",
          form: "physical",
          start: position(0),
          end: position(5),
          times: timeRange(before(from), before(from - 2)),
          ...object,
        },
        { place: "basis", number: 0, ...object },
      ],
      before(from - 3),
      false,
    );
    await failing.put(part0.key, part0.bytes);
    const part1 = writer.write([], before(from - 4), true);
    await failing.put(part1.key, part1.bytes);
    await writeChain({ chain: NEW, from: 60, segments: 50, firstPosition: 1000, closed: false });
    await writeAgent([OLD, NEW]);

    failing.failOn = part0.key;
    await monitoring().check();
    expect(retention().status().failure).toBe("storage");
    expect(await present([part0.key, part1.key])).toEqual([part0.key]);

    failing.failOn = undefined;
    clock.advance(RETENTION_EVERY);
    await writeAgent([OLD, NEW]);
    const after = await monitoring().check();
    expect(after.watch?.issues).toEqual([]);
    expect(after.alerts).toEqual([]);
    expect(await present([part0.key])).toEqual([]);
    expect(retention().status()).toMatchObject({ blocked: [] });
    expect(retention().status().failure).toBeUndefined();

    clock.advance(60_000);
    await writeAgent([NEW]);
    expect((await monitoring().check()).watch?.issues).toEqual([]);
  });

  it("stops between two chains once Pitrus no longer deletes: a change of settings deletes nothing", async () => {
    const hooked = new FailingStorage();
    storage.current = hooked;
    await configure("pitrus_deletes");
    clock.advance(DAY);
    const first = await writeChain({ chain: OLD, from: 4 * 24 * 60, segments: 5, firstPosition: 0, closed: true });
    const second = await writeChain({
      chain: chainId("c-older"),
      from: 3 * 24 * 60,
      segments: 5,
      firstPosition: 100,
      closed: true,
    });
    await writeChain({ chain: NEW, from: 60, segments: 50, firstPosition: 1000, closed: false });
    await writeAgent([OLD, chainId("c-older"), NEW]);
    let switched = false;
    hooked.beforeDelete = async () => {
      if (switched) return;
      switched = true;
      await configure("keep_everything");
    };
    await monitoring().check();
    // The chain begun is finished, the next one is left alone.
    expect((await present(first)).length + (await present(second)).length).toBe(first.length);
  });

  it("never finishes, under settings that keep the chain, a deletion recorded that deleted nothing", async () => {
    const failing = new FailingStorage();
    storage.current = failing;
    await configure("pitrus_deletes", 1);
    clock.advance(DAY);
    const { old } = await twoChains();
    failing.failOn = backupKey(AGENT, DATABASE, OLD, 0);
    await monitoring().check();
    expect(retention().status().failure).toBe("storage");
    expect(await present(old)).toEqual(old);
    // The person now keeps 30 days: the old chain, closed two days ago, is kept by the settings.
    await configure("pitrus_deletes", 30);
    failing.failOn = undefined;
    clock.advance(RETENTION_GRACE + RETENTION_EVERY);
    await writeAgent([OLD, NEW]);
    await monitoring().check();
    expect(await present(old)).toEqual(old);
    expect(deletedChains()).toEqual([]);
  });

  it("resumes no deletion recorded whose full backup is still there, even through a round blind to the agent", async () => {
    const failing = new FailingStorage();
    storage.current = failing;
    await configure("pitrus_deletes", 1);
    clock.advance(DAY);
    const { old } = await twoChains();
    failing.failOn = backupKey(AGENT, DATABASE, OLD, 0);
    await monitoring().check();
    expect(await present(old)).toEqual(old);
    await configure("pitrus_deletes", 30);
    failing.failOn = undefined;
    // The run falls due at a round that cannot read the agent, which shows none of its chains: the record stays,
    // nothing goes.
    clock.advance(RETENTION_GRACE + RETENTION_EVERY);
    await deleteStates();
    await storage.current.delete(agentKey(AGENT));
    await monitoring().check();
    expect(retention().status().failure).toBeUndefined();
    expect(await present(old)).toEqual(old);
    // The next round reads it: the record goes, and the settings keep the chain.
    clock.advance(RETENTION_EVERY);
    await writeAgent([OLD, NEW]);
    const snapshot = await monitoring().check();
    expect(snapshot.watch?.issues).toEqual([]);
    expect(await present(old)).toEqual(old);
    expect(deletedChains()).toEqual([]);
  });

  it("explains, without an alert, a chain recorded whose last object went though its answer was lost", async () => {
    const failing = new FailingStorage();
    storage.current = failing;
    await configure("pitrus_deletes", 1);
    clock.advance(DAY);
    const { old } = await twoChains();
    // The deletion of the index's part 0, the chain's last key, takes effect, but its answer is lost: the run fails
    // after it, before it marks the chain done.
    const last = indexPartKey(AGENT, DATABASE, OLD, 0);
    expect(old).toContain(last);
    failing.failOn = last;
    failing.beforeDelete = async (key) => {
      if (key === last) await MemoryObjectStorage.prototype.delete.call(failing, key);
    };
    await monitoring().check();
    expect(retention().status().failure).toBe("storage");
    expect(await present(old)).toEqual([]);
    failing.failOn = undefined;
    failing.beforeDelete = undefined;
    clock.advance(RETENTION_EVERY);
    await writeAgent([OLD, NEW]);
    const after = await monitoring().check();
    expect(after.watch?.issues).toEqual([]);
    expect(after.alerts).toEqual([]);
  });

  it("alerts on an object gone of a chain recorded but intact, once Pitrus no longer deletes", async () => {
    const failing = new FailingStorage();
    storage.current = failing;
    await configure("pitrus_deletes", 1);
    clock.advance(DAY);
    const { old } = await twoChains();
    failing.failOn = backupKey(AGENT, DATABASE, OLD, 0);
    await monitoring().check();
    expect(await present(old)).toEqual(old);
    await configure("keep_everything", 30);
    // Someone else deletes a segment of the old chain, which Pitrus no longer deletes.
    const segment = old.find((key) => key.includes("seg-"));
    if (segment === undefined) throw new Error("No segment.");
    await storage.current.delete(segment);
    clock.advance(RETENTION_EVERY);
    await writeAgent([OLD, NEW]);
    const snapshot = await monitoring().check();
    expect(snapshot.watch?.issues.map((issue) => issue.kind)).toContain("missing-object");
  });

  it("forgets no chain it deleted through a round that could not read the agent's state", async () => {
    await configure("pitrus_deletes");
    clock.advance(DAY);
    await twoChains();
    await monitoring().check();
    expect(deletedChains()).toEqual([`${AGENT}/${DATABASE}/${OLD}`]);
    clock.advance(60_000);
    await deleteStates();
    await monitoring().check();
    clock.advance(60_000);
    await writeAgent([OLD, NEW]);
    const snapshot = await monitoring().check();
    expect(snapshot.watch?.issues).toEqual([]);
    expect(deletedChains()).toEqual([`${AGENT}/${DATABASE}/${OLD}`]);
  });

  it("tells a refusal of access from another failure of the storage", async () => {
    const failing = new FailingStorage();
    storage.current = failing;
    await configure("pitrus_deletes");
    clock.advance(DAY);
    const { old } = await twoChains();
    failing.failOn = old[0];
    failing.failWith = new S3StorageError("the deletion", 403, "RequestTimeTooSkewed", "key");
    await monitoring().check();
    expect(retention().status().failure).toBe("storage");
    clock.advance(RETENTION_EVERY);
    await writeAgent([OLD, NEW]);
    failing.failWith = new S3StorageError("the deletion", 403, "AccessDenied", "key");
    await monitoring().check();
    expect(retention().status().failure).toBe("refused");
    // A deletion refused, as the S3 adapter gives it.
    clock.advance(RETENTION_EVERY);
    await writeAgent([OLD, NEW]);
    failing.failWith = new Error("The storage failed.");
    await monitoring().check();
    expect(retention().status().failure).toBe("storage");
    clock.advance(RETENTION_EVERY);
    await writeAgent([OLD, NEW]);
    failing.failWith = new AccessDeniedError("The storage refused the deletion: HTTP 403 AccessDenied.");
    await monitoring().check();
    expect(retention().status().failure).toBe("refused");
  });

  it("deletes nothing in the 24 hours after a restore of the tool data, which brings back older settings", async () => {
    await configure("pitrus_deletes");
    clock.advance(2 * DAY);
    const { old } = await twoChains();
    app.get(AuditLogService).record(
      "tool_restored",
      { account: null, ipAddress: "127.0.0.1" },
      {
        backup: "backup-1",
        created: clock.now().toISOString(),
      },
    );
    await monitoring().check();
    expect(await present(old)).toEqual(old);
    clock.advance(RETENTION_GRACE);
    await writeAgent([OLD, NEW]);
    await monitoring().check();
    expect(await present(old)).toEqual([]);
  });
});

describe("the retention of a database no agent writes any more", () => {
  it("deletes the only chain of an agent retired once the kept duration is past", async () => {
    registered("protected");
    await configure("pitrus_deletes");
    clock.advance(DAY);
    const old = await onlyChain();
    await monitoring().check();
    expect(await present(old)).toEqual(old);

    monitoring().retireAgent(AGENT);
    expect(app.get<Database>(TOOL_DATA).select({ state: agents.state }).from(agents).get()).toEqual({
      state: "retired",
    });
    clock.advance(RETENTION_EVERY);
    await writeAgent([OLD]);
    await monitoring().check();
    expect(await present(old)).toEqual([]);
  });

  it("deletes the only chain of a database deactivated once the kept duration is past", async () => {
    registered("abandoned");
    await configure("pitrus_deletes");
    clock.advance(DAY);
    const old = await onlyChain();
    await monitoring().check();
    expect(await present(old)).toEqual([]);
  });
});

describe("the retention, when Pitrus does not delete", () => {
  for (const choice of ["lifecycle_rules", "keep_everything"] as const) {
    it(`deletes nothing with ${choice}`, async () => {
      await configure(choice);
      clock.advance(2 * DAY);
      const { old } = await twoChains();

      await monitoring().check();
      clock.advance(RETENTION_EVERY);
      await writeAgent([OLD, NEW]);
      await monitoring().check();

      expect(await present(old)).toEqual(old);
      expect(retention().status().lastRunAt).toBeUndefined();
    });
  }

  it("warns of a history unprotected until a check proves that the key may not erase it", async () => {
    found = { deletes: true, erases: true, versioning: "enabled" };
    await configure("lifecycle_rules");
    // No check yet: unprotected, by prudence.
    expect(retention().exposure()).toBe("key-unchecked");
    await retention().inspect();
    expect(retention().exposure()).toBe("key-erases");
    found = { deletes: false, versioning: "enabled" };
    await retention().inspect();
    expect(retention().historyUnprotected()).toBe(false);
    // A check that tells nothing of what the key may delete, an answer the storage does not give, proves nothing.
    found = { versioning: "enabled" };
    await retention().inspect();
    expect(retention().exposure()).toBe("key-unchecked");
    // A bucket that keeps no versions: a key that only writes erases by writing over.
    found = { deletes: false, versioning: "off" };
    await retention().inspect();
    expect(retention().exposure()).toBe("overwrites");
    await configure("pitrus_deletes");
    expect(retention().exposure()).toBe("pitrus-deletes");
    expect(await (await admin.browser.get("/api/installation")).json()).toMatchObject({ historyUnprotected: true });
  });

  it("keeps warning while the key may erase, even after a check that failed", async () => {
    found = { deletes: true, erases: true };
    await configure("lifecycle_rules");
    await retention().inspect();
    expect(retention().historyUnprotected()).toBe(true);
    inspectionFails = true;
    await retention().inspect();
    expect(retention().historyUnprotected()).toBe(true);
    expect(retention().inspection()).toMatchObject({ failed: true, deletes: true, erases: true });
  });

  it("warns after a check that failed before any concluded, and of a key not checked at its new place", async () => {
    inspectionFails = true;
    await configure("lifecycle_rules");
    await retention().inspect();
    expect(retention().exposure()).toBe("key-unchecked");
    inspectionFails = false;
    found = { deletes: false, versioning: "enabled" };
    await retention().inspect();
    expect(retention().historyUnprotected()).toBe(false);
    // Another key: what the check found of the last one tells nothing of it.
    await app.get(SettingsService).setStorage(ACTOR, {
      ...STORAGE,
      accessKeyId: "another",
      retention: "lifecycle_rules",
      keepDays: 1,
    });
    expect(retention().exposure()).toBe("key-unchecked");
  });

  it("counts a check of the same key at another bucket or prefix as no check, failed or not", async () => {
    found = { deletes: false, versioning: "enabled" };
    for (const place of [{ bucket: "other-bucket" }, { prefix: "other" }]) {
      inspectionFails = false;
      await configure("lifecycle_rules");
      await retention().inspect();
      expect(retention().historyUnprotected()).toBe(false);
      await app
        .get(SettingsService)
        .setStorage(ACTOR, { ...STORAGE, ...place, retention: "lifecycle_rules", keepDays: 1 });
      expect(retention().exposure()).toBe("key-unchecked");
      // A check that fails at the new place keeps nothing of the old one.
      inspectionFails = true;
      await retention().inspect();
      expect(retention().exposure()).toBe("key-unchecked");
    }
  });

  it("checks the key once a day, and again at the next round after a check that failed", async () => {
    await configure("lifecycle_rules");
    await writeChain({ chain: NEW, from: 60, segments: 50, firstPosition: 1000, closed: false });
    await writeAgent([NEW]);
    await monitoring().check();
    expect(inspections).toBe(1);
    clock.advance(60 * 60_000);
    await writeAgent([NEW]);
    await monitoring().check();
    expect(inspections).toBe(1);

    inspectionFails = true;
    clock.advance(DAY);
    await writeAgent([NEW]);
    await monitoring().check();
    expect(inspections).toBe(2);
    expect(retention().inspection()).toEqual({
      checkedAt: clock.now(),
      failed: true,
      deletes: true,
      erases: false,
      versioning: "enabled",
    });
    inspectionFails = false;
    clock.advance(60_000);
    await writeAgent([NEW]);
    await monitoring().check();
    expect(inspections).toBe(3);
    expect(retention().inspection()?.failed).toBeUndefined();
  });

  it("explains what the lifecycle rules expired from the first round after a start", async () => {
    await configure("lifecycle_rules", 1);
    found = { deletes: false, versioning: "enabled" };
    const old = await writeChain({ chain: OLD, from: 20 * 24 * 60, segments: 10, firstPosition: 0, closed: true });
    await writeChain({ chain: NEW, from: 60, segments: 50, firstPosition: 1000, closed: false });
    await writeAgent([OLD, NEW]);
    // The bucket expired the old chain's backups and segments.
    for (const key of old.filter((key) => key.includes("/backup") || key.includes("/basis") || key.includes("seg-"))) {
      await storage.current.delete(key);
    }
    const first = await monitoring().check();
    expect(first.watch?.issues).toEqual([]);
    expect(first.alerts).toEqual([]);
    clock.advance(60_000);
    await writeAgent([OLD, NEW]);
    expect((await monitoring().check()).watch?.issues).toEqual([]);
  });
});

describe("a change of the retention", () => {
  it("asks for the name of each database that would lose backups the established one keeps", async () => {
    await configure("keep_everything", 30);
    await twoChains();
    await monitoring().check();

    const preview = await admin.browser.post("/api/retention/preview", { retention: "pitrus_deletes", keepDays: 1 });
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({
      confirmation: ["Orders"],
      databases: [{ agent: AGENT, database: DATABASE, databaseName: "Orders", databasePlace: [], chains: 1 }],
    });

    const change = { ...STORAGE, retention: "pitrus_deletes", keepDays: 1 };
    const refused = await admin.browser.put("/api/settings/storage", change, await confirmed(admin));
    expect(refused.status).toBe(409);
    expect(await code(refused)).toBe("retention_confirmation_required");
    // The bucket's name no longer confirms: every backup of the installation is in the same bucket.
    for (const deletionConfirmation of [["other"], [STORAGE.bucket], [PATH], ["Orders", "Orders"], []]) {
      const wrong = { ...change, deletionConfirmation };
      expect((await admin.browser.put("/api/settings/storage", wrong, await confirmed(admin))).status).toBe(409);
    }

    const typed = { ...change, deletionConfirmation: [" Orders "] };
    expect((await admin.browser.put("/api/settings/storage", typed, await confirmed(admin))).status).toBe(204);
    expect(app.get(SettingsService).storage()).toMatchObject({ retention: "pitrus_deletes", keepDays: 1 });
    // The log records that the names were typed, never the names.
    const [entry] = app.get(AuditLogService).list({ before: undefined, limit: 1 });
    expect(entry).toMatchObject({ action: "storage_changed", details: { namesConfirmed: true } });
    expect(JSON.stringify(entry?.details)).not.toContain("Orders");
  });

  it("asks nothing to type when no database would lose backups, however much more Pitrus may delete", async () => {
    await configure("keep_everything", 30);
    await twoChains();
    await monitoring().check();

    const preview = await admin.browser.post("/api/retention/preview", { retention: "pitrus_deletes", keepDays: 3650 });
    expect(await preview.json()).toEqual({ confirmation: [], known: true, databases: [] });
    const change = { ...STORAGE, retention: "pitrus_deletes", keepDays: 3650 };
    expect((await admin.browser.put("/api/settings/storage", change, await confirmed(admin))).status).toBe(204);
    const [entry] = app.get(AuditLogService).list({ before: undefined, limit: 1 });
    expect(entry?.details).not.toHaveProperty("namesConfirmed");
  });

  it("needs no confirmation when it deletes nothing more", async () => {
    await configure("pitrus_deletes", 1);
    await twoChains();
    await monitoring().check();

    const longer = { ...STORAGE, retention: "pitrus_deletes", keepDays: 30 };
    expect((await admin.browser.put("/api/settings/storage", longer, await confirmed(admin))).status).toBe(204);
    expect(
      await (await admin.browser.post("/api/retention/preview", { retention: "keep_everything", keepDays: 30 })).json(),
    ).toEqual({ confirmation: [], known: true, databases: [] });
  });

  it("asks for the path of the installation before the first round since the start, when the chains are not known", async () => {
    await configure("keep_everything", 30);
    await twoChains();
    const preview = await admin.browser.post("/api/retention/preview", { retention: "pitrus_deletes", keepDays: 1 });
    expect(await preview.json()).toEqual({ confirmation: [PATH], known: false, databases: [] });
    const change = { ...STORAGE, retention: "pitrus_deletes", keepDays: 1 };
    const response = await admin.browser.put("/api/settings/storage", change, await confirmed(admin));
    expect(response.status).toBe(409);
    const typed = { ...change, deletionConfirmation: [PATH] };
    expect((await admin.browser.put("/api/settings/storage", typed, await confirmed(admin))).status).toBe(204);
  });

  it("asks for the confirmation of a shorter kept duration while Pitrus deletes, before any round", async () => {
    await configure("pitrus_deletes", 30);
    const shorter = { ...STORAGE, retention: "pitrus_deletes", keepDays: 1 };
    const refused = await admin.browser.put("/api/settings/storage", shorter, await confirmed(admin));
    expect(await code(refused)).toBe("retention_confirmation_required");
    const typed = { ...shorter, deletionConfirmation: [PATH] };
    expect((await admin.browser.put("/api/settings/storage", typed, await confirmed(admin))).status).toBe(204);
  });

  it("asks for the confirmation of a change of place saved while Pitrus deletes, either way", async () => {
    await configure("pitrus_deletes", 1);
    const elsewhere = { ...STORAGE, prefix: "other", retention: "pitrus_deletes", keepDays: 1 };
    const refused = await admin.browser.put("/api/settings/storage", elsewhere, await confirmed(admin));
    expect(await code(refused)).toBe("retention_confirmation_required");
    // The path of the new place, whose chains no preview ever showed.
    const typed = { ...elsewhere, deletionConfirmation: [`${STORAGE.bucket}/other`] };
    expect((await admin.browser.put("/api/settings/storage", typed, await confirmed(admin))).status).toBe(204);
    const back = { ...STORAGE, retention: "pitrus_deletes", keepDays: 1 };
    const again = await admin.browser.put("/api/settings/storage", back, await confirmed(admin));
    expect(await code(again)).toBe("retention_confirmation_required");
  });

  it("starts the 24 hours again when the place changes", async () => {
    await configure("pitrus_deletes", 1);
    clock.advance(2 * DAY);
    const { old } = await twoChains();
    await app
      .get(SettingsService)
      .setStorage(ACTOR, { ...STORAGE, prefix: "other", retention: "pitrus_deletes", keepDays: 1 });
    await app.get(SettingsService).setStorage(ACTOR, { ...STORAGE, retention: "pitrus_deletes", keepDays: 1 });
    await monitoring().check();
    expect(await present(old)).toEqual(old);
    clock.advance(RETENTION_GRACE);
    await writeAgent([OLD, NEW]);
    await monitoring().check();
    expect(await present(old)).toEqual([]);
  });

  it("checks the key at once when the storage is saved with another key", async () => {
    await configure("lifecycle_rules");
    const before = inspections;
    const change = { ...STORAGE, accessKeyId: "another", retention: "lifecycle_rules", keepDays: 1 };
    expect((await admin.browser.put("/api/settings/storage", change, await confirmed(admin))).status).toBe(204);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(inspections).toBe(before + 1);
  });

  it("starts the 24 hours again: a change of the kept duration deletes nothing at once", async () => {
    await configure("pitrus_deletes", 30);
    clock.advance(2 * DAY);
    const { old } = await twoChains();
    await configure("pitrus_deletes", 1);

    clock.advance(RETENTION_GRACE - 60 * 60_000);
    await writeAgent([OLD, NEW]);
    await monitoring().check();
    expect(await present(old)).toEqual(old);

    clock.advance(60 * 60_000);
    await writeAgent([OLD, NEW]);
    await monitoring().check();
    expect(await present(old)).toEqual([]);
  });
});

describe("the retention saved alone", () => {
  it("is refused before the storage is saved", async () => {
    const refused = await admin.browser.put(
      "/api/settings/retention",
      { retention: "keep_everything", keepDays: 30 },
      await confirmed(admin),
    );
    expect(refused.status).toBe(409);
    expect(await code(refused)).toBe("storage_missing");
    expect(app.get(SettingsService).storage()).toBeUndefined();
  });

  it("keeps the rest of the storage, and its secret key, as saved", async () => {
    await configure("lifecycle_rules", 30);
    const saved = await admin.browser.put(
      "/api/settings/retention",
      { retention: "keep_everything", keepDays: 14 },
      await confirmed(admin),
    );
    expect(saved.status).toBe(204);
    expect(app.get(SettingsService).storage()).toEqual({
      ...STORAGE,
      secretAccessKey: undefined,
      secretAccessKeySet: true,
      retention: "keep_everything",
      keepDays: 14,
    });
    expect(app.get(SettingsService).storageAccess()?.secretAccessKey.reveal()).toBe(STORAGE.secretAccessKey);
  });

  it("asks for the names typed when it would let Pitrus delete more, as the whole storage does", async () => {
    await configure("keep_everything", 30);
    const change = { retention: "pitrus_deletes", keepDays: 7 };
    const refused = await admin.browser.put("/api/settings/retention", change, await confirmed(admin));
    expect(await code(refused)).toBe("retention_confirmation_required");
    const wrong = { ...change, deletionConfirmation: [STORAGE.bucket] };
    expect((await admin.browser.put("/api/settings/retention", wrong, await confirmed(admin))).status).toBe(409);
    const typed = { ...change, deletionConfirmation: [PATH] };
    expect((await admin.browser.put("/api/settings/retention", typed, await confirmed(admin))).status).toBe(204);
    expect(app.get(SettingsService).storage()).toMatchObject({ retention: "pitrus_deletes", keepDays: 7 });
  });

  it("starts the 24 hours again, as any change of the kept duration", async () => {
    await configure("pitrus_deletes", 30);
    clock.advance(60 * 60_000);
    const change = { retention: "pitrus_deletes", keepDays: 60 };
    expect((await admin.browser.put("/api/settings/retention", change, await confirmed(admin))).status).toBe(204);
    expect(app.get(SettingsService).deletingSince()?.toISOString()).toBe(clock.now().toISOString());
  });
});

/** Sets the kept duration of the second database at the interface's route. */
async function setOwn(keepDays: number | null, deletionConfirmation?: string[]): Promise<Response> {
  const body = { keepDays, ...(deletionConfirmation === undefined ? {} : { deletionConfirmation }) };
  return admin.browser.put(`/api/retention/databases/${SHORT}`, body, await confirmed(admin));
}

/** An old chain closed `age` days ago and the current one, for each of the two databases. */
async function chainsOfBoth(age: number): Promise<{ long: string[]; short: string[] }> {
  const old = { from: age * 24 * 60 + 60, segments: 10, firstPosition: 0, closed: true };
  const current = { from: 60, segments: 50, firstPosition: 1000, closed: false };
  const long = await writeChain({ chain: OLD, ...old });
  await writeChain({ chain: NEW, ...current });
  const short = await writeChain({ chain: chainId("c-short-old"), ...old, database: SHORT });
  await writeChain({ chain: chainId("c-short-new"), ...current, database: SHORT });
  await writeBoth();
  return { long, short };
}

async function writeBoth(): Promise<void> {
  await writeAgent([OLD, NEW], [chainId("c-short-old"), chainId("c-short-new")]);
}

/** A round, later, of an agent that still writes its state. */
async function roundAfter(ms: number) {
  clock.advance(ms);
  await writeBoth();
  return monitoring().check();
}

const mismatchesOf = (snapshot: Awaited<ReturnType<typeof roundAfter>>) =>
  snapshot.alerts.filter((alert) => alert.kind === "retention-mismatch");

const FOLDER = { agent: AGENT, database: SHORT };

/** What the screens show of the second database, the one with a duration of its own. */
const shown = () =>
  retention()
    .status()
    .databases.find(({ database }) => database === SHORT);
const HOUR = 3_600_000;

describe("a kept duration of a database's own", () => {
  beforeEach(() => {
    registered("protected");
    registeredShort();
  });

  it("changes nothing of an installation until one is set", async () => {
    await configure("lifecycle_rules", 30);
    const before = lifecycleGuide({ prefix: "pitrus/", keep: 30 * DAY, fullEvery: DEFAULT_BACKUP_SCHEDULE.fullEvery });
    // The rules the version before gave, set in the bucket: they are still those to set, and nothing is wrong.
    found = { deletes: false, versioning: "enabled", lifecycle: before };
    await chainsOfBoth(2);
    await monitoring().check();
    expect(retention().guide()).toEqual(before);
    expect(retention().status().problems).toEqual([]);
    expect(retention().status().databases).toMatchObject([
      { database: DATABASE, ownKeepDays: null, keepDays: 30, erasedAfterDays: 48 },
      { database: SHORT, ownKeepDays: null, keepDays: 30, erasedAfterDays: 48 },
    ]);
    expect(mismatchesOf(await roundAfter(2 * DAY))).toEqual([]);
  });

  it("adds rules limited to the folder of the database, and shows the delay the rules make", async () => {
    await configure("lifecycle_rules", 30);
    const general = retention().guide();
    expect((await setOwn(13)).status).toBe(204);
    const guide = retention().guide();
    expect(guide.slice(0, general.length)).toEqual(general);
    const added = guide.slice(general.length);
    expect(added.length).toBeGreaterThan(0);
    for (const rule of added) expect(rule.prefix).toBe(`pitrus/${AGENT}/${SHORT}/`);

    found = { deletes: false, versioning: "enabled", lifecycle: guide };
    await chainsOfBoth(2);
    await monitoring().check();
    const status = retention().status();
    expect(status.problems).toEqual([]);
    expect(status.databases).toMatchObject([
      { database: DATABASE, ownKeepDays: null, keepDays: 30, erasedAfterDays: 48 },
      { database: SHORT, ownKeepDays: 13, keepDays: 13, erasedAfterDays: 31 },
    ]);
    // What the fields of the screens compute while a duration is typed is what the rules make.
    for (const { keepDays, margins, erasedAfterDays: read } of status.databases) {
      expect(erasedAfterDays(keepDays ?? 0, margins ?? { extraDays: 0, atLeastDays: 0 })).toBe(read);
    }
    expect(mismatchesOf(await roundAfter(MISMATCH_ALERTS_AFTER + HOUR))).toEqual([]);
  });

  it("explains what its own rules expired, and not the same absence in another database", async () => {
    await configure("lifecycle_rules", 30);
    expect((await setOwn(6)).status).toBe(204);
    found = { deletes: false, versioning: "enabled", lifecycle: retention().guide() };
    const { long, short } = await chainsOfBoth(20);
    await monitoring().check();
    const expired = (key: string) => key.includes("/backup") || key.includes("/basis") || key.includes("seg-");
    for (const key of short.filter(expired)) await storage.current.delete(key);
    expect((await roundAfter(60_000)).watch?.issues).toEqual([]);

    for (const key of long.filter(expired)) await storage.current.delete(key);
    const issues = (await roundAfter(60_000)).watch?.issues ?? [];
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.every((issue) => issue.key.includes(`/${DATABASE}/`))).toBe(true);
  });

  it("still explains what its rules expired once the database is kept longer again", async () => {
    await configure("lifecycle_rules", 30);
    expect((await setOwn(6)).status).toBe(204);
    found = { deletes: false, versioning: "enabled", lifecycle: retention().guide() };
    const { short } = await chainsOfBoth(20);
    await monitoring().check();
    const expired = (key: string) => key.includes("/backup") || key.includes("/basis") || key.includes("seg-");
    for (const key of short.filter(expired)) await storage.current.delete(key);
    await roundAfter(HOUR);

    expect((await setOwn(null)).status).toBe(204);
    found = { ...found, lifecycle: retention().guide() };
    await retention().inspect();
    const after = await roundAfter(HOUR);
    expect(after.watch?.issues).toEqual([]);
    expect(after.alerts).toEqual([]);
  });

  it("tells of rules missing for it, alerts after a day, and stops once they are set", async () => {
    await configure("lifecycle_rules", 30);
    const general = retention().guide();
    expect((await setOwn(13)).status).toBe(204);
    found = { deletes: false, versioning: "enabled", lifecycle: general };
    await chainsOfBoth(2);
    await monitoring().check();
    expect(retention().status().problems).toEqual([
      expect.objectContaining({ kind: "kept-too-long", folder: FOLDER, days: 38, needed: 21 }),
    ]);
    // As the bucket stands, not as it was promised.
    expect(retention().status().databases).toMatchObject([{ erasedAfterDays: 48 }, { erasedAfterDays: 48 }]);
    expect(mismatchesOf(await roundAfter(HOUR))).toEqual([]);
    expect(mismatchesOf(await roundAfter(MISMATCH_ALERTS_AFTER))).toEqual([expect.objectContaining(FOLDER)]);

    // The bucket is read again within the hour, so that the alert does not outlive its cause.
    found = { ...found, lifecycle: retention().guide() };
    await roundAfter(INSPECTION_WHILE_MISMATCHED);
    expect(retention().status().problems).toEqual([]);
    expect(mismatchesOf(await roundAfter(60_000))).toEqual([]);
  });

  it("tells of rules too short for it, and alerts after a day", async () => {
    await configure("lifecycle_rules", 30);
    expect((await setOwn(6)).status).toBe(204);
    const shorter = retention().guide();
    expect((await setOwn(13)).status).toBe(204);
    found = { deletes: false, versioning: "enabled", lifecycle: shorter };
    await chainsOfBoth(2);
    await monitoring().check();
    const problems = retention().status().problems ?? [];
    expect(problems.length).toBeGreaterThan(0);
    for (const problem of problems) expect(problem).toMatchObject({ kind: "too-short", folder: FOLDER });
    await roundAfter(HOUR);
    expect(mismatchesOf(await roundAfter(MISMATCH_ALERTS_AFTER))).toEqual([expect.objectContaining(FOLDER)]);
  });

  it("alerts on backups still there past the rules, though the rules are right", async () => {
    await configure("lifecycle_rules", 30);
    expect((await setOwn(6)).status).toBe(204);
    found = { deletes: false, versioning: "enabled", lifecycle: retention().guide() };
    // Older than its rules allow: stored without the mark the rules select by, for one.
    await chainsOfBoth(20);
    await monitoring().check();
    expect(mismatchesOf(await roundAfter(HOUR))).toEqual([]);
    expect(mismatchesOf(await roundAfter(2 * DAY))).toEqual([expect.objectContaining(FOLDER)]);
    expect(retention().status().problems).toEqual([expect.objectContaining({ kind: "kept-past", folder: FOLDER })]);
  });

  it("is what Pitrus deletes by, a day after it is set, the other database kept", async () => {
    await configure("pitrus_deletes", 30);
    // Long after the choice, whose own day of waiting is past.
    clock.advance(2 * DAY);
    const { long, short } = await chainsOfBoth(3);
    await monitoring().check();
    retention().setOwn(ACTOR, { databaseId: SHORT, keepDays: 1 }, true);

    await roundAfter(RETENTION_GRACE - HOUR);
    expect(await present(short)).toEqual(short);
    await roundAfter(HOUR);
    expect(await present(short)).toEqual([]);
    expect(await present(long)).toEqual(long);
  });

  it("tells that the versions Pitrus's deletions leave stay, without a rule that deletes them", async () => {
    await configure("pitrus_deletes", 30);
    found = { deletes: true, erases: false, versioning: "enabled", lifecycle: [] };
    await chainsOfBoth(2);
    await monitoring().check();
    expect(retention().status().problems).toBeUndefined();
    expect((await setOwn(13)).status).toBe(204);
    expect(retention().status().problems).toEqual([{ kind: "versions-kept", folder: FOLDER }]);
    expect(shown()).toMatchObject({ erasedAfterDays: null, margins: null });

    found = { ...found, lifecycle: retention().guide() };
    await retention().inspect();
    expect(retention().status().problems).toBeUndefined();
    expect(shown()).toMatchObject({ erasedAfterDays: 30 });
  });

  it("shows what a shorter one would lose, and asks for the name of the database when Pitrus deletes", async () => {
    await configure("pitrus_deletes", 30);
    await chainsOfBoth(3);
    await monitoring().check();
    const preview = await admin.browser.post(`/api/retention/databases/${SHORT}/preview`, { keepDays: 1 });
    expect(await preview.json()).toMatchObject({
      confirmation: ["clients"],
      known: true,
      databases: [{ agent: AGENT, database: SHORT, chains: 1 }],
    });
    for (const typed of [undefined, ["orders"], ["Clients"], []]) {
      const refused = await setOwn(1, typed);
      expect(refused.status).toBe(409);
      expect(await code(refused)).toBe("retention_confirmation_required");
    }
    expect((await setOwn(1, [" clients "])).status).toBe(204);
    const [entry] = app.get(AuditLogService).list({ before: undefined, limit: 1 });
    expect(entry).toMatchObject({
      action: "database_retention_changed",
      details: { databaseId: SHORT, keepDays: 1, namesConfirmed: true },
    });
    // Back to the general duration: nothing more goes, and nothing is asked.
    expect((await setOwn(null)).status).toBe(204);
  });

  it("shows what a shorter one would lose without a name to type when the bucket deletes", async () => {
    await configure("lifecycle_rules", 30);
    await chainsOfBoth(20);
    await monitoring().check();
    const preview = await admin.browser.post(`/api/retention/databases/${SHORT}/preview`, { keepDays: 1 });
    const lost = (await preview.json()) as { confirmation: string[]; databases: { lostWindow: unknown[] }[] };
    expect(lost).toMatchObject({ confirmation: [], databases: [{ database: SHORT }] });
    expect(lost.databases[0]?.lostWindow.length).toBeGreaterThan(0);
    expect((await setOwn(1)).status).toBe(204);
  });

  it("is refused when it is not shorter than the general one, when nothing is deleted, or without a confirmation", async () => {
    expect(await code(await setOwn(5))).toBe("storage_missing");
    await configure("lifecycle_rules", 30);
    for (const keepDays of [30, 31]) expect(await code(await setOwn(keepDays))).toBe("own_retention_not_shorter");
    expect((await setOwn(0)).status).toBe(400);
    const path = `/api/retention/databases/${SHORT}`;
    expect(await code(await admin.browser.put(path, { keepDays: 5 }))).toBe("confirmation_required");
    const unknown = await admin.browser.put("/api/retention/databases/nobody", { keepDays: 5 }, await confirmed(admin));
    expect(await code(unknown)).toBe("database_not_found");
    await configure("keep_everything", 30);
    expect(await code(await setOwn(5))).toBe("own_retention_unused");
    expect(retention().status().databases).toMatchObject([{ ownKeepDays: null }, { ownKeepDays: null }]);
  });

  it("gives way to a general duration that becomes shorter, and comes back with it", async () => {
    await configure("lifecycle_rules", 30);
    expect((await setOwn(13)).status).toBe(204);
    await configure("lifecycle_rules", 7);
    expect(shown()).toMatchObject({ ownKeepDays: 13, keepDays: 7 });
    expect(
      retention()
        .guide()
        .every((rule) => !rule.prefix.includes(SHORT)),
    ).toBe(true);
    await configure("lifecycle_rules", 30);
    expect(shown()).toMatchObject({ ownKeepDays: 13, keepDays: 13 });
  });

  it("keeps its rules after a deactivation until its backups are gone", async () => {
    await configure("lifecycle_rules", 30);
    expect((await setOwn(6)).status).toBe(204);
    const { short } = await chainsOfBoth(20);
    app
      .get<Database>(TOOL_DATA)
      .update(protectedDatabases)
      .set({ state: "abandoned" })
      .where(eq(protectedDatabases.id, SHORT))
      .run();
    const named = () =>
      retention()
        .guide()
        .some((rule) => rule.prefix.includes(SHORT));
    await monitoring().check();
    expect(named()).toBe(true);
    for (const key of [...short, ...(await present(await keysOf(SHORT)))]) {
      if (!key.includes("/index")) await storage.current.delete(key);
    }
    await roundAfter(HOUR);
    expect(named()).toBe(false);
  });
});

async function keysOf(database: DatabaseId): Promise<string[]> {
  const keys: string[] = [];
  for await (const key of storage.current.list(`${AGENT}/${database}/`)) keys.push(key);
  return keys;
}

describe("the routes of the retention", () => {
  it("give the status and the documents to set at the provider, never a secret", async () => {
    await configure("lifecycle_rules", 30);
    await retention().inspect();

    const response = await admin.browser.get("/api/retention");
    const text = await response.text();
    const body = JSON.parse(text) as {
      mode: string;
      inspection: { deletes: boolean };
      guide: { lifecycleConfiguration: string };
    };
    expect(body.mode).toBe("lifecycle_rules");
    expect(body.inspection.deletes).toBe(true);
    expect((JSON.parse(body.guide.lifecycleConfiguration) as { Rules: unknown[] }).Rules.length).toBeGreaterThan(0);
    expect(text).not.toContain(STORAGE.secretAccessKey);
  });

  it("check the key on demand, once the storage is set", async () => {
    const missing = await admin.browser.post("/api/retention/check", {});
    expect(await code(missing)).toBe("storage_missing");
    await configure("lifecycle_rules");
    expect((await admin.browser.post("/api/retention/check", {})).status).toBe(200);
    expect(inspections).toBe(1);
  });
});

/** The chains the record of the deletions holds. */
function deletedChains(): string[] {
  const row = app
    .get<Database>(TOOL_DATA)
    .select({ value: monitoring_.value })
    .from(monitoring_)
    .where(eq(monitoring_.name, "retention_deleted"))
    .get();
  return Object.keys(row?.value ?? {});
}
