// A chain lists its log in the order received, whatever the order in which its uploads end:
// - the log held for a chain's first full backup goes before what the capture gives while it is released (review of
//   S11: a chain listed a version of a segment before the complete one before it);
// - an upload abandoned as the agent stops goes before what was uploaded after it, at the next start.

import { afterEach, expect, it, vi } from "vitest";

import type { Backup, BackupBounds, BackupKind, ChainIndex, DatabaseAccess } from "@pitrus/core";

import { eventually, Installation, TestEngine } from "./agent.test-support.js";
import { DatabaseStore } from "./local-store.js";

/** An engine whose backups wait, once their content is asked for, until the test lets them end. */
class GatedEngine extends TestEngine {
  readonly started: number[] = [];
  #open: () => void = () => undefined;
  readonly #opened = new Promise<void>((resolve) => {
    this.#open = resolve;
  });

  open(): void {
    this.#open();
  }

  override backup(access: DatabaseAccess, kind: BackupKind, previous?: BackupBounds): Backup {
    this.started.push(this.database(access.host).changes.length);
    const inner = super.backup(access, kind, previous);
    const reader = inner.content.getReader();
    const opened = this.#opened;
    const content = new ReadableStream<Uint8Array>({
      async pull(controller) {
        await opened;
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      },
    });
    return { ...inner, content };
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

/** The names of a chain's segments, as its index lists them. */
function names(chain: ChainIndex | undefined): string[] {
  return chain?.segments.map((segment) => segment.name) ?? [];
}

/** The name the test engine gives a segment. */
function segmentName(index: number): string {
  return `segment-${String(index).padStart(12, "0")}`;
}

it(
  "lists the log held for the first full backup before what the capture gives meanwhile",
  { timeout: 30_000 },
  async () => {
    const test = await Installation.create({ changesPerSegment: 2 });
    const engine = new GatedEngine({ changesPerSegment: 2 });
    engine.addDatabase("db-host");
    Object.defineProperty(test, "engine", { value: engine });
    // Forgetting a segment of the outbox takes the time of a few ticks, as a disk under load does.
    const forget = Object.getOwnPropertyDescriptor(DatabaseStore.prototype, "forget")?.value as DatabaseStore["forget"];
    vi.spyOn(DatabaseStore.prototype, "forget").mockImplementation(async function (this: DatabaseStore, segment) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return forget.call(this, segment);
    });

    // segment-0 is complete before the full backup starts: it ends at the backup's start, and is not needed.
    await test.write(2);
    test.start();
    await eventually(() => engine.started.length > 0, "the full backup to start");
    expect(engine.started[0]).toBe(2);
    // While the backup runs, segment-1 completes and segment-2 starts: both wait for the chain.
    await test.write(3);
    await new Promise((resolve) => setTimeout(resolve, 200));
    engine.open();

    const chain = await eventually(async () => {
      const found = (await test.chains())[0];
      const names = found?.segments.map((segment) => segment.name) ?? [];
      return names.includes("segment-000000000001") && names.includes("segment-000000000002") ? found : undefined;
    }, "the chain to list segment-1 and segment-2");
    await test.dispose();

    expect(chain.segments.map((segment) => segment.name)).toEqual(["segment-000000000001", "segment-000000000002"]);
  },
);

it("lists an upload abandoned as the agent stops before what was uploaded after it", { timeout: 30_000 }, async () => {
  const test = await Installation.create({ changesPerSegment: 2 });
  test.start();
  await eventually(async () => (await test.chains())[0]?.backups.length === 1, "the full backup");
  await test.write(2);
  // The next segment's uploads fail, complete or current, while the one after it goes up.
  const failing = Math.floor(test.database.changes.length / 2);
  test.storage.failingKeys = new RegExp(`/${segmentName(failing)}\\.`, "u");
  await test.write(4);
  const later = `${segmentName(failing + 1)}.`;
  await eventually(async () => {
    for await (const key of test.storage.list("")) {
      if (key.includes(later) && !key.includes(".current-")) return true;
    }
    return false;
  }, "the segment after the failing one to go up");
  await test.stop();

  test.storage.failingKeys = undefined;
  test.start();
  await test.write(2);
  const chain = await eventually(async () => {
    const found = (await test.chains())[0];
    const listed = found?.segments.filter((segment) => segment.complete).map((segment) => segment.name) ?? [];
    return listed.includes(segmentName(failing)) && listed.includes(segmentName(failing + 1)) ? found : undefined;
  }, "the chain to list both segments");
  await test.dispose();

  expect(names(chain)).toEqual([...names(chain)].sort());
});
