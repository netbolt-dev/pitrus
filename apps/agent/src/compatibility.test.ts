// The versions of the agent among themselves, and with the interface (docs/adr/0059). An update has an agent read what
// another version wrote, on its volume and in the bucket; going back, the reverse; and between the two updates, an
// interface of one version writes the settings of an agent of another. What versions 1.0.0 to 1.2.0 write is frozen
// here: a change that breaks one of these tests is one that an installed agent would not survive.
//
// Before changing a text below: a new version reads every text already frozen here, which stays, and its own is added.
// A setting is added to the lists only with the version from which agents read it, the interface leaving it out for
// the ones before (`agents.image` tells the version).
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  agentId,
  agentSettingsVariables,
  ageStreamEncryption,
  chainId,
  ChainIndexWriter,
  changeTimes,
  databaseId,
  type Digest,
  firstLayoutStateKey,
  lineage,
  logPosition,
  readAgentState,
  Secret,
  SigningKey,
  stateKey,
  timeRange,
  writeAgentState,
} from "@pitrus/core";
import { afterEach, describe, expect, it } from "vitest";

import { AgentStore } from "./local-store.js";

let folder: string | undefined;

afterEach(async () => {
  if (folder !== undefined) await rm(folder, { recursive: true, force: true });
  folder = undefined;
});

const DATABASE = databaseId("db-orders");
const at = (minute: number) => new Date(Date.UTC(2026, 11, 26, 10, minute));

/** The files of an agent's volume, as versions 1.0.0 to 1.2.0 write them. */
const VOLUME = {
  "state.json": '{"sequence":41,"at":"2026-12-26T10:05:00.000Z"}',
  "alerts.json":
    '{"since":{"upload-failing":1782468000000},"sent":{"upload-failing":1782468300000},"pending":[{"key":"log-lost:db-orders","alert":{"failure":"log-lost"}}]}',
  "databases/db-orders/record.json":
    '{"version":1,"chains":[{"chain":"c1","lineage":"1","closed":true,"parts":12},{"chain":"c2","lineage":"1","closed":false}],"engineVersion":"17.2","latestBackup":{"chain":"c2","number":3,"bounds":{"kind":"incremental","lineage":"1","engineVersion":"17.2","start":"0/3000028","end":"0/3000120","times":{"start":"2026-12-26T10:01:00.000Z","end":"2026-12-26T10:02:00.000Z"},"basis":"AQID"}},"fullBackupHonoured":"request-1","released":false,"fullBackupBytes":123456,"listedEnds":{"1":"0/4000000"},"recovering":true,"fullDueSince":"2026-12-26T10:03:00.000Z"}\n',
  "databases/db-orders/outbox/0000000000000007.json":
    '{"sequence":7,"name":"000000010000000000000004","lineage":"1","start":"0/4000000","end":"0/5000000","received":{"start":"2026-12-26T10:03:00.000Z","end":"2026-12-26T10:04:00.000Z"},"changes":{"end":"2026-12-26T10:04:00.000Z","start":"2026-12-26T10:03:00.000Z"}}',
  "databases/db-orders/outbox/0000000000000007.content": "log",
} as const;

async function volume(files: Readonly<Record<string, string>>): Promise<AgentStore> {
  folder = await mkdtemp(join(tmpdir(), "pitrus-volume-"));
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(folder, name)), { recursive: true });
    await writeFile(join(folder, name), content);
  }
  return new AgentStore(folder);
}

const written = async (store: AgentStore, name: string) => readFile(join(store.path, name), "utf8");

describe("the volume of an agent of an earlier version", () => {
  it("is read whole, and written back as that version reads it", async () => {
    const store = await volume(VOLUME);
    const database = store.database(DATABASE);

    const record = await database.record();
    expect(record).toEqual({
      chains: [
        { chain: "c1", lineage: "1", closed: true, parts: 12 },
        { chain: "c2", lineage: "1", closed: false },
      ],
      engineVersion: "17.2",
      latestBackup: {
        chain: "c2",
        number: 3,
        bounds: {
          kind: "incremental",
          lineage: "1",
          engineVersion: "17.2",
          start: "0/3000028",
          end: "0/3000120",
          times: { start: at(1), end: at(2) },
          basis: new Uint8Array([1, 2, 3]),
        },
      },
      fullBackupHonoured: "request-1",
      released: false,
      fullBackupBytes: 123456,
      listedEnds: { "1": "0/4000000" },
      recovering: true,
      fullDueSince: at(3),
    });
    const [segment] = await database.kept();
    expect(segment).toEqual({
      sequence: 7,
      name: "000000010000000000000004",
      lineage: "1",
      start: "0/4000000",
      end: "0/5000000",
      received: { start: at(3), end: at(4) },
      changes: { start: at(3), end: at(4) },
    });
    expect(await store.sequence()).toBe(41);
    expect(await store.aliveAt()).toEqual(at(5));
    const alerts = await store.alerts();
    expect(alerts?.pending).toHaveLength(1);

    // Going back, the earlier version finds the very files it would have written.
    if (record === undefined || segment === undefined || alerts === undefined) throw new Error("Nothing was read.");
    const content = await database.content(segment);
    for (const name of Object.keys(VOLUME)) await rm(join(store.path, name));
    await database.saveRecord(record);
    await database.keep(segment, content);
    await store.saveSequence(41, at(5));
    await store.saveAlerts(alerts);
    for (const [name, text] of Object.entries(VOLUME)) expect(await written(store, name), name).toBe(text);
  });

  it("is left as it is when a later version wrote the record in a form unknown here", async () => {
    const name = "databases/db-orders/record.json";
    const later = VOLUME[name].replace('"version":1', '"version":2');
    const store = await volume({ [name]: later });

    await expect(store.database(DATABASE).record()).rejects.toThrow(/of version 2, which this version of the agent/u);
    expect(await written(store, name)).toBe(later);
  });
});

/** The text of a signed document, without its signature. */
function payload(bytes: Uint8Array): string {
  const text = new TextDecoder().decode(bytes);
  return text.slice(0, text.indexOf("\npitrus-signature-v1 "));
}

describe("the documents an agent writes to the bucket", () => {
  const key = SigningKey.generate();
  const agent = agentId("agent-1");

  // A reader refuses any field it does not know: another field here would leave every reader of 1.2.0 without a state.
  it("are, for its state, those the interface and the agents of 1.2.0 read", () => {
    const state = {
      agent,
      sequence: 42,
      written: at(6),
      databases: [
        {
          database: DATABASE,
          chains: [{ chain: chainId("c2"), parts: 4 }],
          lastUpload: at(5),
          uploadLagSeconds: 3,
          retainedLogBytes: 1024,
          released: true as const,
        },
      ],
    };
    const bytes = writeAgentState(state, key);
    expect(payload(bytes)).toBe(
      '{"format":1,"type":"agent-state","agent":"agent-1","sequence":42,"written":"2026-12-26T10:06:00.000Z","databases":[{"database":"db-orders","chains":[{"chain":"c2","parts":4}],"lastUpload":"2026-12-26T10:05:00.000Z","uploadLagSeconds":3,"retainedLogBytes":1024,"released":true}]}',
    );
    // Under the key of the first layout, where versions 1.0.0 to 1.2.0 store it, and under a key of sixty states,
    // where later versions do (docs/adr/0061): the same document.
    expect(readAgentState(bytes, key.verifyingKey, agent, "agent-1/state")).toEqual(state);
    expect(readAgentState(bytes, key.verifyingKey, agent, "agent-1/states/0000000000")).toEqual(state);
  });

  it("are, for the keys of its state, the one versions 1.0.0 to 1.2.0 write, and one every sixty states after", () => {
    expect(firstLayoutStateKey(agent)).toBe("agent-1/state");
    expect(stateKey(agent, 42)).toBe("agent-1/states/0000000000");
    expect(stateKey(agent, 4_999)).toBe("agent-1/states/0000000083");
  });

  it("are, for an index, those the interface and the agents of 1.2.0 read", async () => {
    const chainKey = (await ageStreamEncryption.generateKeyPair()).publicKey;
    const digest = `sha256:${"ab".repeat(32)}` as Digest;
    const identity = { agent, database: DATABASE, chain: chainId("c2") };
    const writer = ChainIndexWriter.start(
      identity,
      {
        engine: { name: "postgresql", version: "17" },
        lineage: lineage("1"),
        chainKey,
        sealedKey: { size: 10, digest },
        previousChain: chainId("c1"),
        databaseName: "orders",
        platform: { name: "dokploy", id: "postgres-id-1" },
      },
      key,
    );
    const facts = { size: 100, digest, encryptedWith: identity.chain };
    const part = writer.write(
      [
        {
          place: "backup",
          number: 0,
          kind: "full",
          form: "physical",
          start: logPosition("0/3000028"),
          end: logPosition("0/3000120"),
          times: timeRange(at(1), at(2)),
          ...facts,
        },
        {
          place: "segment",
          name: "000000010000000000000004",
          start: logPosition("0/4000000"),
          end: logPosition("0/5000000"),
          received: timeRange(at(3), at(4)),
          changes: changeTimes(at(4), at(3)),
          ...facts,
        },
      ],
      at(5),
      true,
    );
    expect(payload(part.bytes).replaceAll(chainKey, "CHAIN-KEY").replaceAll(digest, "DIGEST")).toBe(
      '{"format":1,"type":"index-part","agent":"agent-1","database":"db-orders","chain":"c2","part":0,"written":"2026-12-26T10:05:00.000Z","header":{"engine":{"name":"postgresql","version":"17"},"lineage":"1","chainKey":"CHAIN-KEY","sealedKey":{"size":10,"digest":"DIGEST"},"previousChain":"c1","databaseName":"orders","platform":{"name":"dokploy","id":"postgres-id-1"}},"entries":[{"place":"backup","number":0,"kind":"full","form":"physical","start":"0/3000028","end":"0/3000120","times":{"start":"2026-12-26T10:01:00.000Z","end":"2026-12-26T10:02:00.000Z"},"size":100,"digest":"DIGEST","encryptedWith":"c2"},{"place":"segment","name":"000000010000000000000004","start":"0/4000000","end":"0/5000000","received":{"start":"2026-12-26T10:03:00.000Z","end":"2026-12-26T10:04:00.000Z"},"changes":{"start":"2026-12-26T10:03:00.000Z","end":"2026-12-26T10:04:00.000Z"},"size":100,"digest":"DIGEST","encryptedWith":"c2"}],"closed":true}',
    );
  });
});

describe("the settings the interface writes for an agent of an earlier version", () => {
  it("hold nothing that agents of 1.0.0 to 1.2.0 do not read", async () => {
    const schedule = { fullEvery: 86_400_000, incrementalEvery: 3_600_000, maxLogBytes: 1024 };
    const variables = agentSettingsVariables({
      agent: agentId("agent-1"),
      signingKey: SigningKey.generate(),
      masterKey: (await ageStreamEncryption.generateKeyPair()).publicKey,
      dataPath: "/data",
      storage: {
        endpoint: "https://storage.invalid",
        region: "region-1",
        bucket: "backups",
        prefix: "",
        accessKey: Secret.of("access-of-the-test"),
        secretKey: Secret.of("secret-of-the-test"),
        pathStyle: true,
        tagPlaces: true,
        deleteStaleUploads: true,
      },
      heartbeatUrl: Secret.of("https://heartbeat.invalid/ping"),
      alert: { url: Secret.of("https://chat.invalid/hook"), format: "json" },
      schedule,
      databases: [
        {
          id: DATABASE,
          name: "orders",
          engine: "postgresql",
          host: "orders-db.internal",
          port: 5432,
          account: "pitrus",
          password: Secret.of("password-of-orders"),
          platform: { name: "dokploy", id: "postgres-id-1" },
          schedule,
          fullBackupRequest: "request-1",
          abandoned: false,
        },
      ],
    });
    // An agent ignores a variable it does not know, but refuses to start on an unknown field of a database: both are
    // held here, since a setting an agent ignores is a promise of the interface it does not keep.
    expect(variables.map((variable) => variable.name)).toEqual([
      "PITRUS_AGENT_SETTINGS_VERSION",
      "PITRUS_AGENT_ID",
      "PITRUS_AGENT_SIGNING_KEY",
      "PITRUS_MASTER_PUBLIC_KEY",
      "PITRUS_DATA_PATH",
      "PITRUS_S3_ENDPOINT",
      "PITRUS_S3_REGION",
      "PITRUS_S3_BUCKET",
      "PITRUS_S3_PREFIX",
      "PITRUS_S3_ACCESS_KEY",
      "PITRUS_S3_SECRET_KEY",
      "PITRUS_S3_PATH_STYLE",
      "PITRUS_S3_TAG_PLACES",
      "PITRUS_S3_DELETE_STALE_UPLOADS",
      "PITRUS_HEARTBEAT_URL",
      "PITRUS_ALERT_URL",
      "PITRUS_ALERT_FORMAT",
      "PITRUS_FULL_BACKUP_EVERY",
      "PITRUS_INCREMENTAL_BACKUP_EVERY",
      "PITRUS_MAX_LOG_BYTES",
      "PITRUS_DATABASES",
      "PITRUS_DATABASE_PASSWORD_DB_ORDERS",
    ]);
    const value = (name: string) => variables.find((variable) => variable.name === name)?.value;
    expect(value("PITRUS_AGENT_SETTINGS_VERSION")).toBe("1");
    const databases = JSON.parse(value("PITRUS_DATABASES") as string) as Record<string, object>[];
    expect(databases.map((database) => Object.keys(database))).toEqual([
      ["id", "name", "engine", "host", "port", "account", "platform", "schedule", "fullBackupRequest", "abandoned"],
    ]);
    expect(
      databases.map((database) => [database.platform, database.schedule].map((o) => Object.keys(o ?? {}))),
    ).toEqual([
      [
        ["name", "id"],
        ["fullEvery", "incrementalEvery", "maxLogBytes"],
      ],
    ]);
  });
});
