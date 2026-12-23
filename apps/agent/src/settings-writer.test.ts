import { describe, expect, it } from "vitest";

import {
  type AgentDatabaseSettings,
  agentId,
  type AgentSettingsInput,
  agentSettingsVariables,
  ageStreamEncryption,
  databaseId,
  Secret,
  SigningKey,
  type TaskVariable,
} from "@pitrus/core";

import { readSettings } from "./settings.js";

// The writer of the core (packages/core/src/agent-settings) against this reader, both ways: what the interface writes,
// the agent reads as it was meant; and what the agent reads, written again, reads the same.

const ENGINES = ["postgresql"];
const masterKey = (await ageStreamEncryption.generateKeyPair()).publicKey;

function environmentOf(variables: readonly TaskVariable[]): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const variable of variables) {
    expect(environment).not.toHaveProperty(variable.name);
    environment[variable.name] = typeof variable.value === "string" ? variable.value : variable.value.reveal();
  }
  return environment;
}

/** What a reading holds, secrets revealed, for comparing two readings. */
function plain(value: unknown): unknown {
  if (value instanceof Secret) {
    return `secret:${value.reveal()}`;
  }
  if (value instanceof SigningKey) {
    return `signing-key:${value.toText().reveal()}`;
  }
  if (Array.isArray(value)) {
    return value.map(plain);
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)]));
  }
  return value;
}

const signingKey = SigningKey.generate();

const ORDERS: AgentDatabaseSettings = {
  id: databaseId("orders-2"),
  engine: "postgresql",
  host: "orders-db.internal",
  port: 5433,
  account: "pitrus",
  password: Secret.of("password-of-orders"),
  abandoned: true,
};

const ACCOUNTS: AgentDatabaseSettings = {
  id: databaseId("accounts-1"),
  name: "accounts",
  engine: "postgresql",
  host: "accounts-db.internal",
  port: 5432,
  account: "pitrus",
  password: Secret.of("password-of-accounts"),
  platform: { name: "dokploy", id: "postgres-id-1" },
  schedule: { fullEvery: 86_400_000, incrementalEvery: 90_000 },
  fullBackupRequest: "2026-12-20T10:00:00Z",
  abandoned: false,
};

const INPUT: AgentSettingsInput = {
  agent: agentId("agent-7"),
  signingKey,
  masterKey,
  dataPath: "/data/pitrus",
  storage: {
    endpoint: "https://storage.invalid",
    region: "region-1",
    bucket: "backups",
    prefix: "installation/",
    accessKey: Secret.of("access-of-the-test"),
    secretKey: Secret.of("secret-of-the-test"),
    pathStyle: false,
    tagPlaces: true,
    deleteStaleUploads: false,
  },
  heartbeatUrl: Secret.of("https://heartbeat.invalid/ping/abc"),
  alert: { url: Secret.of("https://chat.invalid/hooks/secret-path"), format: "slack" },
  schedule: { fullEvery: 3 * 86_400_000, incrementalEvery: 6 * 3_600_000, maxLogBytes: 1_073_741_824 },
  databases: [ORDERS, ACCOUNTS],
};

describe("the agent's settings, as the core writes them", () => {
  it("read as they were written", () => {
    const settings = readSettings(environmentOf(agentSettingsVariables(INPUT)), ENGINES);
    expect(settings.agent).toBe("agent-7");
    expect(settings.signingKey.verifyingKey).toBe(signingKey.verifyingKey);
    expect(settings.masterKey).toBe(masterKey);
    expect(settings.dataPath).toBe("/data/pitrus");
    expect(plain(settings.storage)).toEqual({
      endpoint: "https://storage.invalid",
      region: "region-1",
      bucket: "backups",
      prefix: "installation/",
      accessKey: "secret:access-of-the-test",
      secretKey: "secret:secret-of-the-test",
      pathStyle: false,
      tagPlaces: true,
      deleteStaleUploads: false,
    });
    expect(settings.heartbeatUrl?.reveal()).toBe("https://heartbeat.invalid/ping/abc");
    expect(settings.alertUrl?.reveal()).toBe("https://chat.invalid/hooks/secret-path");
    // The databases come in the order of their identifiers.
    expect(settings.databases.map((database) => database.id)).toEqual(["accounts-1", "orders-2"]);
    const [accounts, orders] = settings.databases;
    expect(accounts).toMatchObject({
      name: "accounts",
      host: "accounts-db.internal",
      port: 5432,
      platform: { name: "dokploy", id: "postgres-id-1" },
      schedule: { fullEvery: 86_400_000, incrementalEvery: 90_000, maxLogBytes: 1_073_741_824 },
      fullBackupRequest: "2026-12-20T10:00:00Z",
      abandoned: false,
    });
    expect(accounts?.password.reveal()).toBe("password-of-accounts");
    expect(orders).toMatchObject({
      port: 5433,
      schedule: { fullEvery: 3 * 86_400_000, incrementalEvery: 6 * 3_600_000, maxLogBytes: 1_073_741_824 },
      abandoned: true,
    });
    expect(orders?.password.reveal()).toBe("password-of-orders");
  });

  it("refuse two databases with the same identifier", () => {
    const [first] = INPUT.databases;
    if (first === undefined) throw new Error("The settings of the test have a database.");
    const twice = { ...INPUT, databases: [...INPUT.databases, { ...first, name: "copy" }] };
    expect(() => agentSettingsVariables(twice)).toThrow(/share an identifier/u);
  });

  it("write the alert's format beside its address", () => {
    const environment = environmentOf(agentSettingsVariables(INPUT));
    expect(environment.PITRUS_ALERT_FORMAT).toBe("slack");
    const { alert: _alert, ...withoutAlert } = INPUT;
    expect(environmentOf(agentSettingsVariables(withoutAlert))).not.toHaveProperty("PITRUS_ALERT_FORMAT");
  });

  it("are the same variables, in the same order, for the same settings", () => {
    const reordered = { ...INPUT, databases: [...INPUT.databases].reverse() };
    expect(agentSettingsVariables(reordered).map((variable) => [variable.name, String(variable.value)])).toEqual(
      agentSettingsVariables(INPUT).map((variable) => [variable.name, String(variable.value)]),
    );
  });

  it("keep every secret a secret, and nothing else", () => {
    const secrets = agentSettingsVariables(INPUT)
      .filter((variable) => variable.value instanceof Secret)
      .map((variable) => variable.name);
    expect(secrets).toEqual([
      "PITRUS_AGENT_SIGNING_KEY",
      "PITRUS_S3_ACCESS_KEY",
      "PITRUS_S3_SECRET_KEY",
      "PITRUS_HEARTBEAT_URL",
      "PITRUS_ALERT_URL",
      "PITRUS_DATABASE_PASSWORD_ACCOUNTS_1",
      "PITRUS_DATABASE_PASSWORD_ORDERS_2",
    ]);
  });

  it("read the same once read and written again, with the agent's defaults", () => {
    const minimal: AgentSettingsInput = {
      agent: agentId("agent-1"),
      signingKey,
      masterKey,
      storage: { ...INPUT.storage, prefix: "", pathStyle: true, tagPlaces: false, deleteStaleUploads: true },
      databases: [ORDERS],
    };
    const first = readSettings(environmentOf(agentSettingsVariables(minimal)), ENGINES);
    const again = readSettings(
      environmentOf(
        agentSettingsVariables({
          agent: first.agent,
          signingKey: first.signingKey,
          masterKey: first.masterKey,
          dataPath: first.dataPath,
          storage: first.storage,
          ...(first.heartbeatUrl === undefined ? {} : { heartbeatUrl: first.heartbeatUrl }),
          databases: first.databases,
        }),
      ),
      ENGINES,
    );
    expect(plain(again)).toEqual(plain(first));
  });

  it("refuse a prefix the agent would refuse, and two databases with one identifier", () => {
    expect(() => agentSettingsVariables({ ...INPUT, storage: { ...INPUT.storage, prefix: "folder" } })).toThrow(
      /prefix/u,
    );
    expect(() => agentSettingsVariables({ ...INPUT, databases: [ORDERS, ORDERS] })).toThrow(/share an identifier/u);
  });
});
