// Killed after the older chain's closing part, before the newer chain's next part, the agent never writes again, at its
// next start, an object the closed index lists (review of S09, B4).

import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { expect, it } from "vitest";

import type { DatabaseAccess, LogCapture, LogPosition, Segment } from "@pitrus/core";

import { eventually, Installation } from "./agent.test-support.js";
import type { PutOptions } from "./database-worker.js";

/** The number in a segment's name, or in the key of its object. */
function segmentNumber(name: string): number {
  const match = /segment-(\d+)/u.exec(name);
  if (match?.[1] === undefined) throw new Error(`No segment number in ${name}`);
  return Number(match[1]);
}

/**
 * The older chain A lists the log up to the end of the newer chain B's full backup, and closes at once; B lists what
 * follows at its next part. The agent is killed in between, then starts again. Given `regive`, the capture gives the
 * lineage again from its start at that start, as the engine seam allows. Given `afterClose`, a segment is written
 * after A's closing part and before B's next one: at the kill, no chain lists it, and writing it again at the next
 * start is right. Without it, such a segment may still come, from the log written while A closes.
 */
async function killedBetweenParts(regive: boolean, afterClose = false): Promise<void> {
  const test = await Installation.create({ changesPerSegment: 1 });
  const writes = new Map<string, number>();
  const put = test.storage.put.bind(test.storage);
  let uploading = 0;
  let slowBackup = false;
  let backupStarted: () => void = () => undefined;
  const backupRuns = new Promise<void>((resolve) => {
    backupStarted = resolve;
  });
  let endBackup: () => void = () => undefined;
  const backupEnds = new Promise<void>((resolve) => {
    endBackup = resolve;
  });
  // Once set, the index parts of every chain but this one fail: the newer chain lists nothing more before the kill.
  let partsOnlyOf: string | undefined;
  test.storage.put = async (key: string, content: Uint8Array | ReadableStream<Uint8Array>, options?: PutOptions) => {
    if (slowBackup && key.endsWith("backup-0")) {
      // The backup runs until the log written meanwhile is uploaded: it is listed by both chains.
      backupStarted();
      await backupEnds;
    }
    if (partsOnlyOf !== undefined && key.includes("/index/") && !key.includes(`/chains/${partsOnlyOf}/`)) {
      if (content instanceof ReadableStream) await content.cancel();
      throw new Error("The storage does not answer.");
    }
    uploading++;
    try {
      await put(key, content, options);
      writes.set(key, (writes.get(key) ?? 0) + 1);
    } finally {
      uploading--;
    }
  };
  // The number of the last complete segment the agent read past in the capture given again, after the restart: it
  // asked for the next one, so that it is done with this one.
  let readPast = -1;
  const capture = test.engine.capture.bind(test.engine);
  test.engine.capture = (access: DatabaseAccess, from?: LogPosition): LogCapture => {
    const inner = capture(access, from);
    async function* segments(): AsyncGenerator<Segment> {
      for await (const segment of inner.segments) {
        yield segment;
        if (segment.complete) readPast = Math.max(readPast, segmentNumber(segment.name));
      }
    }
    return { ...inner, segments: segments() };
  };
  const outboxEmpty = async () => {
    const databases = join(test.dataPath, "databases");
    for (const database of await readdir(databases)) {
      const files = await readdir(join(databases, database, "outbox")).catch(() => []);
      if (files.some((file) => file.endsWith(".content"))) return false;
    }
    return true;
  };
  const logKeys = () => [...writes.keys()].filter((key) => key.includes("/log/") && !key.includes(".current-"));
  const listedKeys = async () =>
    new Set((await test.chains()).flatMap((chain) => chain.segments.map((segment) => segment.object.key)));
  // Parts a few seconds apart, as a minute apart in production: the part that closes a chain is written at once.
  const timing = { indexPartEvery: 3000 };
  test.start(undefined, timing);
  await eventually(async () => (await test.chains()).some((chain) => chain.backups.length > 0), "chain A");
  await test.write(2);
  await eventually(async () => (await test.chains())[0]?.segments.length === 2, "two segments listed", 15_000);
  await test.stop();

  // A full backup starts chain B; the next segment reaches the end of B's backup: A lists it and closes at once, B
  // lists it at its next part. The agent is killed in between.
  slowBackup = true;
  test.start(test.settings({ fullBackupRequest: "r1" }), timing);
  await backupRuns;
  const written = logKeys().length;
  await test.write(2);
  // The full backup ends once the agent wrote the log written meanwhile: A lists it, encrypted for B, then closes.
  await eventually(() => Promise.resolve(logKeys().length >= written + 2), "the log written during the backup", 15_000);
  endBackup();
  await eventually(async () => (await test.chains())[0]?.closed === true, "chain A closed", 15_000);
  partsOnlyOf = (await test.chains())[0]?.chain;
  if (afterClose) {
    await test.write(1);
    await eventually(
      async () => {
        const listed = await listedKeys();
        return logKeys().some((key) => !listed.has(key));
      },
      "a segment no chain lists yet",
      15_000,
    );
  }
  await test.kill();
  partsOnlyOf = undefined;
  expect((await test.verify()).issues).toEqual([]);
  // The closed chain lists log encrypted for the newer one: the objects whose writing again the test looks for.
  const [older, newer] = await test.chains();
  expect(older?.segments.some((segment) => segment.object.key.endsWith(`.${newer?.chain ?? "none"}`))).toBe(true);
  const lastListed = (await test.chains())[0]?.segments.filter((segment) => segment.complete).at(-1);
  const listed = lastListed?.end;
  // What the chains list at the kill: none of it may be written again.
  const listedAtKill = await listedKeys();
  const unlistedAtKill = logKeys().filter((key) => !listedAtKill.has(key));
  if (afterClose) expect(unlistedAtKill).not.toEqual([]);

  // The restarted agent is done once its outbox and its uploads are empty: what it kept there at the kill, it wrote
  // and had listed, or let go. Given the lineage again, it is done once it also read the capture past the last segment
  // written at the kill. Without it, the capture starts after the last segment the agent kept, listed or in its outbox:
  // it reads nothing of it again.
  const lastWritten = Math.max(...logKeys().map(segmentNumber));
  const starts = test.engine.captureStarts.length;
  test.engine.regiveFromStart = regive;
  readPast = regive ? -1 : lastWritten;
  test.start(test.settings({ fullBackupRequest: "r1" }), timing);
  await eventually(
    async () =>
      test.engine.captureStarts.length > starts && readPast >= lastWritten && uploading === 0 && (await outboxEmpty()),
    "the restarted agent done with the log written before the kill",
    20_000,
  );
  await test.stop();
  // The capture resumes from the last segment a chain listed, the closed one included.
  const from = test.engine.captureStarts[starts];
  expect(listed).toBeDefined();
  if (!regive) {
    expect(from !== undefined && listed !== undefined && test.engine.compare(from, listed) >= 0).toBe(true);
  }
  const twice = [...writes].filter(([key, count]) => listedAtKill.has(key) && count > 1);
  const issues = (await test.verify()).issues;
  await test.dispose();
  expect(twice).toEqual([]);
  expect(issues).toEqual([]);
}

it("resumes the capture from the last segment a closed chain lists, after a kill", { timeout: 60_000 }, async () => {
  await killedBetweenParts(false);
});

it(
  "never writes again an object a closed chain lists, when the capture gives it again",
  { timeout: 60_000 },
  async () => {
    await killedBetweenParts(true);
  },
);

it(
  "never writes again a listed object, when a segment no chain lists yet comes before the kill",
  { timeout: 60_000 },
  async () => {
    await killedBetweenParts(true, true);
  },
);
