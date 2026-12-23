// After lost log, the full backup waits for the first segment of the capture started after the recovery: a segment of
// the old capture, still being read when the loss is seen, never lets it start before (review of S09, C1).

import { expect, it } from "vitest";

import type { Backup, BackupBounds, BackupKind, DatabaseAccess, LogCapture, LogPosition, Segment } from "@pitrus/core";

import { eventually, Installation, TestEngine } from "./agent.test-support.js";

class Recording extends TestEngine {
  captures = 0;
  /** The number of each capture that gave at least one segment. */
  readonly gave = new Set<number>();
  /** For each backup: how many captures existed, and whether the latest had given a segment. */
  readonly backups: { captures: number; latestGave: boolean }[] = [];
  /** Set to make the next complete segment slow to read, and to learn when its reading starts. */
  slowNext: (() => void) | undefined;

  override capture(access: DatabaseAccess, from?: LogPosition): LogCapture {
    const number = ++this.captures;
    const inner = super.capture(access, from);
    const gave = this.gave;
    const takeSlow = (): (() => void) | undefined => {
      const slow = this.slowNext;
      this.slowNext = undefined;
      return slow;
    };
    async function* segments(): AsyncGenerator<Segment> {
      // A capture takes time to start, as pg_receivewal creating its slot: the first one is already running.
      if (number > 1) await new Promise((resolve) => setTimeout(resolve, 500));
      for await (const segment of inner.segments) {
        gave.add(number);
        const slow = segment.complete ? takeSlow() : undefined;
        if (slow === undefined) {
          yield segment;
          continue;
        }
        const reader = segment.content.getReader();
        yield {
          ...segment,
          content: new ReadableStream<Uint8Array>({
            async pull(controller) {
              slow();
              await new Promise((resolve) => setTimeout(resolve, 300));
              const { done, value } = await reader.read();
              if (done) controller.close();
              else controller.enqueue(value);
            },
          }),
        };
      }
    }
    return { segments: segments(), stop: () => inner.stop() };
  }

  override backup(access: DatabaseAccess, kind: BackupKind, previous?: BackupBounds): Backup {
    this.backups.push({ captures: this.captures, latestGave: this.gave.has(this.captures) });
    return super.backup(access, kind, previous);
  }
}

it("starts the full backup after lost log only once the new capture gave a segment", { timeout: 30_000 }, async () => {
  const test = await Installation.create({ changesPerSegment: 1 });
  const engine = new Recording({ changesPerSegment: 1 });
  engine.addDatabase("db-host");
  Object.defineProperty(test, "engine", { value: engine });
  test.start();
  await eventually(async () => (await test.chains()).some((chain) => chain.backups.length > 0), "a backup");
  const backupsBefore = engine.backups.length;
  const capturesBefore = engine.captures;
  // The database drops log while a complete segment is being read: the capture gives what it still holds, then fails.
  engine.slowNext = () => {
    engine.database("db-host").dropHeldLog();
  };
  engine.database("db-host").write(new Date());
  // Once the loss is cleared, the database writes again: the new capture holds the log from there.
  await eventually(() => engine.cleared > 0, "the loss cleared");
  engine.database("db-host").write(new Date());
  await eventually(() => engine.backups.length > backupsBefore, "the full backup after the loss");
  const backup = engine.backups[backupsBefore];
  await test.dispose();
  // The backup must wait for a capture started after the recovery, which gave a segment.
  expect(backup?.captures).toBeGreaterThan(capturesBefore);
  expect(backup?.latestGave).toBe(true);
});
