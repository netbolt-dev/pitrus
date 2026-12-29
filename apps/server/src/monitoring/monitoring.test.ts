import {
  ageStreamEncryption,
  type AlertRequest,
  databaseId,
  type PlatformSession,
  deriveCertificationKey,
  type KeyPair,
  Secret,
  SigningKey,
  stateKey,
  writeAgentState,
  type OutboundRule,
} from "@pitrus/core";
import { FakePlatform, MemoryObjectStorage } from "@pitrus/core/testing";
import { Logger } from "@nestjs/common";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Database } from "../database/database.js";
import { DATABASE as TOOL_DATA } from "../database/database.module.js";
import { agents, protectedDatabases } from "../database/schema.js";
import { code, createAccountKey, createMasterKey, firstAdmin, type Admin } from "../keys/keys.test-support.js";
import { app, clock, get, post, startServerWith, stopServer } from "../server.test-support.js";
import { OutboundAddresses } from "../outbound/outbound-addresses.js";
import { SettingsService } from "../settings/settings.service.js";
import { CHAIN_AGENT, CHAIN_DATABASE, chainEngine, writeAgentWithAChain } from "./chain.test-support.js";
import type { MonitoringPorts } from "./monitoring.ports.js";
import { MonitoringService } from "./monitoring.service.js";

// The monitoring of the interface against a repository written in memory as an agent writes it, an engine and a
// platform of the core's fakes, and a channel that records what it is sent (docs/adr/0023-monitoring.md).

const AGENT = CHAIN_AGENT;
const DATABASE = CHAIN_DATABASE;
const ALERT_URL = "https://alerts.invalid/hook/secret-token-of-the-channel";
const engine = chainEngine;

const storage = { current: new MemoryObjectStorage() };
const sent: { url: string; request: AlertRequest }[] = [];
/** The rules of outbound addresses the service gave its ports. */
const rules: { storage: OutboundRule[]; send: OutboundRule[] } = { storage: [], send: [] };
let sendFails = false;
const ports: MonitoringPorts = {
  storage: (_, rule) => {
    rules.storage.push(rule);
    return storage.current;
  },
  inspect: (_access, _rule, now) => Promise.resolve({ checkedAt: now }),
  send: (url, request, rule) => {
    rules.send.push(rule);
    if (sendFails) return Promise.reject(new Error("The alert did not reach the channel's address."));
    sent.push({ url: url.reveal(), request });
    return Promise.resolve();
  },
  engine: (name) => (name === engine.name ? engine : undefined),
};

let admin: Admin;
let master: KeyPair;
const chainKey = await ageStreamEncryption.generateKeyPair();

beforeEach(async () => {
  storage.current = new MemoryObjectStorage();
  sent.length = 0;
  rules.storage.length = 0;
  rules.send.length = 0;
  sendFails = false;
  await startServerWith(ports);
  admin = await firstAdmin();
  master = await createMasterKey(admin, await createAccountKey(admin));
});
afterEach(stopServer);

function monitoring(): MonitoringService {
  return app.get(MonitoringService);
}

const ACTOR = { account: { id: "account-test", name: "Test" }, ipAddress: "127.0.0.1" };

async function configure(options: { channel?: boolean } = {}): Promise<void> {
  const settings = app.get(SettingsService);
  await settings.setStorage(ACTOR, {
    endpoint: "https://storage.invalid",
    region: "test",
    bucket: "bucket",
    prefix: "pitrus",
    pathStyle: true,
    accessKeyId: "access",
    secretAccessKey: "secret-key-of-the-storage",
    retention: "lifecycle_rules",
  });
  if (options.channel !== false) await settings.setAlertChannel(ACTOR, { format: "json", url: ALERT_URL });
}

/** A minute before the clock of the tests starts, at 10:00 UTC. */
function before(minutes: number): Date {
  return new Date(clock.now().getTime() - minutes * 60_000);
}

/** The agent of the tests, certified by this installation's master key, and its chain up to a minute ago. */
function agentWithAChain(signingKey = SigningKey.generate()): Promise<{ segments: string[] }> {
  return writeAgentWithAChain({
    storage: storage.current,
    certificationKey: deriveCertificationKey(master.privateKey),
    chainKey: chainKey.publicKey,
    now: clock.now(),
    signingKey,
  });
}

/** The database as Pitrus's procedures protect it, with the default schedule they write in its agent's settings. */
function protectedByItsProcedures(): void {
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
      state: "protected",
      createdAt: at,
      updatedAt: at,
    })
    .run();
}

function sentKinds(): string[] {
  return sent.map((entry) => (JSON.parse(entry.request.body) as { kind: string }).kind);
}

describe("the monitoring", () => {
  it("waits for the storage and the master key", async () => {
    expect((await monitoring().check()).status).toBe("not-configured");
    const missing = (await monitoring().check()).missing;
    expect(missing).toEqual(["storage"]);
  });

  it("no longer asks for the storage once it is set, before its next round", async () => {
    expect((await monitoring().check()).missing).toEqual(["storage"]);
    await configure();
    expect(monitoring().snapshot()).toMatchObject({ status: "not-configured", missing: [] });
    const shown = (await (await admin.browser.get("/api/monitoring")).json()) as Record<string, unknown>;
    expect(shown).toMatchObject({ status: "not-configured", missing: [] });
  });

  it("shows each database's window and sends nothing when all goes well", async () => {
    await configure();
    await agentWithAChain();

    const snapshot = await monitoring().check();

    expect(snapshot.status).toBe("checked");
    expect(snapshot.alerts).toEqual([]);
    const [shown] = snapshot.watch?.agents ?? [];
    expect(shown?.silent).toBe(false);
    const database = shown?.databases[0];
    expect(database).toMatchObject({ database: DATABASE, databaseName: "Orders", chains: 1, uploadLagSeconds: 4 });
    expect(database?.window?.ranges).toEqual([{ start: before(58), end: new Date(before(1).getTime() - 1) }]);
    expect(sent).toEqual([]);
  });

  it("answers its findings to a signed-in administrator only, every time in UTC", async () => {
    await configure();
    await agentWithAChain();
    expect((await get("/api/monitoring")).status).toBe(401);

    const checked = (await (await admin.browser.post("/api/monitoring/check", {})).json()) as Record<string, unknown>;
    const read = (await (await admin.browser.get("/api/monitoring")).json()) as Record<string, unknown>;

    expect(read).toEqual(checked);
    expect(read).toMatchObject({
      status: "checked",
      alertChannelSet: true,
      agents: [
        {
          agent: "agent-1",
          lastChange: clock.now().toISOString(),
          silent: false,
          databases: [
            {
              database: "orders",
              databaseName: "Orders",
              warnings: [],
              window: [{ start: before(58).toISOString(), end: new Date(before(1).getTime() - 1).toISOString() }],
              fullBackups: [before(58).toISOString()],
              fullBackupExpected: null,
              restore: null,
            },
          ],
        },
      ],
      issues: [],
      alerts: [],
    });
    expect(JSON.stringify(read)).not.toContain("secret");
  });

  it("reads the storage and sends its alerts under the server's rule of outbound addresses", async () => {
    await configure();
    await agentWithAChain();
    await monitoring().check();
    clock.advance(16 * 60_000);
    await monitoring().check();
    expect(sentKinds()).toEqual(["agent-silent"]);
    const rule = app.get(OutboundAddresses).rule;
    expect(rule.allowLoopback).toBe(false);
    expect(rules.storage.length).toBeGreaterThan(0);
    expect(rules.send).toHaveLength(1);
    for (const given of [...rules.storage, ...rules.send]) expect(given).toEqual(rule);
  });

  it("alerts once on an agent silent for fifteen minutes, and again after six hours while it lasts", async () => {
    await configure();
    await agentWithAChain();
    // The interface sees the state now: the silence counts from here, by its clock.
    await monitoring().check();
    clock.advance(14 * 60_000);
    await monitoring().check();
    expect(sent).toEqual([]);

    clock.advance(2 * 60_000);
    await monitoring().check();
    clock.advance(60_000);
    await monitoring().check();

    expect(sentKinds()).toEqual(["agent-silent"]);
    expect(sent[0]?.url).toBe(ALERT_URL);
    expect(JSON.parse(sent[0]?.request.body ?? "")).toMatchObject({ kind: "agent-silent", agent: "agent-1" });
    clock.advance(6 * 3_600_000);
    await monitoring().check();
    expect(sentKinds()).toEqual(["agent-silent", "agent-silent"]);
  });

  it("takes an agent as silent after the delay of its settings", async () => {
    await stopServer();
    await startServerWith(ports, { silentAfter: 2 * 60_000 });
    admin = await firstAdmin();
    master = await createMasterKey(admin, await createAccountKey(admin));
    await configure();
    await agentWithAChain();
    await monitoring().check();
    clock.advance(2 * 60_000);
    await monitoring().check();
    expect(sent).toEqual([]);
    clock.advance(60_000);
    await monitoring().check();
    expect(sentKinds()).toEqual(["agent-silent"]);
  });

  it("warns of log late past the delay of its settings", async () => {
    const lagging = async () =>
      (await monitoring().check()).watch?.agents[0]?.databases[0]?.warnings.includes("upload-lag");
    // The agent's state says its oldest segment has waited 4 seconds: not late by the standard delay.
    await configure();
    await agentWithAChain();
    expect(await lagging()).toBe(false);

    await stopServer();
    await startServerWith(ports, { uploadLagWarning: 3_000 });
    admin = await firstAdmin();
    master = await createMasterKey(admin, await createAccountKey(admin));
    await configure();
    await agentWithAChain();
    expect(await lagging()).toBe(true);
  });

  it("sends an alert that failed again at the next round", async () => {
    await configure();
    await agentWithAChain();
    await monitoring().check();
    clock.advance(16 * 60_000);
    sendFails = true;
    await monitoring().check();
    sendFails = false;
    await monitoring().check();

    expect(sentKinds()).toEqual(["agent-silent"]);
  });

  it("sends again at the next round a repeat that failed, six hours after the first alert", async () => {
    await configure();
    await agentWithAChain();
    await monitoring().check();
    clock.advance(16 * 60_000);
    await monitoring().check();
    clock.advance(6 * 3_600_000);
    sendFails = true;
    await monitoring().check();
    sendFails = false;
    await monitoring().check();

    expect(sentKinds()).toEqual(["agent-silent", "agent-silent"]);
  });

  it("measures an agent's silence from when it saw its state change, whatever the agent's clock", async () => {
    await configure();
    const signingKey = SigningKey.generate();
    await agentWithAChain(signingKey);
    const state = (sequence: number, written: Date) =>
      storage.current.put(
        stateKey(AGENT, sequence),
        writeAgentState({ agent: AGENT, sequence, written, databases: [] }, signingKey),
      );
    // The agent's clock two hours behind, while it writes: never silent.
    for (let sequence = 2; sequence < 6; sequence++) {
      await state(sequence, before(120));
      await monitoring().check();
      clock.advance(10 * 60_000);
    }
    expect(sent).toEqual([]);
    // Its clock an hour ahead, then it stops: silent fifteen minutes later by the interface's clock.
    await state(6, new Date(clock.now().getTime() + 3_600_000));
    await monitoring().check();
    clock.advance(16 * 60_000);
    await monitoring().check();
    expect(sentKinds()).toEqual(["agent-silent"]);
  });

  it("keeps quiet without a channel, and alerts on what still fails once one is set", async () => {
    await configure({ channel: false });
    await agentWithAChain();
    await monitoring().check();
    clock.advance(16 * 60_000);
    expect((await monitoring().check()).alerts.map((alert) => alert.kind)).toEqual(["agent-silent"]);
    expect(sent).toEqual([]);

    await configure();
    await monitoring().check();
    expect(sentKinds()).toEqual(["agent-silent"]);
  });

  it("says since when each failure lasts: the first round that found it, or the silent agent's last change", async () => {
    await configure();
    const { segments } = await agentWithAChain();
    await monitoring().check();
    const seen = clock.now().toISOString();
    await storage.current.delete(segments[30] ?? "");
    clock.advance(60_000);
    const found = clock.now().toISOString();
    await monitoring().check();
    clock.advance(15 * 60_000);
    await monitoring().check();

    const read = (await (await admin.browser.get("/api/monitoring")).json()) as {
      alerts: { kind: string; since: string }[];
    };
    expect(read.alerts).toEqual([
      expect.objectContaining({ kind: "agent-silent", since: seen }),
      expect.objectContaining({ kind: "repository-damaged", since: found }),
    ]);
  });

  it("alerts on a repository that no longer verifies, and keeps its window out of the missing object", async () => {
    await configure();
    const { segments } = await agentWithAChain();
    await monitoring().check();
    await storage.current.delete(segments[30] ?? "");

    const snapshot = await monitoring().check();

    expect(sentKinds()).toEqual(["repository-damaged"]);
    expect(snapshot.watch?.issues.map((issue) => issue.kind)).toEqual(["missing-object"]);
    expect(snapshot.watch?.agents[0]?.databases[0]?.window?.ranges.map((range) => range.end)).toEqual([
      new Date(before(30).getTime() - 1),
    ]);
  });

  it("writes to its log which object is wrong, once, then that it is no longer found", async () => {
    await configure();
    const { segments } = await agentWithAChain();
    await monitoring().check();
    const lines: string[] = [];
    const keep = (message: unknown) => {
      lines.push(String(message));
    };
    const spies = (["warn", "log"] as const).map((level) => vi.spyOn(Logger.prototype, level).mockImplementation(keep));
    try {
      const missing = segments[30] ?? "";
      await storage.current.delete(missing);
      await monitoring().check();
      await monitoring().check();
      expect(lines).toEqual([`The verification found: missing-object ${missing}`, "Alert sent: repository-damaged"]);

      lines.length = 0;
      await storage.current.put(missing, new Uint8Array([1, 2, 3]));
      await monitoring().check();
      expect(lines).toEqual([`No longer found: missing-object ${missing}`]);

      lines.length = 0;
      for (const key of segments.slice(0, 25)) await storage.current.delete(key);
      await monitoring().check();
      expect(lines.filter((line) => line.startsWith("The verification found: "))).toHaveLength(20);
      expect(lines).toContain("The verification found 5 more.");
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it("notices a state rolled back since the previous round, kept in the tool data", async () => {
    await configure();
    const signingKey = SigningKey.generate();
    await agentWithAChain(signingKey);
    await storage.current.put(
      stateKey(AGENT, 5),
      writeAgentState({ agent: AGENT, sequence: 5, written: before(0), databases: [] }, signingKey),
    );
    await monitoring().check();
    await storage.current.put(
      stateKey(AGENT, 2),
      writeAgentState({ agent: AGENT, sequence: 2, written: before(0), databases: [] }, signingKey),
    );

    const snapshot = await monitoring().check();

    expect(snapshot.watch?.issues.map((issue) => issue.kind)).toEqual(["rolled-back"]);
  });

  it("forgets an agent retired, whose documents are then gone without an alert", async () => {
    await configure();
    await agentWithAChain();
    await monitoring().check();
    monitoring().retireAgent(AGENT);
    for (const key of await keysOf("agent-1/")) await storage.current.delete(key);

    const snapshot = await monitoring().check();

    expect(snapshot.watch?.agents).toEqual([]);
    expect(snapshot.watch?.issues).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("neither alerts on nor shows an agent retired whose documents stay, round after round", async () => {
    await configure();
    const { segments } = await agentWithAChain();
    const platform = new FakePlatform();
    const original = platform.addDatabase({ name: "Orders", engine: engine.name, mainPassword: Secret.of("main") });
    original.startup = { channel: "arguments", command: ["their-own-wrapper"], arguments: [] };
    const session = platform.open(Secret.of("platform-key"));
    await monitoring().checkDatabases(session, [{ agent: AGENT, database: DATABASE, ref: original.ref }]);
    expect(sentKinds()).toEqual(["restore-refused"]);
    sent.length = 0;

    monitoring().retireAgent(AGENT);
    await storage.current.delete(segments[30] ?? "");
    const rounds = [];
    for (let round = 0; round < 3; round++) {
      clock.advance(20 * 60_000);
      rounds.push(await monitoring().check());
    }

    expect(sent).toEqual([]);
    for (const snapshot of rounds) {
      expect(snapshot.watch?.agents).toEqual([]);
      expect(snapshot.watch?.issues).toEqual([]);
      expect(snapshot.alerts).toEqual([]);
      expect(snapshot.readiness).toEqual({});
    }
  });

  it("checks each database for itself: one the platform cannot read leaves the others checked", async () => {
    await configure();
    await agentWithAChain();
    const platform = new FakePlatform();
    const unread = platform.addDatabase({ name: "Billing", engine: engine.name, mainPassword: Secret.of("main") });
    const changed = platform.addDatabase({ name: "Orders", engine: engine.name, mainPassword: Secret.of("main") });
    changed.startup = { channel: "arguments", command: ["their-own-wrapper"], arguments: [] };
    const opened = platform.open(Secret.of("platform-key"));
    const failure = new Error("The platform did not answer.");
    const session: PlatformSession = {
      ...opened,
      readDatabase: (handle) =>
        "ref" in handle && handle.ref === unread.ref ? Promise.reject(failure) : opened.readDatabase(handle),
    };
    const other = databaseId("billing");

    const results = await monitoring().checkDatabases(session, [
      { agent: AGENT, database: other, ref: unread.ref },
      { agent: AGENT, database: DATABASE, ref: changed.ref },
    ]);

    expect(results).toEqual([
      { agent: AGENT, database: other, status: "failed", error: failure },
      { agent: AGENT, database: DATABASE, status: "checked", refusal: "unreadable-startup" },
    ]);
    const snapshot = await monitoring().check();
    expect(Object.keys(snapshot.readiness)).toEqual([`${AGENT}/${DATABASE}`]);
    expect(sentKinds()).toEqual(["restore-refused"]);
  });

  it("forgets the check of a database its agent does not protect, which never alerts", async () => {
    await configure();
    await agentWithAChain();
    const platform = new FakePlatform();
    const unprotected = platform.addDatabase({ name: "Billing", engine: engine.name, mainPassword: Secret.of("main") });
    unprotected.startup = { channel: "arguments", command: ["their-own-wrapper"], arguments: [] };
    const session = platform.open(Secret.of("platform-key"));

    const results = await monitoring().checkDatabases(session, [
      { agent: AGENT, database: databaseId("billing"), ref: unprotected.ref },
    ]);

    expect(results).toEqual([
      { agent: AGENT, database: databaseId("billing"), status: "checked", refusal: "unreadable-startup" },
    ]);
    clock.advance(7 * 3600_000);
    const snapshot = await monitoring().check();
    expect(snapshot.readiness).toEqual({});
    expect(sentKinds().filter((kind) => kind === "restore-refused")).toEqual([]);
    // What is kept says it too: a round that cannot read the storage shows the kept checks.
    storage.current.list = () => {
      throw new Error("The storage cannot be reached.");
    };
    const unreachable = await monitoring().check();
    expect(unreachable.status).toBe("storage-unreachable");
    expect(unreachable.readiness).toEqual({});
  });

  it("forgets the answer about a database gone from the platform", async () => {
    await configure();
    await agentWithAChain();
    const platform = new FakePlatform();
    const original = platform.addDatabase({ name: "Orders", engine: engine.name, mainPassword: Secret.of("main") });
    original.startup = { channel: "arguments", command: ["their-own-wrapper"], arguments: [] };
    const session = platform.open(Secret.of("platform-key"));
    const databases = [{ agent: AGENT, database: DATABASE, ref: original.ref }];
    await monitoring().checkDatabases(session, databases);
    expect(sentKinds()).toEqual(["restore-refused"]);
    sent.length = 0;

    platform.databases.delete(original.ref);
    const results = await monitoring().checkDatabases(session, databases);

    expect(results).toEqual([{ agent: AGENT, database: DATABASE, status: "gone" }]);
    const snapshot = await monitoring().check();
    expect(snapshot.readiness).toEqual({});
    expect(snapshot.alerts).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("alerts on a database whose start-up the platform changed so that a restore would refuse", async () => {
    await configure();
    await agentWithAChain();
    const platform = new FakePlatform();
    const original = platform.addDatabase({ name: "Orders", engine: engine.name, mainPassword: Secret.of("main") });
    const session = platform.open(Secret.of("platform-key"));
    const databases = [{ agent: AGENT, database: DATABASE, ref: original.ref }];

    await monitoring().checkDatabases(session, databases);
    expect(sent).toEqual([]);
    original.startup = { channel: "arguments", command: ["their-own-wrapper"], arguments: [] };
    await monitoring().checkDatabases(session, databases);

    expect(sentKinds()).toEqual(["restore-refused"]);
    expect(JSON.parse(sent[0]?.request.body ?? "")).toMatchObject({ database: "orders", databaseName: "Orders" });
    const read = (await (await admin.browser.get("/api/monitoring")).json()) as {
      agents: { databases: { restore: unknown }[] }[];
    };
    expect(read.agents[0]?.databases[0]?.restore).toMatchObject({ refusal: "unreadable-startup" });
  });

  it("says in an alert where the platform shows the database, which the check itself reads", async () => {
    await configure();
    await agentWithAChain();
    const platform = new FakePlatform();
    const original = platform.addDatabase({
      name: "Orders",
      place: ["Storefront", "production"],
      engine: engine.name,
      mainPassword: Secret.of("main"),
    });
    original.startup = { channel: "arguments", command: ["their-own-wrapper"], arguments: [] };
    protectedByItsProcedures();
    app.get<Database>(TOOL_DATA).update(protectedDatabases).set({ platformRef: original.ref }).run();

    await monitoring().checkDatabases(platform.open(Secret.of("platform-key")), [
      { agent: AGENT, database: DATABASE, ref: original.ref },
    ]);

    expect(sentKinds()).toEqual(["restore-refused"]);
    expect(JSON.parse(sent[0]?.request.body ?? "")).toMatchObject({
      databaseName: "Orders",
      databasePlace: ["Storefront", "production"],
    });

    // Renamed since: the next alert gives the name of now, though the agent still writes the former one.
    app.get<Database>(TOOL_DATA).update(protectedDatabases).set({ name: "Shop orders" }).run();
    clock.advance(7 * 3_600_000);
    await agentWithAChain();
    await monitoring().check();
    const again = sent.map(({ request }) => JSON.parse(request.body) as Record<string, unknown>).slice(1);
    expect(again.find((alert) => alert.kind === "restore-refused")).toMatchObject({ databaseName: "Shop orders" });
  });

  it("shows a full backup older than the schedule its procedures write, for a database it protects", async () => {
    await configure();
    await agentWithAChain();
    const warnings = async () => (await monitoring().check()).watch?.agents[0]?.databases[0]?.warnings ?? [];
    const DAY = 86_400_000;
    const fullBackupEnd = before(58);
    // A database it does not protect is not compared: its agent alone knows its schedule.
    clock.advance(9 * DAY);
    expect(await warnings()).not.toContain("backup-overdue");
    // Protected by its procedures, with a full backup every week: overdue a day after it is due.
    protectedByItsProcedures();
    expect(await warnings()).toContain("backup-overdue");
    // Expected a week after the end of the latest, which the screens count the delay from.
    expect(monitoring().snapshot().watch?.agents[0]?.databases[0]?.fullBackupExpected).toEqual(
      new Date(fullBackupEnd.getTime() + 7 * DAY),
    );
    // The agent alerts on it, not the interface.
    expect(sentKinds()).not.toContain("backup-overdue");
    app
      .get<Database>(TOOL_DATA)
      .update(protectedDatabases)
      .set({ state: "abandoned" })
      .where(eq(protectedDatabases.id, DATABASE))
      .run();
    expect(await warnings()).not.toContain("backup-overdue");
  });

  it("leaves a full backup alone within its schedule", async () => {
    await configure();
    await agentWithAChain();
    const DAY = 86_400_000;
    protectedByItsProcedures();
    // The full backup ended 58 minutes ago: due in a week, overdue a day later.
    clock.advance(8 * DAY - 60 * 60_000);
    expect((await monitoring().check()).watch?.agents[0]?.databases[0]?.warnings).not.toContain("backup-overdue");
  });

  it("refuses a round on demand to a session that is not signed in", async () => {
    const response = await post("/api/monitoring/check", {});
    expect(response.status).toBe(401);
    expect(await code(response)).toBe("not_signed_in");
  });
});

async function keysOf(prefix: string): Promise<string[]> {
  const keys: string[] = [];
  for await (const key of storage.current.list(prefix)) keys.push(key);
  return keys;
}
