import { describe, expect, it } from "vitest";

import type { DatabaseAccess } from "../seams/engine.js";
import {
  type Observation,
  type PlatformSession,
  type PlatformStep,
  handleKey,
  type ServerRef,
  serverRef,
} from "../seams/platform.js";
import { resourceName, Secret } from "../seams/values.js";
import { FakeEngine } from "./fake-engine.js";
import { type FakeDatabase, FakeInterruption, FakePlatform, FakeScriptError } from "./fake-platform.js";
import { platformContract, type PlatformContractSubject } from "./platform-contract.js";

const key = Secret.of("platform key");

function setUp(
  engine?: FakeEngine,
  server?: { readonly server: ServerRef; readonly serverName?: string },
): { platform: FakePlatform; session: PlatformSession; original: FakeDatabase } {
  const platform = new FakePlatform({ apiKey: key, ...(engine === undefined ? {} : { engine }) });
  const original = platform.addDatabase({ name: "orders", mainPassword: Secret.of("main"), ...server });
  return { platform, session: platform.open(key), original };
}

/** The platform's own server, shown without a name, and another server of the platform, shown by its name. */
const SERVERS = [
  { where: "on the platform's own server", server: undefined },
  { where: "on another server", server: { server: serverRef("server-2"), serverName: "production" } },
] as const;

describe.each(SERVERS)("the fake platform keeps the platform contract, $where", ({ server }) => {
  const { platform, session, original } = setUp(undefined, server);
  original.notCopiable = ["shared-memory-size", "container-log-driver"];
  const foreignNamed = resourceName({ purpose: "restore", owner: "foreign" });
  platform.addDatabase({ name: foreignNamed, mainPassword: Secret.of("other") });
  const checked: { name: string; host: string; status: string }[] = [];
  const subject: PlatformContractSubject = {
    platform,
    session,
    existing: original.ref,
    foreignNamed,
    server: original.server,
    serverName: server?.serverName,
    notCopied: ["shared-memory-size", "container-log-driver"],
    agentImage: "agent:1",
    otherAgentImage: "agent:2",
    rendered: { channel: "arguments", arguments: ["--log=on"] },
    copyStartup: (original) =>
      original.channel === "arguments" ? { ...original, arguments: [...original.arguments, "--copy=on"] } : original,
    file: { path: "/etc/access", content: "allow agent\n" },
    seed: {
      fill: (dataPath) => ({
        name: "fill",
        image: "database",
        script: `printf '%s' 'contract' > '${dataPath}/pitrus-marker'`,
        variables: [],
        dataVolumePath: dataPath,
        network: false,
        after: [],
      }),
      verify: (copy) => (
        checked.push({ name: copy.name, host: copy.host, status: copy.status }),
        {
          name: "verify",
          image: "database",
          script: "pitrus-fake-served 'pitrus-marker' 'contract'",
          // The check reaches the copy by the host name the platform gave it.
          variables: [{ name: "DATABASE_HOST", value: copy.host }],
          network: true,
          after: [],
        }
      ),
    },
    unique: "run1",
  };
  it.each(platformContract.map((check) => [check.name, check] as const))("%s", async (_name, check) => {
    await check.run(subject);
  });

  it("writes the check of a copy's start for the copy, as the platform reads it once started", () => {
    expect(checked).toEqual([
      { name: expect.stringContaining("run1") as string, host: expect.any(String) as string, status: "running" },
    ]);
    expect(checked[0]?.host).not.toBe(original.host);
  });
});

/**
 * The steps of a procedure that touches every kind of step: configure and restart the original, restore next to it
 * through the work volume, start the restored database, deploy then delete an agent, discard the restored database.
 */
function procedure(original: FakeDatabase): PlatformStep[] {
  const name = resourceName({ purpose: "restore", owner: "p1" });
  const job = resourceName({ purpose: "restore", owner: "p1", detail: "job" });
  const agent = resourceName({ purpose: "agent", owner: "a1" });
  return [
    {
      kind: "configure-database",
      database: { ref: original.ref },
      rendered: { channel: "arguments", arguments: ["--log=on"] },
      files: [{ path: "/etc/access", content: "allow agent\n" }],
      presence: "present",
    },
    { kind: "restart-database", database: { ref: original.ref } },
    { kind: "create-database", name, like: original.ref },
    {
      kind: "run-job",
      job: {
        name: job,
        database: { name },
        agentImage: "agent:1",
        tasks: [
          {
            name: "fetch",
            image: "agent",
            script: "printf '%s' 'backup' > '/work/backup'",
            variables: [],
            workPath: "/work",
            network: false,
            after: [],
          },
          {
            name: "prepare",
            image: "database",
            script: ["set -e", "test \"$(cat '/work/backup')\" = 'backup'", "printf '%s' 'files' > '/data/base'"].join(
              "\n",
            ),
            variables: [],
            dataVolumePath: "/data",
            workPath: "/work",
            network: false,
            after: ["fetch"],
          },
        ],
      },
    },
    { kind: "start-database", database: { name } },
    { kind: "delete-job", name: job, server: original.server },
    {
      kind: "deploy-agent",
      agent: { name: agent, server: original.server, image: "agent:1", settings: [{ name: "DATABASES", value: name }] },
    },
    { kind: "delete-agent", name: agent, server: original.server },
    { kind: "delete-database", database: { name } },
  ];
}

/** The step at an index, which must be there. */
function stepAt(steps: readonly PlatformStep[], index: number): PlatformStep {
  const step = steps[index];
  if (step === undefined) throw new Error(`No step at ${String(index)}.`);
  return step;
}

/** Runs steps from the one a procedure is at, observing each only when it is the current one. */
async function runFrom(session: PlatformSession, steps: readonly PlatformStep[]): Promise<void> {
  for (const step of steps) {
    const observed = await session.observe(step);
    if (observed.state === "done") continue;
    if (observed.state === "blocked") throw new Error(`${step.kind} is blocked: ${observed.reason}`);
    await session.apply(step, observed);
  }
}

function snapshot(platform: FakePlatform): unknown {
  return {
    databases: [...platform.databases.values()].map((d) => ({
      name: d.name,
      status: d.status,
      startup: d.startup,
      inEffect: d.settingsInEffect,
      files: d.files,
      volume: [...d.volume],
    })),
    jobs: [...platform.jobs.keys()],
    agents: [...platform.agents.keys()],
  };
}

/** How many parts of a step can be interrupted: those pending, or the whole step when the platform cannot tell. */
function parts(observed: Observation): number {
  if (observed.state === "pending") return observed.remaining.length;
  return observed.state === "unknown" ? 1 : 0;
}

describe("the own service of a FakePlatform", () => {
  const NEWER = "registry.example/pitrus:2";

  function running() {
    const made = setUp();
    const own = { container: "c0de", image: "registry.example/pitrus:1" };
    made.platform.ownService = own;
    return { ...made, own };
  }

  it("is found by its container alone", async () => {
    const { session, own } = running();
    expect(await session.updateOwnImage("beef", NEWER)).toEqual({ state: "unseen" });
    expect(own.image).toBe("registry.example/pitrus:1");
  });

  it("takes the image, and its former one again when the test has it fail", async () => {
    const { platform, session, own } = running();
    expect((await session.updateOwnImage("c0de", NEWER)).state).toBe("asked");
    expect(own.image).toBe(NEWER);
    platform.ownImageEnd = () => Promise.resolve("failed");
    const update = await session.updateOwnImage("c0de", "registry.example/pitrus:3");
    expect(update.state === "asked" ? await update.ended : update.state).toBe("failed");
    expect(own.image).toBe(NEWER);
  });

  it("answers the refusal a test asks for", async () => {
    const { platform, session, own } = running();
    platform.ownImageRefusal = "not-editable";
    expect(await session.updateOwnImage("c0de", NEWER)).toEqual({ state: "not-editable" });
    expect(own.image).toBe("registry.example/pitrus:1");
  });
});

describe("FakePlatform", () => {
  it("resumes a procedure interrupted at any part of any step, and ends as an uninterrupted one", async () => {
    const reference = setUp();
    await runFrom(reference.session, procedure(reference.original));
    const expected = snapshot(reference.platform);
    expect(reference.platform.databases.size).toBe(1);

    const steps = procedure(reference.original);
    let interruptions = 0;
    for (const index of steps.keys()) {
      const probe = setUp();
      await runFrom(probe.session, procedure(probe.original).slice(0, index));
      const count = parts(await probe.session.observe(stepAt(procedure(probe.original), index)));
      for (let done = 0; done < count; done++) {
        const { platform, session, original } = setUp();
        const plan = procedure(original);
        await runFrom(session, plan.slice(0, index));
        const current = plan[index];
        if (current === undefined) throw new Error("No step to interrupt.");
        const observed = await session.observe(current);
        if (observed.state !== "pending" && observed.state !== "unknown") throw new Error(`${current.kind} is done.`);
        platform.interruptAfter(done);
        await expect(session.apply(current, observed)).rejects.toBeInstanceOf(FakeInterruption);
        const resumed = await session.observe(current);
        if (observed.state === "pending") {
          expect(resumed).toEqual({ state: "pending", remaining: observed.remaining.slice(done) });
        }
        await runFrom(session, plan.slice(index));
        expect(snapshot(platform)).toEqual(expected);
        interruptions++;
      }
    }
    expect(interruptions).toBe(15);
  });

  it("observes a finished step differently once later steps ran, which is why the shell keeps its own cursor", async () => {
    const { session, original } = setUp();
    const steps = procedure(original);
    await runFrom(session, steps.slice(0, 6));
    const job = steps[3];
    if (job?.kind !== "run-job") throw new Error("Not a job.");
    expect((await session.observe(job)).state).toBe("blocked");
  });

  it("lets a resumed activation skip the configuration and the restart once the engine finds them in effect", async () => {
    const engine = new FakeEngine();
    const { platform, session, original } = setUp(engine);
    const access: DatabaseAccess = {
      host: original.host,
      port: original.port,
      account: "main",
      password: original.mainPassword,
    };
    const activation = engine.activation({
      version: "1",
      main: access,
      replication: { account: "agent", password: Secret.of("r") },
    });
    const check = (detail: string): PlatformStep => ({
      kind: "run-job",
      job: {
        name: resourceName({ purpose: "activation", owner: "p1", detail }),
        database: { ref: original.ref },
        agentImage: "agent:1",
        tasks: [engine.checkSettings(access, activation.settings)],
      },
    });
    const before = await session.observe(check("check-before"));
    if (before.state !== "pending") throw new Error("The check is not pending.");
    await session.apply(check("check-before"), before);
    const answer = await session.observe(check("check-before"));
    expect(answer).toMatchObject({ state: "blocked", reason: "job-failed" });
    expect(answer.state === "blocked" ? answer.job?.tasks["check-settings"] : undefined).toEqual({
      state: "exited",
      exitCode: 1,
    });

    const configure: PlatformStep = {
      kind: "configure-database",
      database: { ref: original.ref },
      rendered: engine.renderSettings(activation.settings, "arguments"),
      files: activation.files,
      presence: "present",
    };
    await runFrom(session, [configure, { kind: "restart-database", database: { ref: original.ref } }]);
    await runFrom(session, [check("check-after")]);
    expect(await session.readJob(resourceName({ purpose: "activation", owner: "p1", detail: "check-after" }))).toEqual({
      name: "pitrus-activation-p1-check-after",
      tasks: { "check-settings": { state: "exited", exitCode: 0 } },
    });

    // Resumed from the start, the check before finds the settings in effect: nothing to configure or restart.
    const restarts = platform.databases.get(original.ref)?.restarts;
    const again = check("check-again");
    await runFrom(session, [again]);
    expect((await session.observe(again)).state).toBe("done");
    expect(platform.databases.get(original.ref)?.restarts).toBe(restarts);
  });

  it("cannot tell whether a restart is needed, and applies the whole restart when asked", async () => {
    const { platform, session, original } = setUp();
    original.startup = { channel: "arguments", arguments: ["--log=on"] };
    const step: PlatformStep = { kind: "restart-database", database: { ref: original.ref } };
    const observed = await session.observe(step);
    expect(observed.state).toBe("unknown");
    if (observed.state !== "unknown") return;
    await session.apply(step, observed);
    expect(platform.databases.get(original.ref)?.settingsInEffect).toEqual({
      channel: "arguments",
      arguments: ["--log=on"],
    });
  });

  it("blocks a creation whose name belongs to a database Pitrus did not create", async () => {
    const { platform, session, original } = setUp();
    const name = resourceName({ purpose: "restore", owner: "p2" });
    platform.addDatabase({ name, mainPassword: Secret.of("main") });
    expect(await session.observe({ kind: "create-database", name, like: original.ref })).toEqual({
      state: "blocked",
      reason: "name-taken",
      resource: name,
    });
  });

  it("blocks a job that would mount a data volume holding data, started or not", async () => {
    const { platform, session, original } = setUp();
    const step = procedure(original)[3];
    if (step?.kind !== "run-job") throw new Error("Not a job.");
    expect(await session.observe({ kind: "run-job", job: { ...step.job, database: { ref: original.ref } } })).toEqual({
      state: "blocked",
      reason: "volume-not-empty",
      resource: original.dataVolumes[0],
    });
    await runFrom(session, [stepAt(procedure(original), 2)]);
    const created = platform.find({ name: resourceName({ purpose: "restore", owner: "p1" }) });
    if (created === undefined) throw new Error("Not created.");
    created.volumeHasData = true;
    expect(await session.observe(step)).toEqual({
      state: "blocked",
      reason: "volume-not-empty",
      resource: created.dataVolumes[0],
    });
  });

  it("describes a step with what the shell knows, says what it lacks, and shows no secret", () => {
    const { platform, original } = setUp();
    const steps = procedure(original);
    const job = steps[3];
    if (job?.kind !== "run-job") throw new Error("Not a job.");
    expect(platform.describe(job, {}).missing).toEqual(["image", "dataVolumes"]);
    const known = { [handleKey(job.job.database)]: { image: "fake-database:1", dataVolumes: ["restored-data"] } };
    expect(platform.describe(job, known)).toMatchObject({
      missing: [],
      values: { databaseImage: "fake-database:1", dataVolume: "restored-data" },
    });
    const create = steps[2];
    if (create === undefined) throw new Error("No creation.");
    expect(platform.describe(create, {}).asks).toEqual(["database", "dataVolumes", "host", "image"]);
    const secret: PlatformStep = {
      kind: "configure-database",
      database: { ref: original.ref },
      rendered: { channel: "arguments", arguments: [] },
      files: [{ path: "/etc/key", content: Secret.of("very secret") }],
      presence: "present",
    };
    expect(JSON.stringify(platform.describe(secret, {}))).not.toContain("very secret");
  });

  it("refuses another key, and settings rendered for another channel", async () => {
    const { platform, session, original } = setUp();
    expect(() => platform.open(Secret.of("stolen"))).toThrow();
    await expect(
      session.observe({
        kind: "configure-database",
        database: { ref: original.ref },
        rendered: { channel: "configuration-file", lines: ["log = on"] },
        files: [],
        presence: "present",
      }),
    ).rejects.toThrow("another channel");
  });
});

describe("FakePlatform's reading of task scripts", () => {
  /** Runs one task's script in a job next to the original, and gives its state, its logs and the work volume. */
  async function runScript(
    script: readonly string[],
  ): Promise<{ state: unknown; logs: readonly string[]; work: ReadonlyMap<string, string> }> {
    const { platform, session, original } = setUp();
    const name = resourceName({ purpose: "script", owner: "s1" });
    const step: PlatformStep = {
      kind: "run-job",
      job: {
        name,
        database: { ref: original.ref },
        agentImage: "agent:1",
        tasks: [
          {
            name: "task",
            image: "agent",
            script: script.join("\n"),
            variables: [],
            workPath: "/work",
            network: false,
            after: [],
          },
        ],
      },
    };
    const observed = await session.observe(step);
    if (observed.state !== "pending") throw new Error("The job is not pending.");
    await session.apply(step, observed);
    const job = platform.jobs.get(name);
    return {
      state: job?.tasks.get("task"),
      logs: (job?.logs.get("task") ?? []).slice(0, -1),
      work: job?.work ?? new Map(),
    };
  }

  const exited = (exitCode: number) => ({ state: "exited", exitCode });

  it.each([
    ["an empty script", [], exited(0)],
    ["true", ["true"], exited(0)],
    ["false", ["false"], exited(1)],
    ["the last line's status, without set -e", ["false", "true"], exited(0)],
    ["a failure that does not stop the script without set -e", ["false", "echo 'went on'"], exited(0)],
    ["set -e, which stops at the first failure", ["set -e", "false", "true"], exited(1)],
    ["set -e from where it is set only", ["false", "set -e", "true"], exited(0)],
    ["exit with a code", ["exit 3", "true"], exited(3)],
    ["a killed task, without a result", ["kill -KILL $$", "true"], { state: "stopped-without-result" }],
    ["a test that holds", ["printf '%s' 'a' > '/work/f'", "test \"$(cat '/work/f')\" = 'a'"], exited(0)],
    ["a test that fails", ["printf '%s' 'a' > '/work/f'", "test \"$(cat '/work/f')\" = 'b'"], exited(1)],
    ["a test of a missing file", ["test \"$(cat '/work/none')\" = ''"], exited(1)],
    ["comments and blank lines", ["# a comment", "", "  true  "], exited(0)],
  ] as const)("reads %s", async (_name, script, state) => {
    expect((await runScript(script)).state).toEqual(state);
  });

  it("prints what echo says, and writes what printf writes into the volume a path is in", async () => {
    const run = await runScript(["echo 'hello'", "printf '%s' 'kept' > '/work/out'", "printf '%s' 'gone' > '/tmp/x'"]);
    expect(run.logs).toEqual(["hello"]);
    expect([...run.work]).toEqual([["out", "kept"]]);
  });

  it.each([
    ["an unknown command", ["rm -rf /"]],
    ["a command close to a known one", ["echo hello"]],
    ["a line for the fake engine, with no engine linked", ["pitrus-fake check-settings"]],
    ["a command of the agent, with no handler", ["pitrus-agent restore-fetch"]],
  ] as const)("refuses %s instead of giving an exit code", async (_name, script) => {
    await expect(runScript(script)).rejects.toBeInstanceOf(FakeScriptError);
  });

  it("hands a command of the agent to the test's handler, with the job's work volume", async () => {
    const platform = new FakePlatform({
      apiKey: key,
      agentCommand: (command, task, work) => {
        work.set("fetched", `${command} by ${task.name}`);
        return 4;
      },
    });
    const original = platform.addDatabase({ name: "orders", mainPassword: Secret.of("main") });
    const session = platform.open(key);
    const name = resourceName({ purpose: "script", owner: "s2" });
    const step: PlatformStep = {
      kind: "run-job",
      job: {
        name,
        database: { ref: original.ref },
        agentImage: "agent:1",
        tasks: [
          {
            name: "fetch",
            image: "agent",
            script: "pitrus-agent restore-fetch",
            variables: [],
            network: false,
            after: [],
          },
        ],
      },
    };
    const observed = await session.observe(step);
    if (observed.state !== "pending") throw new Error("The job is not pending.");
    await session.apply(step, observed);
    expect(platform.jobs.get(name)?.tasks.get("fetch")).toEqual({ state: "exited", exitCode: 4 });
    expect(platform.jobs.get(name)?.work.get("fetched")).toBe("restore-fetch by fetch");
  });
});

describe("FakePlatform's copies", () => {
  it("creates a copy with the start-up it is given, reports what it could not copy, and keeps the network", async () => {
    const platform = new FakePlatform({ apiKey: key });
    const original = platform.addDatabase({
      name: "orders",
      mainPassword: Secret.of("main"),
      startup: ["--log=on", "--on-archive=send"],
      notCopiable: ["shared-memory-size"],
      onPlatformNetwork: false,
    });
    const session = platform.open(key);
    const name = resourceName({ purpose: "restore", owner: "c1" });
    const step: PlatformStep = {
      kind: "create-database",
      name,
      like: original.ref,
      startup: { channel: "arguments", arguments: ["--log=on"] },
    };
    const observed = await session.observe(step);
    if (observed.state !== "pending") throw new Error("The creation is not pending.");
    const outcome = await session.apply(step, observed);
    expect(outcome.notCopied).toEqual(["shared-memory-size"]);
    const copy = await session.readDatabase({ name });
    expect(copy?.startup).toEqual({ channel: "arguments", arguments: ["--log=on"] });
    expect(copy?.onPlatformNetwork).toBe(false);
    expect(copy?.placeRef).toBe(original.placeRef);
    expect(await session.observe(step)).toMatchObject({
      state: "done",
      outcome: { notCopied: ["shared-memory-size"] },
    });
    await expect(session.observe({ ...step, startup: { channel: "configuration-file", lines: [] } })).rejects.toThrow(
      "another channel",
    );
  });
});
