// `pnpm --filter @pitrus/live trial-needed`: whether the next version is played on the test Dokploy before its release,
// or whether the CI is enough (docs/adr/0041, second amendment of 2026-12-24). It reads what changed between the last
// version and the current commit, and prints the answer, which release.yml writes on the release pull request. It
// imports nothing of the workspace: the workflow runs it with Node.js alone, before any installation.
import { execFileSync } from "node:child_process";

/** What a backup or a restore goes through: the packages, the agent, the server, the keys, the template. */
const GONE_THROUGH = ["packages/", "apps/agent/", "apps/server/", "apps/web/src/keys/", "catalog/dokploy/blueprints/"];

/** What these folders hold and no installation runs: tests, tools, documentation, the logo. */
const NEVER_INSTALLED = [
  /\.(?:test|test-support)\.ts$/u,
  /\.(?:md|svg)$/u,
  /^(?:apps|packages)\/[^/]+\/(?:bench|live|scripts|test)\//u,
  /\/(?:vitest|drizzle)[^/]*\.config\.ts$/u,
  // The server's development entry, for the end-to-end tests of the interface.
  /^apps\/server\/(?:src\/e2e\.ts|tsconfig\.e2e\.json)$/u,
];

/** The code of the switchovers, by the name of its files. */
const SWITCHOVER = /copy-back|repoint|switchover/u;

/** A file that changed, with its text before and after; none where it does not exist. */
export interface Change {
  readonly path: string;
  readonly before: string | undefined;
  readonly after: string | undefined;
}

/**
 * What counts in a file. Of a package.json, the dependencies an installation runs. Of the template, everything but its
 * comments and the version it installs, which each release writes there once it is published.
 */
function whatCounts(path: string, text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  if (path.endsWith("/package.json")) {
    return JSON.stringify((JSON.parse(text) as { dependencies?: unknown }).dependencies);
  }
  if (path.startsWith("catalog/")) {
    return text
      .replace(/^\s*#.*\n/gmu, "")
      .replace(/(\/pitrus-server):\S+/gu, "$1")
      .replace(/^(\s*"version": ).*$/gmu, "$1");
  }
  return text;
}

/** Whether a path is one a backup or a restore goes through. */
export function goneThrough(path: string): boolean {
  return GONE_THROUGH.some((folder) => path.startsWith(folder)) && !NEVER_INSTALLED.some((never) => never.test(path));
}

/** The files that ask for a trial, among those that changed. */
export function asksForTrial(changes: readonly Change[]): string[] {
  return changes
    .filter(({ path, before, after }) => goneThrough(path) && whatCounts(path, before) !== whatCounts(path, after))
    .map(({ path }) => path);
}

/** Files named in the answer: past them, their number is enough. */
const SHOWN = 15;

/** The answer, in Markdown. */
export function answer(version: string, files: readonly string[]): string {
  if (files.length === 0) {
    return [
      "**No trial on the test Dokploy: the CI is enough.**",
      "",
      `Nothing a backup or a restore goes through has changed since ${version} (docs/adr/0041).`,
    ].join("\n");
  }
  const phases = files.some((file) => SWITCHOVER.test(file)) ? "restore,copy-back,repoint" : "restore";
  return [
    "**A trial on the test Dokploy is needed before this release, once, on its last commit.**",
    "",
    "```sh",
    `PITRUS_LIVE_ONLY=${phases} pnpm --filter @pitrus/live journeys`,
    "```",
    "",
    `What a backup or a restore goes through has changed since ${version} (docs/adr/0041):`,
    "",
    ...files.slice(0, SHOWN).map((file) => `- \`${file}\``),
    ...(files.length > SHOWN ? [`- and ${String(files.length - SHOWN)} more`] : []),
  ].join("\n");
}

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

/** What changed between two commits, a renamed file under its two names. */
function changesBetween(from: string, to: string): Change[] {
  const paths = (filter: string): string[] =>
    git("diff", "--name-only", "--no-renames", "-z", `--diff-filter=${filter}`, from, to, "--", ":/")
      .split("\0")
      .filter((path) => path.length > 0);
  const [added, deleted] = [new Set(paths("A")), new Set(paths("D"))];
  return paths("ADMT")
    .filter(goneThrough)
    .map((path) => ({
      path,
      before: added.has(path) ? undefined : git("show", `${from}:${path}`),
      after: deleted.has(path) ? undefined : git("show", `${to}:${path}`),
    }));
}

if (import.meta.main) {
  const version = git("describe", "--tags", "--abbrev=0", "--match", "v*").trim();
  console.log(answer(version, asksForTrial(changesBetween(version, "HEAD"))));
}
