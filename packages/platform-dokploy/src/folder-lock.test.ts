import { chmod, mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { dokployLockName, processAlive, reclaim, withFolderLock } from "./folder-lock.js";

const folders: string[] = [];

async function folder(): Promise<string> {
  const made = await mkdtemp(join(tmpdir(), "pitrus-folder-lock-"));
  folders.push(made);
  return made;
}

afterEach(async () => {
  for (const made of folders.splice(0)) await rm(made, { recursive: true, force: true });
});

/**
 * The identifier of a process that is gone: above the highest a system gives (99 999 on macOS, 4 194 304 at most on
 * Linux), so that no process of a loaded machine takes it meanwhile, as one that exited could be given again.
 */
function deadProcess(): number {
  return 2 ** 31 - 1;
}

/** A lock left in `where` by the process `pid`, with the token `token`. */
async function leftLock(where: string, pid: number, token: string): Promise<string> {
  const path = join(where, "creations.lock");
  await mkdir(path);
  await writeFile(join(path, "token"), token);
  await writeFile(join(path, "pid"), String(pid));
  return path;
}

// Generous: on a loaded machine, many takers at once take seconds, and only a lock that is never let go takes longer.
const LOADED_MS = 60_000;

describe("a lock shared by the processes of a machine", () => {
  it("lets one holder in at a time, and lets go after a failure", async () => {
    const where = await folder();
    let inside = 0;
    let most = 0;
    const hold = (fail: boolean) =>
      withFolderLock(where, "creations", async () => {
        inside++;
        most = Math.max(most, inside);
        await new Promise((resolve) => setTimeout(resolve, 20));
        inside--;
        if (fail) throw new Error("failed inside");
      });
    const results = await Promise.allSettled([hold(false), hold(true), hold(false), hold(false)]);
    expect(most).toBe(1);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected", "fulfilled", "fulfilled"]);
    expect(await readdir(where)).toEqual([]);
  });

  it("takes over a lock whose holder is gone", async () => {
    const where = await folder();
    const pid = deadProcess();
    expect(processAlive(pid)).toBe(false);
    await mkdir(join(where, "creations.lock"));
    await writeFile(join(where, "creations.lock", "pid"), String(pid));
    await expect(withFolderLock(where, "creations", () => Promise.resolve("taken"))).resolves.toBe("taken");
    expect(await readdir(where)).toEqual([]);
  });

  it(
    "lets one taker only in when several take over the same abandoned lock at once",
    async () => {
      const where = await folder();
      const pid = deadProcess();
      let inside = 0;
      let most = 0;
      for (let round = 0; round < 20; round++) {
        await mkdir(join(where, "creations.lock"));
        await writeFile(join(where, "creations.lock", "pid"), String(pid));
        await Promise.all(
          Array.from({ length: 6 }, () =>
            withFolderLock(
              where,
              "creations",
              async () => {
                inside++;
                most = Math.max(most, inside);
                await new Promise((resolve) => setTimeout(resolve, 5));
                inside--;
              },
              { pollMs: 1 },
            ),
          ),
        );
      }
      expect(most).toBe(1);
      expect(await readdir(where)).toEqual([]);
    },
    LOADED_MS,
  );

  it("takes a lock it has just taken over, whatever its deadline", async () => {
    const where = await folder();
    await leftLock(where, deadProcess(), "left");
    await expect(withFolderLock(where, "creations", () => Promise.resolve("taken"), { timeoutMs: 0 })).resolves.toBe(
      "taken",
    );
    expect(await readdir(where)).toEqual([]);
  });

  it("takes over a lock whose holder died before it wrote itself down", async () => {
    const where = await folder();
    const path = join(where, "creations.lock");
    await mkdir(path);
    await writeFile(join(path, "token"), "never written down");
    // Older than a lock may stay without its holder: its age alone says it is abandoned.
    const old = new Date(Date.now() - 60_000);
    await utimes(path, old, old);
    await expect(withFolderLock(where, "creations", () => Promise.resolve("taken"), { pollMs: 1 })).resolves.toBe(
      "taken",
    );
    expect(await readdir(where)).toEqual([]);
  });

  it("takes over an abandoned lock whose taking over a taker that died left half done", async () => {
    const where = await folder();
    await leftLock(where, deadProcess(), "left");
    await mkdir(join(where, "creations.lock.reclaim"));
    await writeFile(join(where, "creations.lock.reclaim", "pid"), String(deadProcess()));
    await expect(withFolderLock(where, "creations", () => Promise.resolve("taken"), { pollMs: 1 })).resolves.toBe(
      "taken",
    );
    expect(await readdir(where)).toEqual([]);
  });

  it("removes the lock it reclaims only when it is still the abandoned one it saw", async () => {
    const where = await folder();
    // Taken anew by another taker meanwhile, and that one died too: another taking, which this reclaim leaves.
    const path = await leftLock(where, deadProcess(), "taken anew");
    expect(await reclaim(path, "seen")).toBe(false);
    expect(await readdir(where)).toEqual(["creations.lock"]);
    expect(await readdir(path)).toEqual(["pid", "token"]);
    // Taken anew by a living taker, with the same token as seen: still not abandoned, so left.
    await writeFile(join(path, "pid"), String(process.pid));
    expect(await reclaim(path, "taken anew")).toBe(false);
    expect(await readdir(where)).toEqual(["creations.lock"]);
    // Another taker's takeover going on: left to it.
    await writeFile(join(path, "pid"), String(deadProcess()));
    await mkdir(`${path}.reclaim`);
    await writeFile(join(`${path}.reclaim`, "pid"), String(process.pid));
    expect(await reclaim(path, "taken anew")).toBe(false);
    await rm(`${path}.reclaim`, { recursive: true });
    // Abandoned, as seen: removed, and the claim with it.
    expect(await reclaim(path, "taken anew")).toBe(true);
    expect(await readdir(where)).toEqual([]);
  });

  it("gives up a lock it cannot remove at its deadline, without leaving its reclaim", async (context) => {
    if (process.getuid?.() === 0) context.skip();
    const where = await folder();
    const path = await leftLock(where, deadProcess(), "left");
    // Its folder read-only: the lock cannot be moved aside.
    await chmod(where, 0o555);
    try {
      await expect(
        withFolderLock(where, "creations", () => Promise.resolve(), { timeoutMs: 200, pollMs: 20 }),
      ).rejects.toThrow("The lock creations was left by a process that is gone, and could not be taken over.");
      expect(await readdir(path)).toEqual(["pid", "token"]);
      expect(await readdir(where)).toEqual(["creations.lock"]);
    } finally {
      await chmod(where, 0o755);
    }
  });

  it("lets go only of its own lock", async () => {
    const where = await folder();
    await withFolderLock(where, "creations", async () => {
      // Another holder's lock in its place, as after a taker wrongly took it over: the first leaves it.
      await writeFile(join(where, "creations.lock", "token"), "another holder's");
    });
    expect(await readdir(where)).toEqual(["creations.lock"]);
  });

  it("waits for a living holder, then fails naming it", async () => {
    const where = await folder();
    await mkdir(join(where, "creations.lock"));
    await writeFile(join(where, "creations.lock", "pid"), String(process.pid));
    await expect(
      withFolderLock(where, "creations", () => Promise.resolve(), { timeoutMs: 200, pollMs: 20 }),
    ).rejects.toThrow(`The lock creations is still held by the process ${String(process.pid)}.`);
  });

  it("names the lock of a Dokploy without its address", () => {
    const name = dokployLockName("https://dokploy.example.invalid/");
    expect(name).toBe(dokployLockName("https://Dokploy.example.invalid"));
    expect(name).toMatch(/^dokploy-[0-9a-f]{16}$/u);
    expect(name).not.toContain("example");
  });
});
