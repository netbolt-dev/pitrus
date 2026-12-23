import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { databaseRef, type JobDefinition, type JobTask, reportedExitCode, resourceName, Secret } from "@pitrus/core";
import { describe, expect, it } from "vitest";

import {
  AGENT_USER_ID,
  changedByDokploy,
  checkComposeSize,
  MAX_COMPOSE_BYTES,
  CONTROL_PATH,
  environmentText,
  failsInDokploy,
  INTERRUPTED_CODE,
  INTERRUPTED_MARKER,
  readJobOutline,
  renderAgent,
  renderJob,
  renderVolumeHelper,
  SKIPPED_CODE,
  SKIPPED_MARKER,
  volumeHelperName,
  wipeDatabase,
  wipeJob,
  wipeJobName,
  SHARED_VOLUME_WAIT_SECONDS,
  WRAPPER_SCRIPT,
} from "./compose-file.js";
import { logLines } from "./resources.js";

const job: JobDefinition = {
  name: resourceName({ purpose: "restore", owner: "p1" }),
  database: { name: resourceName({ purpose: "restore", owner: "p1" }) },
  agentImage: "agent:1",
  tasks: [
    {
      name: "prepare",
      image: "database",
      script: 'echo "$HOME"',
      variables: [{ name: "TARGET", value: "2026-12-19 10:00:00+00" }],
      dataVolumePath: "/var/lib/postgresql/18/docker",
      workPath: "/work",
      network: false,
      after: ["fetch"],
    },
    {
      name: "fetch",
      image: "agent",
      script: "true",
      variables: [{ name: "CHAIN_KEY", value: Secret.of("AGE-SECRET-KEY-1") }],
      workPath: "/work",
      network: true,
      after: [],
    },
  ],
};

describe("a job's compose file", () => {
  const rendered = renderJob(job, { image: "postgres:18", dataVolume: "restored-abc123-data" });

  it("keeps secret variables out of the file, in the service's environment", () => {
    expect(rendered.composeFile).not.toContain("AGE-SECRET-KEY-1");
    expect(rendered.composeFile).toContain('CHAIN_KEY: "${PITRUS_FETCH__CHAIN_KEY}"');
    expect(rendered.environment).toEqual([{ name: "PITRUS_FETCH__CHAIN_KEY", value: Secret.of("AGE-SECRET-KEY-1") }]);
    expect(environmentText(rendered.environment)).toBe("PITRUS_FETCH__CHAIN_KEY='AGE-SECRET-KEY-1'");
    // The wrapper knows where the task mounts the work volume, which it gives or waits for.
    expect(rendered.composeFile).toContain('PITRUS_JOB_WORK_PATH: "/work"');
  });

  it("doubles every $ of what it writes, which compose would interpolate", () => {
    expect(rendered.composeFile).toContain(String.raw`content: "echo \"$$HOME\""`);
    expect(rendered.composeFile).not.toMatch(/[^$]\$HOME/u);
  });

  it("mounts the data volume as external, and gives the job its own work and control volumes", () => {
    expect(rendered.composeFile).toContain('  data:\n    external: true\n    name: "restored-abc123-data"');
    expect(rendered.composeFile).toContain("  work: {}");
    expect(rendered.composeFile).toContain("  control: {}");
    expect(rendered.composeFile).toContain('- "data:/var/lib/postgresql/18/docker"');
  });

  it("runs each task through the wrapper, with the tasks it comes after, on its image", () => {
    expect(rendered.composeFile).toContain('entrypoint: ["sh", "/pitrus/wrapper.sh", "prepare", "fetch"]');
    expect(rendered.composeFile).toContain('image: "postgres:18"');
    expect(rendered.composeFile).toContain('image: "agent:1"');
    expect(rendered.composeFile).toContain("networks: [dokploy-network]");
  });

  it("reads its tasks and their order back from its first line", () => {
    expect(readJobOutline(rendered.composeFile)).toEqual({
      tasks: [
        { name: "prepare", after: ["fetch"] },
        { name: "fetch", after: [] },
      ],
    });
    expect(readJobOutline("services: {}\n")).toBeUndefined();
  });

  it("mounts a task's files from the compose file, a list of 10,000 objects in no variable", () => {
    const objects = JSON.stringify(
      Array.from({ length: 10_000 }, (_, index) => ({
        file: `segment-${String(index)}`,
        key: `pitrus/repositories/r1/databases/d1/chains/c1/segments/${String(index).padStart(24, "0")}.age`,
        size: 16_777_216,
        digest: `sha256:${"ab".repeat(32)}`,
        encryptedWith: "c1",
        cost: "$5",
      })),
    );
    const withFiles: JobDefinition = {
      ...job,
      tasks: job.tasks.map((task) =>
        task.name === "fetch"
          ? {
              ...task,
              variables: [...task.variables, { name: "OBJECTS_FILE", value: "/pitrus-input/objects.json" }],
              files: [{ path: "/pitrus-input/objects.json", content: objects }],
            }
          : task,
      ),
    };
    const file = renderJob(withFiles, { image: "postgres:18", dataVolume: "restored-abc123-data" });
    expect(file.composeFile).toContain("  pitrus-file-fetch-0:\n    content: ");
    expect(file.composeFile).toContain(
      '      - source: pitrus-file-fetch-0\n        target: "/pitrus-input/objects.json"',
    );
    // Compose interpolates a configuration's content too: every $ doubled.
    expect(file.composeFile).toContain(JSON.stringify(objects).replaceAll("$", "$$$$"));
    expect(file.composeFile).toContain('OBJECTS_FILE: "/pitrus-input/objects.json"');
    for (const line of file.composeFile.split("\n").filter((candidate) => /^\s+[A-Z_]+: /u.test(candidate))) {
      expect(line.length).toBeLessThanOrEqual(32 * 1024);
    }
    expect(environmentText(file.environment).length).toBeLessThanOrEqual(32 * 1024);
    // Under the body Dokploy takes by default, 10 MiB.
    expect(Buffer.byteLength(JSON.stringify({ composeFile: file.composeFile }))).toBeLessThan(10 * 1024 * 1024);
  });

  it("refuses a file at a path that is not plain, inside a volume or a folder of the job, or twice", () => {
    for (const path of ["relative", "/a/../b", "/a b", "/pitrus/x", `${CONTROL_PATH}/x`, "/work", "/work/x"]) {
      const bad: JobDefinition = {
        ...job,
        tasks: job.tasks.map((task) => (task.name === "fetch" ? { ...task, files: [{ path, content: "x" }] } : task)),
      };
      expect(() => renderJob(bad, { image: "postgres:18", dataVolume: "d" }), path).toThrow(/file/u);
    }
    const twice: JobDefinition = {
      ...job,
      tasks: job.tasks.map((task) =>
        task.name === "fetch"
          ? {
              ...task,
              files: [
                { path: "/in/a", content: "x" },
                { path: "/in/a", content: "y" },
              ],
            }
          : task,
      ),
    };
    expect(() => renderJob(twice, { image: "postgres:18", dataVolume: "d" })).toThrow(/two files/u);
  });

  it("refuses tasks that wait for a missing task or for each other", () => {
    const [prepare, fetch] = job.tasks;
    if (prepare === undefined || fetch === undefined) throw new Error("two tasks");
    const image = { image: "postgres:18", dataVolume: "v" };
    expect(() => renderJob({ ...job, tasks: [prepare] }, image)).toThrow("not in its job");
    expect(() => renderJob({ ...job, tasks: [prepare, { ...fetch, after: ["prepare"] }] }, image)).toThrow("cycle");
  });
});

interface WrapperRun {
  readonly output: string;
  readonly left: string | undefined;
  readonly status: number | null;
}

/**
 * Runs the wrapper with `sh`, its control volume and its task's script in a temporary folder: the task's name, the
 * script, and the codes the tasks it comes after left. Runs it `times` times on the same control volume, as a second
 * `docker compose up` would, after a container killed once it started if `killed`. Returns each run: what it printed
 * and the code it left.
 */
function runWrapper(
  taskName: string,
  script: string,
  before: Readonly<Record<string, string>>,
  {
    times = 1,
    killed = false,
    root = false,
    work,
    control: controlMode,
  }: {
    readonly times?: number;
    readonly killed?: boolean;
    /** Runs it as root would: `id -u` gives 0, and `chown` only says what it gives. */
    readonly root?: boolean;
    /** A work volume, with its mode, and when it becomes writable. */
    readonly work?: { readonly mode: number; readonly writableAfterMs?: number };
    /** The control volume's mode, and when it becomes writable. */
    readonly control?: { readonly mode: number; readonly writableAfterMs?: number };
  } = {},
): WrapperRun[] {
  const folder = mkdtempSync(join(tmpdir(), "pitrus-wrapper-"));
  try {
    const control = join(folder, "control");
    mkdirSync(control);
    const workPath = join(folder, "work");
    if (work !== undefined) {
      mkdirSync(workPath);
      chmodSync(workPath, work.mode);
    }
    for (const [name, code] of Object.entries(before)) writeFileSync(join(control, name), code);
    if (killed) writeFileSync(join(control, `${taskName}.started`), "");
    if (controlMode !== undefined) chmodSync(control, controlMode.mode);
    writeFileSync(join(folder, "task.sh"), script);
    let wrapper = WRAPPER_SCRIPT.replaceAll(CONTROL_PATH, control)
      .replaceAll("/pitrus/task.sh", join(folder, "task.sh"))
      .replace(`-ge ${String(SHARED_VOLUME_WAIT_SECONDS)}`, "-ge 2");
    if (root) {
      wrapper = `chown() { echo "chown $*"; }\n${wrapper.replace('"$(id -u)"', '"0"')}`;
    }
    writeFileSync(join(folder, "wrapper.sh"), wrapper);
    const runs: WrapperRun[] = [];
    for (let time = 0; time < times; time++) {
      const script = [
        work?.writableAfterMs === undefined
          ? ""
          : `(sleep ${String(work.writableAfterMs / 1000)}; chmod 700 '${workPath}') & `,
        controlMode?.writableAfterMs === undefined
          ? ""
          : `(sleep ${String(controlMode.writableAfterMs / 1000)}; chmod 700 '${control}') & `,
        `exec sh '${join(folder, "wrapper.sh")}' "$@"`,
      ].join("");
      const run = spawnSync("sh", ["-c", script, "sh", taskName, ...Object.keys(before)], {
        encoding: "utf8",
        timeout: 10_000,
        env: { ...process.env, ...(work === undefined ? {} : { PITRUS_JOB_WORK_PATH: workPath }) },
      });
      const leftPath = join(control, taskName);
      runs.push({
        output: run.stdout + run.stderr,
        left: existsSync(leftPath) ? readFileSync(leftPath, "utf8") : undefined,
        status: run.status,
      });
    }
    return runs;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function runOnce(
  taskName: string,
  script: string,
  before: Readonly<Record<string, string>>,
  options: Parameters<typeof runWrapper>[3] = {},
): WrapperRun {
  const [run] = runWrapper(taskName, script, before, options);
  if (run === undefined) throw new Error("The wrapper did not run.");
  return run;
}

describe("the wrapper of a task, run by sh", () => {
  it("gives the control and work volumes to the agent's user when it runs as root", () => {
    const run = runOnce("reconstruct", "echo ran", {}, { root: true, work: { mode: 0o700 } });
    expect(run.output).toMatch(
      new RegExp(`^chown ${String(AGENT_USER_ID)}:${String(AGENT_USER_ID)} \\S+/control \\S+/work$`, "mu"),
    );
    expect(run.left).toBe("0");
  });

  it("waits until another user can write in the work volume, and fails, bounded, if it never can", () => {
    const waited = runOnce("fetch", "echo ran", {}, { work: { mode: 0o500, writableAfterMs: 1000 } });
    expect(logLines(waited.output)).toContain("ran");
    expect(waited.left).toBe("0");
    const never = runOnce("fetch", "echo never", {}, { work: { mode: 0o500 } });
    expect(never.status).toBe(1);
    expect(never.output).not.toContain("never");
    expect(never.output).toContain("out of reach");
    expect(never.left).toBeUndefined();
  });

  it("waits until another user can write in the control volume too, and fails, bounded, if it never can", () => {
    const waited = runOnce("fetch", "echo ran", {}, { control: { mode: 0o500, writableAfterMs: 1000 } });
    expect(logLines(waited.output)).toContain("ran");
    expect(waited.left).toBe("0");
    const never = runOnce("fetch", "echo never", {}, { control: { mode: 0o500 } });
    expect(never.status).toBe(1);
    expect(never.output).not.toContain("never");
    expect(never.output).toContain("out of reach");
  });

  it("reports the code of a task whose last output lacks a line break", () => {
    const run = runOnce("restore", "printf '%s' x", {});
    expect(run.status).toBe(0);
    expect(run.left).toBe("0");
    expect(reportedExitCode("restore", logLines(run.output))).toBe(0);
  });

  it("reports a task's exit code, and leaves it for the tasks after it", () => {
    const run = runOnce("fails", "echo out\nexit 3", {});
    expect(run.status).toBe(3);
    expect(run.left).toBe("3");
    expect(reportedExitCode("fails", logLines(run.output))).toBe(3);
  });

  it("skips a task after one that failed, and leaves a code so that the tasks after it end too", () => {
    const skipped = runOnce("after", "echo never", { fails: "3" });
    expect(skipped.output).not.toContain("never");
    expect(logLines(skipped.output)).toContain(`${SKIPPED_MARKER} after after fails`);
    expect(skipped.left).toBe(SKIPPED_CODE);
    expect(reportedExitCode("after", logLines(skipped.output))).toBeUndefined();
    const next = runOnce("next", "echo never", { after: SKIPPED_CODE });
    expect(next.status).toBe(0);
    expect(next.left).toBe(SKIPPED_CODE);
  });

  it("runs a task once every task it comes after exited with 0", () => {
    const run = runOnce("last", "echo ran", { first: "0", second: "0" });
    expect(logLines(run.output)).toContain("ran");
    expect(reportedExitCode("last", logLines(run.output))).toBe(0);
  });

  it("never runs a task twice when its container is started again, and reports the same code", () => {
    const runs = runWrapper("restore", "echo ran\nexit 4", {}, { times: 3 });
    expect(runs.map((run) => logLines(run.output).filter((line) => line === "ran").length)).toEqual([1, 0, 0]);
    expect(runs.map((run) => reportedExitCode("restore", logLines(run.output)))).toEqual([4, 4, 4]);
    expect(runs.map((run) => run.status)).toEqual([4, 4, 4]);
    const skipped = runWrapper("after", "echo never", { fails: "3" }, { times: 2 });
    expect(skipped.map((run) => run.left)).toEqual([SKIPPED_CODE, SKIPPED_CODE]);
    expect(skipped.map((run) => run.output.includes("never"))).toEqual([false, false]);
  });

  it("never runs again a task whose container was killed once it started, and ends those after it", () => {
    const [run] = runWrapper("restore", "echo never", {}, { killed: true });
    expect(run?.output).not.toContain("never");
    expect(logLines(run?.output ?? "")).toContain(`${INTERRUPTED_MARKER} restore`);
    expect(run?.left).toBe(INTERRUPTED_CODE);
    expect(run?.status).toBe(1);
    expect(reportedExitCode("restore", logLines(run?.output ?? ""))).toBeUndefined();
    const next = runOnce("next", "echo never", { restore: INTERRUPTED_CODE });
    expect(next.left).toBe(SKIPPED_CODE);
  });
});

describe("the names of the services named after another", () => {
  it("are derived as the core derives them, with room for their word within the appName", () => {
    // As derivedResourceName names them, never as a name of the core, which never holds two hyphens in a row.
    expect(wipeJobName("pitrus-restore-p1")).toBe("pitrus-restore-p1--wipe");
    expect(wipeJobName("a".repeat(53))).toBe(`${"a".repeat(53)}--wipe`);
    expect(volumeHelperName("a".repeat(53))).toBe(`${"a".repeat(53)}--volume`);
    // At 54 characters, the derived name cut to 56 would lose its hyphens and take the appName of its base.
    expect(() => wipeJobName("a".repeat(54))).toThrow('too long to leave room for "--wipe"');
    expect(() => volumeHelperName("a".repeat(54))).toThrow('"--volume"');
  });

  it("refuse a job that mounts a data volume when its helper's name would not fit", () => {
    const task: JobTask = {
      name: "seed",
      image: "database",
      script: "true",
      variables: [],
      dataVolumePath: "/data",
      network: false,
      after: [],
    };
    const long = { ...job, name: `pitrus-restore-${"a".repeat(39)}` as JobDefinition["name"], tasks: [task] };
    const database = { image: "postgres:18", dataVolume: "data" };
    expect(() => renderJob(long, database)).toThrow("--volume");
    const { dataVolumePath: _path, ...withoutVolume } = task;
    expect(() => renderJob({ ...long, tasks: [withoutVolume] }, database)).not.toThrow();
  });
});

describe("the wipe job", () => {
  it("declares the data volume as its own, which compose creates if a database never started", () => {
    const { composeFile } = renderJob(
      wipeJob("pitrus-restore-p1", databaseRef("postgres:p1"), "postgres:18"),
      wipeDatabase("postgres:18", "restored-abc123-data"),
    );
    expect(composeFile).toContain('  data:\n    name: "restored-abc123-data"');
    expect(composeFile).not.toContain("external");
    expect(composeFile).toContain('entrypoint: ["sh", "/pitrus/wrapper.sh", "wipe"]');
  });
});

describe("the environment of a service", () => {
  it("refuses a value Dokploy would change, and only those", () => {
    const changed = ["${HOME}", "a${x:-y}", "a${{project.KEY}}", "a\rb", "it's #x", "it's\nx"];
    const kept = ["it's", "a\nb", 'a"b', "a\\b", "a$x", "a$$b", "a${ b", "a #b", "  a  ", "a=b"];
    for (const value of changed) {
      expect(changedByDokploy(value)).toBe(true);
      expect(() => environmentText([{ name: "A", value: Secret.of(value) }])).toThrow("A holds");
    }
    for (const value of kept) {
      expect(changedByDokploy(value)).toBe(false);
      expect(environmentText([{ name: "A", value }])).toBe(`A='${value}'`);
    }
  });

  it("refuses a value on which Dokploy fails the deployment", () => {
    for (const value of ["a${{vault.key}}", "a${{vault.", "first\n  enc:v1:abc"]) {
      expect(failsInDokploy(value)).toBe(true);
      expect(() => environmentText([{ name: "A", value }])).toThrow("A holds");
    }
    for (const value of ["enc:v1:only the first line", "a${{vaults}}x", "a\nenc:v2:b"]) {
      expect(failsInDokploy(value)).toBe(false);
    }
  });

  it("never shows a secret in its error", () => {
    expect(() => environmentText([{ name: "A", value: Secret.of("leak${me}") }])).not.toThrow("leak");
  });
});

describe("the agent's compose file", () => {
  it("restarts the agent, gives it time to stop, mounts its volume, and keeps secret settings in the environment", () => {
    const rendered = renderAgent("agent:2", [
      { name: "PITRUS_AGENT", value: "a1" },
      { name: "SIGNING_KEY", value: Secret.of("k") },
    ]);
    expect(rendered.composeFile).toContain("restart: unless-stopped");
    expect(rendered.composeFile).toContain("stop_grace_period: 60s");
    expect(rendered.composeFile).toContain('volumes: ["spool:/var/lib/pitrus-agent"]');
    expect(rendered.composeFile).toContain('PITRUS_AGENT: "a1"');
    expect(rendered.composeFile).not.toContain(': "k"');
    expect(rendered.environment.map((entry) => entry.name)).toEqual(["PITRUS_AGENT__SIGNING_KEY"]);
  });
});

describe("the volume helper", () => {
  it("declares the data volume by its name, not as external, so that it creates it", () => {
    const { composeFile } = renderVolumeHelper("postgres:18", "restored-abc123-data");
    expect(composeFile).toContain('  data:\n    name: "restored-abc123-data"');
    expect(composeFile).not.toContain("external");
  });
});

describe("the size Dokploy deploys", () => {
  it("passes a compose service up to its limit, file and environment together, and refuses one past it", () => {
    const half = "x".repeat(MAX_COMPOSE_BYTES / 2);
    expect(() => {
      checkComposeSize(half, half);
    }).not.toThrow();
    expect(() => {
      checkComposeSize(half, `${half}y`);
    }).toThrow(`weigh ${String(MAX_COMPOSE_BYTES + 1)} bytes, more than the ${String(MAX_COMPOSE_BYTES)}`);
    // Counted in bytes of UTF-8, as the commands that carry them: an accented letter weighs two.
    expect(() => {
      checkComposeSize("é".repeat(MAX_COMPOSE_BYTES / 2 + 1), "");
    }).toThrow(/more than/u);
  });

  it("refuses without quoting the file or the environment", () => {
    const secret = Secret.of("s3cr3t-value-of-the-test");
    const env = environmentText([{ name: "KEY", value: secret }]);
    let message = "";
    try {
      checkComposeSize("y".repeat(MAX_COMPOSE_BYTES), env);
    } catch (error) {
      message = error instanceof Error ? error.message : "";
    }
    expect(message).toContain("more than");
    expect(message).not.toContain(secret.reveal());
    expect(message).not.toContain("yyyy");
  });
});
