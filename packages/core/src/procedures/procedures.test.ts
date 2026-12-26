import { describe, expect, it } from "vitest";

import { ChainBuilder, minute, engine as chainEngine } from "../backup/chains.test-support.js";
import type { AgentState } from "../repository/agent-state.js";
import { digestOf } from "../repository/digest.js";
import { type AgentId, agentId, agentKey, chainId, databaseId, restoreInputsKey } from "../repository/layout.js";
import { AccessDeniedError, type ObjectStorage } from "../repository/object-storage.js";
import { restoreSource } from "../restore/window.js";
import type { CopyContext, RenderedSettings, RestorePlan, RestoreRequest } from "../seams/engine.js";
import type { TaskVariable } from "../seams/jobs.js";
import {
  type AgentDefinition,
  type DatabaseDetails,
  handleKey,
  type KnownDatabase,
  type PlatformSession,
  type StepOutcome,
} from "../seams/platform.js";
import { derivedResourceName, resourceName, Secret } from "../seams/values.js";
import { FAKE_COPY_BACK_FINDINGS, FakeEngine } from "../testing/fake-engine.js";
import { type FakeDatabase, FakeInterruption, FakePlatform } from "../testing/fake-platform.js";
import { MemoryObjectStorage } from "../testing/memory-object-storage.js";
import { activatePlan, deactivatePlan } from "./activation.js";
import { configureAgentPlan, installAgentPlan, updateAgentPlan } from "./agent.js";
import { procedureResourceName, VERSION_TASK } from "./common.js";
import { describeCleanUp, describeProcedure } from "./describe.js";
import { deleteBackupsPlan, discardPlan } from "./discard.js";
import { type Plan, procedureId, type ProcedureProgress, ProcedureRefusedError, type ProcedureResult } from "./plan.js";
import {
  RESTORE_FETCH_VARIABLES,
  restoreCleanUpPlan,
  type RestoreInputs,
  restoredName,
  restorePlan,
} from "./restore.js";
import {
  agentConditionReached,
  agentResumed,
  cleanUpProcedure,
  type Person,
  type ProcedureEvent,
  runProcedure,
  type ShellContext,
} from "./shell.js";
import { REPOINT_POINT_OF_NO_RETURN } from "./repoint.js";
import { copyBackPlan, type RepointInput, repointPlan } from "./switchover.js";

// Every secret of the tests: none may reach an instruction, the progress or the shell's events.
const KEY = Secret.of("secret-platform-key");
const MAIN_PASSWORD = "secret-main-password";
const REPLICATION_PASSWORD = "secret-replication-password";
const SIGNING_KEY = "secret-signing-key";
const CHAIN_KEY = "secret-chain-key";
const STORAGE_KEY = "secret-storage-key";
const SECRETS = [KEY.reveal(), MAIN_PASSWORD, REPLICATION_PASSWORD, SIGNING_KEY, CHAIN_KEY, STORAGE_KEY];

const AGENT = agentId("agent-1");
const ORDERS = databaseId("orders");
const RESTORED = databaseId("orders-restored");
const DATABASES_VARIABLE = "PITRUS_DATABASES";
/** The databases the fake agent keeps in its settings, marked abandoned. */
const ABANDONED_VARIABLE = "PITRUS_ABANDONED";

/** Stops a procedure at the n-th point where an effect can be interrupted, counted from 0, once armed. */
class Interrupter {
  #budget: number | undefined;
  #points = 0;
  /** The number of steps the procedure had finished when it was stopped. */
  stoppedAt: number | undefined;
  progress: ProcedureProgress | undefined;

  arm(budget: number): void {
    this.#budget = budget;
    this.#points = 0;
  }

  disarm(): void {
    this.#budget = undefined;
  }

  point(): void {
    if (this.#budget === undefined) return;
    if (this.#points++ >= this.#budget) {
      this.stoppedAt = this.progress?.finished.length ?? 0;
      this.#budget = undefined;
      throw new FakeInterruption();
    }
  }
}

/** The platform, the engine, the repository and the agent of a test. */
class World {
  readonly interrupter = new Interrupter();
  readonly engine = new FakeEngine();
  readonly platform: FakePlatform;
  readonly session: PlatformSession;
  readonly original: FakeDatabase;
  readonly storage = new MemoryObjectStorage();
  readonly events: ProcedureEvent[] = [];
  readonly fetched: string[] = [];
  #stored: string | undefined;
  /** Whether the agent writes its state, and so whether the procedures that wait on it go on. */
  agentReports = true;
  /** The sequence of the agent's last state: it writes one before each look of a procedure, unless told otherwise. */
  sequence = 0;

  constructor(options: { readonly startup?: readonly string[]; readonly detached?: boolean } = {}) {
    this.platform = new FakePlatform({
      apiKey: KEY,
      engine: this.engine,
      agentCommand: (command, task, work) => {
        if (command !== "restore-fetch") return 127;
        const given = (name: string) => task.variables.find((v) => v.name === name)?.value;
        const key = given(RESTORE_FETCH_VARIABLES.inputsKey);
        const keys = given(RESTORE_FETCH_VARIABLES.chainKeys);
        if (typeof key !== "string" || !(keys instanceof Secret)) return 2;
        // The inputs as the restore wrote them, read back and checked against the digest the job carries.
        const bytes = this.storage.peek(key);
        if (
          bytes === undefined ||
          String(bytes.length) !== given(RESTORE_FETCH_VARIABLES.inputsSize) ||
          digestOf(bytes) !== given(RESTORE_FETCH_VARIABLES.inputsDigest)
        ) {
          return 1;
        }
        const inputs = JSON.parse(new TextDecoder().decode(bytes)) as RestoreInputs;
        for (const object of inputs.objects) {
          work.set(object.file, "decrypted");
          this.fetched.push(object.file);
        }
        for (const file of inputs.files) work.set(file.name, file.content);
        return 0;
      },
    });
    this.original = this.platform.addDatabase({
      name: "orders",
      mainPassword: Secret.of(MAIN_PASSWORD),
      startup: options.startup ?? ["--keep=1", "--on-archive=send"],
      notCopiable: ["shared-memory-size"],
      ...(options.detached === true ? { onPlatformNetwork: false } : {}),
    });
    this.session = this.platform.open(KEY);
    this.platform.beforePart = () => {
      this.interrupter.point();
    };
  }

  /** The original as the platform reads it. */
  async details(): Promise<DatabaseDetails> {
    const details = await this.session.readDatabase({ ref: this.original.ref });
    if (details === undefined) throw new Error("The original is gone.");
    return details;
  }

  /** The repository, whose writes and deletions can be interrupted. */
  get repository(): ObjectStorage {
    const storage = this.storage;
    const point = () => {
      this.interrupter.point();
    };
    return {
      put: async (key, content) => {
        point();
        await storage.put(key, content);
      },
      get: (key) => storage.get(key),
      stat: (key) => storage.stat(key),
      list: (prefix) => storage.list(prefix),
      delete: async (key) => {
        point();
        await storage.delete(key);
      },
    };
  }

  /**
   * The agent's state, as the fake agent would write it: the databases its deployed settings name, those marked
   * abandoned released, as the agent writes them once it released them and closed their chains.
   */
  agentState(agent: AgentId): Promise<AgentState | undefined> {
    const service = this.platform.agents.get(resourceName({ purpose: "agent", owner: agent }));
    const deployed = service?.deployedSettings;
    if (!this.agentReports || deployed === undefined) return Promise.resolve(undefined);
    const ids = (name: string): string[] => {
      const listed = deployed.find((v) => v.name === name)?.value;
      return typeof listed === "string" ? listed.split(",").filter((id) => id.length > 0) : [];
    };
    this.sequence += 1;
    return Promise.resolve({
      agent,
      sequence: this.sequence,
      written: minute(10),
      databases: [
        ...ids(DATABASES_VARIABLE).map((id) => ({ database: databaseId(id), chains: [], retainedLogBytes: 0 })),
        ...ids(ABANDONED_VARIABLE).map((id) => ({ database: databaseId(id), chains: [], released: true as const })),
      ],
    });
  }

  /** The person, who applies steps by hand on the platform in manual mode, as they would through its screens. */
  get person(): Person {
    const point = () => {
      this.interrupter.point();
    };
    const session = this.session;
    return {
      act: () => {
        point();
        return Promise.resolve();
      },
      tell: async ({ database, facts }) => {
        point();
        const details = await session.readDatabase(database);
        if (details === undefined) throw new Error("The person finds no such database.");
        const all: KnownDatabase = {
          ref: details.ref,
          image: details.image,
          host: details.host,
          dataVolumes: details.dataVolumes,
          dataPath: details.dataPath,
          server: details.server,
        };
        return Object.fromEntries(facts.map((fact) => [fact, all[fact]]));
      },
      apply: async ({ instruction, platformStep, check }) => {
        point();
        const observed = await session.observe(platformStep);
        let outcome: StepOutcome;
        if (observed.state === "blocked") {
          if (check === undefined || observed.job === undefined) return { outcome: {}, failed: true };
          outcome = { job: observed.job };
        } else if (observed.state === "done") {
          outcome = observed.outcome;
        } else {
          outcome = await session.apply(platformStep, observed);
        }
        const report = outcome.job;
        const asked = Object.fromEntries(instruction.asks.map((field) => [field, outcome[field]])) as StepOutcome;
        if (report === undefined) return { outcome: asked };
        const noteTasks = new Set((check?.notes ?? []).map((note) => note.task));
        const raised = [...noteTasks].filter((task) => {
          const state = report.tasks[task];
          return state?.state === "exited" && state.exitCode === 1;
        });
        const others = Object.entries(report.tasks).filter(([task]) => task !== check?.task && !raised.includes(task));
        if (others.some(([, state]) => state.state !== "exited" || state.exitCode !== 0)) {
          return { outcome: asked, failed: true };
        }
        const answer = check === undefined ? undefined : report.tasks[check.task];
        const notes = raised.length === 0 ? {} : { notes: raised };
        return answer?.state === "exited"
          ? { outcome: asked, answer: answer.exitCode === 0, ...notes }
          : { outcome: asked, ...notes };
      },
    };
  }

  /** The context of a run, the confirmation typed as the plan expects it. */
  contextFor(plan: Plan, mode: "key" | "manual", extra: Partial<ShellContext> = {}): ShellContext {
    const expected = plan.confirmation?.expected;
    return this.context(mode, { ...(expected === undefined ? {} : { confirmation: expected }), ...extra });
  }

  context(mode: "key" | "manual", extra: Partial<ShellContext> = {}): ShellContext {
    return {
      access: mode === "key" ? { mode, session: this.session } : { mode, platform: this.platform },
      person: this.person,
      progress: {
        read: () =>
          Promise.resolve(this.#stored === undefined ? undefined : (JSON.parse(this.#stored) as ProcedureProgress)),
        write: (progress) => {
          this.interrupter.progress = progress;
          this.interrupter.point();
          this.#stored = JSON.stringify(progress);
          return Promise.resolve();
        },
      },
      storage: this.repository,
      agentState: (agent) => this.agentState(agent),
      acknowledged: true,
      confirmation: "orders",
      onEvent: (event) => this.events.push(event),
      ...extra,
    };
  }

  /** Forgets the stored progress, to run another procedure. */
  forget(): void {
    this.#stored = undefined;
  }

  stored(): string | undefined {
    return this.#stored;
  }

  /** What a procedure leaves on the platform and in the repository, without counters a resumption may change. */
  snapshot(): unknown {
    return {
      databases: [...this.platform.databases.values()].map((d) => ({
        name: d.name,
        status: d.status,
        startup: d.startup,
        inEffect: d.settingsInEffect,
        files: d.files.map((file) => [file.path, String(file.content)]),
        volume: [...d.volume],
      })),
      jobs: [...this.platform.jobs.keys()],
      agents: [...this.platform.agents.values()].map((agent) => ({
        name: agent.name,
        image: agent.image,
        settings: agent.settings.map((v) => [v.name, v.value instanceof Secret ? v.value.reveal() : v.value]),
        deployed: agent.deployedSettings?.map((v) => [v.name, v.value instanceof Secret ? v.value.reveal() : v.value]),
      })),
      objects: this.storage.keys(),
      accounts: [...(this.engine.find("orders")?.accounts ?? [])],
    };
  }
}

function agentDefinition(
  world: World,
  databases: readonly string[],
  extra: readonly TaskVariable[] = [],
  abandoned: readonly string[] = [],
): AgentDefinition {
  return {
    name: resourceName({ purpose: "agent", owner: AGENT }),
    server: world.original.server,
    placeRef: world.original.placeRef,
    image: "agent:1",
    settings: [
      { name: DATABASES_VARIABLE, value: databases.join(",") },
      ...(abandoned.length === 0 ? [] : [{ name: ABANDONED_VARIABLE, value: abandoned.join(",") }]),
      { name: "PITRUS_SIGNING_KEY", value: Secret.of(SIGNING_KEY) },
      ...extra,
    ],
  };
}

const replication = { account: "pitrus", password: Secret.of(REPLICATION_PASSWORD) };

async function activateIn(world: World, id = "pactivate"): Promise<Plan> {
  return activatePlan({
    id: procedureId(id),
    engine: world.engine,
    version: "1",
    database: await world.details(),
    databaseId: ORDERS,
    replication,
    channel: "arguments",
    agentImage: "agent:1",
    agent: { id: AGENT, definition: agentDefinition(world, [ORDERS]) },
  });
}

/** Chains a and b, the log after the change of chain encrypted with b's key: a restore needs both keys. */
function chains() {
  const a = new ChainBuilder("a").backup(0, 5, 0, 2).log(0, 60, 0);
  const b = new ChainBuilder("b", { previous: "a" }).backup(60, 65, 6, 7).log(60, 150, 6);
  return [a.build(), b.build()];
}

async function restoreIn(
  world: World,
  id = "prestore",
  given: Partial<Parameters<typeof restorePlan>[0]> = {},
): Promise<Plan> {
  const source = restoreSource(chains(), minute(6.5), { engine: chainEngine, now: minute(100) });
  if (source === undefined) throw new Error("No restore source.");
  return restorePlan({
    id: procedureId(id),
    engine: world.engine,
    version: "1",
    original: await world.details(),
    target: minute(6.5),
    source,
    chainKeys: [
      { chain: chainId("a"), key: Secret.of(CHAIN_KEY) },
      { chain: chainId("b"), key: Secret.of(`${CHAIN_KEY}-b`) },
    ],
    storage: [{ name: "PITRUS_STORAGE_SECRET", value: Secret.of(STORAGE_KEY) }],
    agentImage: "agent:1",
    ...given,
  });
}

/** An agent that follows the original in version 1, and the plan that has it run version 2. */
async function updateIn(world: World): Promise<Plan> {
  await runToEnd(
    world,
    configureAgentPlan({ id: procedureId("pfirst"), definition: agentDefinition(world, [ORDERS]) }),
  );
  return updateAgentPlan({
    id: procedureId("pupdate"),
    agent: AGENT,
    definition: { ...agentDefinition(world, [ORDERS]), image: "agent:2" },
    formerImage: "agent:1",
    followed: [{ database: ORDERS, readsLog: true }],
  });
}

/** Runs a procedure, and again while it waits for its agent, which writes its state meanwhile. */
async function runThrough(plan: Plan, context: ShellContext): Promise<ProcedureResult> {
  const result = await runProcedure(plan, context);
  return result.state === "waiting" ? runProcedure(plan, context) : result;
}

/** Runs a procedure to its end, without interruption, in a world. */
async function runToEnd(world: World, plan: Plan, mode: "key" | "manual" = "key"): Promise<ProcedureProgress> {
  world.forget();
  const result = await runThrough(plan, world.contextFor(plan, mode));
  if (result.state !== "finished") throw new Error(`${plan.procedure} did not finish: ${JSON.stringify(result)}`);
  return result.progress;
}

function restoredHost(progress: ProcedureProgress, id: string): string {
  const host = progress.known[`name:${restoredName(procedureId(id))}`]?.host;
  if (host === undefined) throw new Error("No host for the restored database.");
  return host;
}

/** Activates the original, restores it, and plans the repoint to the restored database. */
async function repointIn(world: World, given: Partial<RepointInput> = {}): Promise<Plan> {
  await runToEnd(world, await activateIn(world));
  const restored = await runToEnd(world, await restoreIn(world));
  return repointPlan({
    id: procedureId("prepoint"),
    engine: world.engine,
    version: "1",
    original: await world.details(),
    restored: { name: restoredName(procedureId("prestore")), host: restoredHost(restored, "prestore") },
    restoredKnown: restored.known[`name:${restoredName(procedureId("prestore"))}`] ?? {},
    target: minute(6.5),
    agentImage: "agent:1",
    replication: { account: "pitrus", password: Secret.of(REPLICATION_PASSWORD) },
    abandonOriginal: { id: AGENT, definition: agentDefinition(world, [], [], [ORDERS]) },
    trackCopy: { id: AGENT, definition: agentDefinition(world, [RESTORED], [], [ORDERS]) },
    restoredId: RESTORED,
    originalId: ORDERS,
    stopOriginal: true,
    keptOff: { secretCommands: [], leftOutVariables: [], subscriptions: [] },
    ...given,
  });
}

/** A procedure of the architecture, section 4.3, with what the world holds before it. */
interface Scenario {
  readonly name: string;
  readonly startup?: readonly string[];
  /** Prepares the world, uninterrupted, and plans the procedure. */
  plan(world: World): Promise<Plan>;
  /** What the procedure leaves, checked on the uninterrupted run. */
  check?(world: World, progress: ProcedureProgress, mode: "key" | "manual"): void;
}

const scenarios: readonly Scenario[] = [
  {
    name: "install an agent",
    plan: (world) =>
      Promise.resolve(
        installAgentPlan({
          id: procedureId("pinstall"),
          agent: AGENT,
          certificate: new TextEncoder().encode("certificate"),
          definition: agentDefinition(world, []),
        }),
      ),
    check(world) {
      expect(world.storage.keys()).toEqual([agentKey(AGENT)]);
      expect(world.platform.agents.size).toBe(1);
    },
  },
  {
    name: "set an agent's settings",
    async plan(world) {
      await runToEnd(world, configureAgentPlan({ id: procedureId("pfirst"), definition: agentDefinition(world, []) }));
      return configureAgentPlan({ id: procedureId("pconfigure"), definition: agentDefinition(world, [ORDERS]) });
    },
  },
  {
    name: "replace an agent's version",
    plan: (world) => updateIn(world),
    check(world) {
      const [agent] = world.platform.agents.values();
      expect(agent?.image).toBe("agent:2");
      // The same service, deployed once more: its volume, where the agent keeps what it has not stored yet, stays.
      expect(world.platform.agents.size).toBe(1);
      expect(agent?.deployments).toBe(2);
      expect(world.original.restarts).toBe(0);
    },
  },
  {
    name: "activate a database",
    plan: (world) => activateIn(world),
    check(world, progress) {
      expect(world.original.settingsInEffect).toEqual({
        channel: "arguments",
        arguments: ["--keep=1", "--on-archive=send", "--log=on"],
      });
      expect(world.original.restarts).toBe(1);
      expect(progress.finished.find((step) => step.id === "check-before")?.answer).toBe(false);
      expect(world.platform.jobs.size).toBe(0);
    },
  },
  {
    name: "activate a database whose settings are already in effect",
    startup: ["--keep=1", "--log=on"],
    plan: (world) => activateIn(world),
    check(world, progress) {
      expect(world.original.restarts).toBe(0);
      expect(progress.finished.filter((step) => step.skipped === true).map((step) => step.id)).toEqual(["restart"]);
    },
  },
  {
    name: "deactivate a database",
    async plan(world) {
      await runToEnd(world, await activateIn(world));
      return deactivatePlan({
        id: procedureId("pdeactivate"),
        engine: world.engine,
        version: "1",
        database: await world.details(),
        databaseId: ORDERS,
        replication,
        channel: "arguments",
        agentImage: "agent:1",
        agent: { id: AGENT, definition: agentDefinition(world, [], [], [ORDERS]) },
        removeSettings: true,
      });
    },
    check(world) {
      expect(world.original.settingsInEffect).toEqual({
        channel: "arguments",
        arguments: ["--keep=1", "--on-archive=send"],
      });
      expect(world.original.files).toEqual([]);
    },
  },
  {
    name: "restore next to the original",
    plan: (world) => restoreIn(world),
    check(world, progress, mode) {
      const copy = world.platform.find({ name: restoredName(procedureId("prestore")) });
      expect(copy?.status).toBe("running");
      expect(copy?.startup).toEqual({ channel: "arguments", arguments: ["--keep=1"] });
      expect(world.original.status).toBe("running");
      expect(world.platform.jobs.size).toBe(0);
      // The copy goes on the original's server, which the shell knows without asking the person.
      expect(progress.known[`name:${restoredName(procedureId("prestore"))}`]?.server).toBe(world.original.server);
      // With a key, the platform reports what it could not copy; by hand, the person sees it on the platform.
      expect(progress.notCopied).toEqual(mode === "key" ? ["shared-memory-size"] : []);
      const source = restoreSource(chains(), minute(6.5), { engine: chainEngine, now: minute(100) });
      expect(source?.keys.map((key) => key.chain)).toEqual(["a", "b"]);
      expect(new Set(world.fetched)).toEqual(
        new Set(["backup-0", ...(source?.segments ?? []).map((_, i) => `segment-${String(i)}`)]),
      );
    },
  },
  {
    name: "copy back into the original",
    async plan(world) {
      const restored = await runToEnd(world, await restoreIn(world));
      return copyBackPlan({
        id: procedureId("pcopyback"),
        engine: world.engine,
        version: "1",
        original: await world.details(),
        restored: { name: restoredName(procedureId("prestore")), host: restoredHost(restored, "prestore") },
        target: minute(6.5),
        agentImage: "agent:1",
        agent: {
          id: AGENT,
          definition: agentDefinition(world, [ORDERS], [{ name: "PITRUS_FULL_BACKUP", value: ORDERS }]),
        },
        check: FAKE_COPY_BACK_FINDINGS,
      });
    },
    check(world) {
      expect(world.platform.jobs.size).toBe(0);
      expect(world.platform.agents.size).toBe(1);
    },
  },
  {
    name: "point the applications at the restored database",
    plan: (world) => repointIn(world),
    check(world) {
      expect(world.platform.agents.size).toBe(1);
      expect(world.platform.jobs.size).toBe(0);
      expect(world.original.status).toBe("stopped");
      const copy = world.platform.find({ name: restoredName(procedureId("prestore")) });
      const inEffect = copy?.settingsInEffect;
      expect(inEffect?.channel === "arguments" ? inEffect.arguments : []).toContain("--on-archive=send");
      expect(world.engine.find(copy?.host ?? "")?.givenBack).toBe(1);
    },
  },
  {
    name: "discard a restored database",
    async plan(world) {
      await runToEnd(world, await restoreIn(world));
      return discardPlan({
        id: procedureId("pdiscard"),
        database: { name: restoredName(procedureId("prestore")), working: false },
      });
    },
    check(world) {
      expect(world.platform.databases.size).toBe(1);
    },
  },
  {
    name: "discard the working database a repoint left",
    async plan(world) {
      await runToEnd(world, await repointIn(world));
      return discardPlan({
        id: procedureId("pdiscard"),
        database: { name: restoredName(procedureId("prestore")), working: true },
        agent: { id: AGENT, definition: agentDefinition(world, [], [], [RESTORED]), databaseId: RESTORED },
      });
    },
  },
  {
    name: "delete backups",
    async plan(world) {
      const keys = [
        "agent-1/orders/chains/a/backup-0",
        "agent-1/orders/chains/a/key",
        "agent-1/orders/chains/a/index/0",
      ];
      const others = ["agent-1/orders/chains/b/backup-0", "agent-1/orders/chains/b/index/0"];
      for (const key of [...keys, ...others]) await world.storage.put(key, new Uint8Array([1]));
      return deleteBackupsPlan({
        id: procedureId("pdelete"),
        databaseName: "orders",
        deletions: [{ chain: chainId("a"), keys }],
        confirm: true,
      });
    },
    check(world) {
      expect(world.storage.keys()).toEqual(["agent-1/orders/chains/b/backup-0", "agent-1/orders/chains/b/index/0"]);
    },
  },
];

function newWorld(scenario: Scenario): World {
  return new World(scenario.startup === undefined ? {} : { startup: scenario.startup });
}

function expectNoSecret(text: string | undefined, what: string): void {
  for (const secret of SECRETS) {
    expect(text?.includes(secret), `${what} holds a secret`).not.toBe(true);
  }
}

describe.each(scenarios)("$name", (scenario) => {
  it.each(["key", "manual"] as const)(
    "with access %s: stopped at every point of every step, resumes to the state of an uninterrupted run",
    async (mode) => {
      const reference = newWorld(scenario);
      const referencePlan = await scenario.plan(reference);
      reference.forget();
      const finished = await runThrough(referencePlan, reference.contextFor(referencePlan, mode));
      expect(finished.state).toBe("finished");
      if (finished.state !== "finished") return;
      scenario.check?.(reference, finished.progress, mode);
      const expected = reference.snapshot();
      expectNoSecret(reference.stored(), "The progress");
      expectNoSecret(JSON.stringify(reference.events), "The events");

      const stoppedAt = new Set<number>();
      for (let budget = 0; ; budget++) {
        const world = newWorld(scenario);
        const plan = await scenario.plan(world);
        world.forget();
        world.interrupter.arm(budget);
        let first: ProcedureResult;
        try {
          first = await runThrough(plan, world.contextFor(plan, mode));
        } catch (error) {
          expect(error).toBeInstanceOf(FakeInterruption);
          stoppedAt.add(world.interrupter.stoppedAt ?? -1);
          const resumed = await runThrough(plan, world.contextFor(plan, mode));
          expect(resumed.state).toBe("finished");
          expect(world.snapshot()).toEqual(expected);
          continue;
        }
        expect(first.state).toBe("finished");
        break;
      }
      // Every step was interrupted at least once: inside it, or before its end was recorded.
      expect([...stoppedAt].sort((a, b) => a - b)).toEqual(
        Array.from({ length: referencePlan.steps.length + 1 }, (_, index) => index),
      );
    },
  );

  it("renders the same steps as manual instructions, without a secret", async () => {
    const world = newWorld(scenario);
    const plan = await scenario.plan(world);
    const progress = await runToEnd(world, plan, "key");
    const rendered = describeProcedure(plan, world.platform, progress.known);
    expect(rendered.map((step) => step.id)).toEqual(plan.steps.map((step) => step.id));
    for (const [index, step] of rendered.entries()) {
      const planned = plan.steps[index];
      expect(step.kind).toBe(
        planned?.kind === "storage" ? "automatic" : planned?.kind === "agent" ? "follow" : planned?.kind,
      );
      if (step.kind === "platform") {
        expect(step.missing).toEqual([]);
        expect(step.instruction?.missing).toEqual([]);
        expect(step.instruction?.message.length).toBeGreaterThan(0);
      }
    }
    expectNoSecret(JSON.stringify(rendered), "An instruction");
    expectNoSecret(JSON.stringify(describeCleanUp(plan, world.platform, progress.known)), "A clean-up instruction");
  });
});

describe("cleaning up an interrupted procedure", () => {
  const cleaned = scenarios.filter((scenario) =>
    ["install an agent", "activate a database", "restore next to the original", "copy back into the original"].includes(
      scenario.name,
    ),
  );

  it.each(cleaned)("$name: from every point, deletes what the procedure created for itself", async (scenario) => {
    for (let budget = 0; ; budget++) {
      const world = newWorld(scenario);
      const plan = await scenario.plan(world);
      const before = { databases: world.platform.databases.size, agents: [...world.platform.agents.keys()] };
      world.forget();
      world.interrupter.arm(budget);
      try {
        await runProcedure(plan, world.contextFor(plan, "key"));
      } catch (error) {
        expect(error).toBeInstanceOf(FakeInterruption);
        if (world.interrupter.progress?.status === "finished") {
          // Stopped on the write of its status: every step is finished, so is the procedure.
          await expect(cleanUpProcedure(plan, world.contextFor(plan, "key"))).rejects.toThrow("finished procedure");
          continue;
        }
        const result = await cleanUpProcedure(plan, world.contextFor(plan, "key"));
        expect(result.state).toBe("finished");
        expect(result.progress.status).toBe("cleaned-up");
        expect(world.platform.jobs.size).toBe(0);
        expect(world.platform.databases.size).toBe(before.databases);
        if (scenario.name === "install an agent") expect([...world.platform.agents.keys()]).toEqual(before.agents);
        await expect(runProcedure(plan, world.contextFor(plan, "key"))).rejects.toThrow("cleaned up");
        continue;
      }
      await expect(cleanUpProcedure(plan, world.contextFor(plan, "key"))).rejects.toThrow("finished procedure");
      break;
    }
  });

  it("resumes a clean-up stopped at any point of its own", async () => {
    for (let budget = 0; ; budget++) {
      const world = new World();
      const plan = await restoreIn(world);
      world.forget();
      world.interrupter.arm(9);
      await expect(runProcedure(plan, world.contextFor(plan, "key"))).rejects.toBeInstanceOf(FakeInterruption);
      world.interrupter.arm(budget);
      try {
        await cleanUpProcedure(plan, world.contextFor(plan, "key"));
      } catch (error) {
        expect(error).toBeInstanceOf(FakeInterruption);
        await cleanUpProcedure(plan, world.contextFor(plan, "key"));
        expect(world.platform.jobs.size).toBe(0);
        expect(world.platform.databases.size).toBe(1);
        continue;
      }
      expect(budget).toBeGreaterThan(1);
      break;
    }
  });
});

describe("runProcedure", () => {
  it("does nothing until the confirmation is typed and the notices accepted", async () => {
    const world = new World();
    const discard = discardPlan({
      id: procedureId("pdiscard"),
      database: { name: restoredName(procedureId("p")), working: false },
    });
    expect(discard.confirmation?.expected).toBe(restoredName(procedureId("p")));
    expect((await runProcedure(discard, world.context("key", { confirmation: "orders" }))).state).toBe("unconfirmed");
    expect(world.platform.applied).toEqual([]);
  });

  it("warns of a restart only when the activation will restart the database", async () => {
    const world = new World();
    const activation = await activateIn(world);
    expect(activation.notices).toEqual([]);
    expect(activation.steps.find((step) => step.id === "restart")?.notices).toEqual(["restart"]);
    world.forget();
    expect(await runProcedure(activation, world.context("key", { acknowledged: false }))).toMatchObject({
      state: "unconfirmed",
      step: "restart",
      notices: ["restart"],
    });
    expect(world.original.restarts).toBe(0);
    expect((await runProcedure(activation, world.context("key", { acknowledged: true }))).state).toBe("finished");
    expect(world.original.restarts).toBe(1);

    const inEffect = new World({ startup: ["--keep=1", "--log=on"] });
    const again = await activateIn(inEffect);
    inEffect.forget();
    expect((await runProcedure(again, inEffect.context("key", { acknowledged: false }))).state).toBe("finished");
    expect(inEffect.original.restarts).toBe(0);
  });

  it("puts warnings in the confirmation of the destructive procedures", async () => {
    const world = new World();
    const restored = await runToEnd(world, await restoreIn(world));
    const copyBack = copyBackPlan({
      id: procedureId("pcopyback"),
      engine: new FakeEngine({ capabilities: { atomicCopyBack: false } }),
      version: "1",
      original: await world.details(),
      restored: { name: restoredName(procedureId("prestore")), host: restoredHost(restored, "prestore") },
      target: minute(6.5),
      agentImage: "agent:1",
      agent: { id: AGENT, definition: agentDefinition(world, [ORDERS]) },
      check: FAKE_COPY_BACK_FINDINGS,
    });
    expect(copyBack.confirmation).toEqual({
      expected: "orders",
      warnings: [
        { kind: "later-writes-lost", target: minute(6.5) },
        { kind: "writes-during-check-lost" },
        { kind: "copy-back-not-atomic" },
        { kind: "copy-back-size", databases: FAKE_COPY_BACK_FINDINGS.databases, bytes: 1000 },
        { kind: "instance-kept" },
      ],
    });
    const working = discardPlan({
      id: procedureId("pdiscard"),
      database: { name: restoredName(procedureId("prestore")), working: true },
      agent: { id: AGENT, definition: agentDefinition(world, [], [], [RESTORED]), databaseId: RESTORED },
    });
    expect(working.confirmation?.warnings).toEqual([{ kind: "working-database" }]);
    expect(working.steps.map((step) => step.id)).toEqual(["agent", "abandoned", "delete"]);
    expect(
      deleteBackupsPlan({ id: procedureId("p"), databaseName: "orders", deletions: [], confirm: false }).confirmation,
    ).toBeUndefined();
  });

  it("marks the restored database as the working one after a repoint", async () => {
    const world = new World();
    const plan = await repointIn(world);
    expect(plan.marks.workingDatabase).toBe(restoredName(procedureId("prestore")));
    expect(() =>
      discardPlan({ id: procedureId("p"), database: { name: restoredName(procedureId("prestore")), working: true } }),
    ).toThrow(expect.objectContaining({ code: "working-database-tracked" }) as Error);
  });

  it("waits for the agent's state, then goes on where it waited", async () => {
    const world = new World();
    world.agentReports = false;
    const plan = await activateIn(world);
    world.forget();
    const waiting = await runProcedure(plan, world.contextFor(plan, "key"));
    expect(waiting).toMatchObject({ state: "waiting", step: "tracking" });
    const applied = world.platform.applied.length;
    world.agentReports = true;
    expect((await runProcedure(plan, world.contextFor(plan, "key"))).state).toBe("finished");
    expect(world.platform.applied.length).toBe(applied);
  });

  it("is blocked when settings are still not in effect after the restart", async () => {
    const world = new World();
    world.engine.runTask = (task) => (task.script.includes("check-settings") ? 1 : 0);
    const plan = await activateIn(world);
    world.forget();
    expect(await runProcedure(plan, world.contextFor(plan, "key"))).toMatchObject({
      state: "blocked",
      step: "check-after",
      reason: "unexpected-answer",
    });
  });

  it.each(["key", "manual"] as const)(
    "in %s mode, notes a secret command set in a file without stopping, and stops at a version of another family",
    async (mode) => {
      const world = new World();
      const database = world.engine.database("orders");
      database.commandsInFiles = ["on-restore"];
      const plan = await activateIn(world);
      const progress = await runToEnd(world, plan, mode);
      expect(progress.finished.find((step) => step.id === "check-before")?.notes).toEqual([
        { code: "secret-command-in-file", setting: "on-restore" },
      ]);
      expect(progress.finished.find((step) => step.id === "check-after")?.notes).toBeUndefined();

      const other = new World();
      other.engine.database("orders").runs = "2";
      const refused = await activateIn(other, "pother");
      other.forget();
      const result = await runProcedure(refused, other.contextFor(refused, mode));
      expect(result).toMatchObject({ state: "blocked", step: "check-before", reason: "job-failed" });
      if (mode === "key" && result.state === "blocked") {
        expect(result.job?.tasks[VERSION_TASK]).toEqual({ state: "exited", exitCode: 1 });
      }
      expect((JSON.parse(other.stored() ?? "{}") as ProcedureProgress).finished).toEqual([]);
    },
  );

  it("stops when a note task fails, rather than taking it for a note", async () => {
    const world = new World();
    world.engine.database("orders").unreadableSettings = true;
    const plan = await activateIn(world);
    const result = await runProcedure(plan, world.contextFor(plan, "key"));
    expect(result).toMatchObject({ state: "blocked", step: "check-before", reason: "job-failed" });
    expect((JSON.parse(world.stored() ?? "{}") as ProcedureProgress).finished).toEqual([]);
  });

  it("checks that a started copy answers before going on", async () => {
    const world = new World();
    const plan = await restoreIn(world);
    world.platform.beforePart = (kind, part) => {
      const name = restoredName(procedureId("prestore"));
      const copy = world.engine.find(name);
      if (
        kind === "run-job" &&
        part === "run" &&
        copy !== undefined &&
        world.platform.find({ name })?.status === "running"
      ) {
        copy.up = false;
      }
    };
    world.forget();
    expect(await runProcedure(plan, world.contextFor(plan, "key"))).toMatchObject({
      state: "blocked",
      step: "open",
      reason: "job-failed",
      job: { tasks: { ready: { state: "exited", exitCode: 2 }, finish: { state: "stopped-without-result" } } },
    });
  });

  it("tells the engine the names of the variables the copy's start-up leaves out of the original's", async () => {
    const world = new World();
    const requests: RestoreRequest[] = [];
    class Leaving extends FakeEngine {
      override restoredStartup(original: RenderedSettings, copy: CopyContext): RenderedSettings {
        const startup = super.restoredStartup(original, copy);
        return { ...startup, environment: (startup.environment ?? []).filter((item) => item.name !== "LOADER") };
      }

      override restore(request: RestoreRequest): RestorePlan {
        requests.push(request);
        return super.restore(request);
      }
    }
    const details = await world.details();
    const variable = (name: string) => ({ name, value: Secret.of(`${name.toLowerCase()} value`) });
    const plan = await restoreIn(world, "pleft", {
      engine: new Leaving(),
      original: {
        ...details,
        startup: { ...details.startup, environment: [variable("TZ"), variable("LOADER"), variable("LOADER")] },
      },
    });
    await runToEnd(world, plan);
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.every((request) => request.leftOut.join(" ") === "LOADER")).toBe(true);
  });

  it("checks the copy's image first, before anything is downloaded, and creates the copy on the image given", async () => {
    const world = new World();
    const plan = await restoreIn(world, "pimage", { image: "fake-db:1.3" });
    const create = plan.steps.find((step) => step.id === "create");
    expect(create?.kind === "platform" ? create.platform : undefined).toMatchObject({
      kind: "create-database",
      image: "fake-db:1.3",
    });
    const fill = plan.steps.find((step) => step.id === "fill");
    if (fill?.kind !== "platform" || !("build" in fill.platform)) throw new Error("No job that fills the copy.");
    const copy = { name: restoredName(procedureId("pimage")) };
    const built = fill.platform.build({ [handleKey(copy)]: { host: "copy" } });
    if (built.kind !== "run-job") throw new Error("The fill step runs no job.");
    const tasks = built.job.tasks;
    expect(tasks.map((task) => [task.name, task.after])).toEqual([
      ["check-image", []],
      ["fetch", ["check-image"]],
      ["reconstruct", ["fetch"]],
    ]);
    expect(tasks[0]?.variables).toEqual([{ name: "WRITTEN_BY", value: "1" }]);
    const open = plan.steps.find((step) => step.id === "open");
    if (open?.kind !== "platform" || !("build" in open.platform)) throw new Error("No job that opens the copy.");
    const opened = open.platform.build({ [handleKey(copy)]: { host: "copy" } });
    expect(opened.kind === "run-job" ? opened.job.tasks.map((task) => task.name) : []).not.toContain("check-image");

    await runToEnd(world, plan);
    const restored = await world.session.readDatabase(copy);
    expect(restored?.image).toBe("fake-db:1.3");
  });

  it("keeps the list of a restore of 10,000 objects in a file of its task, no variable over 32 KiB", async () => {
    const world = new World();
    const source = restoreSource(chains(), minute(6.5), { engine: chainEngine, now: minute(100) });
    const segment = source?.segments[0];
    if (source === undefined || segment === undefined) throw new Error("No restore source.");
    const many = Array.from({ length: 10_000 }, (_, index) => ({
      ...segment,
      object: { ...segment.object, key: `${segment.object.key}-${String(index).padStart(8, "0")}` },
    }));
    const plan = await restoreIn(world, "pmany", { source: { ...source, segments: many } });
    const fill = plan.steps.find((step) => step.id === "fill");
    if (fill?.kind !== "platform" || !("build" in fill.platform)) throw new Error("No job that fills the copy.");
    const copy = { name: restoredName(procedureId("pmany")) };
    const built = fill.platform.build({ [handleKey(copy)]: { host: "copy" } });
    if (built.kind !== "run-job") throw new Error("The fill step runs no job.");
    for (const task of built.job.tasks) {
      for (const variable of task.variables) {
        const value = variable.value instanceof Secret ? variable.value.reveal() : variable.value;
        expect(Buffer.byteLength(value), `${task.name}: ${variable.name}`).toBeLessThanOrEqual(32 * 1024);
      }
    }
    // The job carries no list: the lists are in the restore's inputs, which the plan writes to the repository.
    for (const task of built.job.tasks) expect(task.files ?? [], task.name).toEqual([]);
    const written = plan.steps.find((step) => step.id === "write-inputs");
    if (written?.kind !== "storage" || written.operation.kind !== "put-object") throw new Error("No inputs written.");
    const inputs = JSON.parse(new TextDecoder().decode(written.operation.content)) as RestoreInputs;
    expect(inputs.objects.length).toBe(source.backups.length + 10_000);
    expect(inputs.files.map((file) => file.name)).toEqual(["restore-list"]);
    const fetch = built.job.tasks.find((task) => task.name === "fetch");
    const digest = fetch?.variables.find((variable) => variable.name === RESTORE_FETCH_VARIABLES.inputsDigest);
    expect(digest?.value).toBe(digestOf(written.operation.content));
  });

  it("asks the person in manual mode for what no step gave, and renders a step it lacks as such", async () => {
    const world = new World();
    const restore = await restoreIn(world);
    const rendered = describeProcedure(restore, world.platform);
    expect(rendered.find((step) => step.id === "fill")).toMatchObject({
      kind: "platform",
      missing: [{ database: { name: restoredName(procedureId("prestore")) }, facts: ["host"] }],
    });
    expect(rendered.find((step) => step.id === "fill")).not.toHaveProperty("instruction");

    // A copy back planned without the original's facts: the person reads its image on the platform.
    const plan = await scenarios.find((s) => s.name === "copy back into the original")?.plan(world);
    if (plan === undefined) throw new Error("No copy back.");
    const told: string[] = [];
    const person = world.person;
    world.forget();
    const result = await runProcedure(
      { ...plan, known: {} },
      world.contextFor(plan, "manual", {
        person: {
          ...person,
          tell: (request) => {
            told.push(`${request.step}: ${request.facts.join(" ")}`);
            return person.tell(request);
          },
        },
      }),
    );
    expect(result.state).toBe("finished");
    expect(told).toEqual(["copy: image"]);
  });

  it("refuses a progress of another procedure, or one the plan no longer follows", async () => {
    const world = new World();
    await runToEnd(world, configureAgentPlan({ id: procedureId("pfirst"), definition: agentDefinition(world, []) }));
    await expect(
      runProcedure(
        configureAgentPlan({ id: procedureId("pother"), definition: agentDefinition(world, []) }),
        world.context("key"),
      ),
    ).rejects.toThrow("another procedure");
  });
});

describe("rules a mutation of the shell or of a plan would break", () => {
  async function deactivateIn(world: World): Promise<Plan> {
    await runToEnd(world, await activateIn(world));
    return deactivatePlan({
      id: procedureId("pdeactivate"),
      engine: world.engine,
      version: "1",
      database: await world.details(),
      databaseId: ORDERS,
      replication,
      channel: "arguments",
      agentImage: "agent:1",
      agent: { id: AGENT, definition: agentDefinition(world, [], [], [ORDERS]) },
      removeSettings: true,
    });
  }

  async function copyBackIn(world: World): Promise<Plan> {
    const plan = await scenarios.find((s) => s.name === "copy back into the original")?.plan(world);
    if (plan === undefined) throw new Error("No copy back.");
    return plan;
  }

  function stored(world: World): ProcedureProgress | undefined {
    const text = world.stored();
    return text === undefined ? undefined : (JSON.parse(text) as ProcedureProgress);
  }

  it("never resumes a restore whose clean-up started, wherever the clean-up stopped", async () => {
    const copyName = restoredName(procedureId("prestore"));
    let stoppedBeforeTheCopyWent = false;
    for (let budget = 0; ; budget++) {
      const world = new World();
      const plan = await restoreIn(world);
      world.forget();
      // Stopped while the restore job runs.
      let stopped = false;
      world.platform.beforePart = (kind, part) => {
        if (!stopped && kind === "run-job" && part === "run") {
          stopped = true;
          throw new FakeInterruption();
        }
        world.interrupter.point();
      };
      await expect(runProcedure(plan, world.contextFor(plan, "key"))).rejects.toBeInstanceOf(FakeInterruption);
      expect(stored(world)?.finished.map((step) => step.id)).toEqual(["write-inputs", "create"]);
      const fetched = world.fetched.length;
      world.interrupter.arm(budget);
      try {
        await cleanUpProcedure(plan, world.contextFor(plan, "key"));
      } catch (error) {
        expect(error).toBeInstanceOf(FakeInterruption);
        if (stored(world)?.status === "cleaning-up") {
          stoppedBeforeTheCopyWent ||= world.platform.find({ name: copyName }) !== undefined;
          await expect(runProcedure(plan, world.contextFor(plan, "key"))).rejects.toThrow("cleaned up");
          expect(world.fetched.length).toBe(fetched);
          await cleanUpProcedure(plan, world.contextFor(plan, "key"));
        } else {
          // Stopped on the write of its status, before any clean-up step: nothing was undone yet.
          expect(world.platform.find({ name: copyName })).toBeDefined();
        }
        continue;
      }
      expect(world.platform.find({ name: copyName })).toBeUndefined();
      break;
    }
    expect(stoppedBeforeTheCopyWent).toBe(true);
  });

  it("treats a procedure whose last write was lost as finished, and never cleans it up", async () => {
    const world = new World();
    const plan = await restoreIn(world);
    world.forget();
    const context = world.contextFor(plan, "key");
    const losing = {
      read: () => context.progress.read(),
      write: (progress: ProcedureProgress) =>
        progress.status === "finished" ? Promise.reject(new FakeInterruption()) : context.progress.write(progress),
    };
    await expect(runProcedure(plan, { ...context, progress: losing })).rejects.toBeInstanceOf(FakeInterruption);
    expect(stored(world)?.status).toBe("running");
    expect(stored(world)?.finished.length).toBe(plan.steps.length);
    await expect(cleanUpProcedure(plan, world.contextFor(plan, "key"))).rejects.toThrow("finished procedure");
    expect(world.platform.find({ name: restoredName(procedureId("prestore")) })?.status).toBe("running");
    expect((await runProcedure(plan, world.contextFor(plan, "key"))).state).toBe("finished");
  });

  it("removes the settings of a deactivated database only once the agent has released it", async () => {
    const world = new World();
    const plan = await deactivateIn(world);
    world.forget();
    // The agent keeps the abandoned database in its settings: listed without `released`, the step waits.
    const stillTracking = (agent: AgentId): Promise<AgentState> =>
      Promise.resolve({ agent, sequence: 2, written: minute(11), databases: [{ database: ORDERS, chains: [] }] });
    expect(await runProcedure(plan, world.contextFor(plan, "key", { agentState: stillTracking }))).toMatchObject({
      state: "waiting",
      step: "abandoned",
    });
    // An agent that no longer lists it released it too, as an older agent that was deployed without it.
    const gone = (agent: AgentId): Promise<AgentState> =>
      Promise.resolve({ agent, sequence: 3, written: minute(12), databases: [] });
    const fresh = new World();
    const other = await deactivateIn(fresh);
    fresh.forget();
    expect((await runProcedure(other, fresh.contextFor(other, "key", { agentState: gone }))).state).toBe("finished");
    expect(world.original.files).not.toEqual([]);
    expect(world.original.settingsInEffect).toEqual({
      channel: "arguments",
      arguments: ["--keep=1", "--on-archive=send", "--log=on"],
    });
    expect((await runProcedure(plan, world.contextFor(plan, "key"))).state).toBe("finished");
    expect(world.original.files).toEqual([]);
  });

  it("points the applications elsewhere only once the original's name is typed", async () => {
    const world = new World();
    const plan = await repointIn(world);
    expect(plan.confirmation?.expected).toBe("orders");
    world.forget();
    const applied = world.platform.applied.length;
    const acted: string[] = [];
    const person = world.person;
    const watched = {
      ...person,
      act: (request: Parameters<Person["act"]>[0]) => (acted.push(request.step), person.act(request)),
    };
    for (const typed of [undefined, "order", "Orders"]) {
      const context = world.context("key", {
        person: watched,
        ...(typed === undefined ? {} : { confirmation: typed }),
      });
      const { confirmation: _typed, ...withoutDefault } = context;
      expect((await runProcedure(plan, typed === undefined ? withoutDefault : context)).state).toBe("unconfirmed");
    }
    expect(acted).toEqual([]);
    expect(world.platform.applied.length).toBe(applied);
    expect((await runProcedure(plan, world.contextFor(plan, "key", { person: watched }))).state).toBe("finished");
    expect(acted).toEqual(["stop-applications", "repoint-applications"]);
  });

  it("repoints in the order of its seven steps, and stops the original only when asked", async () => {
    const world = new World();
    const plan = await repointIn(world);
    expect(plan.steps.map((step) => step.id)).toEqual([
      "prepare",
      "remove-prepare",
      "agent-abandon",
      "abandoned",
      "stop-applications",
      "stop-original",
      "configure-copy",
      "restart-copy",
      "account",
      "remove-account",
      "repoint-applications",
      "agent-track",
      "tracking",
    ]);
    expect(plan.cleanUp.map((step) => step.id)).toEqual(["remove-prepare", "remove-account"]);
    expect(plan.notices).toEqual([]);
    expect(REPOINT_POINT_OF_NO_RETURN).toBe("agent-abandon");

    const running = new World();
    const kept = await repointIn(running, { stopOriginal: false });
    expect(kept.steps.map((step) => step.id)).not.toContain("stop-original");
    await runToEnd(running, kept);
    expect(running.original.status).toBe("running");
    expect(kept.confirmation?.warnings).toContainEqual({ kind: "original-kept-running" });
  });

  it("warns of what a repoint loses, gives back and keeps off for good before it is confirmed", async () => {
    const world = new World();
    const keptOff = {
      secretCommands: ["on-restore"],
      leftOutVariables: ["PITRUS_SECRET"],
      subscriptions: [{ database: "orders", subscription: "feed" }],
    };
    const plan = await repointIn(world, { keptOff, fullBackupSeconds: 120 });
    expect(plan.confirmation).toEqual({
      expected: "orders",
      warnings: [
        { kind: "later-writes-lost", target: minute(6.5) },
        { kind: "writes-during-check-lost" },
        { kind: "original-abandoned" },
        { kind: "original-stopped" },
        { kind: "settings-given-back" },
        { kind: "kept-off-for-good", ...keptOff },
        { kind: "first-backup-pending", fullBackupSeconds: 120 },
      ],
    });
  });

  it("leaves the original protected when the copy refuses its settings back", async () => {
    const world = new World();
    const plan = await repointIn(world);
    const copy = world.platform.find({ name: restoredName(procedureId("prestore")) });
    const locked = world.engine.find(copy?.host ?? "");
    if (locked === undefined) throw new Error("No copy in the engine.");
    locked.settingsLocked = true;
    const agentBefore = world.snapshot();
    world.forget();
    expect(await runProcedure(plan, world.contextFor(plan, "key"))).toMatchObject({
      state: "blocked",
      step: "prepare",
      reason: "job-failed",
    });
    expect(world.original.status).toBe("running");
    expect((world.snapshot() as { agents: unknown }).agents).toEqual((agentBefore as { agents: unknown }).agents);
    expect(locked.givenBack).toBe(0);
  });

  it("refuses a repoint whose original's start-up the engine does not read", async () => {
    const world = new World();
    const original = await world.details();
    const startup = { channel: "arguments", arguments: ["--keep=1", "not-a-setting"] } as const;
    await expect(repointIn(world, { original: { ...original, startup } })).rejects.toMatchObject({
      code: "unreadable-startup",
    });
  });

  it("copies back only once the restored database answers", async () => {
    const world = new World();
    const plan = await copyBackIn(world);
    const copy = world.engine.find(restoredName(procedureId("prestore")));
    if (copy === undefined) throw new Error("No restored database.");
    copy.up = false;
    world.forget();
    const result = await runProcedure(plan, world.contextFor(plan, "key"));
    expect(result).toMatchObject({ state: "blocked", step: "copy", reason: "job-failed" });
    if (result.state !== "blocked") return;
    expect(result.job?.tasks["ready-restored"]).toEqual({ state: "exited", exitCode: 2 });
    expect(result.job?.tasks["copy-back"]?.state).not.toBe("exited");
  });

  it("stops a manual procedure at a job the person reports as failed", async () => {
    const world = new World();
    const plan = await restoreIn(world);
    world.forget();
    const person = world.person;
    const result = await runProcedure(
      plan,
      world.contextFor(plan, "manual", {
        person: {
          ...person,
          apply: async (request) => (request.step === "fill" ? { outcome: {}, failed: true } : person.apply(request)),
        },
      }),
    );
    expect(result).toMatchObject({ state: "blocked", step: "fill", reason: "job-failed" });
    expect(stored(world)?.finished.map((step) => step.id)).toEqual(["write-inputs", "create"]);
    expect(world.platform.find({ name: restoredName(procedureId("prestore")) })?.status).toBe("never-started");
  });

  it("never overwrites an agent's certificate with another", async () => {
    const world = new World();
    await world.storage.put(agentKey(AGENT), new TextEncoder().encode("another certificate"));
    const plan = await scenarios.find((s) => s.name === "install an agent")?.plan(world);
    if (plan === undefined) throw new Error("No installation.");
    world.forget();
    expect(await runProcedure(plan, world.contextFor(plan, "key"))).toMatchObject({
      state: "blocked",
      step: "certificate",
      reason: "object-differs",
    });
    const kept = await world.storage.get(agentKey(AGENT));
    expect(new TextDecoder().decode(await new Response(kept?.content).arrayBuffer())).toBe("another certificate");
    expect(world.platform.agents.size).toBe(0);
  });

  it("takes back the certificate of an installation cleaned up, unless the agent wrote next to it", async () => {
    for (const wrote of [false, true]) {
      const world = new World();
      const plan = await scenarios.find((s) => s.name === "install an agent")?.plan(world);
      if (plan === undefined) throw new Error("No installation.");
      world.agentReports = false;
      world.forget();
      expect((await runProcedure(plan, world.contextFor(plan, "key"))).state).toBe("waiting");
      if (wrote) await world.storage.put(`${AGENT}/state`, new Uint8Array([1]));
      expect((await cleanUpProcedure(plan, world.contextFor(plan, "key"))).state).toBe("finished");
      expect(world.platform.agents.size).toBe(0);
      expect(world.storage.keys().includes(agentKey(AGENT))).toBe(wrote);
      if (wrote) continue;
      // Another installation under the same identifier writes its own certificate.
      world.forget();
      const again = installAgentPlan({
        id: procedureId("pinstall2"),
        agent: AGENT,
        certificate: new TextEncoder().encode("a new certificate"),
        definition: agentDefinition(world, []),
      });
      world.agentReports = true;
      expect((await runProcedure(again, world.contextFor(again, "key"))).state).toBe("finished");
    }
  });

  it("refuses a progress that the plan, changed since, no longer follows", async () => {
    const world = new World();
    world.agentReports = false;
    const plan = await activateIn(world);
    world.forget();
    expect((await runProcedure(plan, world.contextFor(plan, "key"))).state).toBe("waiting");
    const reordered = { ...plan, steps: [...plan.steps.slice(1, 3), plan.steps[0], ...plan.steps.slice(3)] };
    await expect(runProcedure(reordered as Plan, world.contextFor(plan, "key"))).rejects.toThrow(
      "does not follow the plan",
    );
    const shorter = { ...plan, steps: plan.steps.slice(0, 2) };
    await expect(runProcedure(shorter, world.contextFor(plan, "key"))).rejects.toThrow("does not follow the plan");
  });

  it("keeps what a step created as soon as it is created, and gives it to the observation of the resumed step", async () => {
    const world = new World();
    const plan = await restoreIn(world);
    world.forget();
    let stopped = false;
    world.platform.beforePart = (kind, part) => {
      if (!stopped && kind === "create-database" && part === "copy-settings") {
        stopped = true;
        throw new FakeInterruption();
      }
    };
    await expect(runProcedure(plan, world.contextFor(plan, "key"))).rejects.toBeInstanceOf(FakeInterruption);
    const copy = world.platform.find({ name: restoredName(plan.id) });
    if (copy === undefined) throw new Error("No copy created.");
    const stored = JSON.parse(world.stored() ?? "{}") as ProcedureProgress;
    expect(stored.created).toEqual([{ step: "create", resource: copy.ref }]);
    world.platform.beforePart = undefined;
    expect((await runProcedure(plan, world.contextFor(plan, "key"))).state).toBe("finished");
    expect(world.platform.observedCreated).toEqual([[copy.ref]]);
  });

  it("tells the person in manual mode which step may already be done in part", async () => {
    const world = new World();
    const plan = await restoreIn(world);
    world.forget();
    const seen: [string, boolean][] = [];
    const person = world.person;
    const watched: Person = {
      ...person,
      apply: (request) => {
        seen.push([request.step, request.resumed]);
        return person.apply(request);
      },
    };
    let stopped = false;
    world.platform.beforePart = (kind, part) => {
      if (!stopped && kind === "run-job" && part === "run") {
        stopped = true;
        throw new FakeInterruption();
      }
    };
    await expect(runProcedure(plan, world.contextFor(plan, "manual", { person: watched }))).rejects.toBeInstanceOf(
      FakeInterruption,
    );
    expect(seen).toEqual([
      ["create", false],
      ["fill", false],
    ]);
    seen.length = 0;
    expect((await runProcedure(plan, world.contextFor(plan, "manual", { person: watched }))).state).toBe("finished");
    expect(seen[0]).toEqual(["fill", true]);
    expect(seen.slice(1).every(([, resumed]) => !resumed)).toBe(true);
  });

  it("reminds the person to restart their applications when a copy back is cleaned up", async () => {
    const world = new World();
    const plan = await copyBackIn(world);
    expect(plan.cleanUp.map((step) => step.id)).toEqual([
      "remove-copy",
      "clear-marks",
      "remove-clear-marks",
      "restart-applications",
    ]);
    world.forget();
    const acted: string[] = [];
    const person = world.person;
    const context = world.contextFor(plan, "key", {
      person: { ...person, act: (request) => (acted.push(request.step), person.act(request)) },
    });
    world.platform.beforePart = (kind) => {
      if (kind === "run-job") throw new FakeInterruption();
    };
    await expect(runProcedure(plan, context)).rejects.toBeInstanceOf(FakeInterruption);
    world.platform.beforePart = undefined;
    await cleanUpProcedure(plan, context);
    expect(acted).toEqual(["stop-applications", "restart-applications"]);
  });
});

describe("planning", () => {
  it("refuses what it cannot do safely, with a code the interface translates", async () => {
    const refusal = async (plan: () => Promise<unknown>) => {
      try {
        await plan();
      } catch (error) {
        return error instanceof ProcedureRefusedError ? error.code : String(error);
      }
      return "planned";
    };
    const detached = new World({ detached: true });
    expect(await refusal(() => restoreIn(detached))).toBe("detached-database");
    expect(await refusal(() => activateIn(detached))).toBe("detached-database");
    const world = new World();
    const opaque = new World({ startup: ["my-own-command"] });
    expect(await refusal(() => restoreIn(opaque))).toBe("unreadable-startup");
    // The engine reads the start-up for the image the copy runs, the one given, not the original's.
    expect(await refusal(() => restoreIn(world, "p", { image: "other-db:1" }))).toBe("unreadable-startup");
    expect(await refusal(() => restoreIn(world, "p", { chainKeys: [] }))).toBe("missing-chain-key");
    expect(
      await refusal(() => restoreIn(world, "p", { version: "2", engine: new FakeEngine({ versions: ["2"] }) })),
    ).toBe("engine-mismatch");
    // A chain of another family the engine supports: a chain of 17 never restores on an 18.
    expect(
      await refusal(() => restoreIn(world, "p", { version: "2", engine: new FakeEngine({ versions: ["1", "2"] }) })),
    ).toBe("engine-mismatch");
    expect(await refusal(() => restoreIn(world, "p", { version: "3" }))).toBe("unsupported-version");
    // A chain taken before a minor upgrade restores on the version of the same family the database runs now.
    expect(
      await refusal(() =>
        restoreIn(world, "p", { version: "1.1", engine: new FakeEngine({ versions: ["1", "1.1"] }) }),
      ),
    ).toBe("planned");
    const { mainPassword: _password, ...withoutPassword } = await world.details();
    expect(await refusal(() => restoreIn(world, "p", { original: withoutPassword }))).toBe("main-password-missing");
  });

  it("gives what it creates names that leave room for an adapter's derived names, which never meet them", () => {
    const id = procedureId("a".repeat(20));
    for (const [purpose, detail] of [
      ["deactivate", "check-after"],
      ["activate", "check-before"],
      ["restore", "fill"],
      ["copy-back", "copy"],
    ] as const) {
      const name = procedureResourceName(id, purpose, detail);
      expect(derivedResourceName(name, "volume")).toBe(`${name}--volume`);
    }
    expect(() => procedureId("a".repeat(21))).toThrow();
    expect(() => derivedResourceName(resourceName({ purpose: "restore", owner: "p" }), "too-long-word")).toThrow();
    // A name of the core never holds two hyphens in a row: no part of it can, so no derived name is one of its names.
    expect(() => resourceName({ purpose: "restore", owner: "p--volume" })).toThrow();
  });

  it("restores from the chain and the keys S05 chooses, its log read in full whatever its change times", async () => {
    const world = new World();
    const plan = await restoreIn(world);
    expect(plan.steps.map((step) => step.id)).toEqual([
      "write-inputs",
      "create",
      "fill",
      "remove-fill",
      "remove-inputs",
      "start",
      "open",
      "remove-open",
    ]);
    const reload = await restoreIn(world, "preload", {
      engine: new FakeEngine({
        capabilities: { backupForm: "logical", incrementalBackups: false, restoreMode: "reload-started" },
      }),
    });
    expect(reload.steps.map((step) => step.id)).toEqual([
      "write-inputs",
      "create",
      "start",
      "open",
      "remove-open",
      "remove-inputs",
    ]);
  });

  it("writes the restore's inputs for its job, which carries their digest, and deletes them once read", async () => {
    const world = new World();
    const plan = await restoreIn(world);
    const key = restoreInputsKey(procedureId("prestore"));
    world.forget();
    const result = await runProcedure(plan, world.contextFor(plan, "key"));
    expect(result.state).toBe("finished");
    expect(world.fetched.length).toBeGreaterThan(0);
    expect(world.storage.peek(key)).toBeUndefined();
    // The job's definition names the inputs only: no list of objects, no file.
    const fill = plan.steps.find((step) => step.id === "fill");
    if (fill?.kind !== "platform" || !("build" in fill.platform)) throw new Error("No job that fills the copy.");
    const built = fill.platform.build({ [handleKey({ name: restoredName(procedureId("prestore")) })]: { host: "h" } });
    if (built.kind !== "run-job") throw new Error("The fill step runs no job.");
    const fetch = built.job.tasks.find((task) => task.name === "fetch");
    expect(fetch?.variables.find((v) => v.name === RESTORE_FETCH_VARIABLES.inputsKey)?.value).toBe(key);
    expect(built.job.tasks.flatMap((task) => task.files ?? [])).toEqual([]);
  });

  it("leaves the inputs to the bucket's rule when its key may not delete, and fails on another error", async () => {
    const world = new World();
    const plan = await restoreIn(world);
    const key = restoreInputsKey(procedureId("prestore"));
    world.forget();
    const refusing = (error: Error): ObjectStorage => ({
      ...world.repository,
      delete: () => Promise.reject(error),
    });
    const left = await runProcedure(
      plan,
      world.contextFor(plan, "key", { storage: refusing(new AccessDeniedError("refused")) }),
    );
    expect(left.state).toBe("finished");
    expect(world.storage.peek(key)).toBeDefined();
    expect(world.events).toContainEqual(expect.objectContaining({ step: "remove-inputs", event: "skipped" }));
    // The progress says the inputs were left, for the interface to tell it from a deletion.
    const finished = left.state === "finished" ? left.progress.finished : [];
    expect(finished.find((step) => step.id === "remove-inputs")).toEqual({ id: "remove-inputs", left: true });

    const other = new World();
    const again = await restoreIn(other);
    other.forget();
    const failing: ObjectStorage = { ...other.repository, delete: () => Promise.reject(new Error("no answer")) };
    await expect(runProcedure(again, other.contextFor(again, "key", { storage: failing }))).rejects.toThrow(
      "no answer",
    );
  });

  /** Runs a restore until it records its inputs as written, then stops it, as a server that went down would. */
  async function stoppedAfterInputs(world: World, plan: Plan, mode: "key" | "manual"): Promise<void> {
    const context = world.contextFor(plan, mode);
    const stopping: ShellContext = {
      ...context,
      progress: {
        read: () => context.progress.read(),
        write: async (progress) => {
          await context.progress.write(progress);
          if (progress.finished.some((step) => step.id === "write-inputs")) throw new FakeInterruption();
        },
      },
    };
    await expect(runProcedure(plan, stopping)).rejects.toBeInstanceOf(FakeInterruption);
  }

  it.each(["key", "manual"] as const)(
    "with access %s: writes the inputs again when a rule of the bucket expired them before the fill resumes",
    async (mode) => {
      const world = new World();
      const plan = await restoreIn(world);
      const key = restoreInputsKey(procedureId("prestore"));
      world.forget();
      await stoppedAfterInputs(world, plan, mode);
      const written = world.storage.peek(key);
      expect(written).toBeDefined();
      await world.storage.delete(key);

      const resumed = await runProcedure(plan, world.contextFor(plan, mode));
      expect(resumed.state).toBe("finished");
      expect(world.fetched.length).toBeGreaterThan(0);
      expect(
        world.events.some(
          (event) => event.step === "fill" && event.event === "applied" && event.detail?.includes("written again"),
        ),
      ).toBe(true);
      // Written again with the same bytes, then deleted once the job that read them is.
      expect(world.storage.peek(key)).toBeUndefined();
    },
  );

  it("stops on a clear reason when the inputs expired and the plan cannot write them again", async () => {
    const world = new World();
    const plan = await restoreIn(world);
    const key = restoreInputsKey(procedureId("prestore"));
    world.forget();
    await stoppedAfterInputs(world, plan, "key");
    await world.storage.delete(key);
    // A plan without the inputs' content, as the plan of a clean-up has none to give.
    const without: Plan = {
      ...plan,
      steps: plan.steps.map((step) =>
        step.kind === "platform" && step.reads !== undefined
          ? { ...step, reads: step.reads.map((read) => ({ key: read.key })) }
          : step,
      ),
    };
    const resumed = await runProcedure(without, world.contextFor(without, "key"));
    expect(resumed).toMatchObject({ state: "blocked", step: "fill", reason: "input-gone" });
    expect(world.fetched).toEqual([]);
    expect(world.storage.peek(key)).toBeUndefined();
  });

  it("gives the inputs' content to the step whose job reads them, and only the plan to run has it", async () => {
    const world = new World();
    const plan = await restoreIn(world);
    const key = restoreInputsKey(procedureId("prestore"));
    const reading = plan.steps.filter((step) => step.kind === "platform" && step.reads !== undefined);
    expect(reading.map((step) => step.id)).toEqual(["fill"]);
    const reload = await restoreIn(world, "preload", {
      engine: new FakeEngine({
        capabilities: { backupForm: "logical", incrementalBackups: false, restoreMode: "reload-started" },
      }),
    });
    expect(
      reload.steps.filter((step) => step.kind === "platform" && step.reads !== undefined).map((step) => step.id),
    ).toEqual(["open"]);
    const cleanUp = restoreCleanUpPlan({
      id: procedureId("prestore"),
      prepares: true,
      original: world.original.ref,
      server: (await world.details()).server,
    });
    const fill = cleanUp.steps.find((step) => step.id === "fill");
    expect(fill?.kind === "platform" ? fill.reads : undefined).toEqual([{ key }]);
  });

  it("refuses to fill the copy from inputs changed in the repository", async () => {
    const world = new World();
    const plan = await restoreIn(world);
    const key = restoreInputsKey(procedureId("prestore"));
    world.forget();
    const context = world.contextFor(plan, "key");
    const changing: ObjectStorage = {
      ...world.repository,
      put: async (written, content) => {
        await world.storage.put(written, content);
        // Someone with a key that writes changes the inputs once the restore wrote them.
        if (written === key) await world.storage.put(key, new TextEncoder().encode('{"objects":[],"files":[]}'));
      },
    };
    const result = await runProcedure(plan, { ...context, storage: changing });
    expect(result).toMatchObject({ state: "blocked", step: "fill", reason: "job-failed" });
    expect(world.fetched).toEqual([]);
  });

  it("names the resource in cause when the copy's name belongs to a database Pitrus did not create", async () => {
    const world = new World();
    const plan = await restoreIn(world);
    const name = restoredName(procedureId("prestore"));
    world.platform.addDatabase({ name, mainPassword: Secret.of("main") });
    world.forget();
    const result = await runProcedure(plan, world.contextFor(plan, "key"));
    expect(result).toMatchObject({ state: "blocked", step: "create", reason: "name-taken", resource: name });
    expect(world.platform.applied).toEqual([]);
  });

  it("names no resource when the platform does not", async () => {
    const world = new World();
    world.engine.runTask = (task) => (task.script.includes("check-settings") ? 1 : 0);
    const plan = await activateIn(world);
    world.forget();
    const result = await runProcedure(plan, world.contextFor(plan, "key"));
    expect(result).toMatchObject({ state: "blocked", reason: "unexpected-answer" });
    expect(result).not.toHaveProperty("resource");
  });
});

describe("replacing an agent's version", () => {
  const reported = (sequence: number, databases: AgentState["databases"]): AgentState => ({
    agent: AGENT,
    sequence,
    written: minute(10),
    databases,
  });
  const followsAgain = [{ database: ORDERS, chains: [], retainedLogBytes: 0 }];

  it("waits until a state written after the deployment lists each database, with its log", async () => {
    const world = new World();
    const plan = await updateIn(world);
    world.forget();
    let state: AgentState | undefined;
    const context = world.contextFor(plan, "key", { agentState: () => Promise.resolve(state) });
    const look = async (next: AgentState | undefined) => {
      state = next;
      return (await runProcedure(plan, context)).state;
    };
    // A state that cannot be read proves nothing, and nothing is taken for the state the wait starts from.
    expect(await look(undefined)).toBe("waiting");
    expect(JSON.parse(world.stored() ?? "{}")).not.toHaveProperty("agentMarks");
    // The last state of the former agent, which followed everything: still there after the deployment.
    expect(await look(reported(7, followsAgain))).toBe("waiting");
    expect(await look(reported(7, followsAgain))).toBe("waiting");
    // The new agent writes, before it found the database, then before it could read its log.
    expect(await look(reported(8, []))).toBe("waiting");
    expect(await look(reported(9, [{ database: ORDERS, chains: [] }]))).toBe("waiting");
    expect(await look(reported(10, followsAgain))).toBe("finished");
    expect([...world.platform.agents.values()].map((agent) => agent.deployments)).toEqual([2]);
  });

  it("goes back from every point to the former version, once, and waits for it", async () => {
    let marked = false;
    for (let budget = 0; ; budget++) {
      const world = new World();
      const plan = await updateIn(world);
      world.forget();
      world.interrupter.arm(budget);
      try {
        await runThrough(plan, world.contextFor(plan, "key"));
      } catch (error) {
        expect(error).toBeInstanceOf(FakeInterruption);
        if (world.interrupter.progress?.status === "finished") continue;
        marked ||= (world.interrupter.progress?.agentMarks ?? []).length > 0;
        expect((await cleanUpProcedure(plan, world.contextFor(plan, "key"))).state).toBe("waiting");
        const result = await cleanUpProcedure(plan, world.contextFor(plan, "key"));
        expect(result).toMatchObject({ state: "finished", progress: { status: "cleaned-up" } });
        const [agent] = world.platform.agents.values();
        expect(agent?.image).toBe("agent:1");
        expect(agent?.deployments).toBeLessThanOrEqual(3);
        continue;
      }
      break;
    }
    expect(marked).toBe(true);
  });

  it("goes back without waiting for a database that stopped answering meanwhile", async () => {
    const world = new World();
    const plan = await updateIn(world);
    world.forget();
    let sequence = 0;
    const unread = { agentState: () => Promise.resolve(reported(++sequence, [{ database: ORDERS, chains: [] }])) };
    for (let look = 0; look < 4; look++) {
      expect((await runProcedure(plan, world.contextFor(plan, "key", unread))).state).toBe("waiting");
    }
    expect((await cleanUpProcedure(plan, world.contextFor(plan, "key", unread))).state).toBe("waiting");
    expect((await cleanUpProcedure(plan, world.contextFor(plan, "key", unread))).state).toBe("finished");
  });

  it("asks a person for the service that is there, not for a new one", async () => {
    const world = new World();
    const plan = await updateIn(world);
    const messages = (steps: ReturnType<typeof describeProcedure>) =>
      steps.map((step) => (step.kind === "platform" ? step.instruction?.message : step.kind));
    expect(messages(describeProcedure(plan, world.platform))).toEqual(["fake.replace-agent", "follow"]);
    expect(messages(describeCleanUp(plan, world.platform))).toEqual(["fake.replace-agent", "follow"]);
  });
});

describe("the condition an agent step waits for", () => {
  it("is read from the agent's state alone, without a key", () => {
    const agent = agentId("agent-one");
    const state = (databases: AgentState["databases"]): AgentState => ({
      agent,
      sequence: 1,
      written: minute(10),
      databases,
    });
    const tracked = state([{ database: ORDERS, chains: [] }]);
    const released = state([{ database: ORDERS, chains: [], released: true }]);
    const none = state([]);
    expect(
      ["reporting", "tracking", "abandoned"].map((until) =>
        agentConditionReached(undefined, until as "reporting", ORDERS),
      ),
    ).toEqual([false, false, false]);
    expect(agentConditionReached(none, "reporting", undefined)).toBe(true);
    expect([tracked, released, none].map((one) => agentConditionReached(one, "tracking", ORDERS))).toEqual([
      true,
      true,
      false,
    ]);
    expect([tracked, released, none].map((one) => agentConditionReached(one, "abandoned", ORDERS))).toEqual([
      false,
      true,
      true,
    ]);
    const mark = { step: "resumed", sequence: 0 };
    const listed = [{ database: ORDERS, readsLog: false }];
    expect([tracked, none].map((one) => agentResumed(one, mark, listed))).toEqual([true, false]);
    // Without a mark, any state could be the former agent's; and none is read from a state that is not there.
    expect(agentResumed(tracked, undefined, listed)).toBe(false);
    expect(agentResumed(undefined, mark, listed)).toBe(false);
    expect(agentResumed(tracked, { step: "resumed", sequence: 1 }, listed)).toBe(false);
    // An agent that follows no database has only to write.
    expect(agentResumed(none, mark, [])).toBe(true);
  });
});
