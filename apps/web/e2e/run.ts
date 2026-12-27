// Runs the end-to-end tests of the interface (docs/adr/0060): `node e2e/run.ts [name]... [--part=1/3] [option]...`
// - The names choose the suites (`keys`, `visit`) or the projects (`keys-fr`) to run, and start their servers alone;
//   without a name, all of them. What follows the first option goes to Playwright as it is (`-g "..."`).
// - `--part=1/3` runs a part of them: the CI gives each part to a runner of its own.
// - In the CI, the projects that failed run once more, whole, each on a new server: the tests of a suite follow one
//   another on one server, so that Playwright's own retries would find what the first run left there. A test that then
//   passes is unstable: it no longer fails the run, which names it in a warning and in its summary.
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync, rmSync } from "node:fs";

import { PROJECTS, PROJECTS_OF_RUN, RESULTS } from "./settings.ts";

/** What a run was asked: the projects, and what goes to Playwright. */
export interface Asked {
  readonly projects: readonly string[];
  readonly options: readonly string[];
}

/** Reads the arguments of the command. */
export function asked(args: readonly string[]): Asked {
  const first = args.findIndex((arg) => arg.startsWith("-"));
  const names = first === -1 ? args : args.slice(0, first);
  const options = first === -1 ? [] : args.slice(first);
  const unknown = names.filter((name) => !PROJECTS.some((project) => project.name === name || project.suite === name));
  if (unknown.length > 0) {
    const known = [...new Set(PROJECTS.map(({ suite }) => suite))].join(", ");
    throw new Error(`No suite nor project is named ${unknown.join(", ")}. The suites: ${known}.`);
  }
  const chosen = PROJECTS.filter(
    ({ name, suite }) => names.length === 0 || names.includes(name) || names.includes(suite),
  ).map(({ name }) => name);
  const part = /^--part=(\d+)\/(\d+)$/u.exec(options[0] ?? "");
  if (part === null) return { projects: chosen, options };
  const [number, total] = [Number(part[1]), Number(part[2])];
  if (number < 1 || number > total) throw new Error(`There is no part ${String(number)} of ${String(total)}.`);
  return { projects: chosen.filter((_, index) => index % total === number - 1), options: options.slice(1) };
}

/** A test that failed. */
export interface Failure {
  readonly project: string;
  readonly test: string;
}

/** What Playwright's JSON report says, as far as it is read here. */
interface ReportedSuite {
  readonly specs?: readonly {
    readonly title: string;
    readonly tests: readonly { readonly projectName: string; readonly status: string }[];
  }[];
  readonly suites?: readonly ReportedSuite[];
}

/** The tests that failed, from Playwright's JSON report: those a failure kept from running are not among them. */
export function failures(report: ReportedSuite): Failure[] {
  return [
    ...(report.specs ?? []).flatMap(({ title, tests }) =>
      tests
        .filter(({ status }) => status === "unexpected")
        .map(({ projectName }) => ({ project: projectName, test: title })),
    ),
    ...(report.suites ?? []).flatMap(failures),
  ];
}

/** Runs Playwright on some projects, and gives its exit code. */
function playwright({ projects, options }: Asked): Promise<number> {
  rmSync(RESULTS, { force: true });
  const child = spawn("playwright", ["test", "--config", "e2e/playwright.config.ts", ...options], {
    stdio: "inherit",
    env: { ...process.env, [PROJECTS_OF_RUN]: projects.join(",") },
  });
  // Turborepo ends a task with SIGTERM: Playwright then stops its servers. An interruption (SIGINT) reaches both.
  const end = (): void => void child.kill("SIGTERM");
  const wait = (): void => undefined;
  process.on("SIGTERM", end);
  process.on("SIGINT", wait);
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => {
      process.off("SIGTERM", end);
      process.off("SIGINT", wait);
      // Ended by a signal: nothing runs after it.
      if (code === null) process.exit(1);
      resolve(code);
    });
  });
}

/** Names the unstable tests on the run's page: a warning for each, and the summary. */
function reportUnstable(unstable: readonly Failure[]): void {
  for (const { project, test } of unstable) {
    console.log(`::warning title=Unstable end-to-end test::${project}: "${test}" failed, then passed on a new server.`);
  }
  if (process.env.GITHUB_STEP_SUMMARY === undefined) return;
  const lines = unstable.map(({ project, test }) => `- \`${project}\`: ${test}`);
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    ["### Unstable end-to-end tests", "", "They failed, then passed on a new server.", "", ...lines, ""].join("\n"),
  );
}

if (import.meta.main) {
  const run = asked(process.argv.slice(2));
  let code = await playwright(run);
  if (code !== 0 && process.env.CI) {
    const failed = failures(JSON.parse(readFileSync(RESULTS, "utf8")) as ReportedSuite);
    // Without a failed test, it is the run that could not start: once more would change nothing.
    if (failed.length > 0) {
      const projects = [...new Set(failed.map(({ project }) => project))];
      console.log(`Failed: ${projects.join(", ")}. Once more, each on a new server.`);
      code = await playwright({ projects, options: run.options });
      if (code === 0) reportUnstable(failed);
    }
  }
  process.exitCode = code;
}
