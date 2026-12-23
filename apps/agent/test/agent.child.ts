// Started by the integration tests (test/bench.ts) as the agent's own process, so that a test can kill it with
// SIGKILL: the built agent (dist), its settings in the environment, PostgreSQL's tools run through `docker exec` in
// the container that stands for the agent image, and shorter rhythms. The delays of the monitoring come from its
// settings, as a deployed agent's do (docs/adr/0031). Run by Node.js itself, which strips the types.

import { spawn } from "node:child_process";
import { Readable } from "node:stream";

import type { RunningTool, ToolRunner } from "@pitrus/engine-postgres";

import type * as Main from "../src/main.js";
import type * as Postgres from "../src/postgres.js";

const container = process.env.PITRUS_TEST_TOOLS_CONTAINER ?? "";
if (container === "") throw new Error("PITRUS_TEST_TOOLS_CONTAINER is missing.");

/**
 * The user the tools run as: the one running the tests, so that what pg_receivewal writes into the spool, mounted from
 * the host, is theirs to read. As root, it would write files of mode 0600 that a runner of the CI cannot read. With
 * PGUSER given, the client tools need no entry of theirs in the container's /etc/passwd.
 */
const user = `${String(process.getuid?.() ?? 0)}:${String(process.getgid?.() ?? 0)}`;

/**
 * Runs a tool in the tools' container through `docker exec`. The variables travel in the environment of the docker
 * command, by name (`-e NAME`), never on its command line. A wrapper inside the container sends SIGTERM to the tool
 * once its standard input closes, as when this process dies: stopping `docker exec` stops nothing inside.
 */
function dockerExecTools(): ToolRunner {
  const wrapper = [
    "exec 3<&0",
    '"$@" </dev/null 3<&- &',
    "pid=$!",
    '( cat <&3 >/dev/null; kill -TERM "$pid" 2>/dev/null ) &',
    "watcher=$!",
    "code=0",
    'wait "$pid" || code=$?',
    'kill "$watcher" 2>/dev/null || true',
    'exit "$code"',
  ].join("\n");
  return (tool, args, environment): RunningTool => {
    const names = Object.keys(environment).flatMap((name) => ["-e", name]);
    const child = spawn(
      "docker",
      ["exec", "-i", "--user", user, ...names, container, "sh", "-c", wrapper, "pitrus-tool", tool, ...args],
      {
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "/", ...environment },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-8192);
    });
    const exit = new Promise<{ code: number | undefined; stderr: string }>((resolve) => {
      child.on("close", (code) => {
        resolve({ code: code ?? undefined, stderr });
      });
    });
    return {
      stdout: Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
      exit,
      interrupt() {
        child.stdin.end();
      },
    };
  };
}

// The built agent, which Node.js runs as is: its sources import each other by the names of their built files. The
// type imports above give the dependency rules the edge to the sources; the path stays computed so that the type
// check needs no build of the agent itself.
const dist = (name: string): string => new URL(`../dist/${name}`, import.meta.url).href;
// eslint-disable-next-line local/no-unfollowable-imports -- the agent's own build, named by the type import of main.
const { main } = (await import(dist("main.js"))) as typeof Main;
// eslint-disable-next-line local/no-unfollowable-imports -- the agent's own build, named by the type import of postgres.
const { postgresEngines } = (await import(dist("postgres.js"))) as typeof Postgres;

const engines = postgresEngines({
  tools: dockerExecTools(),
  engine: {
    checkpoint: "fast",
    pollIntervalMs: 200,
    partialIntervalMs: 1000,
    probeIntervalMs: 1000,
    refreshIntervalMs: 2000,
  },
});

process.exitCode = await main(process.env, engines, undefined, {
  indexPartEvery: 2000,
  currentSegmentEvery: 2000,
  tick: 200,
  retryMin: 500,
  retryMax: 5000,
  staleUploadGrace: 60_000,
  staleUploadCheck: 30_000,
  backupCheck: 1000,
  retentionCheck: 2000,
  // A test of a storage that does not answer fills the outbox in a few segments.
  outboxLimit: Number(process.env.PITRUS_TEST_OUTBOX_LIMIT ?? "64"),
  // A test of log held for the agent reaches a threshold of a few segments, not 1 GiB.
  ...(process.env.PITRUS_TEST_RETAINED_LOG_WARNING === undefined
    ? {}
    : { retainedLogWarning: Number(process.env.PITRUS_TEST_RETAINED_LOG_WARNING) }),
});
