// What the Dokploy adapter must hold on the test Dokploy beyond the seam's contract (docs/adr/0014-dokploy-adapter.md):
// the release check, the answers to a key Dokploy refuses and to a service the member was not given, the statuses of
// a database never deployed, the settings a copy takes from its original, the values of variables Dokploy changes,
// and the volumes of a job, which deleting the job with its volumes removes while the database's data volume stays.
import { createHash } from "node:crypto";

import {
  type JobReport,
  type JobTask,
  type PlatformStep,
  type ResourceName,
  resourceName,
  Secret,
  type ServerRef,
  type StepOutcome,
} from "@pitrus/core";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";

import { DokployClient, DokployError, type Route } from "../src/client.js";
import { changedByDokploy, renderJob } from "../src/compose-file.js";
import { record, text } from "../src/json.js";
import { postgresRef } from "../src/names.js";
import { DokployPlatform } from "../src/platform.js";
import { DokployKeyRefused, DokployReader } from "../src/resources.js";
import { COPIED_SETTINGS, type DokploySession } from "../src/session.js";
import { CONTRACT_FILE, fillTask, verifyTask } from "../test/postgres-tasks.js";
import {
  createFixtures,
  createPostgres,
  DATABASE_IMAGE,
  deleteFixtures,
  EXISTING_SETTINGS,
  EXISTING_UNDESCRIBED_SETTINGS,
  type Fixtures,
  FOREIGN_NAME,
  SHELL_IMAGE,
  uniqueWord,
} from "./fixtures.js";
import {
  grantMember,
  liveLockFolder,
  memberClient,
  ownerClient,
  readTestAccess,
  rightsLock,
  runOnce,
  STEP_PREFIX,
  STEP_WORD,
  type TestClient,
  wipeAndRemove,
} from "./test-dokploy.js";

const access = readTestAccess();
let fixtures: Fixtures | undefined;

/** Runs a job and gives its report, even when a task failed, which blocks the step (`job-failed`). */
async function carryOutAllowingFailure(session: DokploySession, step: PlatformStep): Promise<JobReport | undefined> {
  const observed = await session.observe(step);
  if (observed.state === "blocked") return observed.job;
  if (observed.state === "done") return observed.outcome.job;
  await session.apply(step, observed);
  return session.readJob(step.kind === "run-job" ? step.job.name : ("" as ResourceName));
}

async function carryOut(session: DokploySession, step: PlatformStep): Promise<StepOutcome> {
  const observed = await session.observe(step);
  if (observed.state === "done") return observed.outcome;
  if (observed.state === "blocked") throw new Error(`${step.kind} is blocked: ${observed.reason}.`);
  return session.apply(step, observed);
}

/** The HTTP status Dokploy answers a call with. */
async function statusOf(call: Promise<unknown>): Promise<number> {
  return call.then(
    () => 200,
    (error: unknown) => (error instanceof DokployError ? error.status : -1),
  );
}

/**
 * Deploys a compose service that mounts a volume declared external by its name, and tells whether the deployment
 * succeeded: compose refuses an external volume that does not exist.
 */
async function volumeExists(
  owner: TestClient,
  environmentId: string,
  volume: string,
  probe: string,
  // On the volume's server: on another, the probe would find no volume of that name.
  serverId: string | undefined,
): Promise<boolean> {
  const composeFile = [
    "services:",
    "  probe:",
    `    image: "${SHELL_IMAGE}"`,
    '    restart: "no"',
    '    command: ["true"]',
    '    volumes: ["probed:/probed"]',
    "volumes:",
    "  probed:",
    "    external: true",
    `    name: "${volume}"`,
    "",
  ].join("\n");
  const run = await runOnce(owner, {
    environmentId,
    ...(serverId === undefined ? {} : { serverId }),
    name: probe,
    composeFile,
    container: "probe",
    deleteVolumes: false,
  });
  return run.deployed;
}

/**
 * Values that may reach a container changed once Dokploy has parsed a service's environment and written it again for
 * compose (`prepareEnvironmentVariablesForFile`).
 */
const TRAPS: Readonly<Record<string, string>> = {
  TRAP_PLAIN: "pitrus-plain_1.2:3/4@5",
  TRAP_DOLLAR: "a$x",
  TRAP_DOUBLE_DOLLAR: "a$$b",
  TRAP_BRACES: "a${x}",
  TRAP_DOUBLE_QUOTE: 'a"b',
  TRAP_BACKSLASH: "a\\b",
  TRAP_BACKSLASH_N: "a\\nb",
  TRAP_HASH: "a #b",
  TRAP_LEADING: "  a",
  TRAP_TRAILING: "a  ",
  TRAP_SINGLE_QUOTE: "it's",
  TRAP_NEWLINE: "a\nb",
  TRAP_EQUALS: "a=b==",
  TRAP_DOLLAR_BRACE_SPACE: "a${ b",
  TRAP_DEFAULT: "a${x:-y}",
  TRAP_RESOLVED: "a${{PITRUS_PROBE__TRAP_PLAIN}}",
  TRAP_CARRIAGE_RETURN: "a\rb",
  TRAP_QUOTE_HASH: "it's #x",
  TRAP_QUOTE_NEWLINE: "it's\nx",
  TRAP_QUOTE_ESCAPED: "a\\'b",
};

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

describe("the Dokploy adapter, on the test Dokploy with the member's key", () => {
  const environmentId = inject("testEnvironment");
  // Its creations with the member's key go one at a time with those of apps/live, which change the member's list.
  const platform = new DokployPlatform({
    url: access.url,
    agentEnvironment: environmentId,
    creationLock: liveLockFolder(),
  });
  const session = platform.open(access.member);
  const owner = ownerClient(access);
  const member = memberClient(access);

  beforeAll(async () => {
    fixtures = await createFixtures(access, environmentId);
  });

  afterAll(async () => {
    if (fixtures !== undefined) await deleteFixtures(access, fixtures);
  });

  it("reads the release of Dokploy and supports it", async () => {
    expect(await session.version()).toEqual({ release: "v0.31.12", supported: true });
  });

  it("tells a database the member was not given, one that does not exist, and a key Dokploy refuses", async () => {
    const hiddenId = await createPostgres(owner, environmentId, `${STEP_PREFIX}hidden`, fixtures?.serverId);
    try {
      expect(await statusOf(member.get("postgres.one", { postgresId: hiddenId }))).toBe(401);
      expect(await session.readDatabase({ ref: postgresRef(hiddenId) })).toBeUndefined();
      expect(await session.observe({ kind: "delete-database", database: { ref: postgresRef(hiddenId) } })).toEqual({
        state: "blocked",
        reason: "not-found",
      });
    } finally {
      await wipeAndRemove(owner, hiddenId);
    }
    expect(await statusOf(member.get("postgres.one", { postgresId: hiddenId }))).toBe(404);
    expect(await session.observe({ kind: "delete-database", database: { ref: postgresRef(hiddenId) } })).toEqual({
      state: "done",
      outcome: {},
    });

    // A disposable key of the owner's, deleted at once: Dokploy then refuses it.
    const organizationId = text(record(await owner.get("user.get", {}), "owner"), "organizationId");
    const created = record(
      await owner.post("user.createApiKey", { name: `${STEP_PREFIX}disposable`, metadata: { organizationId } }),
      "API key",
    );
    const key = Secret.of(text(created, "key"));
    const disposable = new DokployClient<Route>({ url: access.url, apiKey: key });
    try {
      expect(await statusOf(disposable.get("settings.getDokployVersion", {}))).toBe(200);
    } finally {
      await owner.post("user.deleteApiKey", { apiKeyId: text(created, "id") });
    }
    expect(await statusOf(disposable.get("settings.getDokployVersion", {}))).toBe(401);
    expect(await statusOf(disposable.get("postgres.one", { postgresId: hiddenId }))).toBe(401);
    const refused = platform.open(key);
    await expect(refused.listDatabases()).rejects.toBeInstanceOf(DokployKeyRefused);
    if (fixtures === undefined) throw new Error("The fixtures are not ready.");
    const existing: PlatformStep = { kind: "delete-database", database: { ref: postgresRef(fixtures.existingId) } };
    await expect(refused.observe(existing)).rejects.toBeInstanceOf(DokployKeyRefused);
  });

  it("tells whether a database joins Dokploy's network, as Dokploy routes it", async () => {
    if (fixtures === undefined) throw new Error("The fixtures are not ready.");
    // A networkSwarm replaces every network of the service (resolveServiceNetworks): one without dokploy-network, even
    // empty, detaches the database, whatever detachDokployNetwork says.
    const detachedId = await createPostgres(owner, environmentId, `${STEP_PREFIX}detached`, fixtures.serverId);
    const probes: { name: ResourceName; server: ServerRef }[] = [];
    try {
      await owner.post("postgres.update", { postgresId: detachedId, networkSwarm: [], detachDokployNetwork: false });
      await grantMember(owner, member, { services: [detachedId] }, rightsLock(access.url));
      await owner.post("postgres.deploy", { postgresId: detachedId }, 600_000);
      for (const [postgresId, joins] of [
        [fixtures.existingId, true],
        [detachedId, false],
      ] as const) {
        const database = await session.readDatabase({ ref: postgresRef(postgresId) });
        expect(database?.onPlatformNetwork).toBe(joins);
        // A job on Dokploy's network reaches the database by its host name only if it joins it.
        const probe = resourceName({ purpose: "contract", owner: uniqueWord(), detail: "network" });
        if (database === undefined) throw new Error("The member does not see the probed database.");
        probes.push({ name: probe, server: database.server });
        const outcome = await carryOutAllowingFailure(session, {
          kind: "run-job",
          job: {
            name: probe,
            database: { ref: postgresRef(postgresId) },
            agentImage: SHELL_IMAGE,
            tasks: [
              {
                name: "reach",
                image: "database",
                // A database just deployed is not resolved by its name at once (section 5.5): a minute of tries.
                script: [
                  "for try in $(seq 30); do",
                  `  pg_isready -h '${database.host}' -p 5432 -t 2 && exit 0`,
                  "  sleep 2",
                  "done",
                  "exit 1",
                ].join("\n"),
                variables: [],
                network: true,
                after: [],
              },
            ],
          },
        });
        const reached = outcome?.tasks.reach;
        expect(reached?.state === "exited" && reached.exitCode === 0).toBe(joins);
      }
    } finally {
      for (const probe of probes) await carryOut(session, { kind: "delete-job", ...probe });
      await wipeAndRemove(owner, detachedId);
    }
  });

  it("reports a database never deployed that Pitrus did not create as stopped, never as empty", async () => {
    const foreign = await session.readDatabase({
      name: resourceName({ purpose: "contract", owner: STEP_WORD, detail: "foreign" }),
    });
    expect(foreign?.name).toBe(FOREIGN_NAME);
    expect(foreign?.status).toBe("stopped");
    expect(foreign?.dataVolumes).toHaveLength(1);
  });

  it("passes a variable's value to a container unchanged, or refuses it", async () => {
    const job = {
      name: resourceName({ purpose: "contract", owner: uniqueWord(), detail: "variables" }),
      database: { ref: postgresRef("unused") },
      agentImage: SHELL_IMAGE,
      tasks: [
        {
          name: "probe",
          image: "agent",
          script: Object.entries(TRAPS)
            .map(
              ([name, value]) =>
                `if [ "$(printf '%s' "$${name}" | sha256sum | cut -d ' ' -f 1)" = '${digest(value)}' ]; ` +
                `then echo 'same ${name}'; else echo 'changed ${name}'; fi`,
            )
            .join("\n"),
          variables: Object.keys(TRAPS).map((name) => ({ name, value: Secret.of(TRAPS[name] ?? "") })),
          network: false,
          after: [],
        },
      ],
    } satisfies Parameters<typeof renderJob>[0];
    const rendered = renderJob(job, { image: SHELL_IMAGE, dataVolume: "" });
    // Written as the adapter writes it, without its refusal, to see what Dokploy does with each value.
    const env = rendered.environment
      .map((entry) => `${entry.name}='${entry.value instanceof Secret ? entry.value.reveal() : entry.value}'`)
      .join("\n");
    const run = await runOnce(member, {
      environmentId,
      ...(fixtures?.serverId === undefined ? {} : { serverId: fixtures.serverId }),
      name: job.name,
      composeFile: rendered.composeFile,
      env,
      container: "probe",
      deleteVolumes: true,
    });
    expect(run.deployed).toBe(true);
    const outcome = Object.fromEntries(
      Object.keys(TRAPS).map((name) => [name, run.logs.includes(`same ${name}`) ? "same" : "changed"]),
    );
    console.log(`\nVariables once through Dokploy: ${JSON.stringify(outcome)}`);
    const expected = Object.fromEntries(
      Object.entries(TRAPS).map(([name, value]) => [name, changedByDokploy(value) ? "changed" : "same"]),
    );
    expect(outcome).toEqual(expected);
  });

  it("deletes a job with its own volumes and keeps the data volume it filled", async () => {
    if (fixtures === undefined) throw new Error("The fixtures are not ready.");
    const unique = uniqueWord();
    const mark = `mark${unique}`;
    const name = (detail: string) => resourceName({ purpose: "contract", owner: unique, detail });
    const handle = { name: name("database") };
    const existing = await session.readDatabase({ ref: postgresRef(fixtures.existingId) });
    if (existing === undefined) throw new Error("The member does not see the running fixture.");
    const fillName = name("fill");
    const checkName = name("check");
    try {
      const created = await carryOut(session, { kind: "create-database", name: handle.name, like: existing.ref });
      const copy = await session.readDatabase(handle);
      expect(copy?.status).toBe("never-started");
      expect(created.image).toBe(DATABASE_IMAGE);

      // The copy took the original's settings, beyond its start-up arguments (architecture, section 4.5), those
      // openapi.json does not describe included, and reports none as left out.
      const reader = new DokployReader(owner);
      const original = await reader.postgres(fixtures.existingId);
      const copied = await reader.postgresByName(handle.name);
      if (typeof original === "string" || typeof copied === "string" || "unlisted" in copied) {
        throw new Error("A database is not there.");
      }
      expect(original.raw).toMatchObject({ ...EXISTING_SETTINGS, ...EXISTING_UNDESCRIBED_SETTINGS });
      expect(copied.raw).toMatchObject(EXISTING_UNDESCRIBED_SETTINGS);
      expect(created.notCopied).toBeUndefined();
      for (const setting of COPIED_SETTINGS) expect(copied.raw[setting]).toEqual(original.raw[setting]);

      const dataVolume = created.dataVolumes?.[0] ?? "";
      const work: JobTask = {
        name: "work",
        image: "agent",
        script: "echo kept > /work/file",
        variables: [],
        workPath: "/work",
        network: false,
        after: [],
      };
      // Its last output lacks a line break: the wrapper's result line must still start a line.
      const noLineBreak: JobTask = {
        name: "no-line-break",
        image: "agent",
        script: "printf '%s' x",
        variables: [],
        network: false,
        after: [],
      };
      const fill = fillTask(copy?.dataPath ?? "", existing.mainUser, mark);
      const filled = await carryOut(session, {
        kind: "run-job",
        job: {
          name: fillName,
          database: handle,
          agentImage: SHELL_IMAGE,
          tasks: [work, noLineBreak, { ...fill, after: ["work", "no-line-break"] }],
        },
      });
      expect(filled.job?.tasks["no-line-break"]).toEqual({ state: "exited", exitCode: 0 });
      expect(filled.job?.tasks.seed).toEqual({ state: "exited", exitCode: 0 });
      const appName = (await new DokployReader(owner).composeByName(fillName))?.appName ?? "";
      await carryOut(session, { kind: "delete-job", name: fillName, server: existing.server });

      const { serverId } = fixtures;
      expect(await volumeExists(owner, environmentId, `${appName}_work`, `${STEP_PREFIX}probe-work`, serverId)).toBe(
        false,
      );
      expect(await volumeExists(owner, environmentId, dataVolume, `${STEP_PREFIX}probe-data`, serverId)).toBe(true);

      await carryOut(session, { kind: "start-database", database: handle });
      const started = await session.readDatabase(handle);
      if (started === undefined) throw new Error("The copy is gone.");
      const checked = await carryOut(session, {
        kind: "run-job",
        job: { name: checkName, database: handle, agentImage: SHELL_IMAGE, tasks: [verifyTask(started, mark)] },
      });
      expect(checked.job?.tasks.check).toEqual({ state: "exited", exitCode: 0 });
      expect(started.files.map((file) => file.path)).not.toContain(CONTRACT_FILE.path);
    } finally {
      await carryOut(session, { kind: "delete-job", name: fillName, server: existing.server });
      await carryOut(session, { kind: "delete-job", name: checkName, server: existing.server });
      await carryOut(session, { kind: "delete-database", database: handle });
    }
    expect(await session.readDatabase(handle)).toBeUndefined();
  });
});
