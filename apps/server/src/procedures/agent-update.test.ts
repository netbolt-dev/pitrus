import {
  agentId,
  databaseId,
  type DatabaseState,
  Secret,
  SigningKey,
  firstLayoutStateKey,
  stateKey,
  type TaskVariable,
  writeAgentState,
} from "@pitrus/core";
import { FakeEngine, FakePlatform, MemoryObjectStorage } from "@pitrus/core/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Database } from "../database/database.js";
import { DATABASE as TOOL_DATA } from "../database/database.module.js";
import { agents, protectedDatabases } from "../database/schema.js";
import {
  type Admin,
  code,
  confirmed,
  createAccountKey,
  createMasterKey,
  firstAdmin,
} from "../keys/keys.test-support.js";
import type { AgentSummary } from "../registry/registry.service.js";
import { app, auditRows, clock, config, startServerWithPorts, stopServer } from "../server.test-support.js";
import type { ProcedurePorts } from "./ports.js";
import { ProceduresService, type ProcedureView } from "./procedures.service.js";

// The update of an installed agent (docs/adr/0059) through the API, on the fake platform of the core and a repository
// in memory: the agent and its databases are registered as their procedures leave them, on the version before the one
// the interface of the tests installs. The test stands for the agent, writing its signed state.

const PLATFORM_KEY = "platform-key-of-the-test-0123456789";
const AGENT = agentId("agent-1");
const ORDERS = databaseId("db-orders");
const BILLING = databaseId("db-billing");
const FORMER = "registry.test/pitrus/agent:0";
const NEW = config.agentImage ?? "";

let platform: FakePlatform;
let storage: MemoryObjectStorage;
let ada: Admin;
let signingKey: SigningKey;
let sequence: number;

beforeEach(async () => {
  const engine = new FakeEngine();
  platform = new FakePlatform({ engine, apiKey: Secret.of(PLATFORM_KEY) });
  storage = new MemoryObjectStorage();
  const ports: ProcedurePorts = { platform: () => platform, engine, storage: () => storage };
  await startServerWithPorts(ports);
  ada = await firstAdmin();
  signingKey = SigningKey.generate();
  sequence = 40;
});

afterEach(stopServer);

/** A state of the agent: it follows these databases, and read the log of those it reached. */
async function writes(...databases: (Omit<DatabaseState, "chains"> & { chains?: DatabaseState["chains"] })[]) {
  sequence += 1;
  const state = {
    agent: AGENT,
    sequence,
    written: clock.now(),
    databases: databases.map((database) => ({ chains: [], ...database })),
  };
  await storage.put(stateKey(AGENT, sequence), writeAgentState(state, signingKey));
}

/** A state of an agent of version 1.2.0 or earlier, under the single key it writes over (docs/adr/0061). */
async function writesFirstLayout(...databases: Omit<DatabaseState, "chains">[]) {
  sequence += 1;
  const state = {
    agent: AGENT,
    sequence,
    written: clock.now(),
    databases: databases.map((database) => ({ chains: [], ...database })),
  };
  await storage.put(firstLayoutStateKey(AGENT), writeAgentState(state, signingKey));
}

const reached = (database: typeof ORDERS) => ({ database, retainedLogBytes: 0 });

/** An installation with its settings, and an agent of the version before with two protected databases. */
async function installed(mode: "sealed" | "manual" = "sealed"): Promise<void> {
  await createMasterKey(ada, await createAccountKey(ada));
  for (const [path, body] of [
    ["/api/settings/platform-access", { mode, panelUrl: mode === "manual" ? null : "https://panel.example.test" }],
    [
      "/api/settings/storage",
      {
        endpoint: "https://s3.example.test",
        region: "eu-west-1",
        bucket: "pitrus-test",
        prefix: "pitrus",
        pathStyle: true,
        accessKeyId: "access-key-of-the-test",
        secretAccessKey: "storage-secret-of-the-test-0123456789",
        retention: "lifecycle_rules",
      },
    ],
  ] as const) {
    expect((await ada.browser.put(path, body, await confirmed(ada))).status, path).toBe(204);
  }
  const at = clock.now().toISOString();
  const tool = app.get<Database>(TOOL_DATA);
  const own = platform.addDatabase({ name: "orders", mainPassword: Secret.of("main-password-of-the-test") });
  const other = platform.addDatabase({ name: "billing", mainPassword: Secret.of("main-password-of-the-test") });
  tool
    .insert(agents)
    .values({
      id: AGENT,
      resourceName: `pitrus-agent-${AGENT}`,
      serverRef: own.server,
      serverName: "",
      verifyingKey: signingKey.verifyingKey,
      image: FORMER,
      state: "installed",
      createdAt: at,
      updatedAt: at,
    })
    .run();
  for (const [id, database] of [
    [ORDERS, own],
    [BILLING, other],
  ] as const) {
    tool
      .insert(protectedDatabases)
      .values({
        id,
        agentId: AGENT,
        platformRef: database.ref,
        name: database.name,
        engine: "fake",
        version: "1",
        host: database.host,
        port: 5432,
        replicationUser: "pitrus",
        passwordGeneration: 1,
        state: "protected",
        createdAt: at,
        updatedAt: at,
      })
      .run();
  }
  await writes(reached(ORDERS), reached(BILLING));
}

async function handOver(): Promise<void> {
  expect((await ada.browser.post("/api/platform-key/handover", { key: PLATFORM_KEY })).status).toBe(200);
  const key = { key: signingKey.toText().reveal() };
  expect((await ada.browser.post(`/api/agents/${AGENT}/signing-key`, key)).status).toBe(200);
}

const ask = async () => ada.browser.post(`/api/agents/${AGENT}/update`, {}, await confirmed(ada));

async function plan(): Promise<string> {
  const response = await ask();
  expect(response.status, await response.clone().text()).toBe(201);
  return ((await response.json()) as { procedureId: string }).procedureId;
}

async function view(id: string): Promise<ProcedureView> {
  return (await (await ada.browser.get(`/api/procedures/${id}`)).json()) as ProcedureView;
}

async function act(id: string, what: "run" | "clean-up", automatic = false): Promise<ProcedureView> {
  const body = what === "run" ? { acknowledged: false, ...(automatic ? { automatic } : {}) } : {};
  const response = await ada.browser.post(`/api/procedures/${id}/${what}`, body);
  expect(response.status, await response.clone().text()).toBe(202);
  await app.get(ProceduresService).settled();
  return view(id);
}

async function agent(): Promise<AgentSummary | undefined> {
  return ((await (await ada.browser.get("/api/agents")).json()) as { agents: AgentSummary[] }).agents[0];
}

const running = () => [...platform.agents.values()].map(({ image, deployments }) => ({ image, deployments }));

describe("the update of an agent", () => {
  it("runs the new version, and ends once it took up every database", async () => {
    await installed();
    expect(await agent()).toMatchObject({ image: FORMER, updateTo: NEW, updating: null });
    expect(await code(await ada.browser.post(`/api/agents/${AGENT}/update`, {}))).toBe("confirmation_required");
    const id = await plan();
    expect(await agent()).toMatchObject({ image: FORMER, updateTo: NEW, updating: id });
    expect(await code(await ada.browser.post(`/api/procedures/${id}/run`, { acknowledged: false }))).toBe(
      "platform_key_needed",
    );
    await handOver();

    expect(await act(id, "run")).toMatchObject({
      kind: "update-agent",
      state: "waiting",
      detail: { step: "resumed", until: "resumed", phase: "run" },
      steps: ["deploy", "resumed"],
      finished: [{ id: "deploy" }],
      versions: { from: FORMER, to: NEW },
      goingBack: false,
      subject: { database: null, server: null },
    });
    expect(running()).toEqual([{ image: NEW, deployments: 1 }]);
    const settings: readonly TaskVariable[] = [...platform.agents.values()][0]?.settings ?? [];
    const databases = settings.find((variable) => variable.name === "PITRUS_DATABASES")?.value;
    expect(JSON.parse(databases as string)).toMatchObject([{ id: BILLING }, { id: ORDERS }]);

    // The former agent's last state is still the one there: the screen's own runs find the wait not over, and the
    // registry keeps the former version, which the jobs of a restore run meanwhile.
    expect(await act(id, "run", true)).toMatchObject({ state: "waiting" });
    await writes(reached(ORDERS));
    expect(await act(id, "run", true)).toMatchObject({ state: "waiting" });
    await writes(reached(ORDERS), { database: BILLING });
    expect(await act(id, "run", true)).toMatchObject({ state: "waiting" });
    expect(await agent()).toMatchObject({ image: FORMER });

    await writes(reached(ORDERS), reached(BILLING));
    expect(await act(id, "run", true)).toMatchObject({ state: "finished", goingBack: false });
    expect(await agent()).toMatchObject({ image: NEW, updateTo: null, updating: null });
    expect(running()).toEqual([{ image: NEW, deployments: 1 }]);
    expect(auditRows().find((row) => row.action === "procedure_planned")?.details).toEqual({
      procedureId: id,
      kind: "update-agent",
      agentId: AGENT,
      from: FORMER,
      to: NEW,
    });
    expect(await code(await ask())).toBe("agent_up_to_date");
  });

  it("goes back to the former version, on its own once the agent is there again", async () => {
    await installed();
    const id = await plan();
    await handOver();
    await act(id, "run");
    // The new agent writes, but never reaches one of the databases.
    await writes(reached(ORDERS), { database: BILLING });
    expect(await act(id, "run", true)).toMatchObject({ state: "waiting" });

    expect(await act(id, "clean-up")).toMatchObject({
      state: "waiting",
      detail: { step: "resumed-former", phase: "clean-up" },
      steps: ["deploy-former", "resumed-former"],
      finished: [{ id: "deploy-former" }],
      goingBack: true,
    });
    expect(running()).toEqual([{ image: FORMER, deployments: 2 }]);
    expect(await code(await ada.browser.post(`/api/procedures/${id}/run`, { acknowledged: false }))).toBe(
      "procedure_cleaning_up",
    );
    expect(await act(id, "run", true)).toMatchObject({ state: "waiting", goingBack: true });
    // Going back asks for the databases alone: one that stopped answering keeps nothing from ending.
    await writes(reached(ORDERS), { database: BILLING });
    expect(await act(id, "run", true)).toMatchObject({
      state: "cleaned-up",
      steps: ["deploy-former", "resumed-former"],
      finished: [{ id: "deploy-former" }, { id: "resumed-former" }],
      goingBack: true,
    });
    // The update is offered again, and nothing else changed.
    expect(await agent()).toMatchObject({ image: FORMER, state: "installed", updateTo: NEW, updating: null });
    expect(running()).toEqual([{ image: FORMER, deployments: 2 }]);
  });

  it("takes over from an agent that writes its state under the key of the first layout, and goes back to it", async () => {
    await installed();
    // The former version writes its state over one key (docs/adr/0061).
    await storage.delete(stateKey(AGENT, sequence));
    await writesFirstLayout(reached(ORDERS), reached(BILLING));
    const id = await plan();
    await handOver();
    expect(await act(id, "run")).toMatchObject({ state: "waiting" });
    // The new version continues its numbers under the new keys, and never reaches one of the databases.
    await writes(reached(ORDERS), { database: BILLING });
    expect(await act(id, "run", true)).toMatchObject({ state: "waiting" });
    expect(await act(id, "clean-up")).toMatchObject({ state: "waiting", goingBack: true });
    expect(await act(id, "run", true)).toMatchObject({ state: "waiting", goingBack: true });
    // The former version, back, writes over its key again, after the numbers of the new one: it is seen at once.
    await writesFirstLayout(reached(ORDERS), { database: BILLING });
    expect(await act(id, "run", true)).toMatchObject({ state: "cleaned-up", goingBack: true });
  });

  it("is given up before it ran without touching the agent", async () => {
    await installed();
    const id = await plan();
    expect(await act(id, "clean-up")).toMatchObject({
      state: "cleaned-up",
      goingBack: false,
      steps: ["deploy", "resumed"],
      finished: [],
    });
    expect(running()).toEqual([]);
    expect(await agent()).toMatchObject({ image: FORMER, updateTo: NEW, updating: null });
  });

  it("stops on a deployment the platform fails, and runs again from there", async () => {
    await installed();
    const id = await plan();
    await handOver();
    const open = platform.open.bind(platform);
    platform.open = (key) => {
      const session = open(key);
      session.apply = () => Promise.reject(new Error("no such image, and a secret-value"));
      return session;
    };
    expect(await act(id, "run")).toMatchObject({ state: "interrupted", detail: { phase: "run", error: "Error" } });
    expect(JSON.stringify(await view(id))).not.toContain("secret-value");
    platform.open = open;
    expect(await act(id, "run")).toMatchObject({ state: "waiting" });
    expect(running()).toEqual([{ image: NEW, deployments: 1 }]);
  });

  it("asks for every protected database, but not its log, when the former agent left no state", async () => {
    await installed();
    await storage.delete(stateKey(AGENT, sequence));
    const id = await plan();
    await handOver();
    expect(await act(id, "run")).toMatchObject({ state: "waiting" });
    await writes({ database: ORDERS });
    await act(id, "run", true);
    await writes({ database: ORDERS });
    expect(await act(id, "run", true)).toMatchObject({ state: "waiting" });
    await writes({ database: ORDERS }, { database: BILLING });
    expect(await act(id, "run", true)).toMatchObject({ state: "finished" });
  });

  it("keeps any other procedure off the agent, and waits for its turn", async () => {
    await installed();
    const id = await plan();
    const refused = await ada.browser.post(
      `/api/protections/${ORDERS}/deactivation`,
      { removeSettings: false },
      await confirmed(ada),
    );
    expect(await refused.json()).toEqual({ code: "agent_busy", procedureId: id });
    expect(await (await ask()).json()).toEqual({ code: "agent_busy", procedureId: id });
  });

  it("is refused for an agent that is not installed, or unknown", async () => {
    await installed();
    app.get<Database>(TOOL_DATA).update(agents).set({ state: "installing" }).run();
    expect(await agent()).toMatchObject({ updateTo: null });
    expect(await code(await ask())).toBe("agent_not_installed");
    expect(await code(await ada.browser.post("/api/agents/agent-2/update", {}, await confirmed(ada)))).toBe(
      "agent_not_found",
    );
  });

  it("has the person replace the image by hand, one step at a time", async () => {
    await installed("manual");
    const id = await plan();
    const key = { key: signingKey.toText().reveal() };
    expect((await ada.browser.post(`/api/agents/${AGENT}/signing-key`, key)).status).toBe(200);
    const report = async (step: string) => {
      const answer = { step, report: { outcome: {} } };
      expect((await ada.browser.post(`/api/procedures/${id}/answers`, answer)).status).toBe(204);
    };
    expect(await act(id, "run")).toMatchObject({
      state: "awaiting-person",
      pending: { kind: "apply", step: "deploy", message: "fake.replace-agent" },
    });
    await report("deploy");
    expect(await act(id, "run")).toMatchObject({ state: "waiting", detail: { step: "resumed" } });
    expect(await act(id, "clean-up")).toMatchObject({
      state: "awaiting-person",
      goingBack: true,
      pending: { kind: "apply", phase: "clean-up", step: "deploy-former", message: "fake.replace-agent" },
    });
    await report("deploy-former");
    expect(await act(id, "clean-up")).toMatchObject({ state: "waiting", detail: { step: "resumed-former" } });
    await writes(reached(ORDERS), reached(BILLING));
    expect(await act(id, "run", true)).toMatchObject({ state: "cleaned-up" });
  });
});
