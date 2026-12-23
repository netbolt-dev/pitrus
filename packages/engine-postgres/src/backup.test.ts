import { gunzipSync } from "node:zlib";

import { type DatabaseAccess, Secret } from "@pitrus/core";
import { describe, expect, it } from "vitest";

import { manifestRange, takeBackup, TarWatcher } from "./backup.js";
import { ToolError, type ToolExit, type ToolRunner } from "./tools.js";

function header(name: string, size: number): Uint8Array {
  const block = new Uint8Array(512);
  block.set(new TextEncoder().encode(name), 0);
  block.set(new TextEncoder().encode(`${size.toString(8).padStart(11, "0")}\0`), 124);
  block[156] = "0".charCodeAt(0);
  block.set(new TextEncoder().encode("ustar\0"), 257);
  return block;
}

function member(name: string, content: Uint8Array): Uint8Array[] {
  const padding = (512 - (content.length % 512)) % 512;
  return [header(name, content.length), content, new Uint8Array(padding)];
}

const MANIFEST = JSON.stringify({
  "PostgreSQL-Backup-Manifest-Version": 2,
  "WAL-Ranges": [{ Timeline: 1, "Start-LSN": "0/2000028", "End-LSN": "0/2000158" }],
});

describe("the tar watcher", () => {
  it("keeps the manifest of a backup's tar stream, however the stream is cut", () => {
    const parts = [
      ...member("PG_VERSION", new TextEncoder().encode("17\n")),
      ...member("base/1/1259", new Uint8Array(3000).fill(7)),
      ...member("backup_manifest", new TextEncoder().encode(MANIFEST)),
      new Uint8Array(1024),
    ];
    const stream = Buffer.concat(parts);
    for (const size of [1, 7, 512, 4096, stream.length]) {
      const watcher = new TarWatcher();
      for (let offset = 0; offset < stream.length; offset += size) {
        watcher.push(stream.subarray(offset, offset + size));
      }
      expect(watcher.ended).toBe(true);
      expect(new TextDecoder().decode(watcher.manifest)).toBe(MANIFEST);
    }
  });

  it("reads where a backup starts and where it is consistent", () => {
    expect(manifestRange(new TextEncoder().encode(MANIFEST))).toEqual({
      timeline: 1,
      start: 0x2000028n,
      end: 0x2000158n,
    });
    expect(() => manifestRange(new TextEncoder().encode("{}"))).toThrow();
  });
});

const PASSWORD = "a-password-of-the-replication-account";
const ACCESS: DatabaseAccess = { host: "db", port: 5432, account: "pitrus", password: Secret.of(PASSWORD) };
const CHUNK = 64 * 1024;

/** A tar of several megabytes, the manifest last, as pg_basebackup writes it, or cut before its end blocks. */
function largeTar(megabytes: number, ended = true): Uint8Array {
  return Buffer.concat([
    ...member("PG_VERSION", new TextEncoder().encode("17\n")),
    ...member("base/1/1259", new Uint8Array(megabytes * 1024 * 1024).fill(7)),
    ...member("backup_manifest", new TextEncoder().encode(MANIFEST)),
    ...(ended ? [new Uint8Array(1024)] : []),
  ]);
}

/**
 * Tools that answer IDENTIFY_SYSTEM, and a pg_basebackup that has written its whole output into the pipe and exited
 * before anyone read it, as a real one does once its output fits in the buffers between it and its reader.
 */
function exitedTools(output: Uint8Array, exit: ToolExit): ToolRunner {
  return (tool) => {
    if (tool === "psql") {
      return {
        stdout: new Response("7000000000000000001|1|0/3000000|\n16MB\n170004\n").body ?? new ReadableStream(),
        exit: Promise.resolve({ code: 0, stderr: "" }),
        interrupt: () => undefined,
      };
    }
    const stdout = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          for (let offset = 0; offset < output.length; offset += CHUNK) {
            controller.enqueue(output.subarray(offset, offset + CHUNK));
          }
          controller.close();
        },
      },
      { highWaterMark: Number.POSITIVE_INFINITY },
    );
    return { stdout, exit: Promise.resolve(exit), interrupt: () => undefined };
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("a backup", () => {
  it("finds the manifest of a large tar once read to the end, though pg_basebackup exited long before", async () => {
    const tar = largeTar(4);
    const backup = takeBackup(ACCESS, "full", undefined, {
      tools: exitedTools(tar, { code: 0, stderr: "" }),
      spoolPath: undefined,
      checkpoint: "fast",
      compressionLevel: 1,
    });
    // A reader slow at first, then as fast as it can.
    const reader = backup.content.getReader();
    const parts: Uint8Array[] = [];
    for (let read = 0; ; read++) {
      if (read < 5) await sleep(50);
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
    }
    const bounds = await backup.bounds;
    expect(bounds.start).toBe("7000000000000000001/1/0/02000028");
    expect(bounds.end).toBe("7000000000000000001/1/0/02000158");
    expect(new TextDecoder().decode(bounds.basis)).toBe(MANIFEST);
    expect(gunzipSync(Buffer.concat(parts)).equals(Buffer.from(tar))).toBe(true);
  });

  it("fails when the archive stops after its manifest, before its end blocks", async () => {
    const backup = takeBackup(ACCESS, "full", undefined, {
      tools: exitedTools(largeTar(1, false), { code: 0, stderr: "" }),
      spoolPath: undefined,
      checkpoint: "fast",
      compressionLevel: 1,
    });
    await expect(new Response(backup.content).arrayBuffer()).rejects.toThrow(/before the end of its archive/u);
    await expect(backup.bounds).rejects.toThrow(/before the end of its archive/u);
  });

  it("fails with the tool's exit code and standard error, the password masked", async () => {
    const backup = takeBackup(ACCESS, "full", undefined, {
      tools: exitedTools(largeTar(1), { code: 1, stderr: `pg_basebackup: error: something with ${PASSWORD} in it` }),
      spoolPath: undefined,
      checkpoint: "fast",
      compressionLevel: 1,
    });
    await expect(new Response(backup.content).arrayBuffer()).rejects.toThrow(ToolError);
    const error = await backup.bounds.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ToolError);
    expect((error as ToolError).code).toBe(1);
    expect((error as ToolError).message).toContain("exited with code 1: pg_basebackup: error: something with");
    expect((error as ToolError).message).not.toContain(PASSWORD);
  });

  it("stops pg_basebackup when the backup is cancelled before the tool started, as a stop of the agent does", async () => {
    let answer: () => void = () => undefined;
    const identified = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const started: string[] = [];
    const interrupted: string[] = [];
    const tools: ToolRunner = (tool) => {
      started.push(tool);
      if (tool === "psql") {
        return {
          // IDENTIFY_SYSTEM answers late, as on a loaded machine: the cancellation comes first.
          stdout: new ReadableStream<Uint8Array>({
            async start(controller) {
              await identified;
              controller.enqueue(new TextEncoder().encode("7000000000000000001|1|0/3000000|\n16MB\n170004\n"));
              controller.close();
            },
          }),
          exit: identified.then(() => ({ code: 0, stderr: "" })),
          interrupt: () => undefined,
        };
      }
      // A pg_basebackup that writes nothing until it is interrupted, as one waiting for its checkpoint.
      let stop: () => void = () => undefined;
      const stopped = new Promise<void>((resolve) => {
        stop = resolve;
      });
      return {
        stdout: new ReadableStream<Uint8Array>({
          async start(controller) {
            await stopped;
            controller.close();
          },
        }),
        exit: stopped.then(() => ({ code: 143, stderr: "" })),
        interrupt: () => {
          interrupted.push(tool);
          stop();
        },
      };
    };
    const backup = takeBackup(ACCESS, "full", undefined, {
      tools,
      spoolPath: undefined,
      checkpoint: "spread",
      compressionLevel: 1,
    });
    const cancelled = backup.content.cancel(new Error("The agent stops."));
    answer();
    await cancelled;
    await expect(backup.bounds).rejects.toThrow(/cancelled/u);
    // No pg_basebackup is left running: none started, or each was interrupted.
    await sleep(50);
    expect(started.filter((tool) => tool === "pg_basebackup")).toEqual(interrupted);
  });
});
