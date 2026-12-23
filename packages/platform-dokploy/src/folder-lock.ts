// A lock shared by the processes of one machine, through a folder (ADR 0014, amendment of 2026-12-20, second part):
// the development tools run several trials at once against the same Dokploy with the same member's key, each in its
// own process, and their creations must go one at a time across them too. A lock is a folder created in the given
// folder, which only one process can create; it holds the process identifier of its holder and a token of the taking,
// and its holder removes it only while it holds its own token. A holder that died without letting go leaves its
// folder, which a next taker removes once that process is gone: one taker at a time, the one that creates the folder
// `<name>.lock.reclaim` beside it, which looks again before it removes anything (`reclaim`). The claim stays outside the
// lock's folder: an entry created in a folder makes it younger, and a lock its holder never wrote down is judged by
// its age.

import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** How a taker waits. */
export interface FolderLockOptions {
  /** How long it waits for a lock held, or one it cannot take over, before it fails. Ten minutes by default. */
  readonly timeoutMs?: number;
  /** How often it looks again. 50 milliseconds by default. */
  readonly pollMs?: number;
}

/**
 * How long the processes that share a lock folder wait for it: the development tools hold it around their deletions
 * too, each bounded at fifteen minutes, and a creation that waits costs a trial less than one that fails.
 */
export const SHARED_LOCK_WAIT_MS = 1_800_000;

/** How long a lock without its holder written down may stay before it is taken for abandoned. */
const UNWRITTEN_MS = 30_000;

const LOCK_NAME = /^[a-z0-9][a-z0-9-]*$/u;

/** The name of the lock of the creations on a Dokploy, from its address: the address itself never reaches the disk. */
export function dokployLockName(dokploy: string): string {
  const normalized = dokploy.trim().replace(/\/+$/u, "").toLowerCase();
  return `dokploy-${createHash("sha256").update(normalized).digest("hex").slice(0, 16)}`;
}

/** Whether a process of this machine is alive: one the caller may not signal is alive too. */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** The holder of a lock (or of its reclaim), if it wrote itself down. */
async function holderOf(path: string): Promise<number | undefined> {
  const text = await readFile(join(path, "pid"), "utf8").catch(() => "");
  const pid = Number(text.trim());
  return Number.isInteger(pid) && pid > 0 ? pid : undefined;
}

/** The token of the taking of a lock, if its holder wrote it. */
async function tokenOf(path: string): Promise<string | undefined> {
  const text = await readFile(join(path, "token"), "utf8").catch(() => "");
  return text === "" ? undefined : text;
}

/** Whether a lock (or its reclaim) was left by a process that is gone, or never written down long ago. */
async function abandoned(path: string): Promise<boolean> {
  const holder = await holderOf(path);
  if (holder !== undefined) return !processAlive(holder);
  const info = await stat(path).catch(() => undefined);
  return info !== undefined && Date.now() - info.mtimeMs > UNWRITTEN_MS;
}

/**
 * Removes a lock seen abandoned with the token `seen`, if it still is, and says whether it did. Only the taker that
 * creates the folder `<lock>.reclaim` beside it goes on, and it looks again: the lock may have been removed and taken
 * anew meanwhile, by a taker faster than this one, and a living lock is never removed. Nothing is written in the lock's
 * folder before it is moved aside, so that the look again sees its age as it was. A claim left by a taker that died is
 * removed for the next to try; the taker's own claim goes on every way out. Exported for the tests, which drive it step
 * by step.
 */
export async function reclaim(path: string, seen: string | undefined): Promise<boolean> {
  const claim = `${path}.reclaim`;
  try {
    await mkdir(claim);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST" && (await abandoned(claim))) {
      await rm(claim, { recursive: true, force: true });
    }
    return false;
  }
  try {
    await writeFile(join(claim, "pid"), String(process.pid));
    if ((await tokenOf(path)) !== seen || !(await abandoned(path))) return false;
    const aside = `${path}.abandoned-${randomBytes(6).toString("hex")}`;
    await rename(path, aside);
    await rm(aside, { recursive: true, force: true });
    return true;
  } catch {
    // Gone meanwhile, or refused (EACCES, for one): the caller looks again, waits for a lock still there, and fails at
    // its deadline.
    return false;
  } finally {
    await rm(claim, { recursive: true, force: true });
  }
}

/**
 * Runs `run` while this process holds the lock `name` of `folder`, which no other process of the machine holds at the
 * same time; waits for it, at most `timeoutMs`. Lets go even when `run` fails.
 */
export async function withFolderLock<T>(
  folder: string,
  name: string,
  run: () => Promise<T>,
  options: FolderLockOptions = {},
): Promise<T> {
  if (!LOCK_NAME.test(name)) throw new Error("A lock's name holds lower-case letters, digits and hyphens.");
  const path = join(folder, `${name}.lock`);
  await mkdir(folder, { recursive: true });
  const deadline = Date.now() + (options.timeoutMs ?? 600_000);
  for (;;) {
    try {
      await mkdir(path);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const seen = await tokenOf(path);
    // An abandoned lock is taken over, and the taker looks again at once. One still there (another taker's takeover
    // going on, a folder refused to this one) waits as a held one, and fails at the deadline instead of being tried
    // again without end.
    const left = await abandoned(path);
    if (left && (await reclaim(path, seen))) continue;
    if (Date.now() >= deadline) {
      const holder = await holderOf(path);
      throw new Error(
        left
          ? `The lock ${name} was left by a process that is gone, and could not be taken over.`
          : `The lock ${name} is still held${holder === undefined ? "" : ` by the process ${String(holder)}`}.`,
      );
    }
    await sleep(options.pollMs ?? 50);
  }
  const token = randomBytes(12).toString("hex");
  try {
    await writeFile(join(path, "token"), token);
    await writeFile(join(path, "pid"), String(process.pid));
    return await run();
  } finally {
    // Only its own lock: one that another taker removed for abandoned and took anew is that taker's.
    if ((await tokenOf(path)) === token) await rm(path, { recursive: true, force: true });
  }
}
