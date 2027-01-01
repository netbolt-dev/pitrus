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
  DEFAULT_BACKUP_SCHEDULE,
  writeDuration,
} from "@pitrus/core";
import { FakeEngine, FakePlatform, MemoryObjectStorage } from "@pitrus/core/testing";
import { DokployError } from "@pitrus/platform-dokploy";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  code,
  confirmed,
  createAccountKey,
  createMasterKey,
  firstAdmin,
  invitedAdmin,
  rescueCopyFor,
  sealTo,
  toolDataDump,
  unlock,
  type Admin,
} from "../keys/keys.test-support.js";
import { app, auditRows, clock, startServerWithPorts, stopServer } from "../server.test-support.js";
import { MonitoringService } from "../monitoring/monitoring.service.js";
import type { ProcedurePorts } from "./ports.js";
import { ProceduresService, type ProcedureView } from "./procedures.service.js";

// The procedures of S16 through the API, on the fake platform and engine of the core and a repository in memory: an
// agent installed, a database protected, then deactivated. The test stands for the agent, writing its signed state.

const PLATFORM_KEY = "platform-key-of-the-test-0123456789";
const STORAGE_SECRET = "storage-secret-of-the-test-0123456789";
const AGENT_STORAGE_SECRET = "storage-secret-of-the-agent-0123456789";
const MAIN_PASSWORD = "main-password-of-the-test-0123456789";
const ALERT_URL = "https://alerts.example.test/hook/token-of-the-channel-0123456789";

let engine: FakeEngine;
let platform: FakePlatform;
let storage: MemoryObjectStorage;
let ada: Admin;

beforeEach(async () => {
  engine = new FakeEngine();
  platform = new FakePlatform({ engine, apiKey: Secret.of(PLATFORM_KEY) });
  storage = new MemoryObjectStorage();
  const ports: ProcedurePorts = { platform: () => platform, engine, storage: () => storage };
  await startServerWithPorts(ports);
  ada = await firstAdmin();
});

afterEach(async () => {
  await stopServer();
});

async function settled(): Promise<void> {
  await app.get(ProceduresService).settled();
}

async function view(id: string): Promise<ProcedureView> {
  const response = await ada.browser.get(`/api/procedures/${id}`);
  expect(response.status).toBe(200);
  return (await response.json()) as ProcedureView;
}

async function run(id: string, acknowledged = false): Promise<ProcedureView> {
  const response = await ada.browser.post(`/api/procedures/${id}/run`, { acknowledged });
  expect(
    response.status,
    JSON.stringify(
      await response
        .clone()
        .json()
        .catch(() => null),
    ),
  ).toBe(202);
  await settled();
  return view(id);
}

/** Sets up an installation: keys, platform access with a sealed key handed over, storage. */
async function installation(): Promise<{
  master: Awaited<ReturnType<typeof createMasterKey>>;
  accountKey: Awaited<ReturnType<typeof createAccountKey>>;
}> {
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
    ["/api/settings/alert-channel", { format: "discord", url: ALERT_URL }],
  ] as const) {
    const response = await ada.browser.put(path, body, await confirmed(ada));
    expect(response.status, path).toBe(204);
  }
  expect((await ada.browser.post("/api/platform-key/handover", { key: PLATFORM_KEY })).status).toBe(200);
  return { master, accountKey };
}

/** Stands for the agent: writes its state, signed with its key. */
let stateSequence = 0;

async function agentWrites(agent: string, key: SigningKey, databases: DatabaseState[]): Promise<void> {
  // Each state after the one before, as the agent numbers them.
  stateSequence += 1;
  const state = { agent: agentId(agent), sequence: stateSequence, written: clock.now(), databases };
  await storage.put(stateKey(agentId(agent), stateSequence), writeAgentState(state, key));
}

describe("installing an agent, protecting a database and deactivating it", () => {
  it("goes from end to end with a sealed platform key, and keeps no secret", async () => {
    const orders = platform.addDatabase({ name: "orders", mainPassword: Secret.of(MAIN_PASSWORD) });
    const billing = platform.addDatabase({ name: "billing", mainPassword: Secret.of(MAIN_PASSWORD) });
    const { master } = await installation();

    const listed = (await (await ada.browser.get("/api/platform/databases")).json()) as {
      databases: { ref: string; server: string; agent: unknown; protection: unknown }[];
    };
    expect(listed.databases.map((database) => database.ref).sort()).toEqual([orders.ref, billing.ref].sort());
    expect(listed.databases.find((database) => database.ref === orders.ref)).toMatchObject({
      agent: null,
      protection: null,
    });
    const check = await (await ada.browser.get(`/api/platform/databases/${orders.ref}`)).json();
    expect(check).toMatchObject({ restoreRisk: null, detached: false, mainPasswordKnown: true });

    // The browser makes the agent's key, certifies it with the master key, and seals it for the administrators.
    const agent = "agent-test1";
    const signingKey = SigningKey.generate();
    const certificate = certifyAgent(
      { agent: agentId(agent), signingKey: signingKey.verifyingKey, issued: clock.now() },
      deriveCertificationKey(master.privateKey),
    );
    const install = {
      agentId: agent,
      server: orders.server,
      serverName: "",
      placeRef: null,
      verifyingKey: signingKey.verifyingKey,
      certificate: Buffer.from(certificate).toString("base64"),
      sealedCopies: { [ada.id]: "a sealed copy" },
      rescueCopy: await rescueCopyFor(ada, agent, signingKey, master.publicKey),
      heartbeatUrl: null,
    };
    expect(await code(await ada.browser.post("/api/agents", install))).toBe("confirmation_required");
    const planned = await ada.browser.post("/api/agents", install, await confirmed(ada));
    expect(planned.status).toBe(201);
    const { procedureId: installId } = (await planned.json()) as { procedureId: string };

    expect(await code(await ada.browser.post(`/api/procedures/${installId}/run`, { acknowledged: false }))).toBe(
      "signing_key_needed",
    );
    const wrong = await ada.browser.post(`/api/agents/${agent}/signing-key`, {
      key: SigningKey.generate().toText().reveal(),
    });
    expect(await code(wrong)).toBe("wrong_signing_key");
    const handed = await ada.browser.post(`/api/agents/${agent}/signing-key`, { key: signingKey.toText().reveal() });
    expect(handed.status).toBe(200);

    expect(await run(installId)).toMatchObject({ state: "waiting", detail: { step: "reporting" } });
    expect(platform.agents.size).toBe(1);
    await agentWrites(agent, signingKey, []);
    expect(await run(installId)).toMatchObject({ state: "finished" });
    // Who planned it, by name, and what it is about: an agent on the platform's own server, which has no name.
    expect(await view(installId)).toMatchObject({
      createdBy: { id: ada.id, name: "Ada" },
      subject: { database: null, server: null },
      finishedAt: clock.now().toISOString(),
    });
    const agents = (await (await ada.browser.get("/api/agents")).json()) as { agents: { id: string; state: string }[] };
    expect(agents.agents).toMatchObject([{ id: agent, state: "installed" }]);

    // Protect the database: the restart is asked for once the check finds the settings not in effect.
    // With a kept duration of its own, shorter than the general one.
    const protect = { ref: orders.ref, version: "1", restoreRiskAccepted: false, keepDays: 13 };
    const tooLong = await ada.browser.post("/api/protections", { ...protect, keepDays: 30 }, await confirmed(ada));
    expect(await code(tooLong)).toBe("own_retention_not_shorter");
    const protection = await ada.browser.post("/api/protections", protect, await confirmed(ada));
    expect(protection.status).toBe(201);
    const { procedureId: activateId, databaseId: protectedId } = (await protection.json()) as {
      procedureId: string;
      databaseId: string;
    };
    expect(await code(await ada.browser.post("/api/protections", protect, await confirmed(ada)))).toBe(
      "database_protected",
    );
    expect(await run(activateId)).toMatchObject({
      state: "unconfirmed",
      detail: { step: "restart", notices: ["restart"] },
    });
    expect(await run(activateId, true)).toMatchObject({
      state: "waiting",
      detail: { step: "tracking" },
      subject: { database: "orders", server: null },
      finishedAt: null,
    });
    // One procedure at a time on an agent: the refusal names the one in progress, which the screen leads to.
    const busy = await ada.browser.post(
      "/api/protections",
      { ref: billing.ref, version: "1", restoreRiskAccepted: false },
      await confirmed(ada),
    );
    expect(await busy.json()).toEqual({ code: "agent_busy", procedureId: activateId });
    await agentWrites(agent, signingKey, [{ database: databaseId(protectedId), chains: [] }]);
    expect(await run(activateId)).toMatchObject({ state: "finished" });
    // While the key is there, the monitoring checks that the database can be restored as the platform describes it.
    expect(app.get(MonitoringService).snapshot().readiness).toMatchObject({
      [`${agent}/${protectedId}`]: { agent, database: protectedId, refusal: null },
    });
    const deployed = [...platform.agents.values()][0]?.settings ?? [];
    const databases = deployed.find((variable) => variable.name === "PITRUS_DATABASES")?.value;
    expect(JSON.parse(String(databases))).toMatchObject([{ id: protectedId, name: "orders", account: "pitrus" }]);
    // The agent alerts on its own failures to the channel of the settings, in its format.
    const setting = (name: string) => {
      const value = deployed.find((variable) => variable.name === name)?.value;
      return value instanceof Secret ? value.reveal() : value;
    };
    expect(setting("PITRUS_ALERT_URL")).toBe(ALERT_URL);
    expect(setting("PITRUS_ALERT_FORMAT")).toBe("discord");
    // The schedule is written, so that the monitoring compares the full backups with the one the agent follows.
    expect(setting("PITRUS_FULL_BACKUP_EVERY")).toBe(writeDuration(DEFAULT_BACKUP_SCHEDULE.fullEvery));

    // The agent's own key of the storage, limited to its folder, goes in its settings at the next procedure on it.
    expect(setting("PITRUS_S3_ACCESS_KEY")).toBe("access-key-of-the-test");
    expect(
      (
        await ada.browser.put(
          `/api/agents/${agent}/storage-key`,
          { key: { accessKeyId: "access-key-of-the-agent", secretAccessKey: AGENT_STORAGE_SECRET } },
          await confirmed(ada),
        )
      ).status,
    ).toBe(204);

    // Deactivate it, its settings left in place: the agent releases it.
    const deactivation = await ada.browser.post(
      `/api/protections/${protectedId}/deactivation`,
      { removeSettings: false },
      await confirmed(ada),
    );
    expect(deactivation.status).toBe(201);
    const { procedureId: deactivateId } = (await deactivation.json()) as { procedureId: string };
    expect(await run(deactivateId)).toMatchObject({ state: "waiting", detail: { step: "abandoned" } });
    await agentWrites(agent, signingKey, [{ database: databaseId(protectedId), chains: [], released: true }]);
    expect(await run(deactivateId)).toMatchObject({ state: "finished" });
    const redeployed = [...platform.agents.values()][0]?.settings ?? [];
    const written = (name: string) => {
      const value = redeployed.find((variable) => variable.name === name)?.value;
      return value instanceof Secret ? value.reveal() : value;
    };
    expect(written("PITRUS_S3_ACCESS_KEY")).toBe("access-key-of-the-agent");
    expect(written("PITRUS_S3_SECRET_KEY")).toBe(AGENT_STORAGE_SECRET);
    const after = (await (await ada.browser.get("/api/databases")).json()) as { databases: { state: string }[] };
    expect(after.databases).toMatchObject([{ state: "abandoned" }]);
    // Its backups keep the duration of their own, and protecting it again starts from it.
    const again = (await (await ada.browser.get(`/api/platform/databases/${orders.ref}`)).json()) as object;
    expect(again).toMatchObject({ retention: { mode: "lifecycle_rules", keepDays: 30, ownKeepDays: 13 } });

    // The storage's secret key is a setting the tool data keeps (docs/adr/0012); the others never reach it.
    // Every step a procedure went through is one it shows, the removal of a job aside.
    for (const id of [installId, activateId, deactivateId]) {
      const shown = await view(id);
      const done = shown.finished.map((step) => step.id).filter((step) => !step.startsWith("remove-"));
      expect(done).toEqual(shown.steps.filter((step) => done.includes(step)));
      expect(shown.steps).toEqual(expect.arrayContaining(done));
    }
    expect((await view(installId)).finished.map((step) => step.id)).toEqual(["certificate", "deploy", "reporting"]);

    const kept = toolDataDump();
    for (const secret of [PLATFORM_KEY, MAIN_PASSWORD, signingKey.toText().reveal()]) {
      expect(kept).not.toContain(secret);
    }
    for (const secret of [
      PLATFORM_KEY,
      STORAGE_SECRET,
      AGENT_STORAGE_SECRET,
      MAIN_PASSWORD,
      ALERT_URL,
      signingKey.toText().reveal(),
    ]) {
      expect(JSON.stringify(auditRows())).not.toContain(secret);
      expect(JSON.stringify(await (await ada.browser.get(`/api/procedures/${activateId}`)).json())).not.toContain(
        secret,
      );
    }
    expect(auditRows().map((row) => row.action)).toEqual(
      expect.arrayContaining(["procedure_planned", "procedure_run", "procedure_finished", "signing_key_handed_over"]),
    );
  });
});

describe("the signing keys of agents", () => {
  it("are sealed for the administrators, given at unlock, and shared with a new one", async () => {
    const orders = platform.addDatabase({ name: "orders", mainPassword: Secret.of(MAIN_PASSWORD) });
    const { master, accountKey } = await installation();
    const grace = await invitedAdmin(ada, "Grace");
    const signingKey = SigningKey.generate();
    const certificate = certifyAgent(
      { agent: agentId("agent-test2"), signingKey: signingKey.verifyingKey, issued: clock.now() },
      deriveCertificationKey(master.privateKey),
    );
    const rescueCopy = await rescueCopyFor(ada, "agent-test2", signingKey, master.publicKey);
    const install = (sealedCopies: Record<string, string>) => ({
      agentId: "agent-test2",
      server: orders.server,
      serverName: "",
      placeRef: null,
      verifyingKey: signingKey.verifyingKey,
      certificate: Buffer.from(certificate).toString("base64"),
      sealedCopies,
      rescueCopy,
      heartbeatUrl: null,
    });
    const sealed = await sealTo(accountKey.publicKey, signingKey.toText().reveal());
    // Not without the copy of who installs it, nor for an account without a key.
    expect(await code(await ada.browser.post("/api/agents", install({}), await confirmed(ada)))).toBe(
      "own_copy_missing",
    );
    expect(
      await code(
        await ada.browser.post("/api/agents", install({ [ada.id]: sealed, [grace.id]: sealed }), await confirmed(ada)),
      ),
    ).toBe("unknown_recipient");
    expect((await ada.browser.post("/api/agents", install({ [ada.id]: sealed }), await confirmed(ada))).status).toBe(
      201,
    );
    expect(((await (await unlock(ada)).json()) as { signingKeys: unknown }).signingKeys).toEqual({
      "agent-test2": sealed,
    });

    const graceKey = await createAccountKey(grace);
    const forGrace = await sealTo(graceKey.publicKey, signingKey.toText().reveal());
    const share = { accountId: grace.id, publicKey: graceKey.publicKey, confirmKey: true };
    expect(
      await code(
        await ada.browser.post(
          "/api/keys/share",
          { ...share, signingKeys: { "agent-other": forGrace } },
          await confirmed(ada),
        ),
      ),
    ).toBe("own_copy_missing");
    const shared = await ada.browser.post(
      "/api/keys/share",
      { ...share, signingKeys: { "agent-test2": forGrace } },
      await confirmed(ada),
    );
    expect(shared.status).toBe(204);
    expect(((await (await unlock(grace)).json()) as { signingKeys: unknown }).signingKeys).toEqual({
      "agent-test2": forGrace,
    });
  });
});

describe("manual mode", () => {
  /** Stands for the person: reports each step shown as done, a check answering as the procedure goes. */
  async function reportUntilStopped(id: string, answers: Record<string, boolean>): Promise<ProcedureView> {
    for (let round = 0; round < 40; round += 1) {
      const shown = await view(id);
      if (shown.state !== "awaiting-person") return shown;
      const pending = shown.pending as { kind: string; step: string; check?: unknown };
      const report =
        pending.kind === "apply"
          ? { outcome: {}, ...(pending.check === undefined ? {} : { answer: answers[pending.step] ?? true }) }
          : {};
      const reported = await ada.browser.post(`/api/procedures/${id}/answers`, { step: pending.step, report });
      expect(reported.status, pending.step).toBe(204);
      await run(id, true);
    }
    throw new Error("The procedure never stopped asking.");
  }

  it("protects a database from what the person read on the platform, its main password held for the session", async () => {
    const accountKey = await createAccountKey(ada);
    const master = await createMasterKey(ada, accountKey);
    const access = await ada.browser.put(
      "/api/settings/platform-access",
      { mode: "manual", panelUrl: null },
      await confirmed(ada),
    );
    expect(access.status).toBe(204);
    const storageSaved = await ada.browser.put(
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
    expect(storageSaved.status).toBe(204);
    expect(await code(await ada.browser.get("/api/platform/databases"))).toBe("manual_mode_not_supported");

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
    const { procedureId: installId } = (await planned.json()) as { procedureId: string };
    await ada.browser.post(`/api/agents/${agent}/signing-key`, { key: signingKey.toText().reveal() });
    expect(await run(installId)).toMatchObject({
      state: "awaiting-person",
      pending: { kind: "apply", step: "deploy" },
    });
    // The agent's settings hold its key and the storage's secret: shown on request only, after a confirmation.
    const shown = JSON.stringify(await view(installId));
    expect(shown).not.toContain(signingKey.toText().reveal());
    expect(shown).not.toContain(STORAGE_SECRET);
    expect(
      await code(
        await ada.browser.post(`/api/procedures/${installId}/secret`, { value: "settings.PITRUS_AGENT_SIGNING_KEY" }),
      ),
    ).toBe("confirmation_required");
    const revealed = await ada.browser.post(
      `/api/procedures/${installId}/secret`,
      { value: "settings.PITRUS_AGENT_SIGNING_KEY" },
      await confirmed(ada),
    );
    expect(((await revealed.json()) as { value: string }).value).toBe(signingKey.toText().reveal());
    expect(auditRows().map((row) => row.action)).toContain("procedure_secret_shown");
    expect(await reportUntilStopped(installId, {})).toMatchObject({ state: "waiting", detail: { step: "reporting" } });
    await agentWrites(agent, signingKey, []);
    expect(await run(installId)).toMatchObject({ state: "finished" });

    const details = {
      ref: "database-1",
      name: "orders",
      image: "fake-database:1",
      server: "north",
      placeRef: null,
      host: "orders",
      port: 5432,
      mainUser: "main",
      dataPath: "/data",
      dataVolumes: ["orders-data"],
      command: null,
      arguments: [],
      onPlatformNetwork: true,
    };
    const check = await (await ada.browser.post("/api/manual/databases/check", details)).json();
    expect(check).toMatchObject({ agent: { id: agent, state: "installed" }, protection: null, versionHint: "1" });
    expect(
      await code(
        await ada.browser.post(
          "/api/protections",
          { ref: details.ref, version: "1", restoreRiskAccepted: false },
          await confirmed(ada),
        ),
      ),
    ).toBe("manual_details_needed");
    const protection = await ada.browser.post(
      "/api/protections",
      {
        ref: details.ref,
        version: "1",
        restoreRiskAccepted: false,
        manual: { details, mainPassword: MAIN_PASSWORD },
      },
      await confirmed(ada),
    );
    expect(protection.status).toBe(201);
    const { procedureId: activateId, databaseId: protectedId } = (await protection.json()) as {
      procedureId: string;
      databaseId: string;
    };
    await run(activateId, true);
    expect(await reportUntilStopped(activateId, { "check-before": false, "check-after": true })).toMatchObject({
      state: "waiting",
      detail: { step: "tracking" },
    });
    await agentWrites(agent, signingKey, [{ database: databaseId(protectedId), chains: [] }]);
    expect(await run(activateId)).toMatchObject({ state: "finished" });
    // By hand, the server holds no key of the platform, and reads nothing of it.
    expect(app.get(MonitoringService).snapshot().readiness).toEqual({});

    // Removing the settings needs the main password again, once the session no longer holds it.
    clock.advance(16 * 60 * 1000);
    const deactivation = await ada.browser.post(
      `/api/protections/${protectedId}/deactivation`,
      { removeSettings: true },
      await confirmed(ada),
    );
    const { procedureId: deactivateId } = (await deactivation.json()) as { procedureId: string };
    const again = await ada.browser.post(`/api/agents/${agent}/signing-key`, { key: signingKey.toText().reveal() });
    expect(again.status).toBe(200);
    expect(await code(await ada.browser.post(`/api/procedures/${deactivateId}/run`, { acknowledged: true }))).toBe(
      "main_password_needed",
    );
    const handed = await ada.browser.post(`/api/protections/${protectedId}/main-password`, { password: MAIN_PASSWORD });
    expect(handed.status).toBe(200);
    await run(deactivateId, true);
    await reportUntilStopped(deactivateId, {});
    await agentWrites(agent, signingKey, [{ database: databaseId(protectedId), chains: [], released: true }]);
    await run(deactivateId, true);
    expect(await reportUntilStopped(deactivateId, { "check-after": false })).toMatchObject({ state: "finished" });

    const kept = toolDataDump();
    for (const secret of [MAIN_PASSWORD, signingKey.toText().reveal()]) {
      expect(kept).not.toContain(secret);
      expect(JSON.stringify(auditRows())).not.toContain(secret);
    }
  });
});

describe("a platform key limited in requests", () => {
  /** From now on, the sessions of the platform refuse the calls of `method` as Dokploy does past a key's limit. */
  function limitTheKey(method: "listDatabases" | "apply"): void {
    const open = platform.open.bind(platform);
    vi.spyOn(platform, "open").mockImplementation((key) => {
      const session = open(key);
      return new Proxy(session, {
        get: (target, name) => {
          if (name === method) return () => Promise.reject(new DokployError("project.all", 429, "Rate limit exceeded"));
          const value = Reflect.get(target, name, target) as unknown;
          return typeof value === "function" ? (value as (...items: unknown[]) => unknown).bind(target) : value;
        },
      });
    });
  }

  it("is named as such when the databases are listed, never as a platform out of reach", async () => {
    platform.addDatabase({ name: "orders", mainPassword: Secret.of(MAIN_PASSWORD) });
    await installation();
    limitTheKey("listDatabases");
    const listed = await ada.browser.get("/api/platform/databases");
    expect(listed.status).toBe(502);
    expect(await code(listed)).toBe("platform_rate_limited");
  });

  it("stops a procedure with its own code, which the screen explains", async () => {
    const orders = platform.addDatabase({ name: "orders", mainPassword: Secret.of(MAIN_PASSWORD) });
    const { master } = await installation();
    const agent = "agent-limited";
    const signingKey = SigningKey.generate();
    const certificate = certifyAgent(
      { agent: agentId(agent), signingKey: signingKey.verifyingKey, issued: clock.now() },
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
        sealedCopies: { [ada.id]: "a sealed copy" },
        rescueCopy: await rescueCopyFor(ada, agent, signingKey, master.publicKey),
        heartbeatUrl: null,
      },
      await confirmed(ada),
    );
    expect(planned.status).toBe(201);
    const { procedureId } = (await planned.json()) as { procedureId: string };
    const handed = await ada.browser.post(`/api/agents/${agent}/signing-key`, { key: signingKey.toText().reveal() });
    expect(handed.status).toBe(200);

    limitTheKey("apply");
    expect(await run(procedureId)).toMatchObject({
      state: "interrupted",
      detail: { error: "platform_rate_limited" },
    });
  });
});
