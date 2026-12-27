// The locks of the tools, in the git folder common to every checkout of the repository (`pitrus-live/`), never
// committed: all the trials of the machine see them, whichever checkout they run from.
// - A run holds its word (`s27`, `s27a`) from the global setup until its putting away is over: a second run of the
//   same prefix is refused, and so is a step's own run beside one of its lanes, which share names (src/step.ts). Its
//   file also notes the commits of the images it runs, which `clean` keeps while the run goes on (src/image.ts).
// - The creations of services with the member's key, the tools' deletions, and the changes of the member's list of
//   services go one at a time across the trials (`creationLock`): Dokploy rewrites that list whole at each creation
//   (ADR 0014, amendments of 2026-12-20), and the deletions follow, as a precaution.
// A process that dies leaves its lock, which the next taker removes once that process is gone.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { dokployLockName, processAlive, SHARED_LOCK_WAIT_MS, withFolderLock } from "@pitrus/platform-dokploy";

import { readTestAccess } from "./access.js";
import { overlapping, stepPrefix, stepWord } from "./step.js";

/** The folder of the tools in the git folder common to every checkout. */
export function liveFolder(): string {
  const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    encoding: "utf8",
  }).trim();
  return join(common, "pitrus-live");
}

/** The folder of the locks of the creations, given to the adapter and to apps/restore-cli too. */
export const creationLockFolder = (): string => join(liveFolder(), "locks");

let testDokploy: string | undefined;

/**
 * Runs `run` while no other trial of the machine creates or deletes a service, or changes the member's list, on the
 * test Dokploy, the adapter's creations included. Never nested: a holder that asks again waits for itself.
 */
export function oneAtATime<T>(run: () => Promise<T>): Promise<T> {
  testDokploy ??= readTestAccess().url;
  return withFolderLock(creationLockFolder(), dokployLockName(testDokploy), run, { timeoutMs: SHARED_LOCK_WAIT_MS });
}

/**
 * The word the trials of the interface share (`s16`, `s17`, `s18`, `s59`): one runs at a time on the machine,
 * whatever its prefix.
 */
const INTERFACE_TRIAL = "interface";

/** A run's file: a step's word, a lane's, or the trials of the interface. */
const RUN_FILE = /^(s\d{2}[a-z]?|interface)\.run$/u;

/** The folder of the runs' files. */
const runsFolder = (): string => join(liveFolder(), "runs");

/** A run going on: its process, and the commits of the images it noted. */
interface RunGoing {
  readonly pid: number;
  readonly images: readonly string[];
}

/** The runs that hold their word, with their process, those whose process is gone left out. */
function runsGoing(folder: string): Map<string, RunGoing> {
  const going = new Map<string, RunGoing>();
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return going;
  }
  for (const name of names) {
    const word = RUN_FILE.exec(name)?.[1];
    if (word === undefined) continue;
    let lines: string[];
    try {
      lines = readFileSync(join(folder, name), "utf8").split("\n");
    } catch {
      continue;
    }
    const pid = Number(lines[0]?.trim());
    const images = lines.flatMap((line) => /^image ([0-9a-f]{40})$/u.exec(line.trim())?.[1] ?? []);
    if (Number.isInteger(pid) && pid > 0 && processAlive(pid)) going.set(word, { pid, images });
  }
  return going;
}

/**
 * Notes in the file of the run going on (its word, from PITRUS_LIVE_PREFIX) the commit of an image it runs, so that
 * `clean` keeps that image while the run goes on. Without a run file, as for a tool run outside the trials, nothing.
 */
export function noteRunImage(revision: string, word = stepWord(stepPrefix()), folder = runsFolder()): void {
  const file = join(folder, `${word}.run`);
  if (existsSync(file)) appendFileSync(file, `\nimage ${revision}`);
}

/** The commits of the images that the runs going on noted. */
export function imagesInUse(folder = runsFolder()): Set<string> {
  return new Set([...runsGoing(folder).values()].flatMap((run) => run.images));
}

/**
 * Takes the lock of the trials of the interface for this process, and gives what lets it go. They run a Pitrus server
 * on localhost and name their agents alike: a second one is refused while one goes, `s16`, `s17`, `s18` or `s59`,
 * lane or not.
 */
export function holdInterfaceTrial(folder = join(liveFolder(), "interface-trials")): () => void {
  return holdRun(INTERFACE_TRIAL, folder);
}

/**
 * Takes a run's word for this process, and gives what lets it go. Refuses when a run of the same word, or of the
 * step's own prefix beside one of its lanes, is going in a living process; takes over a word whose process is gone.
 * Two runs that start together may both be refused: neither goes on, and either starts again.
 */
export function holdRun(word: string, folder = runsFolder()): () => void {
  mkdirSync(folder, { recursive: true });
  const mine = join(folder, `${word}.run`);
  const conflicts = (): string[] =>
    [...runsGoing(folder)]
      .filter(([other, run]) => overlapping(word, other) && run.pid !== process.pid)
      .map(([other, run]) => `${other} (process ${String(run.pid)})`);
  const before = conflicts();
  if (before.length > 0) throw new Error(`Another run is going: ${before.join(", ")}. This one does not start.`);
  writeFileSync(mine, String(process.pid));
  const after = conflicts();
  if (after.length > 0) {
    rmSync(mine, { force: true });
    throw new Error(`Another run started at the same time: ${after.join(", ")}. This one does not start.`);
  }
  return () => {
    let holder: string;
    try {
      holder = readFileSync(mine, "utf8").split("\n")[0]?.trim() ?? "";
    } catch {
      return;
    }
    if (Number(holder) === process.pid) rmSync(mine, { force: true });
  };
}
