// The owners Pitrus gives the services it creates in a trial: its interface names an agent by ten letters and digits
// (`agent-…` before 23/12/2026) and its server a procedure `i…`, `a…` or `d…`, by chance, and it derives the names of
// their services from them (`pitrus-agent-…`, `pitrus-<purpose>-<procedure>…`), without the step's prefix. The trial writes each owner down before any request
// that may create a service under it, in a file of the repository's git folder, shared by its checkouts and never
// committed; the global setup deletes the services of the owners written there, even after a trial that died, and
// forgets them once the whole putting away succeeded (live/global-setup.ts).
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { ofTheStep } from "./step.js";

/** An owner Pitrus gives: lower-case letters and digits, in parts joined by single hyphens. */
const OWNER = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** The file of a step's owners, `pitrus-live/<step>-owners` in the git folder common to every checkout. */
export function ownersFile(step: string): string {
  const common = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    encoding: "utf8",
  }).trim();
  return join(common, "pitrus-live", `${step}-owners`);
}

/** The owners written in a file, each once; none when it does not exist. */
export function readOwners(file: string): string[] {
  if (!existsSync(file)) return [];
  return [
    ...new Set(
      readFileSync(file, "utf8")
        .split("\n")
        .filter((line) => OWNER.test(line)),
    ),
  ];
}

/** Writes owners down, those not already written, before anything is created under them. */
export function writeOwners(file: string, owners: readonly string[]): void {
  const known = new Set(readOwners(file));
  const added = [...new Set(owners)].filter((owner) => OWNER.test(owner) && !known.has(owner));
  if (added.length === 0) return;
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, added.map((owner) => `${owner}\n`).join(""));
}

/** Forgets the owners of a file, once their services are deleted. */
export function forgetOwners(file: string): void {
  rmSync(file, { force: true });
}

/** The owners a request to Pitrus's API names in its path: an agent's or a procedure's identifier. */
export function ownersInPath(path: string): string[] {
  const named = /^\/api\/(?:agents|procedures)\/([^/]+)/u.exec(path)?.[1];
  return named !== undefined && OWNER.test(named) ? [named] : [];
}

/** Whether a name is one Pitrus derives for one of the owners: `pitrus-<purpose>-<owner>[-<detail>][--<word>]`. */
export function ofTheOwners(name: string, owners: readonly string[]): boolean {
  return owners.some((owner) => new RegExp(`^pitrus-[a-z0-9]+-${owner}(?:-|$)`, "u").test(name));
}

/**
 * Whether a trial puts a service away: new since the trial started (not among the names it found then), and named for
 * the step or for an owner the trial wrote down. A service a neighbouring trial created meanwhile is never one of them.
 */
export function createdByTheTrial(
  name: string,
  before: { has(name: string): boolean },
  prefix: string,
  owners: readonly string[],
): boolean {
  return !before.has(name) && (ofTheStep(name, prefix) || ofTheOwners(name, owners));
}
