// The shell of the procedures (docs/adr/0016-procedures-as-plans.md): it carries out a plan step by step, with a
// platform API key or through the person in manual mode, and keeps a lasting cursor of the steps it finished. Each
// step first observes what is already done, so that a procedure interrupted anywhere resumes to its end, or is cleaned
// up. Its effects go through ports: the platform, the person, the store of the cursor, the repository's storage and
// the agents' states.

import type { AgentState } from "../repository/agent-state.js";
import type { DatabaseNote } from "../seams/engine.js";
import type { AgentId, DatabaseId } from "../repository/layout.js";
import { AccessDeniedError, type ObjectStorage } from "../repository/object-storage.js";
import {
  type DatabaseHandle,
  handleKey,
  type JobReport,
  type KnownDatabase,
  type KnownDatabases,
  type ManualInstruction,
  type Platform,
  type PlatformSession,
  type PlatformStep,
  type StepOutcome,
} from "../seams/platform.js";
import type {
  AgentCondition,
  AgentMark,
  Check,
  DeferredPlatformStep,
  FinishedStep,
  FollowedDatabase,
  PersonAction,
  Plan,
  PlanStep,
  ProcedureBlockReason,
  ProcedureProgress,
  ProcedureResult,
  StepId,
} from "./plan.js";

/** Where the shell keeps the cursor of one procedure. */
export interface ProgressStore {
  read(): Promise<ProcedureProgress | undefined>;
  /** Stores the progress, replacing the previous one, before the shell goes on. */
  write(progress: ProcedureProgress): Promise<void>;
}

/** What the person reports of a platform step they applied by hand. */
export interface ManualReport {
  /** The values the instruction asked for (`ManualInstruction.asks`). */
  readonly outcome: StepOutcome;
  /** For a check, the answer the task gave: whether it exited with 0. */
  readonly answer?: boolean;
  /** Whether a task of the job failed, which stops the procedure. */
  readonly failed?: boolean;
  /** For a check, the note tasks (`Check.notes`) that exited with 1. */
  readonly notes?: readonly string[];
}

/** The person, through the interface: what they do to their applications, and the steps they apply by hand. */
export interface Person {
  /** Asks the person to do something to their applications, and resolves once they say it is done. */
  act(request: { readonly step: StepId; readonly action: PersonAction }): Promise<void>;
  /**
   * Shows the person a platform step to apply by hand, and resolves with what they report once it is done. The step is
   * given for the record; the person sees the instruction, whose secrets the interface shows only on request.
   */
  apply(request: {
    readonly step: StepId;
    readonly instruction: ManualInstruction;
    readonly platformStep: PlatformStep;
    readonly check?: Check;
    /**
     * Whether the step may already be done in part: the procedure stopped while it was the current one, or it cleans
     * up. The person first looks on the platform at what is there (a job that ran keeps its tasks' results), as the
     * instruction says how.
     */
    readonly resumed: boolean;
  }): Promise<ManualReport>;
  /** Asks the person for facts about a database that no earlier step gave, read on the platform's screens. */
  tell(request: {
    readonly step: StepId;
    readonly database: DatabaseHandle;
    readonly facts: readonly (keyof KnownDatabase)[];
  }): Promise<KnownDatabase>;
}

/** How the shell reaches the platform: with a key, or through the person. */
export type PlatformAccess =
  | { readonly mode: "key"; readonly session: PlatformSession }
  | { readonly mode: "manual"; readonly platform: Platform };

/** What the shell reports as it goes, with no secret: step identifiers and states only. */
export interface ProcedureEvent {
  readonly step: StepId;
  readonly event: "skipped" | "found-done" | "applied" | "acted" | "answered" | "blocked" | "waiting";
  readonly detail?: string;
}

/** What the shell carries out a plan with. */
export interface ShellContext {
  readonly access: PlatformAccess;
  readonly person: Person;
  readonly progress: ProgressStore;
  /** The repository, for the steps on it. */
  readonly storage?: ObjectStorage;
  /** The latest verified state of an agent, for the steps that wait on it. */
  readonly agentState?: (agent: AgentId) => Promise<AgentState | undefined>;
  /** Whether the person accepted the plan's notices. */
  readonly acknowledged?: boolean;
  /** What the person typed to confirm a destructive procedure. */
  readonly confirmation?: string;
  readonly onEvent?: (event: ProcedureEvent) => void;
}

type StepResult =
  | { readonly state: "finished"; readonly step: FinishedStep }
  | { readonly state: "waiting" }
  | {
      readonly state: "blocked";
      readonly reason: ProcedureBlockReason;
      readonly resource?: string;
      readonly job?: JobReport;
    };

function initial(plan: Plan): ProcedureProgress {
  return {
    procedure: plan.procedure,
    id: plan.id,
    status: "running",
    confirmed: false,
    finished: [],
    known: plan.known,
    notCopied: [],
  };
}

function isDeferred(platform: PlatformStep | DeferredPlatformStep): platform is DeferredPlatformStep {
  return "build" in platform;
}

/** The database a platform step names, whose facts its instruction may lack. */
function databaseOf(step: PlatformStep): DatabaseHandle | undefined {
  switch (step.kind) {
    case "run-job":
      return step.job.database;
    case "configure-database":
    case "restart-database":
    case "start-database":
    case "delete-database":
    case "stop-database":
      return step.database;
    case "create-database":
      return { ref: step.like };
    default:
      return undefined;
  }
}

function lacking(known: KnownDatabases, database: DatabaseHandle, facts: readonly (keyof KnownDatabase)[]) {
  const have = known[handleKey(database)] ?? {};
  return facts.filter((fact) => have[fact] === undefined);
}

function merge(known: KnownDatabases, database: DatabaseHandle, facts: KnownDatabase): KnownDatabases {
  return { ...known, [handleKey(database)]: { ...known[handleKey(database)], ...facts } };
}

/**
 * What a step that created a database taught the shell of it, under its name and its reference. A database created
 * next to another goes on its server: the person is never asked for it.
 */
function learn(known: KnownDatabases, step: PlatformStep, outcome: StepOutcome): KnownDatabases {
  if (step.kind !== "create-database") {
    return known;
  }
  const server = known[handleKey({ ref: step.like })]?.server;
  const facts: KnownDatabase = {
    ...(server === undefined ? {} : { server }),
    ...(outcome.database === undefined ? {} : { ref: outcome.database }),
    ...(outcome.dataVolumes === undefined ? {} : { dataVolumes: [...outcome.dataVolumes] }),
    ...(outcome.host === undefined ? {} : { host: outcome.host }),
    ...(outcome.image === undefined ? {} : { image: outcome.image }),
  };
  const byName = merge(known, { name: step.name }, facts);
  return outcome.database === undefined ? byName : merge(byName, { ref: outcome.database }, facts);
}

/**
 * A check's answer from a job's report, or undefined if a task failed otherwise than by answering: a note task
 * answers too, by 0 or 1.
 */
function answerOf(report: JobReport, check: Check): boolean | undefined {
  const notes = new Set((check.notes ?? []).map((note) => note.task));
  for (const [task, state] of Object.entries(report.tasks)) {
    if (task === check.task) continue;
    const answered = state.state === "exited" && (state.exitCode === 0 || (notes.has(task) && state.exitCode === 1));
    if (!answered) return undefined;
  }
  const state = report.tasks[check.task];
  return state?.state === "exited" ? state.exitCode === 0 : undefined;
}

/** The notes a check's job raised: its note tasks that exited with 1. */
function notesOf(check: Check | undefined, exitedWithOne: (task: string) => boolean): DatabaseNote[] {
  return (check?.notes ?? []).filter((note) => exitedWithOne(note.task)).map((note) => note.note);
}

function exitedWithOne(report: JobReport, task: string): boolean {
  const state = report.tasks[task];
  return state?.state === "exited" && state.exitCode === 1;
}

function succeeded(report: JobReport): boolean {
  return Object.values(report.tasks).every((state) => state.state === "exited" && state.exitCode === 0);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

async function readAll(content: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of content) chunks.push(chunk);
  const bytes = new Uint8Array(chunks.reduce((length, chunk) => length + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

/** Carries out plans. One shell per procedure run; its state is the store's. */
class Shell {
  #progress: ProcedureProgress;
  /** Whether the next step carried out may already be done in part. */
  resumed = false;

  constructor(
    readonly plan: Plan,
    readonly context: ShellContext,
    progress: ProcedureProgress,
  ) {
    this.#progress = progress;
  }

  get progress(): ProcedureProgress {
    return this.#progress;
  }

  async save(progress: ProcedureProgress): Promise<void> {
    await this.context.progress.write(progress);
    this.#progress = progress;
  }

  emit(step: StepId, event: ProcedureEvent["event"], detail?: string): void {
    this.context.onEvent?.({ step, event, ...(detail === undefined ? {} : { detail }) });
  }

  /** Carries out one step from what is already done, and records nothing: the caller records it once finished. */
  async carryOut(step: PlanStep): Promise<StepResult> {
    switch (step.kind) {
      case "platform":
        return this.#platform(step);
      case "person":
        await this.context.person.act({ step: step.id, action: step.action });
        this.emit(step.id, "acted");
        return { state: "finished", step: { id: step.id } };
      case "storage":
        return this.#storage(step);
      case "agent":
        return this.#agent(step);
    }
  }

  async #platform(step: Extract<PlanStep, { kind: "platform" }>): Promise<StepResult> {
    const platformStep = await this.#resolve(step);
    const { access } = this.context;
    let outcome: StepOutcome;
    let answer: boolean | undefined;
    let notes: DatabaseNote[] = [];
    if (access.mode === "key") {
      const created = (this.#progress.created ?? [])
        .filter((item) => item.step === step.id)
        .map((item) => item.resource);
      const observed = await access.session.observe(platformStep, created);
      if (observed.state === "pending" && !(await this.#inputsThere(step))) {
        return this.#blocked(step.id, "input-gone");
      }
      if (observed.state === "blocked") {
        const report = observed.job;
        answer = step.check === undefined || report === undefined ? undefined : answerOf(report, step.check);
        if (answer === undefined || report === undefined) {
          return this.#blocked(step.id, observed.reason, report, observed.resource);
        }
        outcome = { job: report };
        notes = notesOf(step.check, (task) => exitedWithOne(report, task));
        this.emit(step.id, "found-done");
      } else if (observed.state === "done") {
        outcome = observed.outcome;
        this.emit(step.id, "found-done");
      } else {
        outcome = await access.session.apply(platformStep, observed, async (resource) => {
          await this.save({
            ...this.#progress,
            created: [...(this.#progress.created ?? []), { step: step.id, resource }],
          });
        });
        this.emit(step.id, "applied");
      }
      if (platformStep.kind === "run-job" && answer === undefined) {
        const report = outcome.job ?? (await access.session.readJob(platformStep.job.name));
        if (report === undefined) {
          return this.#blocked(step.id, "not-found");
        }
        if (step.check === undefined) {
          if (!succeeded(report)) return this.#blocked(step.id, "job-failed", report);
        } else {
          answer = answerOf(report, step.check);
          if (answer === undefined) return this.#blocked(step.id, "job-failed", report);
          notes = notesOf(step.check, (task) => exitedWithOne(report, task));
        }
      }
    } else {
      if (!(await this.#inputsThere(step))) {
        return this.#blocked(step.id, "input-gone");
      }
      const instruction = await this.#describe(step.id, platformStep, access.platform);
      const report = await this.context.person.apply({
        step: step.id,
        instruction,
        platformStep,
        ...(step.check === undefined ? {} : { check: step.check }),
        resumed: this.resumed,
      });
      if (report.failed === true) {
        return this.#blocked(step.id, "job-failed");
      }
      outcome = report.outcome;
      if (step.check !== undefined) {
        if (report.answer === undefined) {
          throw new Error("The person did not report the answer of a check.");
        }
        answer = report.answer;
        const raised = new Set(report.notes ?? []);
        notes = notesOf(step.check, (task) => raised.has(task));
      }
      this.emit(step.id, "applied");
    }
    if (answer !== undefined) {
      this.emit(step.id, "answered", answer ? "yes" : "no");
      if (step.check?.expect !== undefined && step.check.expect !== answer) {
        return this.#blocked(step.id, "unexpected-answer");
      }
    }
    const progress = this.#progress;
    const notCopied = [...new Set([...progress.notCopied, ...(outcome.notCopied ?? [])])];
    this.#progress = { ...progress, known: learn(progress.known, platformStep, outcome), notCopied };
    return {
      state: "finished",
      step: {
        id: step.id,
        outcome,
        ...(answer === undefined ? {} : { answer }),
        ...(notes.length === 0 ? {} : { notes }),
      },
    };
  }

  /** The platform step, written with what the shell knows, the person telling what it lacks in manual mode. */
  async #resolve(step: Extract<PlanStep, { kind: "platform" }>): Promise<PlatformStep> {
    const { platform } = step;
    if (!isDeferred(platform)) {
      return platform;
    }
    for (const need of platform.needs) {
      const missing = lacking(this.#progress.known, need.database, need.facts);
      if (missing.length === 0) continue;
      if (this.context.access.mode === "key") {
        throw new Error(`The step ${step.id} lacks facts that an earlier step should have given.`);
      }
      await this.#tell(step.id, need.database, missing);
    }
    return platform.build(this.#progress.known);
  }

  async #describe(id: StepId, step: PlatformStep, platform: Platform): Promise<ManualInstruction> {
    let instruction = platform.describe(step, this.#progress.known);
    const database = databaseOf(step);
    if (instruction.missing.length > 0 && database !== undefined) {
      await this.#tell(id, database, instruction.missing);
      instruction = platform.describe(step, this.#progress.known);
    }
    if (instruction.missing.length > 0) {
      throw new Error(`The instruction of the step ${id} still lacks facts the person did not give.`);
    }
    return instruction;
  }

  async #tell(id: StepId, database: DatabaseHandle, facts: readonly (keyof KnownDatabase)[]): Promise<void> {
    const told = await this.context.person.tell({ step: id, database, facts });
    await this.save({ ...this.#progress, known: merge(this.#progress.known, database, told) });
  }

  /**
   * Whether the objects a step's job reads are in the repository, those gone written again when the plan gives their
   * content: false if one is gone and the plan cannot give it.
   */
  async #inputsThere(step: Extract<PlanStep, { kind: "platform" }>): Promise<boolean> {
    if (step.reads === undefined || step.reads.length === 0) return true;
    const { storage } = this.context;
    if (storage === undefined) {
      throw new Error("A step that reads the repository needs the repository's storage.");
    }
    for (const read of step.reads) {
      if ((await storage.stat(read.key)) !== undefined) continue;
      if (read.content === undefined) return false;
      await storage.put(read.key, read.content);
      this.emit(step.id, "applied", "an input the storage no longer held written again");
    }
    return true;
  }

  async #storage(step: Extract<PlanStep, { kind: "storage" }>): Promise<StepResult> {
    const { storage } = this.context;
    if (storage === undefined) {
      throw new Error("A step on the repository needs the repository's storage.");
    }
    const { operation } = step;
    if (operation.kind === "put-object") {
      const existing = await storage.get(operation.key);
      if (existing !== undefined) {
        const same = sameBytes(await readAll(existing.content), operation.content);
        if (!same) return this.#blocked(step.id, "object-differs");
        this.emit(step.id, "found-done");
      } else {
        await storage.put(operation.key, operation.content);
        this.emit(step.id, "applied");
      }
    } else if (operation.kind === "take-back-object") {
      const existing = await storage.get(operation.key);
      let alone = true;
      for await (const key of storage.list(operation.prefix)) {
        if (key !== operation.key) {
          alone = false;
          break;
        }
      }
      if (existing !== undefined && alone && sameBytes(await readAll(existing.content), operation.content)) {
        await storage.delete(operation.key);
        this.emit(step.id, "applied");
      } else {
        this.emit(step.id, "found-done");
      }
    } else {
      try {
        for (const key of operation.keys) {
          if ((await storage.stat(key)) !== undefined) {
            await storage.delete(key);
          }
        }
      } catch (error) {
        if (operation.mayStay !== true || !(error instanceof AccessDeniedError)) throw error;
        this.emit(step.id, "skipped", "left in the storage, whose key may not delete");
        return { state: "finished", step: { id: step.id, left: true } };
      }
      this.emit(step.id, "applied");
    }
    return { state: "finished", step: { id: step.id } };
  }

  async #agent(step: Extract<PlanStep, { kind: "agent" }>): Promise<StepResult> {
    const { agentState } = this.context;
    if (agentState === undefined) {
      throw new Error("A step that waits on an agent needs the agents' states.");
    }
    const state = await agentState(step.agent);
    const reached =
      step.until === "resumed"
        ? agentResumed(state, await this.#markOf(step.id, state), step.followed)
        : agentConditionReached(state, step.until, step.database);
    if (!reached) {
      this.emit(step.id, "waiting", step.until);
      return { state: "waiting" };
    }
    this.emit(step.id, "found-done");
    return { state: "finished", step: { id: step.id } };
  }

  /** The state a step started waiting from, kept at its first look: none while the agent's state cannot be read. */
  async #markOf(id: StepId, state: AgentState | undefined): Promise<AgentMark | undefined> {
    const kept = this.#progress.agentMarks ?? [];
    const mark = kept.find((one) => one.step === id);
    if (mark !== undefined || state === undefined) return mark;
    const first: AgentMark = { step: id, sequence: state.sequence };
    await this.save({ ...this.#progress, agentMarks: [...kept, first] });
    return first;
  }

  #blocked(id: StepId, reason: ProcedureBlockReason, job?: JobReport, resource?: string): StepResult {
    this.emit(id, "blocked", reason);
    return {
      state: "blocked",
      reason,
      ...(resource === undefined ? {} : { resource }),
      ...(job === undefined ? {} : { job }),
    };
  }
}

function checkPlan(plan: Plan): void {
  const ids = new Set<StepId>();
  for (const step of plan.steps) {
    if (ids.has(step.id)) {
      throw new Error(`Two steps of the plan share the identifier ${step.id}.`);
    }
    if (step.when !== undefined) {
      const check = plan.steps.find((candidate) => candidate.id === step.when?.check);
      if (check === undefined || !ids.has(check.id) || check.kind !== "platform" || check.check === undefined) {
        throw new Error(`The step ${step.id} depends on a step that is not an earlier check.`);
      }
    }
    ids.add(step.id);
  }
}

async function loaded(plan: Plan, context: ShellContext): Promise<ProcedureProgress> {
  checkPlan(plan);
  const progress = (await context.progress.read()) ?? initial(plan);
  if (progress.procedure !== plan.procedure || progress.id !== plan.id) {
    throw new Error("The stored progress is of another procedure.");
  }
  const done = progress.finished.map((step) => step.id);
  if (done.length > plan.steps.length || done.some((id, index) => plan.steps[index]?.id !== id)) {
    throw new Error("The stored progress does not follow the plan: the plan changed since the procedure started.");
  }
  // Every step finished: the procedure is, even if the write of its status was interrupted.
  if (progress.status === "running" && done.length === plan.steps.length) {
    return { ...progress, status: "finished" };
  }
  return progress;
}

/**
 * Runs a procedure from where its stored progress stands to its end: it observes the current step, applies what
 * remains of it, records it as finished, and goes on. It stops at a step that waits on an agent (run it again later)
 * or that is blocked, and an error of a port (an interruption) propagates, the progress keeping every step finished
 * before it. Nothing is done until the person accepted the notices and typed the confirmation the plan asks for.
 *
 * @throws If the stored progress is of another procedure or does not follow the plan, the procedure was cleaned up,
 *   or a port fails.
 */
export async function runProcedure(plan: Plan, context: ShellContext): Promise<ProcedureResult> {
  const progress = await loaded(plan, context);
  if (progress.status === "cleaned-up" || progress.status === "cleaning-up") {
    throw new Error("The procedure was cleaned up, or is being cleaned up: plan a new one.");
  }
  if (progress.status === "finished") {
    return { state: "finished", progress };
  }
  const shell = new Shell(plan, context, progress);
  // A procedure confirmed before was stopped during its current step, or right after it.
  shell.resumed = progress.confirmed;
  if (!progress.confirmed) {
    const acknowledged = plan.notices.length === 0 || context.acknowledged === true;
    const confirmed = plan.confirmation === undefined || context.confirmation === plan.confirmation.expected;
    if (!acknowledged || !confirmed) {
      return { state: "unconfirmed", progress };
    }
    await shell.save({ ...progress, confirmed: true });
  }
  for (let index = shell.progress.finished.length; index < plan.steps.length; index++) {
    const step = plan.steps[index];
    if (step === undefined) break;
    let finished: FinishedStep;
    const condition = step.when;
    const answer = shell.progress.finished.find((done) => done.id === condition?.check)?.answer;
    if (condition !== undefined && answer !== condition.answer) {
      shell.emit(step.id, "skipped");
      finished = { id: step.id, skipped: true };
    } else {
      const notices = step.notices ?? [];
      if (notices.length > 0 && context.acknowledged !== true) {
        return { state: "unconfirmed", step: step.id, notices, progress: shell.progress };
      }
      const result = await shell.carryOut(step);
      if (result.state === "waiting") {
        return { state: "waiting", step: step.id, progress: shell.progress };
      }
      if (result.state === "blocked") {
        return {
          state: "blocked",
          step: step.id,
          reason: result.reason,
          ...(result.resource === undefined ? {} : { resource: result.resource }),
          ...(result.job === undefined ? {} : { job: result.job }),
          progress: shell.progress,
        };
      }
      finished = result.step;
    }
    shell.resumed = false;
    await shell.save({ ...shell.progress, finished: [...shell.progress.finished, finished] });
  }
  await shell.save({ ...shell.progress, status: "finished" });
  return { state: "finished", progress: shell.progress };
}

/**
 * Cleans up a procedure interrupted before its end: carries out the plan's clean-up steps, each observing first what
 * is already gone, so that it runs from wherever the procedure stopped, and again after an interruption of its own.
 * The procedure cannot be run again once its clean-up has started.
 *
 * @throws If the procedure finished: another procedure undoes it (a discard, a deactivation). Or if a port fails.
 */
export async function cleanUpProcedure(plan: Plan, context: ShellContext): Promise<ProcedureResult> {
  const progress = await loaded(plan, context);
  if (progress.status === "finished") {
    throw new Error("A finished procedure is not cleaned up: another procedure undoes what it did.");
  }
  const shell = new Shell(plan, context, progress);
  shell.resumed = true;
  if (progress.status === "running") {
    await shell.save({ ...progress, status: "cleaning-up" });
  }
  for (const step of plan.cleanUp) {
    const result = await shell.carryOut(step);
    if (result.state === "waiting") {
      return { state: "waiting", step: step.id, progress: shell.progress };
    }
    if (result.state === "blocked") {
      return {
        state: "blocked",
        step: step.id,
        reason: result.reason,
        ...(result.resource === undefined ? {} : { resource: result.resource }),
        ...(result.job === undefined ? {} : { job: result.job }),
        progress: shell.progress,
      };
    }
  }
  await shell.save({ ...shell.progress, status: "cleaned-up" });
  return { state: "finished", progress: shell.progress };
}

/**
 * Whether the state an agent wrote meets what a step waits for. Pure, and without a key: a procedure that waits on an
 * agent is checked from the agent's state alone, and run again only once the wait is over.
 */
export function agentConditionReached(
  state: AgentState | undefined,
  until: Exclude<AgentCondition, "resumed">,
  database: DatabaseId | undefined,
): boolean {
  if (state === undefined) return false;
  if (until === "reporting") return true;
  const listed = state.databases.find((one) => one.database === database);
  return until === "tracking" ? listed !== undefined : listed === undefined || listed.released === true;
}

/**
 * Whether an agent deployed again took up the databases it followed: its state comes after the one the wait started
 * from (`mark`), lists each of them, and tells the log it holds for the agent wherever the former state did. Pure, and
 * without a key, as `agentConditionReached`. Never without a mark: any state could then be the former agent's.
 */
export function agentResumed(
  state: AgentState | undefined,
  mark: AgentMark | undefined,
  followed: readonly FollowedDatabase[],
): boolean {
  if (state === undefined || mark === undefined || state.sequence <= mark.sequence) return false;
  return followed.every(({ database, readsLog }) => {
    const listed = state.databases.find((one) => one.database === database);
    return listed !== undefined && (!readsLog || listed.retainedLogBytes !== undefined);
  });
}
