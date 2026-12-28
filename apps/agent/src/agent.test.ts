import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";

import { afterEach, describe, expect, it, onTestFailed } from "vitest";

import {
  AccessDeniedError,
  type AgentState,
  chainPrefix,
  type IndexedSegment,
  lineage,
  type ListedObject,
} from "@pitrus/core";
import type { FakeEngineOptions } from "@pitrus/core/testing";

import {
  ALERT_URL,
  DATABASE_PASSWORD,
  eventually,
  HEARTBEAT_URL,
  Installation,
  S3_ACCESS_KEY,
  S3_SECRET_KEY,
} from "./agent.test-support.js";

let installation: Installation | undefined;

afterEach(async () => {
  const test = installation;
  installation = undefined;
  await test?.dispose();
  // No fault of the agent: a worker that failed, an index part refused, a secret in the log.
  const faults = (test?.lines ?? []).filter(
    (line) => line.includes("worker failed") || line.includes("could not be stored") || line.includes("The entry"),
  );
  expect(faults).toEqual([]);
  expect(secretsIn(test?.lines ?? [])).toEqual([]);
});

async function setUp(engine: FakeEngineOptions = {}): Promise<Installation> {
  const created = await Installation.create(engine);
  installation = created;
  onTestFailed(() => {
    console.log(created.lines.join("\n"));
  });
  return created;
}

/**
 * Waits until the restore window reaches a change: every change before it is restorable. A segment proves its
 * changes up to just before its `changes.end` (core: `heldUntil`).
 */
async function restorable(test: Installation, change: Date, ranges?: number, timeout?: number): Promise<void> {
  await eventually(
    async () => {
      const window = await test.window();
      const last = window.ranges.at(-1);
      return (
        (ranges === undefined || window.ranges.length === ranges) &&
        last !== undefined &&
        last.end.getTime() >= change.getTime() - 1
      );
    },
    `the window to reach ${change.toISOString()}`,
    timeout,
  );
}

/** The agent's state as stored in the bucket. */
async function agentState(test: Installation): Promise<AgentState | undefined> {
  return test.state();
}

/** Waits until a number of chains have their full backup: changes before it are not restorable. */
/** The end of the restore window, or 0 when there is none. */
async function windowEnd(test: Installation): Promise<number> {
  return (await test.window()).ranges.at(-1)?.end.getTime() ?? 0;
}

/** The objects a segment is made of, in order. */
function segmentObjectsOf(segment: IndexedSegment): readonly ListedObject[] {
  return [...(segment.pieces ?? []), segment.object];
}

/** The number of an upload of the current segment, from its key. */
function uploadOf(key: string): number {
  return Number(key.slice(key.lastIndexOf(".current-") + ".current-".length));
}

/** The index of a position of the fake engine: its last twelve digits. */
function indexOf(position: string): number {
  return Number(position.slice(-12));
}

/**
 * Whether a segment's objects, joined, give one line per change from its start to its end, each change once and in
 * order: what the fake engine gives as the segment's content (docs/adr/0060).
 */
async function joinsAsWritten(test: Installation, segment: IndexedSegment): Promise<boolean> {
  const text = await test.segmentContent(segment);
  const lines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : [text];
  const times = lines.map((line) => new Date(line).getTime());
  return (
    lines.length === indexOf(segment.end) - indexOf(segment.start) &&
    times.every((time, index) => !Number.isNaN(time) && (index === 0 || time >= (times[index - 1] ?? 0)))
  );
}

/** Whether each version of a segment the chains listed ends no earlier than the one before. */
async function versionsGrow(test: Installation): Promise<boolean> {
  for (const chain of await test.chains()) {
    for (const versions of (await test.history(chain)).values()) {
      for (let i = 1; i < versions.length; i++) {
        const [before, after] = [versions[i - 1], versions[i]];
        if (before === undefined || after === undefined) continue;
        if (test.engine.compare(after.end, before.end) < 0) return false;
      }
    }
  }
  return true;
}

async function backedUp(test: Installation, chains = 1): Promise<void> {
  await eventually(
    async () => {
      const indexes = await test.chains();
      return indexes.length === chains && indexes.every((chain) => chain.backups.length > 0);
    },
    `${String(chains)} chains with a full backup`,
  );
}

/**
 * Waits until the agent has asked twice more whether the database, which is down, answers: by the second question, it
 * has acted on the answer to the first, asked after this call.
 */
async function askedAgain(test: Installation): Promise<void> {
  const asked = test.engine.readyAsked;
  await eventually(() => test.engine.readyAsked >= asked + 2, "the agent to ask again whether the database answers");
}

function secretsIn(lines: readonly string[]): string[] {
  const secrets = [DATABASE_PASSWORD, S3_ACCESS_KEY, S3_SECRET_KEY, ALERT_URL, HEARTBEAT_URL];
  return lines.filter((line) => secrets.some((secret) => line.includes(secret)));
}

/**
 * For the tests that kill the agent: the stand-in of a kill fails every upload until the agent has stopped, which takes
 * as long as the machine makes it take, and the agent rightly alerts on uploads that fail for that long. Those tests
 * read the failures after the restart in the log instead, however short.
 */
const KILLED = { failureAlertAfter: 60_000 };

/** What failed in the lines of the log from one on. */
function failuresSince(test: Installation, line: number): string[] {
  return test.lines.slice(line).filter((text) => /failed|could not/u.test(text));
}

describe("the agent", { timeout: 20_000 }, () => {
  it("uploads backups and log that restore to the latest change, and writes its state and heartbeat", async () => {
    const test = await setUp();
    const signing = test.signingKey.toText().reveal();
    test.start();
    await backedUp(test);
    await test.write(10);
    const last = await test.write(7);
    await restorable(test, last);
    const report = await test.verify();
    expect(report.issues).toEqual([]);
    const chains = await test.chains();
    expect(chains).toHaveLength(1);
    expect(chains[0]?.backups).toHaveLength(1);
    expect(chains[0]?.databaseName).toBe("Shop");
    const state = await eventually(async () => {
      const read = await test.state();
      return read !== undefined && read.databases[0]?.chains.length === 1 ? read : undefined;
    }, "a state that counts the chain");
    expect(state.databases[0]?.database).toBe("db-1");
    expect(test.calls.heartbeats).toBeGreaterThan(0);
    expect(test.calls.alerts).toEqual([]);
    // Each object is tagged with its place, for the bucket's rules.
    const places = new Set([...test.storage.tags.values()].map((tags) => tags["pitrus-place"]));
    expect(places).toEqual(new Set(["sealed-key", "backup", "basis", "index", "segment", "current-segment", "state"]));
    await test.stop();
    expect(secretsIn(test.lines)).toEqual([]);
    expect(test.lines.filter((line) => line.includes(signing))).toEqual([]);
  });

  it("warns of a lost record only when the bucket holds chains of the database", async () => {
    const test = await setUp();
    test.start();
    await backedUp(test);
    await test.stop();
    // A new database is no loss.
    expect(test.lines.filter((line) => line.includes("record of the database was missing"))).toEqual([]);
    expect(test.lines.some((line) => line.includes('"level":"info"') && line.includes("no record and no chain"))).toBe(
      true,
    );
    // The volume loses the record of a database whose chains are in the bucket.
    const records = (await readdir(test.dataPath, { recursive: true })).filter((path) => path.endsWith("record.json"));
    expect(records).toHaveLength(1);
    await rm(join(test.dataPath, records[0] ?? ""));
    test.start();
    const warning = await eventually(
      () => Promise.resolve(test.lines.find((line) => line.includes("record of the database was missing"))),
      "a warning of the lost record",
    );
    expect(warning).toContain('"level":"warn"');
    expect(warning).toContain('"chains":1');
  });

  it("resumes after a kill without a gap, from the last version of the current segment it uploaded", async () => {
    const test = await setUp();
    test.start(undefined, KILLED);
    await backedUp(test);
    await test.write(9);
    await restorable(test, await test.write(2));
    await test.kill();
    // Changes made while the agent is down are captured when it starts again.
    await test.write(6);
    const restarted = test.lines.length;
    test.start(undefined, KILLED);
    const last = await test.write(5);
    await restorable(test, last);
    expect((await test.verify()).issues).toEqual([]);
    expect(await test.chains()).toHaveLength(1);
    expect(await versionsGrow(test)).toBe(true);
    expect(test.calls.alerts).toEqual([]);
    expect(failuresSince(test, restarted)).toEqual([]);
    // Started from what it kept, the capture gives nothing again that the agent must refuse.
    expect(test.lines.filter((line) => line.includes("Refused"))).toEqual([]);
  });

  it("keeps the change times of the current segment when a resumed capture gives it again without them", async () => {
    const test = await setUp({ resumesWithoutChangeTimes: true });
    test.start(undefined, KILLED);
    await backedUp(test);
    await test.write(9);
    await restorable(test, await test.write(2));
    await test.kill();
    const before = await windowEnd(test);
    await test.write(3);
    const restarted = test.lines.length;
    test.start(undefined, KILLED);
    // The first version after the restart proves no change times: the window does not go back.
    await eventually(async () => {
      const ends = new Set(test.engine.withoutChangeTimes);
      for (const chain of await test.chains()) {
        for (const versions of (await test.history(chain)).values()) {
          if (versions.some((version) => ends.has(version.end))) return true;
        }
      }
      return false;
    }, "a version without change times listed");
    expect(await windowEnd(test)).toBeGreaterThanOrEqual(before);
    await restorable(test, await test.write(5));
    expect((await test.verify()).issues).toEqual([]);
    expect(await versionsGrow(test)).toBe(true);
    expect(test.calls.alerts).toEqual([]);
    expect(failuresSince(test, restarted)).toEqual([]);
  });

  it("refuses a version of the current segment shorter than the one kept", async () => {
    const test = await setUp();
    test.start();
    await backedUp(test);
    await test.write(2);
    test.engine.shorterVersion = true;
    await restorable(test, await test.write(9));
    expect(test.lines.some((line) => line.includes("Refused a version of a segment shorter"))).toBe(true);
    expect(await versionsGrow(test)).toBe(true);
    expect((await test.verify()).issues).toEqual([]);
  });

  it("uploads the current segment in pieces, which joined give the segment as the database wrote it", async () => {
    const test = await setUp({ changesPerSegment: 400 });
    test.start();
    await backedUp(test);
    // A change at a time, each uploaded on its own however slow the machine, until the segment is in pieces.
    const current = await eventually(
      async () => {
        await test.write(1, 45);
        const segment = (await test.chains())[0]?.segments.find((item) => !item.complete);
        return (segment?.pieces?.length ?? 0) >= 2 ? segment : undefined;
      },
      "a current segment listed in pieces",
      15_000,
    );
    expect(await joinsAsWritten(test, current)).toBe(true);
    // Each piece holds only what the segment gained since the upload before it: joined, nothing comes twice.
    const { pieces: _pieces, ...last } = current;
    const lines = (await test.segmentContent(last)).split("\n").length - 1;
    expect(lines).toBeGreaterThanOrEqual(0);
    expect(lines).toBeLessThan(indexOf(current.end) - indexOf(current.start));
    await restorable(test, await test.write(1));
    expect((await test.verify()).issues).toEqual([]);
  });

  it("uploads the current segment whole again after a restart, and once its whole upload is old", async () => {
    const test = await setUp({ changesPerSegment: 400 });
    test.start(undefined, { currentSegmentWholeEvery: 300 });
    await backedUp(test);
    const before = await eventually(
      async () => {
        await test.write(1, 45);
        const segment = (await test.chains())[0]?.segments.find((item) => !item.complete);
        return segment?.pieces === undefined ? undefined : segment;
      },
      "a current segment listed in pieces",
      15_000,
    );
    await test.stop();
    test.start(undefined, { currentSegmentWholeEvery: 300 });
    // The uploads of this run, each with the whole upload its group starts from.
    const bases = async (): Promise<{ bases: Set<number>; pieces: boolean }> => {
      const chain = (await test.chains())[0];
      const versions = chain === undefined ? [] : ((await test.history(chain)).get(before.name) ?? []);
      const ofRun = versions.filter((version) => (version.upload ?? 0) > (before.upload ?? 0));
      return {
        bases: new Set(ofRun.map((version) => uploadOf((version.pieces?.[0] ?? version.object).key))),
        pieces: ofRun.some((version) => version.pieces !== undefined),
      };
    };
    // Whole at its first upload of the run, whole again once that one is old, and in pieces between.
    const run = await eventually(
      async () => {
        await test.write(1, 45);
        const found = await bases();
        return found.bases.size >= 2 && found.pieces ? found : undefined;
      },
      "two whole uploads of the run and pieces",
      15_000,
    );
    // No piece of this run follows an upload of the run before.
    expect([...run.bases].every((base) => base > (before.upload ?? 0))).toBe(true);
    const current = (await test.chains())[0]?.segments.find((item) => !item.complete);
    if (current === undefined) throw new Error("No current segment.");
    expect(await joinsAsWritten(test, current)).toBe(true);
    expect(await versionsGrow(test)).toBe(true);
  });

  it("gives a new chain the current segment whole under its key, then in pieces, both chains restoring", async () => {
    const test = await setUp({ changesPerSegment: 400 });
    test.start(test.settings({ schedule: { fullEvery: "10m" } }));
    await backedUp(test);
    for (let i = 0; i < 3; i++) await test.write(1, 45);
    test.clockAhead = 10 * 60_000;
    await test.write(1, 45);
    await backedUp(test, 2);
    const found = await eventually(
      async () => {
        await test.write(1, 45);
        const chains = await test.chains();
        const segment = chains[1]?.segments.find((item) => !item.complete);
        return segment?.pieces === undefined ? undefined : { chains, segment };
      },
      "the new chain listing the current segment in pieces",
      15_000,
    );
    const newer = found.chains[1];
    const current = found.segment;
    if (newer === undefined) throw new Error("No new chain.");
    // The log takes the new chain's key, whole first, then in pieces under the same key.
    expect(segmentObjectsOf(current).every((object) => object.encryptedWith === newer.chain)).toBe(true);
    expect(await joinsAsWritten(test, current)).toBe(true);
    // The older chain, until it closes, lists the same uploads: once each has written its next part.
    await eventually(async () => {
      const [older, later] = await test.chains();
      const same = (index: typeof older) => index?.segments.find((item) => item.name === current.name)?.object.key;
      return older?.closed === true || (same(older) !== undefined && same(older) === same(later));
    }, "the older chain listing the same upload as the new one");
    await restorable(test, await test.write(1));
    expect((await test.verify()).issues).toEqual([]);
  });

  it("refuses a segment of another lineage than the capture's, and files nothing of it", async () => {
    const test = await setUp();
    test.start();
    await backedUp(test);
    await restorable(test, await test.write(5));
    test.engine.foreignSegment = true;
    await restorable(test, await test.write(6));
    expect(test.lines.some((line) => line.includes("a segment of another lineage"))).toBe(true);
    const chains = await test.chains();
    expect(chains.every((chain) => chain.lineage === "db-host-1")).toBe(true);
    expect((await test.verify()).issues).toEqual([]);
  });

  it("raises no alert for a database that restarts, or that starts after the agent", async () => {
    const test = await setUp();
    test.database.up = false;
    test.start();
    await askedAgain(test);
    test.database.up = true;
    await backedUp(test);
    await restorable(test, await test.write(6));
    test.database.up = false;
    test.database.wake();
    await askedAgain(test);
    test.database.up = true;
    await restorable(test, await test.write(9));
    expect(test.calls.alerts).toEqual([]);
    expect((await test.verify()).issues).toEqual([]);
  });

  it("alerts once a database stays unreachable", async () => {
    const test = await setUp();
    test.database.up = false;
    test.start();
    await eventually(() => test.calls.alerts.length > 0, "an alert");
    expect(test.calls.alerts[0]).toMatchObject({ kind: "database-unreachable", database: "db-1" });
  });

  it("alerts after the delay of its settings", async () => {
    const test = await setUp();
    test.database.up = false;
    let at = Date.now();
    // A database out of reach from the start alerts once the startup grace is over: 30 seconds by its settings.
    const settings = test.settings({}, { PITRUS_DELAY_STARTUP_GRACE: "30s" });
    test.start(settings, {}, () => new Date(at), ["startupGrace"]);
    // The grace counts from the first question: the clock moves only after it, however late the agent starts.
    await askedAgain(test);
    at += 29_000;
    await askedAgain(test);
    expect(test.calls.alerts).toEqual([]);
    at += 2_000;
    await eventually(() => test.calls.alerts.length > 0, "an alert");
    expect(test.calls.alerts[0]).toMatchObject({ kind: "database-unreachable", database: "db-1" });
  });

  it.each(["lineage-ended", "failure"] as const)(
    "closes the chain when the database leaves its lineage, and starts a new one (capture ends with %s)",
    async (endsLineageWith) => {
      const test = await setUp({ endsLineageWith });
      test.start();
      await backedUp(test);
      await restorable(test, await test.write(7));
      test.database.branch("db-host-2");
      await test.write(2);
      await eventually(async () => {
        const chains = await test.chains();
        const first = chains.find((chain) => chain.lineage === "db-host-1");
        const next = chains.find((chain) => chain.lineage === "db-host-2");
        return chains.length === 2 && first?.closed === true && next?.closed === false;
      }, "a closed chain and a new one");
      await backedUp(test, 2);
      await restorable(test, await test.write(6), 2);
      expect((await test.verify()).issues).toEqual([]);
      expect(test.calls.alerts).toEqual([]);
      // The ended lineage's chain is closed durably before any backup of the new one starts.
      const closedAt = test.lines.findIndex((line) => line.includes('"Chain closed"'));
      const nextBackup = test.lines.findIndex((line) => line.includes('"reason":"lineage"'));
      expect(closedAt).toBeGreaterThan(-1);
      expect(nextBackup).toBeGreaterThan(closedAt);
      expect(test.lines.some((line) => line.includes("The database left its lineage"))).toBe(true);
    },
  );

  it("starts a new chain on schedule, bridged to the previous one without a gap", async () => {
    const test = await setUp();
    test.start(test.settings({ schedule: { fullEvery: "10m" } }));
    await backedUp(test);
    await test.write(9);
    expect(await test.chains()).toHaveLength(1);
    // The clock moves past the schedule once, while changes go on: one full backup is due, however slow the machine.
    test.clockAhead = 10 * 60_000;
    await test.write(9);
    await backedUp(test, 2);
    // The first chain closes at the first whole segment after the second one's backup: these changes fill it.
    const last = await test.write(5);
    await eventually(() => test.lines.some((line) => line.includes('"Chain closed"')), "the first chain closed");
    await restorable(test, last, 1);
    expect((await test.chains()).map((chain) => chain.closed)).toEqual([true, false]);
    expect((await test.verify()).issues).toEqual([]);
  });

  it("takes an incremental backup on schedule", async () => {
    const test = await setUp();
    test.start(test.settings({ schedule: { incrementalEvery: "200ms" } }));
    await backedUp(test);
    for (let i = 0; i < 8; i++) await test.write(2, 40);
    await eventually(async () => ((await test.chains())[0]?.backups.length ?? 0) >= 2, "an incremental backup");
    const chain = (await test.chains())[0];
    expect(chain?.backups[1]?.kind).toBe("incremental");
    expect(chain?.backups[1]?.basis).toBeDefined();
  });

  it("keeps its chain open when an incremental backup ends in another lineage", async () => {
    const test = await setUp();
    test.engine.incrementalEndsIn = lineage("elsewhere-1");
    test.start(test.settings({ schedule: { incrementalEvery: "200ms" } }));
    await backedUp(test);
    for (let i = 0; i < 8; i++) await test.write(2, 40);
    await eventually(
      () => Promise.resolve(test.lines.some((line) => line.includes("another lineage than its chain"))),
      "a backup discarded",
    );
    test.engine.incrementalEndsIn = undefined;
    // The capture goes on in the chain's lineage: the chain lists it.
    await restorable(test, await test.write(6));
    const chains = await test.chains();
    expect(chains).toHaveLength(1);
    expect(chains[0]?.closed).toBe(false);
  });

  it("honours a request for a full backup once, even after a restart", async () => {
    const test = await setUp();
    test.start();
    await backedUp(test);
    await restorable(test, await test.write(5));
    await test.stop();
    test.start(test.settings({ fullBackupRequest: "after-copy-back-1" }));
    await backedUp(test, 2);
    await restorable(test, await test.write(5));
    await test.stop();
    test.start(test.settings({ fullBackupRequest: "after-copy-back-1" }));
    await restorable(test, await test.write(5));
    expect(await test.chains()).toHaveLength(2);
  });

  it("releases an abandoned database and closes its chains", async () => {
    const test = await setUp();
    test.start();
    await backedUp(test);
    await restorable(test, await test.write(6));
    await test.stop();
    const before = (await agentState(test))?.databases[0];
    expect(before?.released).toBeUndefined();
    test.start(test.settings({ abandoned: true }));
    // The state says released once the database holds nothing for the agent and its chains are closed: what the
    // procedures that abandon a database wait for. The database stays listed, with its chains, until they are deleted.
    await eventually(
      async () => (await agentState(test))?.databases[0]?.released === true,
      "the state to say released",
    );
    expect(test.database.holdsLog).toBe(false);
    expect((await test.chains()).every((chain) => chain.closed)).toBe(true);
    expect((await agentState(test))?.databases[0]?.chains.length).toBeGreaterThan(0);
  });

  it("alerts when the database dropped log, then starts a new chain", async () => {
    const test = await setUp();
    test.database.retainedBytes = 1234;
    // The index parts written, to wait for the agent's next ones.
    const parts = { count: 0 };
    const put = test.storage.put.bind(test.storage);
    test.storage.put = async (key, content, options) => {
      await put(key, content, options);
      if (key.includes("/index/")) parts.count++;
    };
    // Index parts far apart: the schedule must wait for the part that lists a backup, not take another one.
    test.start(undefined, { indexPartEvery: 300 });
    await backedUp(test);
    await restorable(test, await test.write(6));
    test.database.dropHeldLog();
    await eventually(() => Promise.resolve(test.engine.cleared > 0), "the recovery");
    await test.write(3);
    await backedUp(test, 2);
    expect(test.calls.alerts.map((alert) => alert.kind)).toContain("log-lost");
    await restorable(test, await test.write(9));
    // Two index parts later, the schedule decided again all along: it took no third backup.
    const written = parts.count;
    await test.write(1);
    await eventually(() => Promise.resolve(parts.count >= written + 1), "an index part");
    await test.write(1);
    await eventually(() => Promise.resolve(parts.count >= written + 2), "a second index part");
    expect(await test.chains()).toHaveLength(2);
    expect(test.lines.filter((line) => line.includes('"Backup starts"'))).toHaveLength(2);
  });

  it("keeps restorable a change written just before the database dropped log, in the chain that breaks", async () => {
    const test = await setUp();
    test.start();
    await backedUp(test);
    await restorable(test, await test.write(6));
    // Written, then dropped before the capture read it, with enough after it to leave its segment: a capture started
    // after the loss starts in a later segment, so only what the capture received keeps it, given before the loss is
    // told.
    const lastBefore = new Date();
    test.database.write(lastBefore);
    for (let i = 1; i <= 2 * test.engine.changesPerSegment; i++) {
      test.database.write(new Date(lastBefore.getTime() + i));
    }
    test.database.dropHeldLog();
    await eventually(() => Promise.resolve(test.engine.cleared > 0), "the recovery");
    await test.write(3);
    await backedUp(test, 2);
    await eventually(async () => {
      const { ranges } = await test.window();
      return ranges.some(
        (range) => range.start.getTime() <= lastBefore.getTime() && range.end.getTime() >= lastBefore.getTime() - 1,
      );
    }, "the minute written before the loss to stay restorable");
    expect(await test.chains()).toHaveLength(2);
  });

  // Real work: the backlog of the full outbox is encrypted and uploaded once the storage answers again, after its
  // retries; the time limit is above the sum of the waits, so that a loaded machine only makes it slower.
  it("stops the capture while the outbox is full, then uploads it all without a gap", { timeout: 60_000 }, async () => {
    const test = await setUp();
    test.start(undefined, { outboxLimit: 3 });
    await backedUp(test);
    test.storage.failing = true;
    await test.write(80);
    await eventually(
      () => Promise.resolve(test.lines.some((line) => line.includes("The outbox is full"))),
      "a full outbox",
    );
    // The outbox keeps two files a segment, its content and its description.
    expect((await readdir(join(test.dataPath, "databases", "db-1", "outbox"))).length).toBeLessThanOrEqual(2 * 3);
    const starts = test.engine.captureStarts.length;
    test.storage.failing = false;
    // The uploads that failed retry after their backoff: on a loaded machine, the backlog takes a while.
    await restorable(test, await test.write(2), undefined, 30_000);
    expect((await test.verify()).issues).toEqual([]);
    expect(test.calls.alerts.filter((alert) => alert.kind === "log-gap")).toEqual([]);
    // The capture stopped, then started again from the log kept.
    expect(test.engine.captureStarts.slice(starts).every((from) => from !== undefined)).toBe(true);
    expect(test.engine.captureStarts.length).toBeGreaterThan(starts);
    await test.stop();
    // The parts refused on purpose.
    test.lines.length = 0;
  });

  it("alerts while index parts keep failing, though segments go up", async () => {
    const test = await setUp({ changesPerSegment: 1 });
    test.start(undefined, { indexPartEvery: 50 });
    await backedUp(test);
    test.storage.failingKeys = /\/index\//u;
    // Segments go up all along, every 60 ms: each success must not clear what the parts keep failing.
    const writing = { on: true };
    const writer = (async () => {
      while (writing.on) {
        await test.write(1);
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
    })();
    try {
      await eventually(
        () => Promise.resolve(test.calls.alerts.some((alert) => alert.kind === "upload-failing")),
        "the alert of failing uploads",
        3000,
      );
    } finally {
      writing.on = false;
      await writer;
    }
    test.storage.failingKeys = undefined;
    await test.stop();
    // The parts refused on purpose.
    test.lines.length = 0;
  });

  it("alerts when log waits too long to be listed", async () => {
    const test = await setUp({ changesPerSegment: 1 });
    test.start(undefined, { uploadLagWarning: 300 });
    await backedUp(test);
    expect(test.calls.alerts).toEqual([]);
    test.storage.failingKeys = /\/log\//u;
    await test.write(3);
    await eventually(
      () => Promise.resolve(test.calls.alerts.some((alert) => alert.kind === "upload-lag")),
      "the alert of log that waits",
      3000,
    );
    test.storage.failingKeys = undefined;
    await test.stop();
    // The uploads refused on purpose.
    test.lines.length = 0;
  });

  it("does not alert on log that waits for the first full backup of its lineage", async () => {
    const test = await setUp({ changesPerSegment: 1 });
    test.storage.failingKeys = /\/backup-0$/u;
    test.start(undefined, { uploadLagWarning: 100, failureAlertAfter: 60_000 });
    await test.write(3);
    // The log waits from when the agent holds it, however late it starts: six times the delay pass from there.
    const outbox = join(test.dataPath, "databases", "db-1", "outbox");
    await eventually(async () => (await readdir(outbox)).length > 0, "log kept in the outbox");
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(test.calls.alerts.filter((alert) => alert.kind === "upload-lag")).toEqual([]);
    test.storage.failingKeys = undefined;
    await test.stop();
    test.lines.length = 0;
  });

  it("alerts when a full backup stays due for longer than half the interval of full backups", async () => {
    const test = await setUp();
    test.storage.failingKeys = /\/backup-0$/u;
    test.start(test.settings({}, { PITRUS_FULL_BACKUP_EVERY: "600ms" }), { failureAlertAfter: 60_000 });
    await eventually(
      () => Promise.resolve(test.calls.alerts.some((alert) => alert.kind === "backup-overdue")),
      "the alert of an overdue full backup",
      3000,
    );
    // The backup failing alerts later on its own: only the delay told here.
    expect(test.calls.alerts.map((alert) => alert.kind)).toEqual(["backup-overdue"]);
    test.storage.failingKeys = undefined;
    await test.stop();
    test.lines.length = 0;
  });

  it("does not alert on a full backup due while one ends in time", async () => {
    const test = await setUp();
    // Every two seconds, a full backup due for one second alerts. The agent's clock stands still until the backup due
    // at its start is done, however long a loaded machine takes to make it: it ends in time. The clock then runs on,
    // past the second of the delay, and stops half a second before the next one is due. The agent reads it at every
    // turn of its loops, which run on the machine's timers.
    const start = Date.now();
    const end = start + 1500;
    const runs: { since?: number; reads: number } = { reads: 0 };
    const time = (): number => (runs.since === undefined ? start : Math.min(start + Date.now() - runs.since, end));
    const clock = (): Date => {
      runs.reads++;
      return new Date(time());
    };
    test.start(test.settings({}, { PITRUS_FULL_BACKUP_EVERY: "2s" }), {}, clock);
    await eventually(() => Promise.resolve(test.lines.some((line) => line.includes('"Backup done"'))), "the backup");
    runs.since = Date.now();
    await backedUp(test);
    await eventually(() => Promise.resolve(time() >= end), "the delay to pass on the agent's clock");
    const reads = runs.reads;
    await eventually(() => Promise.resolve(runs.reads >= reads + 100), "the agent to run");
    expect(test.calls.alerts).toEqual([]);
  });

  it("posts its alerts to a Discord webhook as a text that mentions no one", async () => {
    const test = await setUp();
    test.database.up = false;
    test.start(test.settings({ name: "@everyone" }, { PITRUS_ALERT_FORMAT: "discord" }));
    await eventually(() => test.calls.alerts.length > 0, "an alert");
    const [posted] = test.calls.alerts as unknown as { content: string; allowed_mentions: unknown }[];
    expect(posted?.allowed_mentions).toEqual({ parse: [] });
    expect(posted?.content).toContain("The database does not answer.");
    expect(posted?.content).not.toContain("@");
  });

  it("goes on uploading while the probe of the log held does not answer", async () => {
    const test = await setUp();
    test.engine.retainedLogHangs = true;
    test.start();
    await backedUp(test);
    await restorable(test, await test.write(6));
  });

  // The time of the last index part is read back from the index: a restart does not forget it.
  it.each([false, true])(
    "goes on uploading and listing the log when its clock steps back (killed then: %s)",
    async (killed) => {
      const test = await setUp();
      let behind = 0;
      const clock = (): Date => new Date(Date.now() - behind);
      test.start(undefined, {}, clock);
      await backedUp(test);
      await restorable(test, await test.write(6));
      if (killed) await test.kill();
      behind = 3_600_000;
      if (killed) test.start(undefined, {}, clock);
      // The current segment grows, then completes: neither waits an hour for the clock.
      await restorable(test, await test.write(1));
      await restorable(test, await test.write(5));
      expect((await test.verify()).issues).toEqual([]);
    },
  );

  it("takes its first backup of a database that writes nothing when its clock steps back", async () => {
    const test = await setUp();
    let behind = 0;
    test.start(undefined, { firstSegmentWait: 200 }, () => new Date(Date.now() - behind));
    // The wait for a first segment has begun once the capture starts.
    await eventually(() => test.engine.captureStarts.length > 0, "the capture");
    behind = 3_600_000;
    await backedUp(test);
  });

  it("resumes clearing what the database dropped after a kill", async () => {
    const test = await setUp();
    test.engine.clearFails = true;
    test.start();
    await backedUp(test);
    test.database.dropHeldLog();
    await eventually(
      () => Promise.resolve(test.lines.some((line) => line.includes("could not be cleared"))),
      "a recovery that failed",
    );
    await test.kill();
    // The database answers again and no longer says what it dropped: the agent's mark alone resumes the recovery.
    test.engine.clearFails = false;
    test.database.lostLog = false;
    test.start();
    await eventually(() => Promise.resolve(test.engine.cleared > 0), "the recovery resumed");
    await test.write(3);
    await backedUp(test, 2);
  });

  it("stops a backup in progress when it stops, and takes it again at its next start", async () => {
    const test = await setUp();
    test.engine.holdBackups = true;
    test.start();
    await eventually(() => Promise.resolve(test.lines.some((line) => line.includes('"Backup starts"'))), "a backup");
    const stopping = Date.now();
    await test.stop();
    expect(Date.now() - stopping).toBeLessThan(2000);
    expect(test.engine.cancelledBackups).toBe(1);
    test.engine.holdBackups = false;
    test.start();
    await backedUp(test);
  });

  it("sizes the parts of a full backup from the latest one", async () => {
    const test = await setUp();
    test.start(test.settings({ schedule: { fullEvery: "300ms" } }));
    await backedUp(test);
    await eventually(async () => {
      const chains = await test.chains();
      return chains.length >= 2 && chains.every((chain) => chain.backups.length > 0);
    }, "a second full backup");
    const [first, second] = await test.chains();
    const size = first?.backups[0]?.object.size;
    const key = second?.backups[0]?.object.key;
    if (size === undefined || key === undefined) throw new Error("No backups.");
    expect(test.storage.expectedBytes.get(key)).toBe(2 * size);
  });

  it("deletes the stale uploads of the current segment once it is complete", async () => {
    const test = await setUp();
    test.start();
    await backedUp(test);
    for (let i = 0; i < 6; i++) await test.write(1, 45);
    await test.write(8);
    await eventually(async () => {
      const report = await test.verify();
      return report.unlisted.length === 0 && (await test.chains())[0]?.segments.some((segment) => segment.complete);
    }, "no unlisted object left");
  });

  it("keeps its worker running when the storage cannot list the stale uploads, and deletes them later", async () => {
    const test = await setUp();
    test.start();
    await backedUp(test);
    test.storage.failingLists = true;
    for (let i = 0; i < 6; i++) await test.write(1, 45);
    await test.write(8);
    await eventually(
      () => Promise.resolve(test.lines.some((line) => line.includes("The stale uploads could not be looked for"))),
      "a look for the stale uploads that failed",
    );
    test.storage.failingLists = false;
    await eventually(async () => {
      const report = await test.verify();
      return report.unlisted.length === 0 && (await test.chains())[0]?.segments.some((segment) => segment.complete);
    }, "no unlisted object left");
  });

  it("leaves the stale uploads to the bucket's rules once the storage refuses the key the deletion", async () => {
    const test = await setUp();
    // As the S3 adapter refuses it: AccessDeniedError, which carries no status.
    test.storage.refusedDeletes = () =>
      new AccessDeniedError("The storage refused the deletion: HTTP 403 AccessDenied.");
    test.start();
    await backedUp(test);
    for (let i = 0; i < 6; i++) await test.write(1, 45);
    await test.write(8);
    await eventually(
      () => Promise.resolve(test.lines.some((line) => line.includes("cannot delete: stale uploads are left"))),
      "the refusal of the deletion seen",
    );
    expect(test.storage.deletions.filter((key) => !key.includes("/state"))).toHaveLength(1);
    expect(test.lines.filter((line) => line.includes("A stale upload could not be deleted"))).toEqual([]);
  });

  it("keeps a closed chain in its state until the retention deletes it", async () => {
    const test = await setUp();
    test.start();
    await backedUp(test);
    await restorable(test, await test.write(6));
    test.database.branch("db-host-2");
    await test.write(2);
    await backedUp(test, 2);
    const closed = (await test.chains()).find((chain) => chain.closed);
    if (closed === undefined) throw new Error("No closed chain.");
    const stateChains = async (): Promise<string[]> => {
      const state = await test.state();
      return (state?.databases ?? []).flatMap((database) => database.chains.map((chain) => chain.chain));
    };
    await eventually(async () => (await stateChains()).includes(closed.chain), "the closed chain in the state");
    const prefix = chainPrefix(closed.agent, closed.database, closed.chain);
    for await (const key of test.storage.list(prefix)) await test.storage.delete(key);
    await eventually(async () => {
      const chains = await stateChains();
      return chains.length === 1 && !chains.includes(closed.chain);
    }, "the deleted chain gone from the state");
  });
});
