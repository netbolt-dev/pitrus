import { describe, expect, it } from "vitest";

import { AGENT_DELAYS, ageStreamEncryption, Secret, SigningKey, standardDelays } from "@pitrus/core";

import { agentTiming, DEFAULT_SUPERVISOR_TIMING } from "./agent.js";

import { Logger } from "./log.js";
import { parseDuration, passwordVariable, readSettings, SettingsError } from "./settings.js";

const signingKey = SigningKey.generate().toText().reveal();
const masterKey = (await ageStreamEncryption.generateKeyPair()).publicKey;
const PASSWORD = "password-of-the-test-4e2a";

function environment(overrides: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    PITRUS_AGENT_SETTINGS_VERSION: "1",
    PITRUS_AGENT_ID: "agent-1",
    PITRUS_AGENT_SIGNING_KEY: signingKey,
    PITRUS_MASTER_PUBLIC_KEY: masterKey,
    PITRUS_DATA_PATH: "/var/lib/pitrus-agent",
    PITRUS_S3_ENDPOINT: "https://storage.invalid",
    PITRUS_S3_REGION: "region-1",
    PITRUS_S3_BUCKET: "bucket",
    PITRUS_S3_ACCESS_KEY: "access",
    PITRUS_S3_SECRET_KEY: "secret-of-the-test",
    PITRUS_DATABASES: JSON.stringify([
      { id: "db-1", engine: "postgresql", host: "db-1.internal", port: 5432, account: "pitrus" },
    ]),
    PITRUS_DATABASE_PASSWORD_DB_1: PASSWORD,
    ...overrides,
  };
}

function problems(overrides: Record<string, string | undefined>): string[] {
  try {
    readSettings(environment(overrides), ["postgresql"]);
  } catch (error) {
    if (error instanceof SettingsError) {
      return [...error.problems];
    }
    throw error;
  }
  return [];
}

describe("the agent's settings", () => {
  it("reads the settings, with each database's engine and the default schedule", () => {
    const settings = readSettings(environment(), ["postgresql"]);
    expect(settings.agent).toBe("agent-1");
    expect(settings.storage).toMatchObject({ pathStyle: true, tagPlaces: false, deleteStaleUploads: true, prefix: "" });
    expect(settings.databases).toHaveLength(1);
    const [database] = settings.databases;
    expect(database).toMatchObject({ id: "db-1", engine: "postgresql", port: 5432, abandoned: false });
    expect(database?.password).toBeInstanceOf(Secret);
    expect(database?.schedule).toEqual({ fullEvery: 7 * 86_400_000, incrementalEvery: 86_400_000 });
    expect(settings.alertFormat).toBe("json");
    // Nothing a log could print shows a secret.
    const printed = JSON.stringify(settings);
    expect(printed).not.toContain(PASSWORD);
    expect(printed).not.toContain("secret-of-the-test");
    expect(printed).not.toContain(signingKey);
  });

  it("reads the shape of the alert channel, and refuses one it does not know", () => {
    for (const format of ["discord", "slack", "json"]) {
      expect(readSettings(environment({ PITRUS_ALERT_FORMAT: format }), ["postgresql"]).alertFormat).toBe(format);
    }
    expect(problems({ PITRUS_ALERT_FORMAT: "teams" })).toEqual(["PITRUS_ALERT_FORMAT is one of discord, slack, json."]);
  });

  it("names every wrong variable, and repeats no value", () => {
    const found = problems({
      PITRUS_AGENT_ID: "Agent One",
      PITRUS_S3_ACCESS_KEY: undefined,
      PITRUS_AGENT_SIGNING_KEY: `${PASSWORD}-not-a-key`,
      PITRUS_HEARTBEAT_URL: `ftp://${PASSWORD}`,
      PITRUS_FULL_BACKUP_EVERY: "weekly",
      PITRUS_DATABASES: JSON.stringify([
        { id: "db-1", engine: "postgresql", host: "db-1", port: 70_000, account: "pitrus", extra: true },
        { id: "db-2", engine: "other", host: "db-2", port: 5432, account: "pitrus" },
      ]),
    });
    expect(found).toEqual(
      expect.arrayContaining([
        "PITRUS_AGENT_ID is not an agent ID.",
        "PITRUS_AGENT_SIGNING_KEY is not a signing key.",
        "PITRUS_S3_ACCESS_KEY is missing.",
        "PITRUS_HEARTBEAT_URL is an http or https address.",
        "PITRUS_FULL_BACKUP_EVERY is not a duration such as 15m, 6h or 7d.",
        "PITRUS_DATABASES[0] has a field it does not define: extra.",
        "PITRUS_DATABASES[0].port is a port number.",
        "PITRUS_DATABASE_PASSWORD_DB_2 is missing.",
      ]),
    );
    expect(found.join("\n")).not.toContain(PASSWORD);
  });

  it("refuses a schema it does not read, and an engine it does not run", () => {
    expect(problems({ PITRUS_AGENT_SETTINGS_VERSION: "2" })[0]).toMatch(/reads version 1/u);
    expect(
      problems({
        PITRUS_DATABASES: JSON.stringify([{ id: "db-1", engine: "other", host: "h", port: 1, account: "a" }]),
      }),
    ).toEqual(["PITRUS_DATABASES[0].engine names an engine this agent does not run."]);
  });

  it("takes a schedule, a directive and the abandonment of a database", () => {
    const settings = readSettings(
      environment({
        PITRUS_DATABASES: JSON.stringify([
          {
            id: "db-1",
            name: "Shop",
            engine: "postgresql",
            host: "db-1",
            port: 5432,
            account: "pitrus",
            platform: { name: "dokploy", id: "abc" },
            schedule: { fullEvery: "1d", maxLogBytes: 1000 },
            fullBackupRequest: "2026-12-19T10:00:00Z",
            abandoned: true,
          },
        ]),
      }),
      ["postgresql"],
    );
    expect(settings.databases[0]).toMatchObject({
      name: "Shop",
      schedule: { fullEvery: 86_400_000, incrementalEvery: 86_400_000, maxLogBytes: 1000 },
      fullBackupRequest: "2026-12-19T10:00:00Z",
      abandoned: true,
    });
  });

  it("reads the delays of the monitoring, production's unless set, within their bounds", () => {
    // The production values of the settings are the agent's own rhythms.
    expect(DEFAULT_SUPERVISOR_TIMING).toMatchObject(standardDelays(AGENT_DELAYS));
    expect(readSettings(environment(), ["postgresql"]).delays).toEqual({
      stateEvery: 60_000,
      currentSegmentEvery: 60_000,
      indexPartEvery: 60_000,
      failureAlertAfter: 300_000,
      startupGrace: 600_000,
      uploadLagWarning: 900_000,
    });
    const set = readSettings(
      environment({ PITRUS_DELAY_STATE_EVERY: "10s", PITRUS_DELAY_FAILURE_ALERT: "1m", PITRUS_DELAY_UPLOAD_LAG: "2m" }),
      ["postgresql"],
    );
    expect(set.delays).toEqual({
      stateEvery: 10_000,
      currentSegmentEvery: 60_000,
      indexPartEvery: 60_000,
      failureAlertAfter: 60_000,
      startupGrace: 600_000,
      uploadLagWarning: 120_000,
    });
    // The agent runs at the delays of its settings, which only the tests' own rhythms override.
    expect(agentTiming(set.delays)).toMatchObject({ stateEvery: 10_000, failureAlertAfter: 60_000 });
    expect(agentTiming(set.delays, { stateEvery: 50 })).toMatchObject({ stateEvery: 50, failureAlertAfter: 60_000 });
    expect(problems({ PITRUS_DELAY_STARTUP_GRACE: "2s", PITRUS_S3_BUCKET: undefined })).toEqual([
      "PITRUS_S3_BUCKET is missing.",
      "PITRUS_DELAY_STARTUP_GRACE is a duration from 30s to 1h, such as 10m.",
    ]);
  });

  it("reads durations, and names each database's password variable", () => {
    expect(parseDuration("90s")).toBe(90_000);
    expect(parseDuration("15m")).toBe(900_000);
    expect(parseDuration("0s")).toBeUndefined();
    expect(parseDuration("1w")).toBeUndefined();
    expect(passwordVariable("shop-db-2")).toBe("PITRUS_DATABASE_PASSWORD_SHOP_DB_2");
  });
});

describe("the agent's log", () => {
  it("writes JSON lines without the secrets it knows, even escaped", () => {
    const lines: string[] = [];
    const secret = Secret.of('pass"word\\with-escapes');
    const log = new Logger((line) => lines.push(line), [secret, Secret.of("short-secret")]).with({ database: "db-1" });
    log.info("Something failed", { error: 'tool said: pass"word\\with-escapes and short-secret', count: 2 });
    log.debug("Not shown at the info level");
    expect(lines).toHaveLength(1);
    const line = JSON.parse(lines[0] ?? "") as Record<string, unknown>;
    expect(line).toMatchObject({ level: "info", message: "Something failed", database: "db-1", count: 2 });
    expect(line.error).toBe("tool said: [secret] and [secret]");
  });
});
