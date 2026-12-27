import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  type Applicable,
  type DatabaseHandle,
  type JobTask,
  type PlatformStep,
  resourceName,
  Secret,
  serverRef,
  type ServerRef,
  type StepOutcome,
} from "@pitrus/core";
import { platformContract, type PlatformContractSubject } from "@pitrus/core/testing";
import { describe, expect, it } from "vitest";

import {
  FAKE_ENVIRONMENT,
  FAKE_KEY,
  FakeDokploy,
  type FakePostgres,
  SERVER_METRICS_TOKEN,
} from "../test/fake-dokploy.js";
import { CONTRACT_FILE, CONTRACT_SETTINGS } from "../test/postgres-tasks.js";
import { DokployClient, DokployError } from "./client.js";
import { MAX_COMPOSE_BYTES, wipeJobName } from "./compose-file.js";
import { CreatedServiceHidden } from "./creations.js";
import { dokployLockName, withFolderLock } from "./folder-lock.js";
import { GENERATED_FROM } from "./generated/routes.js";
import { CREATED_MARK, PANEL_SERVER, postgresRef, SETTINGS_MARK } from "./names.js";
import { DokployPlatform } from "./platform.js";
import { DokployKeyRefused, DokployReader } from "./resources.js";
import { COPIED_SETTINGS, type DokploySession } from "./session.js";

function setUp(server?: string): {
  fake: FakeDokploy;
  session: DokploySession;
  original: FakePostgres;
  /** A new session on the same Dokploy: Pitrus resumed after a restart. */
  reopen: () => DokploySession;
  /** What the adapter logged: the calls tried again, the creations looked for. */
  lines: string[];
} {
  const fake = new FakeDokploy();
  // On a remote server attached to Dokploy, under this name, when one is given.
  const serverId = server === undefined ? undefined : fake.addServer(server);
  const original = fake.addPostgres({
    name: "orders",
    deployed: true,
    ...(serverId === undefined ? {} : { serverId }),
    settings: {
      env: "TZ=UTC",
      memoryLimit: "536870912",
      stopGracePeriodSwarm: 30_000_000_000,
      // Settings openapi.json does not describe, which a copy takes all the same.
      shmSize: "134217728",
      logDriverSwarm: { Name: "json-file", Options: { "max-size": "10m" } },
    },
  });
  const platform = new DokployPlatform({
    url: "https://dokploy.invalid",
    agentEnvironment: FAKE_ENVIRONMENT,
    fetch: fake.fetch,
    sleep: fake.sleep,
    now: fake.now,
    log: (line) => lines.push(line),
  });
  const lines: string[] = [];
  return {
    fake,
    session: platform.open(Secret.of(FAKE_KEY)),
    original,
    reopen: () => platform.open(Secret.of(FAKE_KEY)),
    lines,
  };
}

function task(name: string, script: string, extra: Partial<JobTask> = {}): JobTask {
  return { name, image: "agent", script, variables: [], network: false, after: [], ...extra };
}

/** The deletion of a sample job, on the server it names. */
function deletionOf(step: PlatformStep, server: ServerRef): PlatformStep {
  if (step.kind !== "run-job") throw new Error("Not a job.");
  return { kind: "delete-job", name: step.job.name, server };
}

/** Observes a step, applies what remains, and checks it is then done, as the shell does. */
async function carryOut(session: DokploySession, step: PlatformStep): Promise<StepOutcome> {
  const observed = await session.observe(step);
  if (observed.state === "done") return observed.outcome;
  if (observed.state === "blocked") throw new Error(`${step.kind} is blocked: ${observed.reason}.`);
  const outcome = await session.apply(step, observed);
  const after = await session.observe(step);
  if (after.state !== "done" && after.state !== "unknown") {
    throw new Error(`${step.kind} is ${after.state} once applied.`);
  }
  return outcome;
}

describe.each([
  { where: "on the panel's server", server: undefined },
  { where: "on a remote server", server: "production" },
])("the Dokploy adapter keeps the platform contract, against a Dokploy in memory, $where", ({ server }) => {
  const { fake, session, original } = setUp(server);
  fake.addPostgres({ name: "pitrus-contract-s08-foreign", deployed: false });
  const platform = new DokployPlatform({ url: "https://dokploy.invalid" });
  const subject: PlatformContractSubject = {
    platform,
    session,
    existing: postgresRef(original.postgresId),
    foreignNamed: resourceName({ purpose: "contract", owner: "s08", detail: "foreign" }),
    server: original.serverId === null ? PANEL_SERVER : serverRef(original.serverId),
    serverName: server,
    notCopied: [],
    agentImage: "busybox:1.37",
    otherAgentImage: "busybox:1.36",
    rendered: CONTRACT_SETTINGS,
    // As a restore gives it: the image's entry point run as a command of its own, a variable left out.
    copyStartup: (original) => ({
      ...original,
      command: ["docker-entrypoint.sh", "postgres"],
      environment: (original.environment ?? []).filter((variable) => variable.name !== "TZ"),
    }),
    file: CONTRACT_FILE,
    seed: {
      fill: (dataPath) =>
        task("fill", `printf '%s' 'contract' > '${dataPath}/pitrus-marker'`, {
          image: "database",
          dataVolumePath: dataPath,
        }),
      verify: (copy) =>
        task("verify", `pitrus-fake-served '${copy.host}' 'pitrus-marker' 'contract'`, { network: true }),
    },
    unique: "offline",
  };
  it.each(platformContract.map((check) => [check.name, check] as const))("%s", async (_name, check) => {
    await check.run(subject);
  });
});

describe("a database on a remote server", () => {
  it("is listed and read with its server and that server's name, and nothing else of the server's row", async () => {
    const { fake, session, original } = setUp("production");
    const listed = await session.listDatabases();
    const details = await session.readDatabase({ ref: postgresRef(original.postgresId) });
    expect(listed.map((database) => [database.server, database.serverName])).toEqual([
      [original.serverId, "production"],
    ]);
    expect(details).toMatchObject({ server: original.serverId, serverName: "production" });
    // Dokploy hands over the server's whole row, the token of its monitoring included: nothing keeps it.
    expect(JSON.stringify([listed, details])).not.toContain(SERVER_METRICS_TOKEN);
    expect(JSON.stringify([listed, details])).not.toContain("192.0.2.10");
    // A copy goes on the original's server, and takes none of the server's row with its settings.
    const name = resourceName({ purpose: "restore", owner: "r1" });
    await carryOut(session, { kind: "create-database", name, like: postgresRef(original.postgresId) });
    const copy = [...fake.postgres.values()].find((database) => database.name === name);
    expect(copy?.serverId).toBe(original.serverId);
    expect(JSON.stringify(copy?.settings)).not.toContain(SERVER_METRICS_TOKEN);
  });

  it("shows a remote server Dokploy gives no name by its identifier, never as the panel's own", async () => {
    const { fake, session, original } = setUp("production");
    fake.servers.set(original.serverId ?? "", "");
    const [listed] = await session.listDatabases();
    expect(listed?.serverName).toBe(original.serverId);
  });

  it("lists the remote servers by the names Dokploy shows, two of a name included", async () => {
    const { fake, session, original } = setUp("production");
    const twin = fake.addServer("production");
    expect(await session.listServers()).toEqual([
      { ref: serverRef(original.serverId ?? ""), name: "production" },
      { ref: serverRef(twin), name: "production" },
    ]);
    // A Dokploy that refuses the list tells nothing: nothing is matched by a name alone.
    fake.refusedRoutes.add("server.withSSHKey");
    expect(await session.listServers()).toEqual([]);
  });

  it("leaves the server's name out on the panel's own server", async () => {
    const { session } = setUp();
    const [listed] = await session.listDatabases();
    expect(listed?.server).toBe(PANEL_SERVER);
    expect(listed).not.toHaveProperty("serverName");
  });
});

describe("a key Dokploy refuses", () => {
  it("fails the session's first call, which checks the key", async () => {
    const { fake, session } = setUp();
    fake.keys.clear();
    await expect(session.listDatabases()).rejects.toBeInstanceOf(DokployKeyRefused);
  });

  it("never makes a database look deleted, nor absent", async () => {
    const { fake, session, original } = setUp();
    const copy: DatabaseHandle = { name: resourceName({ purpose: "restore", owner: "k1" }) };
    const created = await carryOut(session, {
      kind: "create-database",
      name: copy.name,
      like: postgresRef(original.postgresId),
    });
    const byRef: PlatformStep = { kind: "delete-database", database: { ref: created.database ?? postgresRef("") } };
    expect((await session.observe(byRef)).state).toBe("pending");
    // The key expires during the gesture.
    fake.keys.clear();
    await expect(session.observe(byRef)).rejects.toBeInstanceOf(DokployKeyRefused);
    await expect(session.observe({ kind: "delete-database", database: copy })).rejects.toBeInstanceOf(
      DokployKeyRefused,
    );
    await expect(session.readDatabase({ ref: postgresRef(original.postgresId) })).rejects.toBeInstanceOf(
      DokployKeyRefused,
    );
  });

  it("tells a database the key's user was not given from one that is gone", async () => {
    const { fake, session, original } = setUp();
    const name = resourceName({ purpose: "restore", owner: "k2" });
    const created = await carryOut(session, { kind: "create-database", name, like: postgresRef(original.postgresId) });
    const ref = created.database ?? postgresRef("");
    fake.hidden.add(ref.replace("postgres:", ""));
    expect(await session.readDatabase({ ref })).toBeUndefined();
    expect(await session.observe({ kind: "delete-database", database: { ref } })).toEqual({
      state: "blocked",
      reason: "not-found",
    });
    fake.hidden.clear();
    await carryOut(session, { kind: "delete-database", database: { ref } });
    expect(await session.observe({ kind: "delete-database", database: { ref } })).toEqual({
      state: "done",
      outcome: {},
    });
  });
});

describe("a database Dokploy does not show", () => {
  it("is never taken for a deleted one on a 404 that does not say it is missing", async () => {
    const { fake, session, original } = setUp();
    const name = resourceName({ purpose: "restore", owner: "n1" });
    const created = await carryOut(session, { kind: "create-database", name, like: postgresRef(original.postgresId) });
    const byRef: PlatformStep = { kind: "delete-database", database: { ref: created.database ?? postgresRef("") } };
    // A release without the route, or a proxy in front of it.
    fake.missingRoutes.add("postgres.one");
    await expect(session.observe(byRef)).rejects.toThrow(/without saying the service does not exist/u);
    await expect(session.observe({ kind: "delete-database", database: { name } })).rejects.toThrow(/without saying/u);
    await expect(session.readDatabase(byRef.database)).rejects.toThrow(/without saying/u);
    fake.missingRoutes.clear();
    expect((await session.observe(byRef)).state).toBe("pending");
  });

  it("keeps no secret of Dokploy's answer in clear: only the settings a copy takes", async () => {
    const { fake, session, original } = setUp();
    await carryOut(session, {
      kind: "configure-database",
      database: { ref: postgresRef(original.postgresId) },
      rendered: CONTRACT_SETTINGS,
      files: [CONTRACT_FILE],
      presence: "present",
    });
    const reader = new DokployReader(
      new DokployClient({ url: "https://dokploy.invalid", apiKey: Secret.of(FAKE_KEY), fetch: fake.fetch }),
    );
    const database = await reader.postgres(original.postgresId);
    if (typeof database === "string") throw new Error("The database is not there.");
    expect(Object.keys(database.raw).filter((key) => !(COPIED_SETTINGS as readonly string[]).includes(key))).toEqual(
      [],
    );
    const shown = JSON.stringify(database);
    for (const secret of ["environment-secret", "project-secret", "user password", CONTRACT_FILE.content]) {
      expect(shown).not.toContain(secret);
    }
    expect(database.mounts.find((mount) => mount.type === "file")?.content?.reveal()).toBe(CONTRACT_FILE.content);
  });

  it("resolves the references to the variables of the project and of the environment Dokploy gives with a database", async () => {
    const fake = new FakeDokploy();
    const shared = fake.addPostgres({
      name: "shared",
      deployed: true,
      settings: { env: "FROM_PROJECT=${{project.SHARED_TOKEN}}\nFROM_ENVIRONMENT=${{environment.SHARED_TOKEN}}" },
    });
    const session = new DokployPlatform({ url: "https://dokploy.invalid", fetch: fake.fetch }).open(
      Secret.of(FAKE_KEY),
    );
    const details = await session.readDatabase({ ref: postgresRef(shared.postgresId) });
    const value = (name: string) =>
      details?.startup.environment?.find((variable) => variable.name === name)?.value.reveal();
    expect(value("FROM_PROJECT")).toBe("project-secret");
    expect(value("FROM_ENVIRONMENT")).toBe("environment-secret");
  });

  it("blocks a database named by its name once the key no longer sees its environment", async () => {
    const { fake, session, original, reopen } = setUp();
    const copy: DatabaseHandle = { name: resourceName({ purpose: "restore", owner: "n2" }) };
    await carryOut(session, { kind: "create-database", name: copy.name, like: postgresRef(original.postgresId) });
    const step: PlatformStep = { kind: "delete-database", database: copy };
    // Someone took the key's access to the project back.
    fake.projectHidden = true;
    // The database is named by its name: the observation names it too, for the person to find it.
    expect(await session.observe(step)).toEqual({ state: "blocked", reason: "not-found", resource: copy.name });
    expect(await reopen().observe(step)).toEqual({ state: "blocked", reason: "not-found", resource: copy.name });
    fake.projectHidden = false;
    expect((await reopen().observe(step)).state).toBe("pending");
  });

  it("is deleted, for a new session, only through the wipe job the deletion leaves last", async () => {
    const { fake, session, original, reopen } = setUp();
    const copy: DatabaseHandle = { name: resourceName({ purpose: "restore", owner: "n3" }) };
    await carryOut(session, { kind: "create-database", name: copy.name, like: postgresRef(original.postgresId) });
    const step: PlatformStep = { kind: "delete-database", database: copy };
    const observed = await session.observe(step);
    if (observed.state !== "pending") throw new Error("The deletion is not pending.");
    fake.interruptAtRoute("postgres.remove");
    await expect(session.apply(step, observed)).rejects.toBeInstanceOf(DokployError);
    // Pitrus restarts: the database is gone, its wipe job tells where it was.
    const resumed = reopen();
    expect(await resumed.observe(step)).toEqual({ state: "pending", remaining: ["delete"] });
    await carryOut(resumed, step);
    expect([...fake.composes.values()]).toEqual([]);
    expect(await resumed.observe(step)).toEqual({ state: "done", outcome: {} });
    // Once the wipe job is gone too, only this session knows where the database was.
    expect(await reopen().observe(step)).toEqual({ state: "blocked", reason: "not-found", resource: copy.name });
  });
});

describe("the resource a blocked step names", () => {
  it("is the service that carries the step's name, the user's database, or the volume that holds data", async () => {
    const { fake, session, original } = setUp();
    const name = resourceName({ purpose: "restore", owner: "r1" });
    fake.addPostgres({ name, deployed: false });
    expect(await session.observe({ kind: "create-database", name, like: postgresRef(original.postgresId) })).toEqual({
      state: "blocked",
      reason: "name-taken",
      resource: name,
    });
    expect(
      await session.observe({ kind: "delete-database", database: { ref: postgresRef(original.postgresId) } }),
    ).toEqual({ state: "blocked", reason: "not-created-by-pitrus", resource: "orders" });
    const fill: PlatformStep = {
      kind: "run-job",
      job: {
        name: resourceName({ purpose: "restore", owner: "r2" }),
        database: { ref: postgresRef(original.postgresId) },
        agentImage: "busybox:1.37",
        tasks: [task("fill", "true", { image: "database", dataVolumePath: "/var/lib/postgresql/data" })],
      },
    };
    expect(await session.observe(fill)).toEqual({
      state: "blocked",
      reason: "volume-not-empty",
      resource: original.mounts.find((mount) => mount.type === "volume")?.volumeName,
    });
  });

  it("is left out when the step names its database by a reference only", async () => {
    const { fake, session, original } = setUp();
    fake.hidden.add(original.postgresId);
    expect(
      await session.observe({ kind: "restart-database", database: { ref: postgresRef(original.postgresId) } }),
    ).toEqual({ state: "blocked", reason: "not-found" });
  });
});

describe("the release of the panel", () => {
  it("is named, and supported when the adapter was verified against it", async () => {
    const { session } = setUp();
    expect(await session.release()).toEqual({ name: GENERATED_FROM, supported: true });
  });

  it("is not supported when the adapter was not verified against it, and nothing is refused", async () => {
    const { fake, session, original } = setUp();
    fake.release = "0.99.0";
    expect(await session.release()).toEqual({ name: "v0.99.0", supported: false });
    expect((await session.readDatabase({ ref: postgresRef(original.postgresId) }))?.name).toBe("orders");
  });
});

describe("a stop Dokploy takes a while to carry out", () => {
  it("ends the step only once Dokploy says the database stopped", async () => {
    const { fake, session, original } = setUp();
    fake.stopDelayMs = 10_000;
    const step: PlatformStep = { kind: "stop-database", database: { ref: postgresRef(original.postgresId) } };
    const observed = await session.observe(step);
    if (observed.state !== "pending") throw new Error("The stop is not pending.");
    const before = fake.now();
    await session.apply(step, observed);
    expect(fake.now() - before).toBeGreaterThanOrEqual(10_000);
    expect(original.applicationStatus).toBe("idle");
    expect((await session.observe(step)).state).toBe("done");
  });

  it("fails the step when Dokploy never says the database stopped", async () => {
    const { fake, session, original } = setUp();
    fake.stopDelayMs = Number.POSITIVE_INFINITY;
    const step: PlatformStep = { kind: "stop-database", database: { ref: postgresRef(original.postgresId) } };
    const observed = await session.observe(step);
    if (observed.state !== "pending") throw new Error("The stop is not pending.");
    await expect(session.apply(step, observed)).rejects.toThrow(/did not report the database stopped in time/u);
  });

  it("empties a deleted database's volume only once Dokploy says it stopped", async () => {
    const { fake, session, original } = setUp();
    const copy: DatabaseHandle = { name: resourceName({ purpose: "restore", owner: "s1" }) };
    await carryOut(session, { kind: "create-database", name: copy.name, like: postgresRef(original.postgresId) });
    await carryOut(session, { kind: "start-database", database: copy });
    fake.stopDelayMs = 10_000;
    await carryOut(session, { kind: "delete-database", database: copy });
    expect([...fake.postgres.values()].map((database) => database.name)).toEqual(["orders"]);
    expect([...fake.runs.entries()].filter(([key]) => key.startsWith(wipeJobName(copy.name)))).toEqual([
      [`${wipeJobName(copy.name)}/wipe`, 1],
    ]);
  });

  it("keeps a database whose stop Dokploy never carries out, its volume untouched", async () => {
    const { fake, session, original } = setUp();
    const copy: DatabaseHandle = { name: resourceName({ purpose: "restore", owner: "s2" }) };
    await carryOut(session, { kind: "create-database", name: copy.name, like: postgresRef(original.postgresId) });
    await carryOut(session, { kind: "start-database", database: copy });
    fake.stopDelayMs = Number.POSITIVE_INFINITY;
    const step: PlatformStep = { kind: "delete-database", database: copy };
    const observed = await session.observe(step);
    if (observed.state !== "pending") throw new Error("The deletion is not pending.");
    await expect(session.apply(step, observed)).rejects.toThrow(/did not report the database stopped in time/u);
    expect([...fake.postgres.values()].map((database) => database.name).sort()).toEqual([copy.name, "orders"].sort());
    expect([...fake.runs.keys()].filter((key) => key.startsWith(wipeJobName(copy.name)))).toEqual([]);
  });
});

describe("a setting openapi.json does not describe", () => {
  const create = (name: string, original: FakePostgres): PlatformStep => ({
    kind: "create-database",
    name: resourceName({ purpose: "restore", owner: name }),
    like: postgresRef(original.postgresId),
  });
  const applicable = async (session: DokploySession, step: PlatformStep): Promise<Applicable> => {
    const observed = await session.observe(step);
    if (observed.state !== "pending" && observed.state !== "unknown") throw new Error(`The step is ${observed.state}.`);
    return observed;
  };

  it("is copied with the others, in the call that marks the copy", async () => {
    const { fake, session, original } = setUp();
    const outcome = await carryOut(session, create("kept", original));
    const copy = [...fake.postgres.values()].find((database) => database !== original);
    expect(copy?.settings.shmSize).toBe(original.settings.shmSize);
    expect(copy?.settings.logDriverSwarm).toEqual(original.settings.logDriverSwarm);
    expect(copy?.description).toBe(`${CREATED_MARK} ${SETTINGS_MARK}`);
    expect(outcome.notCopied).toBeUndefined();
  });

  it("is reported once Dokploy did not keep it, by apply and by observe, and not asked for again", async () => {
    const { fake, session, original } = setUp();
    fake.droppedSettings.add("shmSize");
    const step = create("dropped", original);
    const outcome = await session.apply(step, await applicable(session, step));
    expect(outcome.notCopied).toEqual(["shared-memory-size"]);
    const again = await session.observe(step);
    expect(again).toMatchObject({ state: "done", outcome: { notCopied: ["shared-memory-size"] } });
  });

  it("is given to a copy created but not given its settings yet, even when the others are Dokploy's defaults", async () => {
    const { fake, session } = setUp();
    const original = fake.addPostgres({
      name: "events",
      deployed: true,
      settings: { shmSize: "268435456", logDriverSwarm: { Name: "local" } },
    });
    const step = create("resumed", original);
    fake.interruptAtRoute("postgres.create");
    await expect(session.apply(step, await applicable(session, step))).rejects.toBeInstanceOf(DokployError);
    expect(await session.observe(step)).toMatchObject({ state: "pending", remaining: ["copy-settings"] });
    expect((await carryOut(session, step)).notCopied).toBeUndefined();
  });
});

describe("a value Dokploy would change", () => {
  it("fails a job and the agent before anything is written", async () => {
    const { fake, session, original } = setUp();
    const reference = Secret.of("a${HOME}");
    const job: PlatformStep = {
      kind: "run-job",
      job: {
        name: resourceName({ purpose: "restore", owner: "v1" }),
        database: { ref: postgresRef(original.postgresId) },
        agentImage: "busybox:1.37",
        tasks: [task("check", "true", { variables: [{ name: "PASSWORD", value: reference }] })],
      },
    };
    const agent: PlatformStep = {
      kind: "deploy-agent",
      agent: {
        name: resourceName({ purpose: "agent", owner: "v1" }),
        server: PANEL_SERVER,
        image: "busybox:1.37",
        settings: [{ name: "KEY", value: reference }],
      },
    };
    for (const step of [job, agent]) {
      await expect(session.observe(step)).rejects.toThrow(/Dokploy would change/u);
      await expect(
        session.apply(step, { state: "pending", remaining: ["deploy", "run", "create", "settings", "redeploy"] }),
      ).rejects.toThrow(/Dokploy would change/u);
    }
    expect(fake.posts()).toEqual([]);
  });
});

describe("the name of a database", () => {
  it("changes in one call that touches nothing else, and is read back", async () => {
    const { fake, session, original } = setUp();
    const { appName, settings } = original;
    const before = { ...settings };
    fake.calls.length = 0;
    expect(await session.renameDatabase(postgresRef(original.postgresId), "Orders of the shop")).toBe("renamed");
    expect(original.name).toBe("Orders of the shop");
    expect(original.appName).toBe(appName);
    expect(original.settings).toEqual(before);
    // Neither a deployment nor a stop: the database runs on, untouched.
    expect(fake.calls.filter((call) => /postgres\.(?!one)/u.test(call))).toEqual(["POST postgres.update"]);
  });

  it("is told not taken when Dokploy drops it without an error", async () => {
    const { fake, session, original } = setUp();
    fake.droppedSettings.add("name");
    expect(await session.renameDatabase(postgresRef(original.postgresId), "shop")).toBe("not-taken");
  });

  it("stays when Pitrus created the database, which it finds by its name, or when the key does not see it", async () => {
    const { fake, session, original } = setUp();
    const name = original.name;
    original.description = CREATED_MARK;
    expect(await session.renameDatabase(postgresRef(original.postgresId), "shop")).toBe("created-by-pitrus");
    expect(original.name).toBe(name);
    fake.postgres.delete(original.postgresId);
    expect(await session.renameDatabase(postgresRef(original.postgresId), "shop")).toBe("unseen");
  });
});

describe("a file of the user's", () => {
  it("blocks a file Pitrus would mount at its path, and stays as it is", async () => {
    const { fake, session, original } = setUp();
    original.mounts.push({
      mountId: "user-file",
      type: "file",
      mountPath: CONTRACT_FILE.path,
      filePath: "mine",
      content: "the user's",
    });
    const step: PlatformStep = {
      kind: "configure-database",
      database: { ref: postgresRef(original.postgresId) },
      rendered: CONTRACT_SETTINGS,
      files: [CONTRACT_FILE],
      presence: "present",
    };
    expect(await session.observe(step)).toEqual({
      state: "blocked",
      reason: "name-taken",
      resource: CONTRACT_FILE.path,
    });
    await expect(session.apply(step, { state: "pending", remaining: ["files"] })).rejects.toThrow(/user's/u);
    await carryOut(session, { ...step, presence: "absent" });
    expect(original.mounts.find((mount) => mount.mountId === "user-file")?.content).toBe("the user's");
    expect(fake.posts()).toEqual([]);
  });

  it("is not one Pitrus mounted, whose content it updates and removes", async () => {
    const { session, original } = setUp();
    const step: PlatformStep = {
      kind: "configure-database",
      database: { ref: postgresRef(original.postgresId) },
      rendered: CONTRACT_SETTINGS,
      files: [CONTRACT_FILE],
      presence: "present",
    };
    await carryOut(session, step);
    await carryOut(session, { ...step, files: [{ path: CONTRACT_FILE.path, content: "changed" }] });
    expect(original.mounts.filter((mount) => mount.type === "file").map((mount) => mount.content)).toEqual(["changed"]);
    await carryOut(session, { ...step, presence: "absent" });
    expect(original.mounts.filter((mount) => mount.type === "file")).toEqual([]);
  });
});

function jobName(step: PlatformStep): string {
  return step.kind === "run-job" ? step.job.name : "";
}

function sampleJob(original: FakePostgres, owner: string): PlatformStep {
  return {
    kind: "run-job",
    job: {
      name: resourceName({ purpose: "restore", owner }),
      database: { ref: postgresRef(original.postgresId) },
      agentImage: "busybox:1.37",
      tasks: [task("only", "echo 'ran'")],
    },
  };
}

describe("a step interrupted in Dokploy's queue or in its deletions", () => {
  it("waits for a queued deployment rather than running a job twice", async () => {
    const { fake, session, original } = setUp();
    const step = sampleJob(original, "q1");
    const observed = await session.observe(step);
    if (observed.state !== "pending") throw new Error("The job is not pending.");
    // The answer of compose.deploy is lost: the deployment is in the queue.
    fake.interruptAtPost(4);
    await expect(session.apply(step, observed)).rejects.toBeInstanceOf(DokployError);
    expect(fake.posts().at(-1)).toBe("POST compose.deploy");
    expect(await session.observe(step)).toEqual({ state: "pending", remaining: ["run"] });
    await carryOut(session, step);
    expect(Object.fromEntries(fake.runs)).toEqual({ [`${jobName(step)}/only`]: 1 });
  });

  it("never runs a job's task twice, even when Dokploy's queue is slower than the wait", async () => {
    const { fake, session, original } = setUp();
    fake.queueDelayMs = 180_000;
    const step = sampleJob(original, "q3");
    const observed = await session.observe(step);
    if (observed.state !== "pending") throw new Error("The job is not pending.");
    fake.interruptAtPost(4);
    await expect(session.apply(step, observed)).rejects.toBeInstanceOf(DokployError);
    const outcome = await carryOut(session, step);
    expect(outcome.job?.tasks.only).toEqual({ state: "exited", exitCode: 0 });
    await fake.sleep(600_000);
    expect(fake.posts().filter((post) => post === "POST compose.deploy")).toHaveLength(2);
    expect(fake.deployments.filter((deployment) => deployment.status === "done")).toHaveLength(2);
    expect(Object.fromEntries(fake.runs)).toEqual({ [`${jobName(step)}/only`]: 1 });
    const read = await session.observe(step);
    expect(read).toMatchObject({
      state: "done",
      outcome: { job: { tasks: { only: { state: "exited", exitCode: 0 } } } },
    });
  });

  it("asks again for a deployment Dokploy lost, once it waited for it", async () => {
    const { fake, session, original } = setUp();
    const step = sampleJob(original, "q2");
    const observed = await session.observe(step);
    if (observed.state !== "pending") throw new Error("The job is not pending.");
    fake.loseNextDeploy = true;
    fake.interruptAtPost(4);
    await expect(session.apply(step, observed)).rejects.toBeInstanceOf(DokployError);
    const start = fake.now();
    await carryOut(session, step);
    expect(fake.now() - start).toBeGreaterThanOrEqual(120_000);
    expect(fake.posts().filter((post) => post === "POST compose.deploy")).toHaveLength(2);
    expect(Object.fromEntries(fake.runs)).toEqual({ [`${jobName(step)}/only`]: 1 });
  });

  it("finds the containers a deletion left, even once the service is gone", async () => {
    const { fake, session, original } = setUp();
    const step = sampleJob(original, "d1");
    await carryOut(session, step);
    const deletion = deletionOf(step, PANEL_SERVER);
    fake.downFails = true;
    await expect(carryOut(session, deletion)).rejects.toThrow(/containers are left/u);
    await expect(session.observe(deletion)).rejects.toThrow(/containers of a deleted/iu);
  });

  it("finds them on the remote server the step names, though the service is gone", async () => {
    const { fake, session, original, reopen } = setUp("production");
    const step = sampleJob(original, "d2");
    await carryOut(session, step);
    const deletion = deletionOf(step, serverRef(original.serverId ?? ""));
    expect(fake.containers.every((container) => container.server === original.serverId)).toBe(true);
    fake.downFails = true;
    await expect(carryOut(session, deletion)).rejects.toThrow(/containers are left/u);
    // A resumed step, in a session of its own, finds them by the step's server alone.
    await expect(reopen().observe(deletion)).rejects.toThrow(/containers of a deleted/iu);
    fake.containers.length = 0;
    await expect(reopen().observe(deletion)).resolves.toMatchObject({ state: "done" });
  });

  it("looks only on the step's server: a remote server out of reach does not stop a resumed deletion elsewhere", async () => {
    const { fake, session, original, reopen } = setUp();
    fake.unreachableServers.add(fake.addServer("second"));
    const step = sampleJob(original, "d3");
    await carryOut(session, step);
    const deletion = deletionOf(step, PANEL_SERVER);
    const observed = await session.observe(deletion);
    if (observed.state !== "pending") throw new Error("The deletion is not pending.");
    fake.interruptAtRoute("compose.delete");
    await expect(session.apply(deletion, observed)).rejects.toBeInstanceOf(DokployError);
    await expect(reopen().observe(deletion)).resolves.toMatchObject({ state: "done" });
    expect(fake.calls.filter((call) => call === "GET server.withSSHKey")).toEqual([]);
  });

  it("fails closed when the step's server does not answer, resumed or not, then ends once it does", async () => {
    const { fake, session, original, reopen } = setUp("production");
    const step = sampleJob(original, "d4");
    await carryOut(session, step);
    const deletion = deletionOf(step, serverRef(original.serverId ?? ""));
    const observed = await session.observe(deletion);
    if (observed.state !== "pending") throw new Error("The deletion is not pending.");
    // As Dokploy does, the server out of reach answers an empty list: its sentinel missing, nothing is taken as clean.
    fake.unreachableServers.add(original.serverId ?? "");
    await expect(session.apply(deletion, observed)).rejects.toThrow(/did not reach the Docker/u);
    await expect(reopen().observe(deletion)).rejects.toThrow(/did not reach the Docker/u);
    fake.unreachableServers.clear();
    await expect(reopen().observe(deletion)).resolves.toMatchObject({ state: "done" });
  });

  it("ends a resumed deletion on a remote server that answers with nothing left", async () => {
    const { fake, session, original, reopen } = setUp("production");
    const step = sampleJob(original, "d5");
    await carryOut(session, step);
    const deletion = deletionOf(step, serverRef(original.serverId ?? ""));
    const observed = await session.observe(deletion);
    if (observed.state !== "pending") throw new Error("The deletion is not pending.");
    fake.interruptAtRoute("compose.delete");
    await expect(session.apply(deletion, observed)).rejects.toBeInstanceOf(DokployError);
    await expect(reopen().observe(deletion)).resolves.toMatchObject({ state: "done" });
  });

  it("does not take a job on a remote server out of reach for one that failed", async () => {
    const { fake, session, original } = setUp("production");
    const step = sampleJob(original, "d7");
    await carryOut(session, step);
    fake.unreachableServers.add(original.serverId ?? "");
    await expect(session.observe(step)).rejects.toThrow(/did not reach the Docker/u);
    fake.unreachableServers.clear();
    await expect(session.observe(step)).resolves.toMatchObject({ state: "done" });
  });

  it("does not take a job of the step's name on another server than its database's for the one it runs", async () => {
    const { fake, session, original } = setUp("production");
    const step = sampleJob(original, "d8");
    await carryOut(session, step);
    const [compose] = [...fake.composes.values()];
    if (compose === undefined) throw new Error("No job.");
    fake.composes.set(compose.composeId, { ...compose, serverId: null });
    await expect(session.observe(step)).resolves.toEqual({
      state: "blocked",
      reason: "name-taken",
      resource: resourceName({ purpose: "restore", owner: "d8" }),
    });
  });

  it("neither deletes nor takes for its own a job of the step's name on another server", async () => {
    const { fake, session, original } = setUp("production");
    const step = sampleJob(original, "d6");
    await carryOut(session, step);
    const misplaced = deletionOf(step, PANEL_SERVER);
    await expect(session.observe(misplaced)).resolves.toEqual({
      state: "blocked",
      reason: "name-taken",
      resource: resourceName({ purpose: "restore", owner: "d6" }),
    });
    await expect(session.apply(misplaced, { state: "unknown" })).rejects.toThrow(/another server/u);
    expect(fake.posts().filter((post) => post === "POST compose.delete")).toEqual([]);
  });
});

/**
 * A procedure that touches every kind of step: configure and restart the original, restore next to it, start the
 * restored database and check it, deploy then delete an agent, stop the original, discard the restored database, put
 * the original back.
 */
function procedure(original: FakePostgres): PlatformStep[] {
  const name = resourceName({ purpose: "restore", owner: "p1" });
  const copy: DatabaseHandle = { name };
  const fill = resourceName({ purpose: "restore", owner: "p1", detail: "fill" });
  const check = resourceName({ purpose: "restore", owner: "p1", detail: "check" });
  const agent = resourceName({ purpose: "agent", owner: "a1" });
  const dataPath = "/var/lib/postgresql/18/docker";
  const configure: PlatformStep = {
    kind: "configure-database",
    database: { ref: postgresRef(original.postgresId) },
    rendered: CONTRACT_SETTINGS,
    files: [CONTRACT_FILE],
    presence: "present",
  };
  return [
    configure,
    { kind: "restart-database", database: { ref: postgresRef(original.postgresId) } },
    { kind: "create-database", name, like: postgresRef(original.postgresId) },
    {
      kind: "run-job",
      job: {
        name: fill,
        database: copy,
        agentImage: "busybox:1.37",
        tasks: [
          task("work", "printf '%s' 'restored' > '/work/marker'", { workPath: "/work" }),
          task("seed", `printf '%s' 'restored' > '${dataPath}/marker'`, {
            image: "database",
            dataVolumePath: dataPath,
            after: ["work"],
            variables: [{ name: "PASSWORD", value: Secret.of("secret") }],
          }),
        ],
      },
    },
    { kind: "delete-job", name: fill, server: PANEL_SERVER },
    { kind: "start-database", database: copy },
    {
      kind: "run-job",
      job: {
        name: check,
        database: copy,
        agentImage: "busybox:1.37",
        tasks: [task("served", `pitrus-fake-served '${name}' 'marker' 'restored'`, { network: true })],
      },
    },
    { kind: "delete-job", name: check, server: PANEL_SERVER },
    {
      kind: "deploy-agent",
      agent: {
        name: agent,
        server: PANEL_SERVER,
        image: "busybox:1.37",
        settings: [{ name: "SIGNING_KEY", value: Secret.of("signing") }],
      },
    },
    { kind: "delete-agent", name: agent, server: PANEL_SERVER },
    { kind: "stop-database", database: { ref: postgresRef(original.postgresId) } },
    { kind: "delete-database", database: copy },
    { ...configure, presence: "absent" },
  ];
}

/** What a procedure leaves, without the identifiers and suffixes Dokploy draws. */
function snapshot(fake: FakeDokploy): unknown {
  return {
    databases: [...fake.postgres.values()].map((database) => ({
      name: database.name,
      status: database.applicationStatus,
      args: database.settings.args,
      files: database.mounts.filter((mount) => mount.type === "file").map((mount) => [mount.mountPath, mount.content]),
    })),
    composes: [...fake.composes.values()].map((compose) => compose.name),
    containers: fake.containers.length,
    volumesWithData: [...fake.volumes.values()]
      .filter((volume) => volume.files.size > 0)
      .map((volume) => [...volume.files.entries()].sort()),
    runs: [...fake.runs.entries()].sort(),
  };
}

describe("an interrupted procedure", () => {
  // Over thirty whole procedures: a second or two at rest, over five on a loaded machine of the CI.
  it("resumes after any call that took effect, and ends as an uninterrupted one", { timeout: 30_000 }, async () => {
    const reference = setUp();
    const steps = (original: FakePostgres): PlatformStep[] => procedure(original);
    const counts: number[] = [];
    for (const index of procedure(reference.original).keys()) {
      const before = reference.fake.posts().length;
      const step = steps(reference.original)[index];
      if (step === undefined) throw new Error("No step.");
      await carryOut(reference.session, step);
      counts.push(reference.fake.posts().length - before);
    }
    const expected = snapshot(reference.fake);
    expect(reference.fake.postgres.size).toBe(1);
    expect([...reference.fake.runs.values()].every((count) => count === 1)).toBe(true);
    expect(reference.fake.runs.size).toBeGreaterThanOrEqual(3);

    let interruptions = 0;
    for (const [index, count] of counts.entries()) {
      for (let at = 1; at <= count; at++) {
        const { fake, session, original } = setUp();
        for (const step of steps(original).slice(0, index)) await carryOut(session, step);
        const current = steps(original)[index];
        if (current === undefined) throw new Error("No step.");
        const observed = await session.observe(current);
        if (observed.state !== "pending" && observed.state !== "unknown") throw new Error(`${current.kind} is done.`);
        fake.interruptAtPost(at);
        await expect(session.apply(current, observed)).rejects.toBeInstanceOf(DokployError);
        for (let next = index; next < counts.length; next++) {
          const step = steps(original)[next];
          if (step === undefined) throw new Error("No step.");
          await carryOut(session, step);
        }
        expect(snapshot(fake)).toEqual(expected);
        interruptions++;
      }
    }
    expect(interruptions).toBe(counts.reduce((sum, count) => sum + count, 0));
    expect(interruptions).toBeGreaterThan(30);
  });
});

describe("the services the adapter creates, one at a time on each Dokploy", () => {
  /** A Dokploy in memory whose answers take a few milliseconds, and the creations it saw overlap. */
  function slowDokploy(
    options: {
      readonly hideCreated?: boolean;
      readonly hideJobs?: boolean;
      /** Told of each reading of a service by its identifier, before Dokploy answers it. */
      readonly onRead?: (id: string) => void;
    } = {},
  ): {
    fake: FakeDokploy;
    original: FakePostgres;
    platform: DokployPlatform;
    overlapped: () => boolean;
    /** Whether Dokploy hides from the key the databases created from now on. */
    hiding: { created: boolean };
  } {
    const hiding = { created: options.hideCreated === true };
    const fake = new FakeDokploy();
    const original = fake.addPostgres({ name: "orders", deployed: true });
    // A creation is open from its call until the service is read back.
    let open = 0;
    let overlapped = false;
    const unread = new Set<string>();
    const slow: typeof fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const route = url.pathname.replace(/^\/api\//u, "");
      if (route === "postgres.create" || route === "compose.create") {
        if (open > 0) overlapped = true;
        open += 1;
      }
      const reading = url.searchParams.get("postgresId") ?? url.searchParams.get("composeId") ?? "";
      if (route === "postgres.one" || route === "compose.one") options.onRead?.(reading);
      await new Promise((resolve) => setTimeout(resolve, 2));
      const response = await fake.fetch(input, init);
      if (route === "postgres.create" && response.ok) {
        const { postgresId } = (await response.clone().json()) as { postgresId: string };
        unread.add(postgresId);
        if (hiding.created) fake.hidden.add(postgresId);
      }
      if (route === "compose.create" && response.ok) {
        const { composeId } = (await response.clone().json()) as { composeId: string };
        unread.add(composeId);
        if (options.hideJobs === true) fake.hidden.add(composeId);
      }
      const read = url.searchParams.get("postgresId") ?? url.searchParams.get("composeId") ?? "";
      if ((route === "postgres.one" || route === "compose.one") && unread.delete(read)) open -= 1;
      return response;
    };
    const platform = new DokployPlatform({
      url: "https://slow-dokploy.invalid",
      fetch: slow,
      sleep: fake.sleep,
      now: fake.now,
    });
    return { fake, original, platform, overlapped: () => overlapped, hiding };
  }

  it("creates two services asked at once one after the other, each read back before the next", async () => {
    const { original, platform, overlapped } = slowDokploy();
    const like = postgresRef(original.postgresId);
    const names = [
      resourceName({ purpose: "restore", owner: "one" }),
      resourceName({ purpose: "restore", owner: "two" }),
    ];
    // Two sessions of the same Dokploy, as two procedures run at once.
    const created = await Promise.all(
      names.map((name) => carryOut(platform.open(Secret.of(FAKE_KEY)), { kind: "create-database", name, like })),
    );
    expect(created.map((outcome) => outcome.database)).toHaveLength(2);
    expect(overlapped()).toBe(false);
  });

  it("waits, given a lock folder, until no other process of the machine creates on the same Dokploy", async () => {
    const fake = new FakeDokploy();
    const original = fake.addPostgres({ name: "orders", deployed: true });
    const folder = await mkdtemp(join(tmpdir(), "pitrus-creation-lock-"));
    try {
      const platform = new DokployPlatform({
        url: "https://locked-dokploy.invalid",
        fetch: fake.fetch,
        sleep: fake.sleep,
        now: fake.now,
        creationLock: folder,
      });
      const before = fake.postgres.size;
      let release = (): void => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      // Another process, played here by a holder of the same lock, creates meanwhile.
      let taken = (): void => undefined;
      const holding = new Promise<void>((resolve) => {
        taken = resolve;
      });
      const other = withFolderLock(folder, dokployLockName("https://locked-dokploy.invalid/"), async () => {
        taken();
        await held;
      });
      await holding;
      const name = resourceName({ purpose: "restore", owner: "locked" });
      const creation = carryOut(platform.open(Secret.of(FAKE_KEY)), {
        kind: "create-database",
        name,
        like: postgresRef(original.postgresId),
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(fake.postgres.size).toBe(before);
      release();
      await other;
      await creation;
      expect(fake.postgres.size).toBe(before + 1);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("creates the services of two jobs asked at once one after the other too", async () => {
    const { fake, original, platform, overlapped } = slowDokploy();
    await Promise.all(
      ["j1", "j2"].map((owner) => carryOut(platform.open(Secret.of(FAKE_KEY)), sampleJob(original, owner))),
    );
    expect(fake.composes.size).toBe(2);
    expect(overlapped()).toBe(false);
  });

  it("stops when Dokploy refuses the service of a job it just created, naming it and the remedy", async () => {
    const { fake, original, platform } = slowDokploy({ hideJobs: true });
    const session = platform.open(Secret.of(FAKE_KEY));
    const step = sampleJob(original, "hj");
    const observed = await session.observe(step);
    if (observed.state !== "pending") throw new Error(`The job is ${observed.state}.`);
    const created: string[] = [];
    const error = await session
      .apply(step, observed, (resource) => {
        created.push(resource);
        return Promise.resolve();
      })
      .then(
        () => undefined,
        (caught: unknown) => caught,
      );
    expect(error).toBeInstanceOf(CreatedServiceHidden);
    expect((error as Error).message).toContain(jobName(step));
    // Resumed, the step names the same service again, and creates no second job.
    await expect(session.observe(step, created)).rejects.toBeInstanceOf(CreatedServiceHidden);
    expect(fake.composes.size).toBe(1);
  });

  it("stops when Dokploy refuses the service it just created, naming it and the remedy, without a secret", async () => {
    const { original, platform } = slowDokploy({ hideCreated: true });
    const session = platform.open(Secret.of(FAKE_KEY));
    const name = resourceName({ purpose: "restore", owner: "hidden" });
    const step: PlatformStep = { kind: "create-database", name, like: postgresRef(original.postgresId) };
    const observed = await session.observe(step);
    if (observed.state !== "pending") throw new Error(`The creation is ${observed.state}.`);
    const error = await session.apply(step, observed).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(CreatedServiceHidden);
    const message = (error as Error).message;
    expect(message).toContain(name);
    expect(message).toContain("opens it to the member, or deletes it");
    expect(message).not.toContain("user password");
    expect(message).not.toContain(FAKE_KEY);
  });

  it("resumes on the service it created, refused until the owner opens it, never creating a second copy", async () => {
    const { fake, original, platform } = slowDokploy({ hideCreated: true });
    const session = platform.open(Secret.of(FAKE_KEY));
    const name = resourceName({ purpose: "restore", owner: "resumed" });
    const step: PlatformStep = { kind: "create-database", name, like: postgresRef(original.postgresId) };
    const observed = await session.observe(step);
    if (observed.state !== "pending") throw new Error(`The creation is ${observed.state}.`);
    const created: string[] = [];
    await expect(
      session.apply(step, observed, (resource) => {
        created.push(resource);
        return Promise.resolve();
      }),
    ).rejects.toBeInstanceOf(CreatedServiceHidden);
    expect(created).toHaveLength(1);
    // Without what the step created, the copy is not found by its name, and a second would be made: with it, the step
    // stops on the same service again.
    expect((await session.observe(step)).state).toBe("pending");
    const again = await session.observe(step, created).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(again).toBeInstanceOf(CreatedServiceHidden);
    expect((again as Error).message).toContain(name);
    expect(fake.postgres.size).toBe(2);
    // The owner opens it to the member: the step goes on with it.
    fake.hidden.clear();
    const resumed = await session.observe(step, created);
    if (resumed.state === "pending") await session.apply(step, resumed);
    expect(fake.postgres.size).toBe(2);
    expect((await session.observe(step, created)).state).toBe("done");
  });

  it("keeps what it created before reading it back, the shell's writing awaited", async () => {
    const events: string[] = [];
    const { original, platform } = slowDokploy({ onRead: (id) => events.push(`read ${id}`) });
    const session = platform.open(Secret.of(FAKE_KEY));
    const name = resourceName({ purpose: "restore", owner: "kept" });
    const step: PlatformStep = { kind: "create-database", name, like: postgresRef(original.postgresId) };
    const observed = await session.observe(step);
    if (observed.state !== "pending") throw new Error(`The creation is ${observed.state}.`);
    await session.apply(step, observed, async (resource) => {
      // A slow store: the reading back waits for it.
      await new Promise((resolve) => setTimeout(resolve, 20));
      events.push(`kept ${(JSON.parse(resource) as { id: string }).id}`);
    });
    const kept = events.findIndex((event) => event.startsWith("kept "));
    const id = events[kept]?.slice("kept ".length) ?? "";
    expect(kept).toBeGreaterThanOrEqual(0);
    expect(events.indexOf(`read ${id}`)).toBeGreaterThan(kept);
  });

  it("creates the copy anew once the owner deleted the one the key did not see", async () => {
    const { fake, original, platform, hiding } = slowDokploy({ hideCreated: true });
    const session = platform.open(Secret.of(FAKE_KEY));
    const name = resourceName({ purpose: "restore", owner: "deleted" });
    const step: PlatformStep = { kind: "create-database", name, like: postgresRef(original.postgresId) };
    const observed = await session.observe(step);
    if (observed.state !== "pending") throw new Error(`The creation is ${observed.state}.`);
    const created: string[] = [];
    await expect(
      session.apply(step, observed, (resource) => {
        created.push(resource);
        return Promise.resolve();
      }),
    ).rejects.toBeInstanceOf(CreatedServiceHidden);
    // The owner deletes it: the step creates the copy again, seen this time.
    const hidden = (JSON.parse(created[0] ?? "{}") as { id: string }).id;
    fake.postgres.delete(hidden);
    fake.hidden.delete(hidden);
    const resumed = await session.observe(step, created);
    expect(resumed).toMatchObject({ state: "pending", remaining: expect.arrayContaining(["create"]) as unknown });
    if (resumed.state !== "pending") throw new Error(`The creation is ${resumed.state}.`);
    hiding.created = false;
    await session.apply(step, resumed, (resource) => {
      created.push(resource);
      return Promise.resolve();
    });
    expect(fake.postgres.size).toBe(2);
    expect((await session.observe(step, created)).state).toBe("done");
  });

  it("gives each apply of one session what it created, two at once", async () => {
    const { original, platform } = slowDokploy();
    const session = platform.open(Secret.of(FAKE_KEY));
    const like = postgresRef(original.postgresId);
    const reported = await Promise.all(
      ["one", "two"].map(async (owner) => {
        const name = resourceName({ purpose: "restore", owner });
        const step: PlatformStep = { kind: "create-database", name, like };
        const observed = await session.observe(step);
        if (observed.state !== "pending") throw new Error(`The creation is ${observed.state}.`);
        const mine: string[] = [];
        await session.apply(step, observed, (resource) => {
          mine.push((JSON.parse(resource) as { name: string }).name);
          return Promise.resolve();
        });
        return mine;
      }),
    );
    expect(reported).toEqual([["pitrus-restore-one"], ["pitrus-restore-two"]]);
  });
});

describe("a copy on another image", () => {
  it("is created on the image the step gives, its other settings the original's", async () => {
    const { session, original } = setUp();
    const name = resourceName({ purpose: "restore", owner: "image" });
    await carryOut(session, {
      kind: "create-database",
      name,
      like: postgresRef(original.postgresId),
      image: "postgres:18.4",
    });
    const copy = await session.readDatabase({ name });
    expect(copy?.image).toBe("postgres:18.4");
    expect((await session.readDatabase({ ref: postgresRef(original.postgresId) }))?.image).toBe("postgres:18");
  });
});

describe("a Dokploy out of reach for a while", () => {
  const applicable = async (session: DokploySession, step: PlatformStep): Promise<Applicable> => {
    const observed = await session.observe(step);
    if (observed.state !== "pending" && observed.state !== "unknown") throw new Error(`${step.kind} is not pending.`);
    return observed;
  };
  const count = (fake: FakeDokploy, call: string): number => fake.calls.filter((made) => made === call).length;

  it("takes a service whose creation's answer was lost, and never creates it twice", async () => {
    const { fake, session, original, lines } = setUp();
    const step = sampleJob(original, "l1");
    fake.loseAnswersOf("compose.create");
    await carryOut(session, step);
    expect(count(fake, "POST compose.create")).toBe(1);
    expect(Object.fromEntries(fake.runs)).toEqual({ [`${jobName(step)}/only`]: 1 });
    expect(lines).toEqual([
      "Dokploy compose.create: 0 no answer (FakeDokployInterruption); looking whether the service was created.",
    ]);
  });

  it("refuses a job Dokploy could not deploy before it creates anything, without its content", async () => {
    const { fake, session, original } = setUp();
    const step = sampleJob(original, "l9");
    if (step.kind !== "run-job") throw new Error("Not a job.");
    const large: PlatformStep = {
      ...step,
      job: { ...step.job, tasks: [task("only", `echo '${"x".repeat(MAX_COMPOSE_BYTES)}'`)] },
    };
    const posts = fake.posts().length;
    const error = await session.apply(large, await applicable(session, large)).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    const message = error instanceof Error ? error.message : "";
    expect(message).toMatch(new RegExp(`more than the ${String(MAX_COMPOSE_BYTES)} Dokploy deploys`, "u"));
    expect(message).not.toContain("xxxx");
    expect(fake.posts().length).toBe(posts);
  });

  it("never makes again a creation that did not reach Dokploy: the step fails, and creates it when resumed", async () => {
    const { fake, session, original } = setUp();
    const step = sampleJob(original, "l2");
    fake.dropCallsTo("compose.create");
    await expect(session.apply(step, await applicable(session, step))).rejects.toMatchObject({
      route: "compose.create",
      status: 0,
    });
    expect(count(fake, "POST compose.create")).toBe(1);
    await carryOut(session, step);
    expect(count(fake, "POST compose.create")).toBe(2);
    expect(Object.fromEntries(fake.runs)).toEqual({ [`${jobName(step)}/only`]: 1 });
  });

  it("tries an update again whose answer was lost, and goes on", async () => {
    const { fake, session, original, lines } = setUp();
    const step = sampleJob(original, "l3");
    fake.loseAnswersOf("compose.update");
    await carryOut(session, step);
    expect(count(fake, "POST compose.update")).toBeGreaterThanOrEqual(2);
    expect(lines).toEqual([
      "Dokploy compose.update: 0 no answer (FakeDokployInterruption); tried again in 2 s (call 2 of 4).",
    ]);
  });

  it("tries a read again a bounded number of times, then fails", async () => {
    const { fake, session, original, lines } = setUp();
    const step = sampleJob(original, "l4");
    fake.dropCallsTo("project.all", 100);
    const started = fake.now();
    await expect(session.observe(step)).rejects.toMatchObject({ route: "project.all", status: 0 });
    expect(count(fake, "GET project.all")).toBe(4);
    expect(lines).toHaveLength(3);
    // Waits of 2, 4 and 8 seconds between the four calls.
    expect(fake.now() - started).toBe(14_000);
  });

  it("never tries a deployment again", async () => {
    const { fake, session, original } = setUp();
    const step = sampleJob(original, "l5");
    fake.dropCallsTo("compose.deploy");
    await expect(session.apply(step, await applicable(session, step))).rejects.toMatchObject({
      route: "compose.deploy",
    });
    expect(count(fake, "POST compose.deploy")).toBe(1);
  });
});

describe("the image Pitrus itself runs on", () => {
  const REPOSITORY = "registry.example/pitrus/pitrus-server";
  const FORMER = `${REPOSITORY}:1.2.0@sha256:${"a".repeat(64)}`;
  const NEWER = `${REPOSITORY}:1.3.0@sha256:${"b".repeat(64)}`;
  /** The file of the catalog's template, with what a person may have added to it. */
  const file = (image: string) =>
    [
      "# Pitrus, the interface alone.",
      "services:",
      "  pitrus:",
      `    image: ${image} # pinned`,
      "    restart: unless-stopped",
      "    mem_limit: 512m",
      "volumes:",
      "  pitrus-data: {}",
      "",
    ].join("\n");

  function withPitrus(fields: { composeFile?: string; sourceType?: string; server?: string } = {}) {
    const made = setUp(fields.server);
    const serverId = [...made.fake.servers.keys()][0];
    // Another Pitrus on the same Dokploy, listed first, on the same image.
    const other = made.fake.addCompose({ name: "pitrus-staging", composeFile: file(FORMER) });
    const pitrus = made.fake.addCompose({
      name: "backups",
      composeFile: fields.composeFile ?? file(FORMER),
      ...(fields.sourceType === undefined ? {} : { sourceType: fields.sourceType }),
      ...(serverId === undefined ? {} : { serverId }),
    });
    const container = made.fake.containerOf(pitrus);
    made.fake.calls.length = 0;
    return { ...made, other, pitrus, container };
  }

  async function ended(update: Awaited<ReturnType<DokploySession["updateOwnImage"]>>): Promise<string> {
    if (update.state !== "asked") throw new Error(`Not asked: ${update.state}.`);
    return update.ended;
  }

  it.each([
    { where: "on the panel's server", server: undefined },
    { where: "on a remote server", server: "production" },
  ])("changes alone in the service of the container that asks, which is replaced, $where", async ({ server }) => {
    const { fake, session, other, pitrus, container } = withPitrus(server === undefined ? {} : { server });
    expect(await ended(await session.updateOwnImage(container, NEWER))).toBe("deployed");
    expect(pitrus.composeFile).toBe(file(NEWER));
    expect(fake.containerOf(pitrus)).not.toBe(container);
    expect(other.composeFile).toBe(file(FORMER));
    expect(fake.posts()).toEqual(["POST compose.update", "POST compose.deploy"]);
  });

  it("finds its service by the whole identifier of its container too", async () => {
    const { session, container, pitrus } = withPitrus();
    expect(await ended(await session.updateOwnImage(container.padEnd(64, "0"), NEWER))).toBe("deployed");
    expect(pitrus.composeFile).toBe(file(NEWER));
  });

  it("goes back to the former one when the deployment fails, Pitrus still running", async () => {
    const { fake, session, pitrus, container } = withPitrus();
    fake.missingImages.add(NEWER);
    expect(await ended(await session.updateOwnImage(container, NEWER))).toBe("failed");
    expect(pitrus.composeFile).toBe(file(FORMER));
    expect(fake.containerOf(pitrus)).toBe(container);
  });

  it("leaves a file someone changed while the deployment failed", async () => {
    const { fake, session, pitrus, container } = withPitrus();
    fake.missingImages.add(NEWER);
    const update = await session.updateOwnImage(container, NEWER);
    const edited = `${file(NEWER)}# Changed in Dokploy.\n`;
    pitrus.composeFile = edited;
    expect(await ended(update)).toBe("failed");
    expect(pitrus.composeFile).toBe(edited);
  });

  it("goes back to the former one when Dokploy refuses the deployment", async () => {
    const { fake, session, pitrus, container } = withPitrus();
    fake.refusedRoutes.add("compose.deploy");
    await expect(session.updateOwnImage(container, NEWER)).rejects.toThrow();
    expect(pitrus.composeFile).toBe(file(FORMER));
  });

  it("is followed all the same when the answer to the deployment is lost", async () => {
    const { fake, session, pitrus, container } = withPitrus();
    fake.loseAnswersOf("compose.deploy");
    expect(await ended(await session.updateOwnImage(container, NEWER))).toBe("deployed");
    expect(pitrus.composeFile).toBe(file(NEWER));
  });

  it("says that the deployment never came", async () => {
    const { fake, session, container } = withPitrus();
    fake.loseNextDeploy = true;
    expect(await ended(await session.updateOwnImage(container, NEWER))).toBe("late");
  });

  it("is told not taken when Dokploy drops the file without an error, and nothing is deployed", async () => {
    const { fake, session, container } = withPitrus();
    fake.droppedSettings.add("composeFile");
    expect(await session.updateOwnImage(container, NEWER)).toEqual({ state: "not-taken" });
    expect(fake.posts()).toEqual(["POST compose.update"]);
  });

  it("stays when the key does not see the service, or when no container is this one", async () => {
    const { fake, session, pitrus, container } = withPitrus();
    for (const elsewhere of ["f".repeat(12), "macbook", ""]) {
      expect(await session.updateOwnImage(elsewhere, NEWER)).toEqual({ state: "unseen" });
    }
    fake.hidden.add(pitrus.composeId);
    expect(await session.updateOwnImage(container, NEWER)).toEqual({ state: "unseen" });
    expect(fake.posts()).toEqual([]);
  });

  it.each([
    ["a variable names the image", { composeFile: file("${PITRUS_IMAGE}") }],
    ["the image comes from another repository", { composeFile: file("mirror.example/pitrus-server:1.2.0") }],
    ["Dokploy reads the file from a Git repository", { sourceType: "github" }],
  ])("stays when %s", async (_why, fields) => {
    const { fake, session, container } = withPitrus(fields);
    expect(await session.updateOwnImage(container, NEWER)).toEqual({ state: "not-editable" });
    expect(fake.posts()).toEqual([]);
  });
});
