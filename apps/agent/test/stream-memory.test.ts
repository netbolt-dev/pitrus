// The agent encrypts backups of several gigabytes: memory must not grow with the size of the stream. A child process
// with a heap of 16 MiB encrypts then decrypts a stream larger than all the memory it may hold. The heap limit does
// not bound the memory of buffers, which live outside the heap: the test bounds the resident memory as well, and
// checks that it does not grow with the stream.
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { describe, expect, it } from "vitest";

const MIB = 1024 * 1024;
const HEAP_LIMIT_MIB = 16;
// Measured with Node.js 26.15.1, for streams of 8 and 256 MiB alike: 108 to 120 MiB on macOS, 94 to 100 MiB on Linux
// (arm64, in a container of the agent's image).
const RESIDENT_LIMIT = 160 * MIB;
const LARGE_STREAM = 256 * MIB;
const SMALL_STREAM = 8 * MIB;
// What the resident memory may grow by between the small and the large stream: noise of the allocator, far below
// the 248 MiB that separate them.
const RESIDENT_GROWTH_LIMIT = 48 * MIB;

interface Report {
  readonly bytes: number;
  readonly sameContent: boolean;
  readonly maxResidentBytes: number;
}

const child = fileURLToPath(new URL("stream-memory.child.ts", import.meta.url));

async function roundTrip(size: number): Promise<Report> {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [`--max-old-space-size=${String(HEAP_LIMIT_MIB)}`, child, String(size)],
    { encoding: "utf8" },
  );
  return JSON.parse(stdout) as Report;
}

describe("stream encryption in the agent", () => {
  it("encrypts and decrypts a stream larger than the memory of the process", async () => {
    const [small, large] = await Promise.all([roundTrip(SMALL_STREAM), roundTrip(LARGE_STREAM)]);

    expect(large.bytes).toBe(LARGE_STREAM);
    expect(large.sameContent).toBe(true);
    expect(large.maxResidentBytes).toBeLessThan(RESIDENT_LIMIT);
    expect(RESIDENT_LIMIT).toBeLessThan(LARGE_STREAM);

    expect(small.sameContent).toBe(true);
    expect(large.maxResidentBytes - small.maxResidentBytes).toBeLessThan(RESIDENT_GROWTH_LIMIT);
  }, 60_000);
});
