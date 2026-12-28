// Which of the long tests a run of the CI plays (docs/adr/0060): on a pull request, those of what it touches, and
// PostgreSQL 15 and 19 alone; elsewhere, all of them. ci.yml runs it with Node.js alone, before any installation: it
// imports nothing of the workspace. `pnpm check` is not its concern: it runs on every pull request, whole.
import { execFileSync } from "node:child_process";
import { appendFileSync, readdirSync, readFileSync } from "node:fs";

/** The long tests, each a job of ci.yml: whether it runs, and how it is shared out. */
export interface TestsNeeded {
  /** The parts of the end-to-end tests of the interface, one runner each; none, not run. */
  readonly web: readonly number[];
  readonly site: boolean;
  readonly storage: boolean;
  /** The shards of the PostgreSQL engine's tests, one runner each, and the test files they share. */
  readonly engine: { readonly shards: readonly number[]; readonly files: string };
  /** The agent's tests: the test files of each runner. */
  readonly agent: readonly string[];
}

/** The packages of the workspace, by name: their folder, and those they are built on. */
export type Workspace = ReadonlyMap<string, { readonly folder: string; readonly uses: readonly string[] }>;

const WEB_PARTS = [1, 2, 3];

/** Every test file of the engine, three at most on a runner: their images and databases fill the disk of one. */
const EVERY_ENGINE = { shards: [1, 2, 3, 4, 5, 6, 7, 8], files: "" };
/** The oldest and the newest versions, and what depends on none. Vitest takes the files whose path holds one. */
const FEW_ENGINE = { shards: [1, 2, 3], files: "15.integration 19.integration sanitize" };

const EVERY_AGENT = ["postgres- restore-fetch", "failures"];
const FEW_AGENT = "postgres-15 postgres-19 restore-fetch";

/** What no long test goes through, whatever its folder. */
const NO_LONG_TEST = [
  // The unit tests, which `pnpm check` runs.
  /^(?:apps|packages)\/[^/]+\/(?:src|test)\/(?:.*\/)?[^/]+(?<!\.integration)\.test\.ts$/u,
  // The pages of the site are Markdown.
  /^(?:apps\/(?!site\/)|packages\/).*\.md$/u,
  /^(?:catalog|docs|prototype)\//u,
  /^[^/]+\.md$/u,
  /^(?:LICENSE|NOTICE)$/u,
  /^\.github\/(?!workflows\/ci\.yml$)/u,
];

/** What the site shows from outside its folder (apps/site/turbo.json). */
const SHOWN_BY_SITE = /^(?:docs\/(?:guides|logo)\/|CHANGELOG\.md$|apps\/web\/src\/style\.css$)/u;

/** The tests of the versions of PostgreSQL: whoever changes them sees them on every version. */
const VERSION_TESTS = /^(?:apps\/agent|packages\/engine-postgres)\/(?:test\/|vitest\.integration\.config\.ts$)/u;

/** What every job of the CI goes through. */
const OF_THE_CI = /^\.github\/workflows\/ci\.yml$|^apps\/live\/src\/tests-needed\.ts$/u;

/** All of them, on each version of PostgreSQL. */
export const EVERY_TEST: TestsNeeded = {
  web: WEB_PARTS,
  site: true,
  storage: true,
  engine: EVERY_ENGINE,
  agent: EVERY_AGENT,
};

/** The folders of a package and of all it is built on. */
function foldersOf(name: string, workspace: Workspace): Set<string> {
  const folders = new Set<string>();
  const visit = (each: string): void => {
    const found = workspace.get(each);
    if (found === undefined) throw new Error(`No package of the workspace is named ${each}.`);
    if (folders.has(found.folder)) return;
    folders.add(found.folder);
    found.uses.forEach(visit);
  };
  visit(name);
  return folders;
}

/** The tests a pull request needs, from the files it changes. */
export function testsNeeded(paths: readonly string[], workspace: Workspace): TestsNeeded {
  if (paths.some((path) => OF_THE_CI.test(path))) return EVERY_TEST;
  const counted = paths.filter((path) => !NO_LONG_TEST.some((none) => none.test(path)));
  const everyFolder = [...workspace.values()].map(({ folder }) => folder);
  // A file of no package drives them all: the lock file, the version of Node.js, the scripts, the configurations.
  const shared = counted.some((path) => !everyFolder.some((folder) => path.startsWith(`${folder}/`)));
  const touched = (name: string): boolean => {
    const own = workspace.get(name)?.folder;
    const folders = foldersOf(name, workspace);
    return (
      shared ||
      counted.some((path) =>
        [...folders].some(
          (folder) =>
            path.startsWith(`${folder}/`) &&
            // The tests of a package below are its own.
            (folder === own || !path.startsWith(`${folder}/test/`)),
        ),
      )
    );
  };
  const everyVersion = paths.some((path) => VERSION_TESTS.test(path));
  // The agent's failures take ten minutes alone: for a change of the agent itself.
  const agentItself = shared || counted.some((path) => path.startsWith("apps/agent/"));
  return {
    web:
      touched("@pitrus/web") || touched("@pitrus/server") || paths.some((path) => path.startsWith("docs/logo/"))
        ? WEB_PARTS
        : [],
    site: touched("@pitrus/site") || paths.some((path) => SHOWN_BY_SITE.test(path)),
    storage: touched("@pitrus/storage-s3"),
    engine: !touched("@pitrus/engine-postgres") ? { shards: [], files: "" } : everyVersion ? EVERY_ENGINE : FEW_ENGINE,
    agent: !touched("@pitrus/agent")
      ? []
      : everyVersion
        ? EVERY_AGENT
        : agentItself
          ? [FEW_AGENT, "failures"]
          : [FEW_AGENT],
  };
}

/** The packages of the workspace, read from their package.json. */
export function readWorkspace(root: string): Workspace {
  const workspace = new Map<string, { folder: string; uses: string[] }>();
  for (const parent of ["apps", "packages"]) {
    for (const entry of readdirSync(`${root}/${parent}`, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const folder = `${parent}/${entry.name}`;
      const read = JSON.parse(readFileSync(`${root}/${folder}/package.json`, "utf8")) as {
        name: string;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const uses = Object.entries({ ...read.dependencies, ...read.devDependencies })
        .filter(([, version]) => version.startsWith("workspace:"))
        .map(([name]) => name);
      workspace.set(read.name, { folder, uses });
    }
  }
  return workspace;
}

/** The answer, in Markdown, for the summary of the run. */
export function answer(needed: TestsNeeded, reason: string): string {
  const line = (runs: boolean, name: string, detail = ""): string =>
    `| ${name} | ${runs ? `yes${detail === "" ? "" : `: ${detail}`}` : "no"} |`;
  return [
    `**The long tests of this run**: ${reason} (docs/adr/0060).`,
    "",
    "| Tests | Run |",
    "| --- | --- |",
    line(needed.web.length > 0, "Interface, end to end"),
    line(needed.site, "Website, end to end"),
    line(needed.engine.shards.length > 0, "PostgreSQL engine", versions(needed.engine.files === "")),
    line(needed.agent.length > 0, "Agent", versions(needed.agent[0] === EVERY_AGENT[0])),
    line(needed.storage, "S3 adapter"),
    "",
  ].join("\n");
}

const versions = (every: boolean): string => (every ? "PostgreSQL 15 to 19" : "PostgreSQL 15 and 19");

if (import.meta.main) {
  const root = new URL("../../..", import.meta.url).pathname;
  // On a pull request that is not a release's, the workflow gives the commit it is compared with.
  const base = process.env.PITRUS_BASE ?? "";
  const needed =
    base === ""
      ? EVERY_TEST
      : testsNeeded(
          execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", base, "HEAD", "--", ":/"], {
            encoding: "utf8",
            maxBuffer: 64 * 1024 * 1024,
          })
            .split("\0")
            .filter((path) => path !== ""),
          readWorkspace(root),
        );
  const said = answer(needed, base === "" ? "all of them" : "those of what the pull request touches");
  console.log(said);
  if (process.env.GITHUB_STEP_SUMMARY !== undefined) appendFileSync(process.env.GITHUB_STEP_SUMMARY, said);
  if (process.env.GITHUB_OUTPUT !== undefined) {
    const outputs = {
      web: JSON.stringify(needed.web),
      site: String(needed.site),
      storage: String(needed.storage),
      engine: JSON.stringify(needed.engine.shards),
      "engine-files": needed.engine.files,
      agent: JSON.stringify(needed.agent),
    };
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      Object.entries(outputs)
        .map(([name, value]) => `${name}=${value}\n`)
        .join(""),
    );
  }
}
