import { describe, expect, it } from "vitest";

import type { ChainIndex, IndexedBackup } from "../repository/chain-index.js";
import { agentId } from "../repository/layout.js";
import {
  COPY_BACK_LOG_PER_BYTE,
  type CopyBackCheck,
  type RemovedObject,
  UnreadableCheckError,
} from "../seams/copy-back.js";
import { databaseRef, type DatabaseDetails, type JobDefinition, serverRef } from "../seams/platform.js";
import { resourceName, Secret } from "../seams/values.js";
import { FAKE_COPY_BACK_FINDINGS, FakeEngine, fakeCopyBackCheckOutput } from "../testing/fake-engine.js";
import { type PlanStep, procedureId, ProcedureRefusedError } from "./plan.js";
import {
  COPY_BACK_CHECK_WORK_PATH,
  copyBackCheckJobName,
  copyBackCheckPlan,
  type CopyBackInput,
  copyBackPlan,
  type FullBackupPace,
  latestFullBackup,
  SHOWN_REMOVED_OBJECTS,
  shownRemoved,
} from "./switchover.js";

const ORIGINAL: DatabaseDetails = {
  ref: databaseRef("db-1"),
  name: "orders",
  engine: "fake",
  image: "fake:1",
  server: serverRef("server-1"),
  place: ["shop"],
  host: "orders-host",
  port: 5432,
  mainUser: "app",
  mainPassword: Secret.of("main-secret"),
  startup: { channel: "arguments", arguments: [] },
  files: [],
  dataVolumes: ["orders-data"],
  dataPath: "/data",
  status: "running",
};

const RESTORED = { name: resourceName({ purpose: "restore", owner: "prestore" }), host: "restored-host" };

function input(
  check: CopyBackCheck,
  engine = new FakeEngine(),
  pace?: FullBackupPace,
  copyAgain?: boolean,
): CopyBackInput {
  return {
    id: procedureId("pcopyback"),
    engine,
    version: "1",
    original: ORIGINAL,
    restored: RESTORED,
    target: new Date("2026-12-20T10:00:00Z"),
    agentImage: "agent:1",
    agent: {
      id: agentId("agent-1"),
      definition: {
        name: resourceName({ purpose: "agent", owner: "agent-1" }),
        server: serverRef("server-1"),
        image: "agent:1",
        settings: [],
      },
    },
    check,
    ...(pace === undefined ? {} : { latestFullBackup: pace }),
    ...(copyAgain === undefined ? {} : { copyAgain }),
  };
}

function refusal(check: CopyBackCheck): string | undefined {
  try {
    copyBackPlan(input(check));
    return undefined;
  } catch (error) {
    if (error instanceof ProcedureRefusedError) return error.code;
    throw error;
  }
}

/** The job a step of a plan runs. */
function jobOf(step: PlanStep | undefined): JobDefinition {
  if (step?.kind !== "platform" || !("kind" in step.platform) || step.platform.kind !== "run-job") {
    throw new Error("A job expected.");
  }
  return step.platform.job;
}

function objects(count: number): RemovedObject[] {
  return Array.from({ length: count }, (_, i) => ({ database: "app", kind: "table", name: `public.t${String(i)}` }));
}

describe("the check of a copy back", () => {
  it("runs one job on the original's server, once both databases answer, then deletes it", () => {
    const plan = copyBackCheckPlan({
      id: procedureId("pcheck"),
      engine: new FakeEngine(),
      version: "1",
      original: ORIGINAL,
      restored: RESTORED,
      agentImage: "agent:1",
    });
    expect(plan.procedure).toBe("copy-back-check");
    expect(plan.confirmation).toBeUndefined();
    const [run, remove] = plan.steps;
    const job = jobOf(run);
    expect(job.name).toBe(copyBackCheckJobName(procedureId("pcheck")));
    expect(job.database).toEqual({ ref: ORIGINAL.ref });
    const tasks = job.tasks;
    expect(tasks.map((task) => task.name)).toEqual(["ready", "ready-restored", "copy-back-check"]);
    expect(tasks[2]?.after).toEqual(["ready", "ready-restored"]);
    expect(tasks[2]?.workPath).toBe(COPY_BACK_CHECK_WORK_PATH);
    expect(remove).toEqual({
      id: "remove-check",
      kind: "platform",
      platform: { kind: "delete-job", name: copyBackCheckJobName(procedureId("pcheck")), server: ORIGINAL.server },
    });
  });

  it("is read from the check task's output by the engine", () => {
    const engine = new FakeEngine();
    expect(engine.readCopyBackCheck(fakeCopyBackCheckOutput(FAKE_COPY_BACK_FINDINGS))).toEqual(FAKE_COPY_BACK_FINDINGS);
    expect(() => engine.readCopyBackCheck(["checking"])).toThrow(UnreadableCheckError);
  });
});

describe("the plan of a copy back", () => {
  it("refuses instances that do not have the same databases", () => {
    expect(refusal({ ...FAKE_COPY_BACK_FINDINGS, onlyRestored: ["reports"] })).toBe("databases-differ");
    expect(refusal({ ...FAKE_COPY_BACK_FINDINGS, onlyOriginal: ["later"] })).toBe("databases-differ");
  });

  it("refuses too little space, unless the check could not read it", () => {
    expect(refusal({ ...FAKE_COPY_BACK_FINDINGS, space: { freeBytes: 10, neededBytes: 11 } })).toBe("not-enough-space");
    expect(refusal({ ...FAKE_COPY_BACK_FINDINGS, space: { neededBytes: 11 } })).toBeUndefined();
  });

  it("refuses a lock table too small for the largest database", () => {
    expect(refusal({ ...FAKE_COPY_BACK_FINDINGS, locks: { needed: 6401, available: 6400 } })).toBe(
      "lock-table-too-small",
    );
    expect(refusal({ ...FAKE_COPY_BACK_FINDINGS, locks: { needed: 6400, available: 6400 } })).toBeUndefined();
  });

  it("refuses roles the restored databases name and the original does not have, naming them", () => {
    expect(refusal({ ...FAKE_COPY_BACK_FINDINGS, missingRoles: ["gone"] })).toBe("roles-missing");
    expect(() => copyBackPlan(input({ ...FAKE_COPY_BACK_FINDINGS, missingRoles: ["gone", "left"] }))).toThrow(
      /\(gone, left\)/u,
    );
  });

  it("refuses a tool of the original's image of a release it does not take, naming both", () => {
    const check = { ...FAKE_COPY_BACK_FINDINGS, outdatedTool: { name: "fake-dump", release: "1.2", needed: "1.6" } };
    expect(refusal(check)).toBe("tool-outdated");
    expect(() => copyBackPlan(input(check))).toThrow(/fake-dump 1\.2.*1\.6 or later/u);
  });

  it("refuses an add-on whose versions differ, but in a database already copied back, which it leaves", () => {
    const check: CopyBackCheck = {
      ...FAKE_COPY_BACK_FINDINGS,
      addOnVersions: {
        name: "fake-add-on",
        created: "2",
        update: "update fake-add-on",
        databases: [{ name: "app", restored: "1", original: "1" }],
      },
    };
    expect(refusal(check)).toBe("add-on-versions-differ");
    expect(() => copyBackPlan(input(check))).toThrow(/fake-add-on .*\(2\).*: app\./u);
    const resumed = { ...check, alreadyCopied: ["app"] };
    expect(refusal(resumed)).toBeUndefined();
    // Copied again, that database is loaded: its versions matter.
    expect(() => copyBackPlan(input(resumed, undefined, undefined, true))).toThrow(ProcedureRefusedError);
  });

  it("warns of the objects it removes, the clients connected, its size and what it keeps", () => {
    const removed: RemovedObject[] = [
      { database: "app", kind: "table", name: "public.later" },
      { database: "app", kind: "table column", name: "public.later.id" },
      { database: "app", kind: "table column", name: "public.kept.added" },
      { database: "app", kind: "view", name: "public.later_view" },
    ];
    const sessions = [{ database: "app", account: "app", application: "worker", client: "10.0.0.9" }];
    const plan = copyBackPlan(
      input({
        ...FAKE_COPY_BACK_FINDINGS,
        databases: [
          { name: "app", restoredBytes: 700, originalBytes: 900 },
          { name: "reports", restoredBytes: 300, originalBytes: 300 },
        ],
        removed,
        removedCount: 4,
        removedDigest: "d1",
        sessions,
        logBoundBytes: 2048,
      }),
    );
    expect(plan.confirmation?.warnings.slice(2)).toEqual([
      {
        kind: "objects-removed",
        count: 4,
        shown: [removed[0], removed[2], removed[3]],
      },
      { kind: "clients-connected", sessions },
      {
        kind: "copy-back-size",
        databases: [
          { name: "app", restoredBytes: 700, originalBytes: 900 },
          { name: "reports", restoredBytes: 300, originalBytes: 300 },
        ],
        bytes: 1000,
        logBoundBytes: 2048,
      },
      { kind: "copy-back-by-database", databases: 2 },
      { kind: "instance-kept" },
    ]);
  });

  it("shows a bounded number of the objects it removes, and counts them all", () => {
    const plan = copyBackPlan(
      input({ ...FAKE_COPY_BACK_FINDINGS, removed: objects(80), removedCount: 1200, removedDigest: "d" }),
    );
    const warning = plan.confirmation?.warnings.find((candidate) => candidate.kind === "objects-removed");
    if (warning?.kind !== "objects-removed") throw new Error("A warning of the objects removed expected.");
    expect(warning.count).toBe(1200);
    expect(warning.shown).toHaveLength(SHOWN_REMOVED_OBJECTS);
  });

  it("hands the digest the person confirmed to the copy, which stops if the objects changed", () => {
    const engine = new FakeEngine();
    const check = { ...FAKE_COPY_BACK_FINDINGS, removed: objects(1), removedCount: 1, removedDigest: "confirmed" };
    const plan = copyBackPlan(input(check, engine));
    const task = jobOf(plan.steps.find((step) => step.id === "copy")).tasks.find(
      (candidate) => candidate.name === "copy-back",
    );
    if (task === undefined) throw new Error("A copy task expected.");
    engine.addDatabase("orders-host");
    engine.addDatabase("restored-host");
    engine.copyBackFindings = check;
    expect(engine.runTask(task)).toBe(0);
    engine.copyBackFindings = { ...check, removedDigest: "changed" };
    expect(engine.runTask(task)).toBe(1);
    engine.copyBackFindings = {
      ...check,
      sessions: [{ database: "app", account: "app", application: "", client: "" }],
    };
    expect(engine.runTask(task)).toBe(1);
  });
});

describe("the objects removed worth showing", () => {
  it("leaves out the columns of a relation removed with them, not those of a relation kept", () => {
    expect(
      shownRemoved([
        { database: "app", kind: "view column", name: "public.v.a" },
        { database: "app", kind: "view", name: "public.v" },
        { database: "other", kind: "table column", name: "public.v.a" },
        { database: "app", kind: "table column", name: "nameless" },
      ]),
    ).toEqual([
      { database: "app", kind: "view", name: "public.v" },
      { database: "other", kind: "table column", name: "public.v.a" },
      { database: "app", kind: "table column", name: "nameless" },
    ]);
  });
});

describe("the gap in the protection a large copy back leaves", () => {
  const GIB = 1024 ** 3;
  const large: CopyBackCheck = {
    ...FAKE_COPY_BACK_FINDINGS,
    databases: [{ name: "app", restoredBytes: 10 * GIB, originalBytes: 8 * GIB }],
    logBoundBytes: 3 * GIB,
  };
  const gapOf = (check: CopyBackCheck, pace?: FullBackupPace) =>
    copyBackPlan(input(check, new FakeEngine(), pace)).confirmation?.warnings.find(
      (warning) => warning.kind === "protection-gap",
    );

  it("is announced when the databases loaded outgrow the log the original keeps, with the pace of a full backup", () => {
    expect(gapOf(large, { bytes: 4 * GIB, seconds: 800 })).toEqual({
      kind: "protection-gap",
      databaseBytes: 10 * GIB,
      logBoundBytes: 3 * GIB,
      uploadBytesPerSecond: Math.round((4 * GIB) / 800),
      fullBackupSeconds: 1000,
    });
    expect(gapOf(large)).toEqual({ kind: "protection-gap", databaseBytes: 10 * GIB, logBoundBytes: 3 * GIB });
  });

  it("is not announced when the log the original keeps holds the copy back, or nothing bounds it", () => {
    // The databases write more log than their size: what the trial of the large database measured.
    expect(gapOf({ ...large, logBoundBytes: Math.ceil(10 * GIB * COPY_BACK_LOG_PER_BYTE) })).toBeUndefined();
    expect(gapOf({ ...large, logBoundBytes: 15 * GIB })).toMatchObject({ kind: "protection-gap" });
    const { logBoundBytes: _, ...unbounded } = large;
    expect(gapOf(unbounded)).toBeUndefined();
  });

  it("takes the pace of the latest full backup the chains list", () => {
    const backup = (kind: "full" | "incremental", start: string, end: string, size: number): IndexedBackup =>
      ({
        number: 0,
        kind,
        times: { start: new Date(start), end: new Date(end) },
        object: { key: "k", size },
      }) as unknown as IndexedBackup;
    const chain = (backups: IndexedBackup[]): ChainIndex => ({ backups }) as unknown as ChainIndex;
    expect(
      latestFullBackup([
        chain([backup("full", "2026-12-20T08:00:00Z", "2026-12-20T08:10:00Z", 600)]),
        chain([
          backup("full", "2026-12-20T09:00:00Z", "2026-12-20T09:20:00Z", 2400),
          backup("incremental", "2026-12-20T10:00:00Z", "2026-12-20T10:01:00Z", 10),
        ]),
      ]),
    ).toEqual({ bytes: 2400, seconds: 1200 });
    expect(latestFullBackup([])).toBeUndefined();
  });
});

describe("a copy back of several databases", () => {
  const two: CopyBackCheck = {
    ...FAKE_COPY_BACK_FINDINGS,
    databases: [
      { name: "app", restoredBytes: 1000, originalBytes: 1200 },
      { name: "postgres", restoredBytes: 10, originalBytes: 10 },
    ],
  };
  const kinds = (check: CopyBackCheck) =>
    copyBackPlan(input(check)).confirmation?.warnings.filter((warning) =>
      ["copy-back-by-database", "databases-already-copied"].includes(warning.kind),
    );

  it("says each database is replaced on its own, which a failure part way leaves mixed", () => {
    expect(kinds(two)).toEqual([{ kind: "copy-back-by-database", databases: 2 }]);
    expect(kinds(FAKE_COPY_BACK_FINDINGS)).toEqual([]);
  });

  it("names the databases a copy back from this restored database already replaced, which it leaves", () => {
    expect(kinds({ ...FAKE_COPY_BACK_FINDINGS, alreadyCopied: ["reports"] })).toEqual([
      { kind: "databases-already-copied", databases: ["reports"] },
    ]);
  });

  it("copies them again when the person asks, under the digest that counts no database as copied", () => {
    const check: CopyBackCheck = { ...two, alreadyCopied: ["app"], removedDigest: "skip", copyAgainDigest: "all" };
    const engine = new FakeEngine();
    const plan = copyBackPlan(input(check, engine, undefined, true));
    expect(plan.confirmation?.warnings.some((warning) => warning.kind === "databases-already-copied")).toBe(false);
    expect(plan.confirmation?.warnings).toContainEqual({ kind: "copy-back-by-database", databases: 2 });
    const task = jobOf(plan.steps.find((step) => step.id === "copy")).tasks.find(
      (candidate) => candidate.name === "copy-back",
    );
    if (task === undefined) throw new Error("A copy task expected.");
    expect(task.variables).toContainEqual({ name: "EXPECTED_DIGEST", value: "all" });
    expect(task.variables).toContainEqual({ name: "COPY_AGAIN", value: "1" });
    engine.addDatabase("orders-host");
    engine.addDatabase("restored-host");
    engine.copyBackFindings = check;
    expect(engine.runTask(task)).toBe(0);
    const resumed = copyBackPlan(input(check, engine));
    const size = resumed.confirmation?.warnings.find((warning) => warning.kind === "copy-back-size");
    expect(size).toMatchObject({ databases: [{ name: "postgres" }], bytes: 10 });
    expect(
      jobOf(resumed.steps.find((step) => step.id === "copy")).tasks.find((candidate) => candidate.name === "copy-back")
        ?.variables,
    ).toContainEqual({ name: "EXPECTED_DIGEST", value: "skip" });
  });

  it("removes, when it is abandoned, what it kept to resume by, from the original only", () => {
    const plan = copyBackPlan(input(FAKE_COPY_BACK_FINDINGS));
    const tasks = jobOf(plan.cleanUp.find((step) => step.id === "clear-marks")).tasks;
    const clear = tasks.find((candidate) => candidate.name === "copy-back-marks-cleared");
    expect(clear?.variables).toContainEqual({ name: "RESTORED_HOST", value: "restored-host" });
    expect(
      clear?.variables.some((variable) => variable.name.startsWith("RESTORED_") && variable.name !== "RESTORED_HOST"),
    ).toBe(false);
    expect(plan.steps.some((step) => step.id === "clear-marks")).toBe(false);
  });

  it("is stopped by the fake engine as by a real one: on the digest and the sessions, not the space or the locks", () => {
    const engine = new FakeEngine();
    const task = jobOf(
      copyBackPlan(input(FAKE_COPY_BACK_FINDINGS, engine)).steps.find((step) => step.id === "copy"),
    ).tasks.find((candidate) => candidate.name === "copy-back");
    if (task === undefined) throw new Error("A copy task expected.");
    engine.addDatabase("orders-host");
    engine.addDatabase("restored-host");
    engine.copyBackFindings = {
      ...FAKE_COPY_BACK_FINDINGS,
      locks: { needed: 9999, available: 1 },
      space: { freeBytes: 1, neededBytes: 2 },
    };
    expect(engine.runTask(task)).toBe(0);
  });
});

describe("the threshold of the gap in protection", () => {
  const GIB = 1024 ** 3;
  const check: CopyBackCheck = {
    ...FAKE_COPY_BACK_FINDINGS,
    databases: [{ name: "app", restoredBytes: 2 * GIB, originalBytes: 2 * GIB }],
    logBoundBytes: 3 * GIB,
  };
  it("counts the log the agent holds for its uploads, which the original no longer keeps", () => {
    const gap = (queue?: number) =>
      copyBackPlan({
        ...input(check),
        ...(queue === undefined ? {} : { agentQueueBytes: queue }),
      }).confirmation?.warnings.find((warning) => warning.kind === "protection-gap");
    expect(gap()).toMatchObject({ kind: "protection-gap", logBoundBytes: 3 * GIB });
    expect(gap(GIB)).toBeUndefined();
    expect(
      copyBackPlan({
        ...input({ ...check, databases: [{ name: "app", restoredBytes: 5 * GIB, originalBytes: GIB }] }),
        agentQueueBytes: GIB,
      }).confirmation?.warnings.find((warning) => warning.kind === "protection-gap"),
    ).toMatchObject({ agentQueueBytes: GIB });
  });
});
