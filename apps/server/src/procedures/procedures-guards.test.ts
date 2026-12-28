import {
  agentId,
  certifyAgent,
  databaseId,
  deriveCertificationKey,
  Secret,
  SigningKey,
  stateKey,
  writeAgentState,
  type DatabaseState,
  type ResourceName,
} from "@pitrus/core";
import { FakeEngine, FakePlatform, MemoryObjectStorage } from "@pitrus/core/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  code,
  confirmed,
  createAccountKey,
  createMasterKey,
  firstAdmin,
  invitedAdmin,
  rescueCopyFor,
  sealTo,
  type Admin,
} from "../keys/keys.test-support.js";
import {
  app,
  auditRows,
  Browser,
  clock,
  sessionCookie,
  startServerWithPorts,
  stopServer,
} from "../server.test-support.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { eq } from "drizzle-orm";

import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import { agents, monitoring, procedures, protectedDatabases } from "../database/schema.js";
import { PlatformKeyHolder } from "../keys/platform-key-holder.js";
import type { ProcedurePorts } from "./ports.js";
import { ProceduresService, type ProcedureView } from "./procedures.service.js";
import { SessionSecrets } from "./session-secrets.js";

// The guards of the procedures (S16): what holds a step of manual mode to its session, one run at a time, what a
// clean-up may undo, an interrupted procedure, and the checks of what is planned. Against fake adapters.

const PLATFORM_KEY = "platform-key-of-the-test-0123456789";
const STORAGE_SECRET = "storage-secret-of-the-test-0123456789";
const MAIN_PASSWORD = "main-password-of-the-test-0123456789";

let engine: FakeEngine;
let platform: FakePlatform;
let storage: MemoryObjectStorage;
let ada: Admin;
let ports: ProcedurePorts;
/** While set, the platform's reads of a database wait for it: a run stays in the middle of its first read. */
let heldReads:
  { readonly started: () => void; readonly released: Promise<void>; readonly release: () => void } | undefined;
/** Runs once as the platform applies its next step, in the middle of a run. */
let onApply: (() => void) | undefined;
/** Runs once as the bucket is next written to, in the middle of a run. */
let onPut: (() => void) | undefined;

function slow<T extends object>(target: T): T {
  return new Proxy(target, {
    get(t, property) {
      const value = Reflect.get(t, property, t) as unknown;
      if (property === "open" && typeof value === "function") {
        return (...args: unknown[]) => slow((value as (...a: unknown[]) => object).apply(t, args));
      }
      if (property === "apply" && typeof value === "function") {
        return (...args: unknown[]) => {
          const hook = onApply;
          onApply = undefined;
          hook?.();
          return (value as (...a: unknown[]) => unknown).apply(t, args);
        };
      }
      if (property === "readDatabase" && typeof value === "function") {
        return async (...args: unknown[]) => {
          heldReads?.started();
          await heldReads?.released;
          return (value as (...a: unknown[]) => unknown).apply(t, args);
        };
      }
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(t) : value;
    },
  });
}

beforeEach(async () => {
  heldReads = undefined;
  onApply = undefined;
  onPut = undefined;
  engine = new FakeEngine();
  platform = new FakePlatform({ engine, apiKey: Secret.of(PLATFORM_KEY) });
  storage = new MemoryObjectStorage();
  const watched = new Proxy(storage, {
    get: (target, property) => {
      const value = Reflect.get(target, property, target) as unknown;
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        if (property === "put") {
          const hook = onPut;
          onPut = undefined;
          hook?.();
        }
        return (value as (...items: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  ports = { platform: () => slow(platform), engine, storage: () => watched };
  await startServerWithPorts(ports);
  ada = await firstAdmin();
});

afterEach(async () => {
  // A test that failed while it held the reads leaves a run waiting, which the server would wait for.
  heldReads?.release();
  await stopServer();
});

/** Holds the platform's reads of a database until `release`; `reading` resolves once one waits. */
function holdReads(): { readonly reading: Promise<void>; readonly release: () => void } {
  let started = (): void => undefined;
  let release = (): void => undefined;
  const reading = new Promise<void>((resolve) => (started = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  heldReads = { started, released, release };
  return { reading, release };
}

async function settled(): Promise<void> {
  await app.get(ProceduresService).settled();
}

async function view(id: string, who: Admin = ada): Promise<ProcedureView> {
  return (await (await who.browser.get(`/api/procedures/${id}`)).json()) as ProcedureView;
}

async function run(id: string, acknowledged = false): Promise<ProcedureView> {
  const response = await ada.browser.post(`/api/procedures/${id}/run`, { acknowledged });
  expect(response.status).toBe(202);
  await settled();
  return view(id);
}

/** The agent writes its signed state, as it does once it runs. */
let stateSequence = 0;

async function agentWrites(agent: string, key: SigningKey, databases: DatabaseState[]): Promise<void> {
  // Each state after the one before, as the agent numbers them.
  stateSequence += 1;
  const state = { agent: agentId(agent), sequence: stateSequence, written: clock.now(), databases };
  await storage.put(stateKey(agentId(agent), stateSequence), writeAgentState(state, key));
}

/**
 * An installation with a sealed key, its agent's installation planned; with `certifyAnother`, the certificate is of
 * another key than the agent's. The agent's identifier is of the form the interface made before 23/12/2026, unless
 * another is given.
 */
async function keyInstallation(heartbeatUrl: string | null = null, certifyAnother = false, agent = "agent-probe1") {
  const accountKey = await createAccountKey(ada);
  const master = await createMasterKey(ada, accountKey);
  for (const [path, body] of [
    ["/api/settings/platform-access", { mode: "sealed", panelUrl: "https://panel.example.test" }],
    [
      "/api/settings/storage",
      {
        endpoint: "https://s3.example.test",
        region: "eu-west-1",
        bucket: "pitrus-test",
        prefix: "pitrus",
        pathStyle: true,
        accessKeyId: "access-key-of-the-test",
        secretAccessKey: STORAGE_SECRET,
        retention: "lifecycle_rules",
      },
    ],
  ] as const) {
    expect((await ada.browser.put(path, body, await confirmed(ada))).status).toBe(204);
  }
  expect((await ada.browser.post("/api/platform-key/handover", { key: PLATFORM_KEY })).status).toBe(200);
  const orders = platform.addDatabase({ name: "orders", mainPassword: Secret.of(MAIN_PASSWORD) });
  const signingKey = SigningKey.generate();
  const certified = certifyAnother ? SigningKey.generate() : signingKey;
  const certificate = certifyAgent(
    { agent: agentId(agent), signingKey: certified.verifyingKey, issued: clock.now() },
    deriveCertificationKey(master.privateKey),
  );
  const planned = await ada.browser.post(
    "/api/agents",
    {
      agentId: agent,
      server: orders.server,
      serverName: "",
      placeRef: null,
      verifyingKey: signingKey.verifyingKey,
      certificate: Buffer.from(certificate).toString("base64"),
      sealedCopies: { [ada.id]: await sealTo(accountKey.publicKey, signingKey.toText().reveal()) },
      rescueCopy: await rescueCopyFor(ada, agent, signingKey, master.publicKey),
      heartbeatUrl,
    },
    await confirmed(ada),
  );
  return { planned, agent, signingKey, orders };
}

/** An installation with a sealed key, its agent installed. */
async function installedAgent(id?: string) {
  const { planned, agent, signingKey, orders } = await keyInstallation(null, false, id);
  const { procedureId: installId } = (await planned.json()) as { procedureId: string };
  await ada.browser.post(`/api/agents/${agent}/signing-key`, { key: signingKey.toText().reveal() });
  await run(installId);
  await agentWrites(agent, signingKey, []);
  expect(await run(installId)).toMatchObject({ state: "finished" });
  return { agent, signingKey, orders };
}

/** A database protected, its agent installed and its activation finished. */
async function protectedDatabase() {
  const { agent, signingKey, orders } = await installedAgent();
  const protection = await ada.browser.post(
    "/api/protections",
    { ref: orders.ref, version: "1", restoreRiskAccepted: false },
    await confirmed(ada),
  );
  const { procedureId, databaseId: protectedId } = (await protection.json()) as {
    procedureId: string;
    databaseId: string;
  };
  await run(procedureId, true);
  await agentWrites(agent, signingKey, [{ database: databaseId(protectedId), chains: [] }]);
  expect(await run(procedureId)).toMatchObject({ state: "finished" });
  return { agent, signingKey, orders, protectedId, activationId: procedureId };
}

/** The databases of the deployed agent's settings. */
function deployedDatabases(): { id: string; abandoned: boolean }[] {
  const settings = [...platform.agents.values()][0]?.settings ?? [];
  return JSON.parse(String(settings.find((item) => item.name === "PITRUS_DATABASES")?.value)) as {
    id: string;
    abandoned: boolean;
  }[];
}

async function registryState(): Promise<string | undefined> {
  const listed = (await (await ada.browser.get("/api/databases")).json()) as { databases: { state: string }[] };
  return listed.databases[0]?.state;
}

/** An installation in manual mode, its agent's installation planned, and the agent's signing key handed over. */
async function manualPlanned() {
  const accountKey = await createAccountKey(ada);
  const master = await createMasterKey(ada, accountKey);
  await ada.browser.put("/api/settings/platform-access", { mode: "manual", panelUrl: null }, await confirmed(ada));
  await ada.browser.put(
    "/api/settings/storage",
    {
      endpoint: "https://s3.example.test",
      region: "eu-west-1",
      bucket: "pitrus-test",
      prefix: "pitrus",
      pathStyle: true,
      accessKeyId: "access-key-of-the-test",
      secretAccessKey: STORAGE_SECRET,
      retention: "lifecycle_rules",
    },
    await confirmed(ada),
  );
  const agent = "agent-manual1";
  const signingKey = SigningKey.generate();
  const certificate = certifyAgent(
    { agent: agentId(agent), signingKey: signingKey.verifyingKey, issued: clock.now() },
    deriveCertificationKey(master.privateKey),
  );
  const planned = await ada.browser.post(
    "/api/agents",
    {
      agentId: agent,
      // A server named by hand, as the platform shows it (docs/adr/0027).
      server: "by-name:north",
      serverName: "north",
      placeRef: null,
      verifyingKey: signingKey.verifyingKey,
      certificate: Buffer.from(certificate).toString("base64"),
      sealedCopies: { [ada.id]: await sealTo(accountKey.publicKey, signingKey.toText().reveal()) },
      rescueCopy: await rescueCopyFor(ada, agent, signingKey, master.publicKey),
      heartbeatUrl: null,
    },
    await confirmed(ada),
  );
  const { procedureId } = (await planned.json()) as { procedureId: string };
  await ada.browser.post(`/api/agents/${agent}/signing-key`, { key: signingKey.toText().reveal() });
  return { procedureId, signingKey };
}

/** An installation in manual mode, its agent's installation planned and run up to its first step to report. */
async function manualInstallation() {
  const planned = await manualPlanned();
  expect(await run(planned.procedureId)).toMatchObject({ state: "awaiting-person", pending: { step: "deploy" } });
  return planned;
}

/** Another session of an administrator, signed in with their passkey in another browser. */
async function otherSession(admin: Admin): Promise<Admin> {
  const browser = new Browser();
  expect((await browser.signInWithPasskey(admin.passkey)).status).toBe(200);
  return { ...admin, browser };
}

const SIGNING_KEY_VALUE = { value: "settings.PITRUS_AGENT_SIGNING_KEY" };

describe("a step of manual mode", () => {
  it("is held for the session that ran the procedure, and shown to no other", async () => {
    const { procedureId, signingKey } = await manualInstallation();
    const secret = (who: Admin) =>
      confirmed(who).then((header) =>
        who.browser.post(`/api/procedures/${procedureId}/secret`, SIGNING_KEY_VALUE, header),
      );
    const shown = await secret(ada);
    expect(((await shown.json()) as { value: string }).value).toBe(signingKey.toText().reveal());

    const second = await otherSession(ada);
    const grace = await invitedAdmin(ada, "Grace");
    for (const who of [second, grace]) {
      expect((await view(procedureId, who)).pending).toBeNull();
      expect(await code(await secret(who))).toBe("procedure_not_found");
      const answered = await who.browser.post(`/api/procedures/${procedureId}/answers`, {
        step: "deploy",
        report: { outcome: {} },
      });
      expect(await code(answered)).toBe("procedure_not_waiting");
    }
  });

  it("is forgotten when the session signs out", async () => {
    const { procedureId } = await manualInstallation();
    expect((await ada.browser.post("/api/sign-out")).status).toBeLessThan(300);
    const again = await otherSession(ada);
    expect((await view(procedureId, again)).pending).toBeNull();
    const shown = await again.browser.post(
      `/api/procedures/${procedureId}/secret`,
      SIGNING_KEY_VALUE,
      await confirmed(again),
    );
    expect(await code(shown)).toBe("procedure_not_found");
  });

  it("is forgotten once the lifetime of the session's secrets ends", async () => {
    const { procedureId } = await manualInstallation();
    clock.advance(16 * 60 * 1000);
    expect((await view(procedureId)).pending).toBeNull();
    const shown = await ada.browser.post(
      `/api/procedures/${procedureId}/secret`,
      SIGNING_KEY_VALUE,
      await confirmed(ada),
    );
    expect(await code(shown)).toBe("procedure_not_found");
  });
});

describe("a deactivation", () => {
  it("cannot be cleaned up once the agent has let the database go, and goes on to its end", async () => {
    const { agent, signingKey, protectedId } = await protectedDatabase();
    const deactivation = await ada.browser.post(
      `/api/protections/${protectedId}/deactivation`,
      { removeSettings: false },
      await confirmed(ada),
    );
    const { procedureId } = (await deactivation.json()) as { procedureId: string };
    expect(await run(procedureId)).toMatchObject({ state: "waiting", detail: { step: "abandoned" } });
    expect(deployedDatabases()[0]?.abandoned).toBe(true);

    const cleaned = await ada.browser.post(`/api/procedures/${procedureId}/clean-up`, {});
    expect(await code(cleaned)).toBe("deactivation_past_agent");
    expect(await registryState()).toBe("deactivating");

    await agentWrites(agent, signingKey, [{ database: databaseId(protectedId), chains: [], released: true }]);
    expect(await run(procedureId)).toMatchObject({ state: "finished" });
    expect(await registryState()).toBe("abandoned");
  });
});

describe("a procedure", () => {
  it("runs once at a time, even when the platform is slow to answer", async () => {
    const { protectedId } = await protectedDatabase();
    const deactivation = await ada.browser.post(
      `/api/protections/${protectedId}/deactivation`,
      { removeSettings: false },
      await confirmed(ada),
    );
    const { procedureId } = (await deactivation.json()) as { procedureId: string };
    const before = auditRows().filter((row) => row.action === "procedure_run").length;
    const { release } = holdReads();
    const runs = [1, 2].map(() => ada.browser.post(`/api/procedures/${procedureId}/run`, { acknowledged: false }));
    // The first to answer is the one refused: the other waits for the platform until then, however long that takes.
    expect((await Promise.race(runs)).status).toBe(409);
    release();
    const [one, two] = (await Promise.all(runs)) as [Response, Response];
    await settled();
    expect([one.status, two.status].sort()).toEqual([202, 409]);
    expect(await code(one.status === 409 ? one : two)).toBe("procedure_running");
    expect(auditRows().filter((row) => row.action === "procedure_run").length).toBe(before + 1);
  });

  it("can run again once a run that failed to start is over", async () => {
    const { protectedId } = await protectedDatabase();
    const deactivation = await ada.browser.post(
      `/api/protections/${protectedId}/deactivation`,
      { removeSettings: false },
      await confirmed(ada),
    );
    const { procedureId } = (await deactivation.json()) as { procedureId: string };
    // Without the platform key, the run cannot start; once it is handed over again, it runs.
    expect((await ada.browser.delete("/api/platform-key")).status).toBeLessThan(300);
    const refused = await ada.browser.post(`/api/procedures/${procedureId}/run`, { acknowledged: false });
    expect(await code(refused)).toBe("platform_key_needed");
    expect((await ada.browser.post("/api/platform-key/handover", { key: PLATFORM_KEY })).status).toBe(200);
    expect(await run(procedureId)).toMatchObject({ state: "waiting" });
  });
});

describe("the installation of an agent", () => {
  it("checks its heartbeat address by the rule of outbound addresses", async () => {
    const { planned } = await keyInstallation("http://169.254.169.254/latest/meta-data");
    expect(await code(planned)).toBe("outbound_address_refused");
    const listed = (await (await ada.browser.get("/api/agents")).json()) as { agents: unknown[] };
    expect(listed.agents).toEqual([]);
  });
});

/** Sets the state a procedure had when the server stopped, as its row keeps it. */
function leftAs(id: string, state: "running" | "cleaning-up" | "awaiting-person", phase: "run" | "clean-up"): void {
  app.get<Database>(DATABASE).update(procedures).set({ state, detail: { phase } }).where(eq(procedures.id, id)).run();
}

describe("a procedure left unfinished when the server stopped", () => {
  it("is interrupted as the server starts again on its tool data", async () => {
    const folder = await mkdtemp(join(tmpdir(), "pitrus-restart-"));
    try {
      const file = join(folder, "pitrus.sqlite");
      await stopServer();
      await startServerWithPorts(ports, file);
      ada = await firstAdmin();
      const { procedureId } = await manualInstallation();
      leftAs(procedureId, "running", "run");
      await stopServer();
      await startServerWithPorts(ports, file);
      expect(await view(procedureId)).toMatchObject({
        state: "interrupted",
        detail: { phase: "run", error: "ServerStopped" },
      });
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("is interrupted at start, then resumed, its step of manual mode shown anew", async () => {
    const { procedureId } = await manualInstallation();
    app.get(ProceduresService).interruptLeftOver();
    expect(await view(procedureId)).toMatchObject({
      state: "interrupted",
      detail: { phase: "run", error: "ServerStopped" },
    });
    expect(await run(procedureId)).toMatchObject({ state: "awaiting-person", pending: { step: "deploy" } });
  });

  it("goes on cleaning up when it was cleaning up, and never runs", async () => {
    const { procedureId } = await manualInstallation();
    leftAs(procedureId, "cleaning-up", "clean-up");
    app.get(ProceduresService).interruptLeftOver();
    expect(await view(procedureId)).toMatchObject({ state: "interrupted", detail: { phase: "clean-up" } });
    const resumed = await ada.browser.post(`/api/procedures/${procedureId}/run`, { acknowledged: false });
    expect(await code(resumed)).toBe("procedure_cleaning_up");
    expect((await ada.browser.post(`/api/procedures/${procedureId}/clean-up`, {})).status).toBe(202);
  });

  it("leaves what is not left over as it is", async () => {
    const { procedureId } = await manualInstallation();
    leftAs(procedureId, "running", "run");
    app.get(ProceduresService).interruptLeftOver();
    expect((await view(procedureId)).state).toBe("interrupted");
    // A procedure ready, waiting or finished is not touched.
    for (const state of ["ready", "waiting", "finished"] as const) {
      app.get<Database>(DATABASE).update(procedures).set({ state }).where(eq(procedures.id, procedureId)).run();
      app.get(ProceduresService).interruptLeftOver();
      expect((await view(procedureId)).state).toBe(state);
    }
  });
});

describe("a run whose keys expire", () => {
  it("stops between two steps of the platform, and resumes once the keys are handed over again", async () => {
    const { signingKey, protectedId, agent } = await protectedDatabase();
    const deactivation = await ada.browser.post(
      `/api/protections/${protectedId}/deactivation`,
      { removeSettings: true },
      await confirmed(ada),
    );
    const { procedureId } = (await deactivation.json()) as { procedureId: string };
    await agentWrites(agent, signingKey, [{ database: databaseId(protectedId), chains: [], released: true }]);
    // The keys expire as the platform applies the first step: that step ends, the next step of the platform does not
    // start.
    onApply = () => {
      clock.advance(16 * 60 * 1000);
    };
    const stopped = await run(procedureId, true);
    expect(stopped).toMatchObject({ state: "interrupted", detail: { error: "signing_key_needed" } });
    expect(stopped.finished.map((step) => step.id)).toEqual(["agent", "abandoned"]);
    expect(deployedDatabases()[0]?.abandoned).toBe(true);

    expect((await ada.browser.post("/api/platform-key/handover", { key: PLATFORM_KEY })).status).toBe(200);
    await ada.browser.post(`/api/agents/${agent}/signing-key`, { key: signingKey.toText().reveal() });
    expect(await run(procedureId, true)).toMatchObject({ state: "finished" });
  });
});

describe("the installation of an agent, again", () => {
  it("refuses a certificate of another key than the agent's", async () => {
    const { planned } = await keyInstallation(null, true);
    expect(await code(planned)).toBe("invalid_certificate");
    expect(((await (await ada.browser.get("/api/agents")).json()) as { agents: unknown[] }).agents).toEqual([]);
  });
});

describe("the protection of a database", () => {
  it("refuses a version the engine does not support, a detached database and a restore risk not accepted", async () => {
    const { orders } = await installedAgent();
    const detached = platform.addDatabase({
      name: "detached",
      server: orders.server,
      mainPassword: Secret.of(MAIN_PASSWORD),
      onPlatformNetwork: false,
    });
    // A copy of an image the engine cannot read the start-up of could start otherwise than the database.
    const risky = platform.addDatabase({
      name: "risky",
      server: orders.server,
      image: "another-image:1",
      mainPassword: Secret.of(MAIN_PASSWORD),
    });
    const protect = async (ref: string, version: string, restoreRiskAccepted: boolean) =>
      ada.browser.post("/api/protections", { ref, version, restoreRiskAccepted }, await confirmed(ada));
    expect(await code(await protect(orders.ref, "99", true))).toBe("unsupported_version");
    expect(await code(await protect(detached.ref, "1", true))).toBe("detached_database");
    expect(await code(await protect(risky.ref, "1", false))).toBe("restore_risk_not_accepted");
    expect(await registryState()).toBeUndefined();
    // Accepted, the risk lets the protection start.
    expect((await protect(risky.ref, "1", true)).ok).toBe(true);
  });

  it("tells a restore that waits for another image from one that waits for another start-up", async () => {
    const { orders } = await installedAgent();
    const imaged = platform.addDatabase({
      name: "imaged",
      server: orders.server,
      image: "another-image:1",
      mainPassword: Secret.of(MAIN_PASSWORD),
    });
    // A command of its own, which the engine does not read, on an image it reads.
    const commanded = platform.addDatabase({
      name: "commanded",
      server: orders.server,
      command: ["my-database", "--serve"],
      mainPassword: Secret.of(MAIN_PASSWORD),
    });
    // Both: the image first, since no start-up would make it restorable.
    const both = platform.addDatabase({
      name: "both",
      server: orders.server,
      image: "another-image:1",
      command: ["my-database", "--serve"],
      mainPassword: Secret.of(MAIN_PASSWORD),
    });
    const risk = async (ref: string): Promise<unknown> =>
      ((await (await ada.browser.get(`/api/platform/databases/${ref}`)).json()) as { restoreRisk: unknown })
        .restoreRisk;
    expect(await risk(orders.ref)).toBeNull();
    expect(await risk(imaged.ref)).toBe("unreadable-image");
    expect(await risk(commanded.ref)).toBe("unreadable-startup");
    expect(await risk(both.ref)).toBe("unreadable-image");
  });

  it("cannot be cleaned up once the agent follows the database: a deactivation undoes it", async () => {
    const { agent, signingKey, orders } = await installedAgent();
    const protection = await ada.browser.post(
      "/api/protections",
      { ref: orders.ref, version: "1", restoreRiskAccepted: false },
      await confirmed(ada),
    );
    const { procedureId } = (await protection.json()) as { procedureId: string };
    expect(await run(procedureId, true)).toMatchObject({ state: "waiting", detail: { step: "tracking" } });
    const cleaned = await ada.browser.post(`/api/procedures/${procedureId}/clean-up`, {});
    expect(await code(cleaned)).toBe("procedure_past_agent");
    expect(await registryState()).toBe("activating");
    await agentWrites(agent, signingKey, [
      { database: databaseId((await view(procedureId)).databaseId ?? ""), chains: [] },
    ]);
    expect(await run(procedureId)).toMatchObject({ state: "finished" });
  });
});

describe("the definition of an agent", () => {
  it("leaves out a database another procedure left activating, and marks a database being deactivated", async () => {
    const { agent, signingKey, protectedId } = await protectedDatabase();
    const registry = app.get<Database>(DATABASE);
    const row = registry.select().from(protectedDatabases).where(eq(protectedDatabases.id, protectedId)).get();
    if (row === undefined) throw new Error("The database is in the registry.");
    registry
      .insert(protectedDatabases)
      .values({
        ...row,
        id: "db-leftover00001",
        platformRef: "postgres:leftover",
        name: "leftover",
        state: "activating",
      })
      .run();
    const deactivation = await ada.browser.post(
      `/api/protections/${protectedId}/deactivation`,
      { removeSettings: false },
      await confirmed(ada),
    );
    const { procedureId } = (await deactivation.json()) as { procedureId: string };
    expect(await run(procedureId)).toMatchObject({ state: "waiting", detail: { step: "abandoned" } });
    expect(deployedDatabases()).toEqual([expect.objectContaining({ id: protectedId, abandoned: true })]);
    await agentWrites(agent, signingKey, [{ database: databaseId(protectedId), chains: [], released: true }]);
    expect(await run(procedureId)).toMatchObject({ state: "finished" });
  });

  it("names the service of an agent `pitrus-agent-` and its identifier, which the screens show", async () => {
    await installedAgent("k3j5h2m7qa");
    expect([...platform.agents.keys()]).toEqual(["pitrus-agent-k3j5h2m7qa"]);
    const listed = (await (await ada.browser.get("/api/agents")).json()) as {
      agents: { id: string; resourceName: string }[];
    };
    expect(listed.agents).toEqual([
      expect.objectContaining({ id: "k3j5h2m7qa", resourceName: "pitrus-agent-k3j5h2m7qa" }),
    ]);
  });

  it("keeps the name of the service its installation recorded, through every later procedure", async () => {
    // An agent installed with an identifier of the form `agent-…`: its service repeats the word, and keeps it.
    const { agent, orders } = await installedAgent();
    expect([...platform.agents.keys()]).toEqual([`pitrus-agent-${agent}`]);
    // The name a procedure deploys the agent under is the registry's, never one derived again from the identifier.
    const recorded = "pitrus-agent-recorded" as ResourceName;
    const registry = app.get<Database>(DATABASE);
    registry.update(agents).set({ resourceName: recorded }).where(eq(agents.id, agent)).run();
    const protection = await ada.browser.post(
      "/api/protections",
      { ref: orders.ref, version: "1", restoreRiskAccepted: false },
      await confirmed(ada),
    );
    const { procedureId, databaseId: protectedId } = (await protection.json()) as {
      procedureId: string;
      databaseId: string;
    };
    expect(await run(procedureId, true)).toMatchObject({ state: "waiting", detail: { step: "tracking" } });
    const settings = platform.agents.get(recorded)?.settings ?? [];
    expect(String(settings.find((item) => item.name === "PITRUS_DATABASES")?.value)).toContain(protectedId);
    expect(String(settings.find((item) => item.name === "PITRUS_AGENT_ID")?.value)).toBe(agent);
  });
});

describe("a step of manual mode, reported", () => {
  it("is taken for the step the procedure waits for only", async () => {
    const { procedureId } = await manualInstallation();
    const other = await ada.browser.post(`/api/procedures/${procedureId}/answers`, {
      step: "reporting",
      report: { outcome: {} },
    });
    expect(await code(other)).toBe("procedure_not_waiting");
    const deploy = await ada.browser.post(`/api/procedures/${procedureId}/answers`, {
      step: "deploy",
      report: { outcome: {} },
    });
    expect(deploy.status).toBeLessThan(300);
  });
});

/** A new session of an administrator, and its token, which the server holds its secrets under. */
async function sessionWithToken(admin: Admin): Promise<{ browser: Browser; token: string }> {
  const browser = new Browser();
  const response = await browser.signInWithPasskey(admin.passkey);
  const cookie = sessionCookie(response);
  return { browser, token: decodeURIComponent(cookie.slice(cookie.indexOf("=") + 1)) };
}

describe("the secrets of a session", () => {
  it("are forgotten when it signs out, and when its account is removed", async () => {
    await keyInstallation();
    const grace = await invitedAdmin(ada, "Grace");
    const secrets = app.get(SessionSecrets);
    const keys = app.get(PlatformKeyHolder);
    const leaving = await sessionWithToken(grace);
    const removed = await sessionWithToken(grace);
    for (const session of [leaving, removed]) {
      secrets.hold(session.token, grace.id, "signing-key:agent-probe1", Secret.of("a signing key of the test"));
      expect((await session.browser.post("/api/platform-key/handover", { key: PLATFORM_KEY })).status).toBe(200);
      expect(keys.use(session.token)).toBeDefined();
    }
    expect((await leaving.browser.post("/api/sign-out")).status).toBeLessThan(300);
    expect(secrets.use(leaving.token, "signing-key:agent-probe1")).toBeUndefined();
    expect(keys.use(leaving.token)).toBeUndefined();
    expect(secrets.use(removed.token, "signing-key:agent-probe1")).toBeDefined();

    const removal = await ada.browser.delete(`/api/accounts/${grace.id}`, await confirmed(ada), { name: "Grace" });
    expect(removal.status).toBe(200);
    expect(secrets.use(removed.token, "signing-key:agent-probe1")).toBeUndefined();
    expect(keys.use(removed.token)).toBeUndefined();
  });
});

describe("a clean-up", () => {
  it("is refused while a first run of a procedure still ready reads the platform", async () => {
    const { orders } = await installedAgent();
    const protection = await ada.browser.post(
      "/api/protections",
      { ref: orders.ref, version: "1", restoreRiskAccepted: false },
      await confirmed(ada),
    );
    const { procedureId } = (await protection.json()) as { procedureId: string };
    expect((await view(procedureId)).state).toBe("ready");
    const { reading, release } = holdReads();
    const running = ada.browser.post(`/api/procedures/${procedureId}/run`, { acknowledged: true });
    await reading;
    const cleaned = await ada.browser.post(`/api/procedures/${procedureId}/clean-up`, {});
    expect(await code(cleaned)).toBe("procedure_running");
    release();
    expect((await running).status).toBe(202);
    await settled();
    expect(await view(procedureId)).toMatchObject({ state: "waiting", detail: { step: "tracking" } });
    expect(await registryState()).toBe("activating");
    expect(deployedDatabases()).toHaveLength(1);
    expect(auditRows().filter((row) => row.action === "procedure_cleaned_up")).toEqual([]);
  });
});

describe("a run whose platform key alone is forgotten", () => {
  it("stops before the next step of the platform, while the signing key is still held", async () => {
    const { signingKey, protectedId, agent } = await protectedDatabase();
    const deactivation = await ada.browser.post(
      `/api/protections/${protectedId}/deactivation`,
      { removeSettings: true },
      await confirmed(ada),
    );
    const { procedureId } = (await deactivation.json()) as { procedureId: string };
    await agentWrites(agent, signingKey, [{ database: databaseId(protectedId), chains: [], released: true }]);
    // The platform key goes as the platform applies the first step, as when the person takes it back.
    onApply = () => {
      app.get(PlatformKeyHolder).releaseAll();
    };
    const stopped = await run(procedureId, true);
    expect(stopped).toMatchObject({ state: "interrupted", detail: { error: "platform_key_needed" } });
    expect(stopped.finished.map((step) => step.id)).toEqual(["agent", "abandoned"]);
    expect((await ada.browser.post("/api/platform-key/handover", { key: PLATFORM_KEY })).status).toBe(200);
    expect(await run(procedureId, true)).toMatchObject({ state: "finished" });
  });
});

describe("a step of manual mode, shown", () => {
  it("is shown only while the session holds the agent's signing key", async () => {
    const { procedureId, signingKey } = await manualPlanned();
    // The keys expire as the certificate is written, before the step to deploy the agent is shown.
    onPut = () => {
      clock.advance(16 * 60 * 1000);
    };
    expect(await run(procedureId)).toMatchObject({
      state: "interrupted",
      detail: { error: "signing_key_needed" },
      pending: null,
    });
    await ada.browser.post("/api/agents/agent-manual1/signing-key", { key: signingKey.toText().reveal() });
    expect(await run(procedureId)).toMatchObject({ state: "awaiting-person", pending: { step: "deploy" } });
  });
});

describe("an automatic run of a procedure that waits on its agent", () => {
  it("reads the agent's state without a key, and goes on, written to the audit log, once the wait is over", async () => {
    const { signingKey, protectedId, agent } = await protectedDatabase();
    const deactivation = await ada.browser.post(
      `/api/protections/${protectedId}/deactivation`,
      { removeSettings: false },
      await confirmed(ada),
    );
    const { procedureId } = (await deactivation.json()) as { procedureId: string };
    expect(await run(procedureId)).toMatchObject({
      state: "waiting",
      detail: { step: "abandoned", until: "abandoned" },
    });
    const automatic = async () => {
      const response = await ada.browser.post(`/api/procedures/${procedureId}/run`, {
        acknowledged: false,
        automatic: true,
      });
      await settled();
      return response;
    };
    const runs = () => auditRows().filter((row) => row.action === "procedure_run");
    const before = runs().length;
    // The keys expired while the agent still tracks the database: the check asks for none, changes nothing, and
    // writes nothing.
    clock.advance(16 * 60 * 1000);
    expect((await automatic()).status).toBe(202);
    expect(await view(procedureId)).toMatchObject({ state: "waiting", detail: { step: "abandoned" } });
    expect(runs()).toHaveLength(before);
    // Once the agent released it, the run goes on, and only then asks for the keys the session no longer holds.
    await agentWrites(agent, signingKey, [{ database: databaseId(protectedId), chains: [], released: true }]);
    expect(await code(await automatic())).toMatch(/_key_needed$/u);
    await ada.browser.post(`/api/agents/${agent}/signing-key`, { key: signingKey.toText().reveal() });
    expect((await ada.browser.post("/api/platform-key/handover", { key: PLATFORM_KEY })).status).toBe(200);
    expect((await automatic()).status).toBe(202);
    expect(await view(procedureId)).toMatchObject({ state: "finished" });
    // The run that went on is written, marked automatic, with the account whose session held the keys.
    expect(runs().slice(before)).toMatchObject([
      { accountId: ada.id, details: { procedureId, phase: "run", automatic: true } },
    ]);
    // A procedure that does not wait is left alone.
    expect((await automatic()).status).toBe(202);
    expect(await view(procedureId)).toMatchObject({ state: "finished" });
  });
});

describe("the clean-up of an agent's installation", () => {
  it("retires the agent, for the registry, the monitoring and the retention alike", async () => {
    const { planned, agent, signingKey } = await keyInstallation();
    const { procedureId } = (await planned.json()) as { procedureId: string };
    await ada.browser.post(`/api/agents/${agent}/signing-key`, { key: signingKey.toText().reveal() });
    await run(procedureId);
    expect((await ada.browser.post(`/api/procedures/${procedureId}/clean-up`, {})).status).toBe(202);
    await settled();
    expect(await view(procedureId)).toMatchObject({ state: "cleaned-up" });
    const tool = app.get<Database>(DATABASE);
    expect(tool.select({ state: agents.state }).from(agents).where(eq(agents.id, agent)).get()).toEqual({
      state: "retired",
    });
    expect(
      tool.select({ value: monitoring.value }).from(monitoring).where(eq(monitoring.name, "retired_agents")).get(),
    ).toEqual({ value: [agent] });
  });
});
