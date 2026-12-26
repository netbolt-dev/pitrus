// The agent's alerts (docs/adr/0017, docs/adr/0023): each failure of the architecture's section 3.6 that the agent
// sees, an alert counted as sent only once the channel took it, and a memory of the alerts that survives a restart.
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it, onTestFailed } from "vitest";

import { agentId, databaseId, Secret } from "@pitrus/core";
import type { FakeEngineOptions } from "@pitrus/core/testing";

import { eventually, Installation, TEST_TIMING } from "./agent.test-support.js";
import { type AlertKeeping, type AlertMemory, Alerts, type Fetch } from "./alerts.js";
import { Logger } from "./log.js";

let installation: Installation | undefined;

afterEach(async () => {
  const test = installation;
  installation = undefined;
  await test?.dispose();
});

async function setUp(engine: FakeEngineOptions = {}): Promise<Installation> {
  const created = await Installation.create(engine);
  installation = created;
  onTestFailed(() => {
    console.log(created.lines.join("\n"));
  });
  return created;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function kinds(test: Installation): string[] {
  return test.calls.alerts.map((alert) => alert.kind);
}

/** When the agent last recorded a state, as it reads it at its next start. */
async function recordedAlive(test: Installation): Promise<number> {
  const { at } = JSON.parse(await readFile(join(test.dataPath, "state.json"), "utf8")) as { at: string };
  return new Date(at).getTime();
}

async function alerted(test: Installation, kind: string, timeout = 3000): Promise<void> {
  await eventually(() => Promise.resolve(kinds(test).includes(kind)), `the alert ${kind}`, timeout);
}

// The agents of these tests run on real timers, scaled down; every wait is for what the agent does, never for a fixed
// time, and the time limit is above the sum of the waits, so that a loaded machine only makes them slower.
describe("the alerts of the agent", { timeout: 60_000 }, () => {
  it("alerts when the capture keeps failing while the database answers", async () => {
    const test = await setUp();
    test.engine.captureFails = true;
    test.start();
    await alerted(test, "capture-failing");
    expect(kinds(test)).not.toContain("database-unreachable");
    await test.stop();
    test.lines.length = 0;
  });

  it("alerts when a backup keeps failing", async () => {
    const test = await setUp();
    test.storage.failingKeys = /\/backup-0$/u;
    test.start();
    await alerted(test, "backup-failing");
    test.storage.failingKeys = undefined;
    await test.stop();
    test.lines.length = 0;
  });

  it("alerts when the database holds a large amount of log for the agent", async () => {
    const test = await setUp();
    test.database.retainedBytes = 2 * 1024 ** 3;
    test.start();
    await alerted(test, "log-retained");
    await test.stop();
  });

  it("alerts again on log that waits once an earlier wait was over", async () => {
    const test = await setUp({ changesPerSegment: 1 });
    test.start(undefined, { uploadLagWarning: 300 });
    await eventually(async () => (await test.chains()).some((chain) => chain.backups.length > 0), "a full backup");
    test.storage.failingKeys = /\/log\//u;
    const held = await test.write(3);
    await alerted(test, "upload-lag", 10_000);
    test.storage.failingKeys = undefined;
    // The log goes up: the wait is over. Within the six hours of the repeat, only that lets the next one alert.
    await eventually(
      async () => ((await test.window()).ranges.at(-1)?.end.getTime() ?? 0) >= held.getTime() - 1,
      "the log to go up",
      10_000,
    );
    // The agent notes that the wait is over at its next check of the delays, in its memory of the alerts: a new wait
    // that began before that check would be the same wait to it, and alert no more. No alert of it waits to be sent
    // either: on a loaded machine, the log that goes up segment by segment can make waits of its own, each alerted.
    await eventually(
      async () => {
        const memory = JSON.parse(await readFile(join(test.dataPath, "alerts.json"), "utf8")) as AlertMemory;
        const lag = (key: string) => key.endsWith("/upload-lag");
        return !Object.keys(memory.sent).some(lag) && !memory.pending.some((item) => lag(item.key));
      },
      "the end of the wait in the memory of the alerts",
      10_000,
    );
    const lagAlerts = () => kinds(test).filter((kind) => kind === "upload-lag").length;
    const over = lagAlerts();
    test.storage.failingKeys = /\/log\//u;
    await test.write(3);
    await eventually(() => Promise.resolve(lagAlerts() > over), "a new alert of log that waits", 10_000);
    test.storage.failingKeys = undefined;
    await test.stop();
    test.lines.length = 0;
  });

  it("sends an alert the channel refused again until it takes it", async () => {
    const test = await setUp();
    test.alertStatus = 503;
    test.database.up = false;
    test.start();
    await eventually(() => Promise.resolve(test.calls.refused >= 2), "the channel to refuse twice");
    expect(test.calls.alerts).toEqual([]);
    test.alertStatus = 200;
    await alerted(test, "database-unreachable");
    // Taken once: the failure that goes on alerts again only after six hours.
    await sleep(500);
    expect(kinds(test)).toEqual(["database-unreachable"]);
    expect(test.lines.some((line) => line.includes("The alert could not be sent"))).toBe(true);
    await test.stop();
  });

  it("tells of lost log the channel refused, though the loss is over", async () => {
    const test = await setUp();
    test.start();
    await eventually(async () => (await test.chains()).some((chain) => chain.backups.length > 0), "a full backup");
    await test.write(4);
    test.alertStatus = 503;
    test.database.dropHeldLog();
    await eventually(() => Promise.resolve(test.engine.cleared > 0), "the recovery");
    await eventually(() => Promise.resolve(test.calls.refused > 0), "the channel to refuse");
    expect(kinds(test)).toEqual([]);
    test.alertStatus = 200;
    await alerted(test, "log-lost");
    await test.stop();
    test.lines.length = 0;
  });

  it("keeps an alert that waits across a restart, and sends it then", async () => {
    const test = await setUp();
    test.alertStatus = 503;
    test.database.up = false;
    test.start();
    await eventually(() => Promise.resolve(test.calls.refused > 0), "the channel to refuse");
    await test.stop();
    test.alertStatus = 200;
    test.database.up = true;
    test.start();
    await alerted(test, "database-unreachable");
    await test.stop();
  });

  it("does not send again after a restart the alert of a failure that goes on", async () => {
    const test = await setUp();
    test.database.up = false;
    test.start();
    await alerted(test, "database-unreachable");
    await test.stop();
    // The agent keeps what it knows of its alerts across a stop shorter than the threshold, counted from when it last
    // recorded a state. Its clock stands still from then until it has read that memory again, however long a loaded
    // machine takes to start it, then runs on.
    const aliveAt = await recordedAlive(test);
    const behind: { by?: number } = {};
    const clock = (): Date => new Date(behind.by === undefined ? aliveAt : Date.now() - behind.by);
    const heartbeats = test.calls.heartbeats;
    test.start(undefined, {}, clock);
    // The agent sends its states once it has read its memory.
    await eventually(() => Promise.resolve(test.calls.heartbeats > heartbeats), "the agent to start");
    behind.by = Date.now() - aliveAt;
    // Past the start-up wait and the threshold on the agent's clock, then the agent ran on: it wrote states.
    const past = aliveAt + TEST_TIMING.startupGrace + TEST_TIMING.failureAlertAfter;
    await eventually(() => Promise.resolve(clock().getTime() > past), "the threshold to pass on the agent's clock");
    const ran = test.calls.heartbeats;
    await eventually(() => Promise.resolve(test.calls.heartbeats >= ran + 10), "the agent to run");
    expect(kinds(test)).toEqual(["database-unreachable"]);
    await test.stop();
  });

  it("alerts on a full backup due for too long, though the agent restarts more often than the delay", async () => {
    const test = await setUp();
    test.storage.failingKeys = /\/backup-0$/u;
    const settings = test.settings({}, { PITRUS_FULL_BACKUP_EVERY: "1s" });
    // Each run is shorter than the half second of the delay: only what the agent kept counts the time.
    // As many runs as a loaded machine needs: each stays shorter than the delay.
    for (let run = 0; run < 80 && !kinds(test).includes("backup-overdue"); run++) {
      test.start(settings, { failureAlertAfter: 60_000 });
      await sleep(250);
      await test.stop();
    }
    expect(kinds(test)).toContain("backup-overdue");
    test.storage.failingKeys = undefined;
    test.lines.length = 0;
  });

  it("alerts on a full backup overdue by its schedule once the agent starts again after days stopped", async () => {
    const test = await setUp();
    const settings = test.settings({}, { PITRUS_FULL_BACKUP_EVERY: "1d" });
    test.start(settings);
    await eventually(async () => (await test.chains()).some((chain) => chain.backups.length > 0), "a full backup");
    await test.stop();
    expect(kinds(test)).toEqual([]);
    // Three days later, the full backup due for two days cannot be taken: the end of the last one tells how late.
    test.storage.failingKeys = /\/backup-\d+$/u;
    const later = 3 * 86_400_000;
    test.start(settings, { failureAlertAfter: 60_000 }, () => new Date(Date.now() + later));
    await alerted(test, "backup-overdue");
    test.storage.failingKeys = undefined;
    await test.stop();
    test.lines.length = 0;
  });

  it("follows no redirection, for its alerts as for its heartbeat", async () => {
    const test = await setUp();
    test.database.up = false;
    test.start();
    await alerted(test, "database-unreachable");
    await eventually(() => Promise.resolve(test.calls.heartbeats > 0), "a heartbeat");
    await test.stop();
    expect(new Set(test.calls.redirects)).toEqual(new Set(["error"]));
  });
});

/** A memory kept in a variable, as the agent's volume keeps it, written whole. */
function memoryKeeping(initial?: unknown): AlertKeeping & { memory: unknown } {
  const keeping = {
    memory: initial,
    load: () => Promise.resolve(keeping.memory as AlertMemory | undefined),
    save: (memory: AlertMemory) => {
      keeping.memory = JSON.parse(JSON.stringify(memory)) as unknown;
      return Promise.resolve();
    },
  };
  return keeping;
}

describe("the alerts, sent and kept", () => {
  const AGENT = agentId("agent-1");
  const URL = Secret.of("https://alerts.invalid/hook");
  const AFTER = 5 * 60_000;
  const lines: string[] = [];
  const logger = (): Logger => new Logger((line) => lines.push(line));
  const alertLines = (): string[] => lines.filter((line) => line.includes('"Alert"'));

  afterEach(() => {
    lines.length = 0;
  });

  it("sends the alerts of three databases that fail at the same instant", async () => {
    const bodies: string[] = [];
    const fetcher: Fetch = (_url, init) => {
      bodies.push(init.body as string);
      return Promise.resolve(new Response(null, { status: 204 }));
    };
    const alerts = new Alerts({ agent: AGENT, url: URL, after: 0, repeat: 6 * 3_600_000, fetch: fetcher }, logger());
    await alerts.restore();
    const ids = ["db-1", "db-2", "db-3"].map((id) => ({ id: databaseId(id) }));
    for (const database of ids) alerts.failing("database-unreachable", database, { now: true });
    await eventually(() => bodies.length === 3, "three alerts");
    // The failures go on: the workers tell them again; nothing more goes.
    for (const database of ids) alerts.failing("database-unreachable", database, { now: true });
    await alerts.close();

    expect(bodies).toHaveLength(3);
  });

  it("sends an alert raised while another one waits for the channel", async () => {
    const bodies: string[] = [];
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetcher: Fetch = async (_url, init) => {
      bodies.push(init.body as string);
      if (bodies.length === 1) await gate;
      return new Response(null, { status: 204 });
    };
    const alerts = new Alerts(
      { agent: AGENT, url: URL, after: 0, repeat: 6 * 3_600_000, retryMin: 10, fetch: fetcher },
      logger(),
    );
    await alerts.restore();
    alerts.failing("database-unreachable", { id: databaseId("db-1") }, { now: true });
    await eventually(() => bodies.length === 1, "the first alert to be on its way");
    alerts.failing("log-lost", { id: databaseId("db-2") }, { now: true });
    release();
    await eventually(() => bodies.length === 2, "the second alert");
    await alerts.close();

    expect(bodies.map((body) => (JSON.parse(body) as { kind: string }).kind)).toEqual([
      "database-unreachable",
      "log-lost",
    ]);
  });

  it("starts with a memory it cannot read", async () => {
    const alerts = new Alerts(
      {
        agent: AGENT,
        after: AFTER,
        repeat: 1000,
        keeping: { load: () => Promise.reject(new SyntaxError("Unexpected token")), save: () => Promise.resolve() },
      },
      logger(),
    );

    await expect(alerts.restore()).resolves.toBeUndefined();
    expect(lines.join("\n")).toContain("The memory of the alerts could not be read");
  });

  it("starts with a memory of another shape, and keeps what it understands of it", async () => {
    const time = new Date("2026-12-20T10:00:00Z");
    const good = { key: "db-1/log-lost", alert: { kind: "log-lost", agent: "agent-1", time: time.toISOString() } };
    const last = {
      pending: [{ key: "db-2/log-lost", alert: { kind: "log-lost", agent: "agent-1", time: "not a date" } }, good],
    };
    for (const memory of [
      5,
      { pending: 5 },
      { pending: [null] },
      { pending: [{ key: "x" }] },
      { since: { "db-1/capture-failing": "x" }, sent: { "db-1/capture-failing": null } },
      last,
    ]) {
      const sent: string[] = [];
      const alerts = new Alerts(
        {
          agent: AGENT,
          url: URL,
          after: AFTER,
          repeat: 1000,
          now: () => time,
          keeping: memoryKeeping(memory),
          fetch: (_url, init) => {
            sent.push(init.body as string);
            return Promise.resolve(new Response(null, { status: 204 }));
          },
        },
        logger(),
      );
      await expect(alerts.restore({ aliveAt: time })).resolves.toBeUndefined();
      // A since that is not a number keeps the threshold: no alert at the first failure.
      alerts.failing("capture-failing", { id: databaseId("db-1") });
      // Closing waits for the sending of what waited.
      await alerts.close();
      expect(alertLines()).toEqual([]);
      // Of the alerts that waited, only the one it understands goes.
      expect(sent.map((body) => (JSON.parse(body) as { kind: string }).kind)).toEqual(
        memory === last ? ["log-lost"] : [],
      );
    }
    expect(lines.join("\n")).toContain("Part of the memory of the alerts was not understood");
  });

  it("does not start a failure's threshold over at a restart", async () => {
    let now = new Date("2026-12-20T10:00:00Z").getTime();
    const keeping = memoryKeeping();
    const options = { agent: AGENT, after: AFTER, repeat: 6 * 3_600_000, keeping, now: () => new Date(now) };
    const first = new Alerts(options, logger());
    await first.restore();
    first.failing("capture-failing", { id: databaseId("db-1") });
    first.failing("capture-failing", { id: databaseId("db-2") });
    await first.close();

    // db-2 left the settings during the stop: what was kept of it goes.
    now += 60_000;
    const second = new Alerts(options, logger());
    await second.restore({ databases: [databaseId("db-1")], aliveAt: new Date(now - 30_000), aliveEvery: 60_000 });
    now += AFTER - 60_000;
    second.failing("capture-failing", { id: databaseId("db-1") });
    await second.close();

    expect(alertLines()).toHaveLength(1);
    expect(Object.keys((keeping.memory as AlertMemory).since)).toEqual(["db-1/capture-failing"]);
  });

  it("starts a failure's threshold over after a stop longer than it, and forgets the databases gone", async () => {
    let now = new Date("2026-12-20T10:00:00Z").getTime();
    const keeping = memoryKeeping();
    const options = { agent: AGENT, after: AFTER, repeat: 6 * 3_600_000, keeping, now: () => new Date(now) };
    const first = new Alerts(options, logger());
    await first.restore();
    first.failing("capture-failing", { id: databaseId("db-1") });
    first.failing("log-lost", { id: databaseId("db-2") }, { now: true });
    await first.close();
    expect(alertLines()).toHaveLength(1);

    // An hour stopped: the capture that fails again at the start is a new failure, held by its threshold.
    const stopped = now;
    now += 3_600_000;
    const second = new Alerts(options, logger());
    await second.restore({ databases: [databaseId("db-1")], aliveAt: new Date(stopped), aliveEvery: 60_000 });
    second.failing("capture-failing", { id: databaseId("db-1") });
    await second.close();

    expect(alertLines()).toHaveLength(1);
    const kept = keeping.memory as AlertMemory;
    expect(Object.keys(kept.since)).toEqual(["db-1/capture-failing"]);
    expect(kept.since["db-1/capture-failing"]).toBe(now);
    expect(Object.keys(kept.sent)).toEqual([]);
  });

  it("alerts on log that waits, received at a time still to come since the clock went back", async () => {
    // The engine goes on giving the latest time of receipt it gave, as PostgreSQL's does: the machine's, here.
    const test = await setUp({ changesPerSegment: 1 });
    let behind = 0;
    test.start(undefined, { uploadLagWarning: 300 }, () => new Date(Date.now() - behind));
    await eventually(async () => (await test.chains())[0]?.backups.length === 1, "a backup");
    behind = 3_600_000;
    test.storage.failingKeys = /\/log\//u;
    await test.write(1);
    await alerted(test, "upload-lag");
  });

  it("alerts on a database out of reach since the start, though the clock went back meanwhile", async () => {
    const test = await setUp();
    test.database.up = false;
    let asked = 0;
    const ready = test.engine.ready.bind(test.engine);
    test.engine.ready = (access) => {
      asked++;
      return ready(access);
    };
    let behind = 0;
    test.start(undefined, {}, () => new Date(Date.now() - behind));
    await eventually(() => asked > 0, "the agent to ask whether the database answers");
    behind = 3_600_000;
    await alerted(test, "database-unreachable");
  });

  it("counts a failure from the time the clock went back to", async () => {
    let now = new Date("2026-12-20T10:00:00Z").getTime();
    const alerts = new Alerts(
      { agent: AGENT, after: 300_000, repeat: 6 * 3_600_000, now: () => new Date(now) },
      logger(),
    );
    await alerts.restore();
    alerts.failing("upload-failing", undefined);
    now -= 3_600_000;
    alerts.failing("upload-failing", undefined);
    now += 299_999;
    alerts.failing("upload-failing", undefined);
    expect(alertLines()).toHaveLength(0);
    now += 1;
    alerts.failing("upload-failing", undefined);
    await alerts.close();

    expect(alertLines()).toHaveLength(1);
  });

  it("alerts again when the clock went back past the alert sent", async () => {
    let now = new Date("2026-12-20T10:00:00Z").getTime();
    const alerts = new Alerts({ agent: AGENT, after: 0, repeat: 6 * 3_600_000, now: () => new Date(now) }, logger());
    await alerts.restore();
    alerts.failing("upload-failing", undefined, { now: true });
    now -= 3_600_000;
    alerts.failing("upload-failing", undefined, { now: true });
    await alerts.close();

    expect(alertLines()).toHaveLength(2);
  });
});
