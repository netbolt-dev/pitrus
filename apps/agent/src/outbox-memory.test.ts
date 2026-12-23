// With the storage stalled, the agent holds in memory none of the segments waiting in its outbox: an upload reads its
// segment from the disk when its turn comes (review of S09, B3). Run with --expose-gc (vitest.config.ts).

import { randomBytes } from "node:crypto";

import { expect, it } from "vitest";

import type { DatabaseAccess, LogCapture, LogPosition, Segment } from "@pitrus/core";

import { eventually, Installation, TestEngine } from "./agent.test-support.js";
import type { PutOptions } from "./database-worker.js";

const SEGMENT_BYTES = 1024 * 1024;
const SEGMENTS = 150;

class BigSegments extends TestEngine {
  /** How many complete segments the agent asked past: it received each of them whole, and kept it in its outbox. */
  receivedWhole = 0;

  override capture(access: DatabaseAccess, from?: LogPosition): LogCapture {
    const inner = super.capture(access, from);
    const counted = () => {
      this.receivedWhole++;
    };
    async function* segments(): AsyncGenerator<Segment> {
      for await (const segment of inner.segments) {
        if (!segment.complete) {
          yield segment;
          continue;
        }
        await segment.content.cancel().catch(() => undefined);
        yield { ...segment, content: new Blob([randomBytes(SEGMENT_BYTES)]).stream() };
        // Asked for the next segment: the agent is done receiving this one.
        counted();
      }
    }
    return { segments: segments(), stop: () => inner.stop() };
  }
}

it("holds in memory no segment waiting for a stalled storage", { timeout: 120_000 }, async () => {
  const test = await Installation.create({ changesPerSegment: 1 });
  const engine = new BigSegments({ changesPerSegment: 1 });
  engine.addDatabase("db-host");
  // The installation's engine is replaced by one that gives segments of 1 MiB.
  Object.defineProperty(test, "engine", { value: engine });
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let stalled = false;
  const put = test.storage.put.bind(test.storage);
  test.storage.put = async (key: string, content: Uint8Array | ReadableStream<Uint8Array>, options?: PutOptions) => {
    if (stalled && key.includes("/log/")) {
      await gate;
      if (content instanceof ReadableStream) await content.cancel();
      throw new Error("The storage does not answer.");
    }
    return put(key, content, options);
  };
  // No limit on the outbox here: what the test measures is the memory, not the capture waiting.
  test.start(undefined, { outboxLimit: 10_000 });
  await eventually(async () => (await test.chains()).some((chain) => chain.backups.length > 0), "a backup");
  stalled = true;
  globalThis.gc?.();
  const before = process.memoryUsage().arrayBuffers;
  for (let i = 0; i < SEGMENTS; i++) {
    engine.database("db-host").write(new Date());
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  // Every segment written is received and kept in the outbox: no reading is left in flight, and only the uploads
  // stalled by the storage may hold theirs.
  await eventually(() => Promise.resolve(engine.receivedWhole >= SEGMENTS), "every segment in the outbox", 60_000);
  globalThis.gc?.();
  const after = process.memoryUsage().arrayBuffers;
  const heldMiB = Math.round((after - before) / SEGMENT_BYTES);
  release();
  await test.dispose();
  // An agent that reads a waiting segment from its outbox when its turn comes holds about uploadConcurrency of them.
  // Holding them would take about 150 MiB, all of them received at the measure, however slow the machine.
  expect(heldMiB).toBeLessThan(40);
});
