import { agentId, certifyAgent, deriveCertificationKey, Secret, serverRef, SigningKey } from "@pitrus/core";
import { FakeEngine, FakePlatform, MemoryObjectStorage } from "@pitrus/core/testing";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import { agents, procedures, protectedDatabases } from "../database/schema.js";

import {
  type Admin,
  code,
  confirmed,
  createAccountKey,
  createMasterKey,
  firstAdmin,
  rescueCopyFor,
  sealTo,
} from "../keys/keys.test-support.js";
import { app, auditRows, clock, startServerWithPorts, stopServer } from "../server.test-support.js";
import type { ProcedurePorts } from "./ports.js";

// The agent of a server when the installation changes of mode (docs/adr/0027): the modes with a key know a server by
// the platform's reference, manual mode by the name the platform shows it under. The two are matched by the name when
// it points at one server, the person is asked when no agent is found but one may be on the server under another
// name, and nothing is matched on a name two servers or two agents carry. A read shows what it finds: the request that
// prepares a procedure writes a match or a renamed server, each to the audit log.

const PLATFORM_KEY = "platform-key-of-the-test-0123456789";
const NORTH = serverRef("s-north");

let platform: FakePlatform;
let ada: Admin;
let keys: {
  master: Awaited<ReturnType<typeof createMasterKey>>;
  account: Awaited<ReturnType<typeof createAccountKey>>;
};

beforeEach(async () => {
  const engine = new FakeEngine();
  platform = new FakePlatform({ engine, apiKey: Secret.of(PLATFORM_KEY) });
  const storage = new MemoryObjectStorage();
  const ports: ProcedurePorts = { platform: () => platform, engine, storage: () => storage };
  await startServerWithPorts(ports);
  ada = await firstAdmin();
  const account = await createAccountKey(ada);
  keys = { account, master: await createMasterKey(ada, account) };
  const saved = await ada.browser.put(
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
    await confirmed(ada),
  );
  expect(saved.status).toBe(204);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await stopServer();
});

/** Sets the mode of the platform access: with a key handed over, sealed or disposable, or by hand. */
async function mode(chosen: "sealed" | "disposable" | "manual"): Promise<void> {
  const body =
    chosen === "manual" ? { mode: "manual", panelUrl: null } : { mode: chosen, panelUrl: "https://panel.example.test" };
  expect((await ada.browser.put("/api/settings/platform-access", body, await confirmed(ada))).status).toBe(204);
  if (chosen !== "manual") {
    expect((await ada.browser.post("/api/platform-key/handover", { key: PLATFORM_KEY })).status).toBe(200);
  }
}

/** Plans the installation of an agent on a server, as the interface does: its answer. */
async function install(agent: string, server: string, serverName: string, otherServer?: boolean): Promise<Response> {
  const signingKey = SigningKey.generate();
  const certificate = certifyAgent(
    { agent: agentId(agent), signingKey: signingKey.verifyingKey, issued: clock.now() },
    deriveCertificationKey(keys.master.privateKey),
  );
  return ada.browser.post(
    "/api/agents",
    {
      agentId: agent,
      server,
      serverName,
      placeRef: null,
      verifyingKey: signingKey.verifyingKey,
      certificate: Buffer.from(certificate).toString("base64"),
      sealedCopies: { [ada.id]: await sealTo(keys.account.publicKey, signingKey.toText().reveal()) },
      rescueCopy: await rescueCopyFor(ada, agent, signingKey, keys.master.publicKey),
      heartbeatUrl: null,
      ...(otherServer === undefined ? {} : { otherServer }),
    },
    await confirmed(ada),
  );
}

interface Found {
  readonly ref: string;
  readonly agent: { readonly id: string } | null;
  readonly serverQuestion: readonly { readonly id: string; readonly serverName: string }[] | null;
  readonly serverAmbiguous: boolean;
  readonly protection: unknown;
}

/** What the platform key sees of a database, with the agent of its server. */
async function listed(ref: string): Promise<Found> {
  const response = await ada.browser.get("/api/platform/databases");
  expect(response.status).toBe(200);
  const found = ((await response.json()) as { databases: Found[] }).databases.find((item) => item.ref === ref);
  if (found === undefined) throw new Error("The database is not listed.");
  return found;
}

/** The database's details as the person enters them by hand, the server named as the platform shows it. */
function details(serverName: string, ref = "database-1") {
  return {
    ref,
    name: "orders",
    image: "fake-database:1",
    server: serverName,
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
}

/** What protecting a database by hand checks. */
async function byHand(serverName: string, ref?: string): Promise<Found> {
  const response = await ada.browser.post("/api/manual/databases/check", details(serverName, ref));
  expect(response.status).toBe(200);
  return (await response.json()) as Found;
}

/** Plans the protection of a database: by its reference with a key, from its details by hand. */
async function protect(ref: string | undefined, manual?: ReturnType<typeof details>): Promise<Response> {
  return ada.browser.post(
    "/api/protections",
    {
      ref: ref ?? manual?.ref,
      version: "1",
      restoreRiskAccepted: false,
      ...(manual === undefined ? {} : { manual: { details: manual, mainPassword: "main" } }),
    },
    await confirmed(ada),
  );
}

/** Plans the deactivation of a protected database. */
async function deactivate(id: string): Promise<Response> {
  return ada.browser.post(`/api/protections/${id}/deactivation`, { removeSettings: false }, await confirmed(ada));
}

const registry = () => app.get<Database>(DATABASE);

/** Stands for an installation that went to its end. */
function installed(agent: string): void {
  registry().update(agents).set({ state: "installed" }).where(eq(agents.id, agent)).run();
  registry().update(procedures).set({ state: "finished" }).where(eq(procedures.agentId, agent)).run();
}

/** Stands for an activation that went to its end. */
function protectedNow(id: string): void {
  registry().update(protectedDatabases).set({ state: "protected" }).where(eq(protectedDatabases.id, id)).run();
  registry().update(procedures).set({ state: "finished" }).where(eq(procedures.databaseId, id)).run();
}

const serverOf = (agent: string) =>
  registry().select({ ref: agents.serverRef, name: agents.serverName }).from(agents).where(eq(agents.id, agent)).get();

/** Answers the question of a server: it is this agent's. */
async function answer(agent: string, server: string | null, serverName: string): Promise<Response> {
  return ada.browser.post(`/api/agents/${agent}/server`, { server, serverName }, await confirmed(ada));
}

const matched = () => auditRows().filter((row) => row.action === "agent_server_matched");
const renamed = () => auditRows().filter((row) => row.action === "agent_server_renamed");

describe("the agent of a server installed by hand, seen with a key", () => {
  it("takes the platform's reference when a procedure is prepared, the name pointing at one server", async () => {
    const orders = platform.addDatabase({
      name: "orders",
      mainPassword: Secret.of("main"),
      server: NORTH,
      serverName: "north",
    });
    await mode("manual");
    expect((await install("agent-north", "by-name:north", "north")).status).toBe(201);
    // By hand, the same name finds it.
    expect((await byHand("north")).agent?.id).toBe("agent-north");

    await mode("sealed");
    // A read shows the agent its name points at, and writes nothing.
    expect((await listed(orders.ref)).agent?.id).toBe("agent-north");
    expect((await listed(orders.ref)).agent?.id).toBe("agent-north");
    expect(await code(await install("agent-second", NORTH, "north"))).toBe("agent_exists");
    expect(matched()).toEqual([]);
    expect(serverOf("agent-north")).toEqual({ ref: "by-name:north", name: "north" });
    // The protection, prepared with the key, matches it.
    installed("agent-north");
    expect((await protect(orders.ref)).status).toBe(201);
    expect(serverOf("agent-north")).toEqual({ ref: NORTH, name: "north" });
    expect(matched()).toMatchObject([{ accountId: ada.id, details: { agentId: "agent-north", automatic: true } }]);

    // Back by hand: the agent, now under the platform's reference, is found by its server's name.
    await mode("manual");
    expect((await byHand("north")).agent?.id).toBe("agent-north");
  });

  it("is matched by a procedure on it, or the procedure is refused before anything", async () => {
    platform.addDatabase({ name: "orders", mainPassword: Secret.of("main"), server: NORTH, serverName: "north" });
    await mode("manual");
    expect((await install("agent-north", "by-name:north", "north")).status).toBe(201);
    installed("agent-north");
    const planned = await protect(undefined, details("north"));
    expect(planned.status).toBe(201);
    const { databaseId } = (await planned.json()) as { databaseId: string };
    protectedNow(databaseId);

    // With a key, and no read first: the platform lists the name on two servers, the agent cannot be placed.
    await mode("sealed");
    platform.servers.set(serverRef("s-twin"), "north");
    expect(await code(await deactivate(databaseId))).toBe("agent_server_unmatched");
    expect(auditRows().filter((row) => row.action === "procedure_planned")).toHaveLength(2);
    // Once the name points at one server, the deactivation matches the agent first.
    platform.servers.delete(serverRef("s-twin"));
    expect((await deactivate(databaseId)).status).toBe(201);
    expect(serverOf("agent-north")?.ref).toBe(NORTH);
    expect(matched()).toMatchObject([{ details: { agentId: "agent-north", automatic: true } }]);
  });

  it("matches nothing while two servers carry the name", async () => {
    const orders = platform.addDatabase({
      name: "orders",
      mainPassword: Secret.of("main"),
      server: NORTH,
      serverName: "north",
    });
    platform.servers.set(serverRef("s-twin"), "north");
    await mode("manual");
    expect((await install("agent-north", "by-name:north", "north")).status).toBe(201);
    installed("agent-north");
    await mode("sealed");
    expect(await listed(orders.ref)).toMatchObject({ agent: null, serverQuestion: null, serverAmbiguous: true });
    expect(await code(await install("agent-second", NORTH, "north"))).toBe("server_ambiguous");
    expect(await code(await protect(orders.ref))).toBe("server_ambiguous");
    expect(matched()).toEqual([]);
  });

  it("asks the person about a server renamed since, and follows their answer", async () => {
    const orders = platform.addDatabase({
      name: "orders",
      mainPassword: Secret.of("main"),
      server: NORTH,
      serverName: "polar",
    });
    await mode("manual");
    expect((await install("agent-north", "by-name:north", "north")).status).toBe(201);
    await mode("sealed");
    expect(await listed(orders.ref)).toMatchObject({
      agent: null,
      serverQuestion: [{ id: "agent-north", serverName: "north" }],
      serverAmbiguous: false,
    });
    // Never a second agent unasked.
    expect(await code(await install("agent-second", NORTH, "polar"))).toBe("server_question");
    // Only an agent the question names, on a server a database is on.
    expect(await code(await answer("agent-north", "s-elsewhere", "polar"))).toBe("database_not_found");
    platform.addDatabase({
      name: "billing",
      mainPassword: Secret.of("main"),
      server: serverRef("s-south"),
      serverName: "south",
    });
    expect((await install("agent-south", "s-south", "south", true)).status).toBe(201);
    expect(await code(await answer("agent-south", NORTH, "polar"))).toBe("server_not_asked");
    expect((await answer("agent-north", NORTH, "polar")).status).toBe(204);
    expect(await listed(orders.ref)).toMatchObject({ agent: { id: "agent-north" }, serverQuestion: null });
    expect(matched()).toEqual([expect.objectContaining({ accountId: ada.id, details: { agentId: "agent-north" } })]);
    expect(await code(await answer("agent-north", NORTH, "polar"))).toBe("server_not_asked");
  });

  it("is not the person's to match when its name points at the server", async () => {
    platform.addDatabase({ name: "orders", mainPassword: Secret.of("main"), server: NORTH, serverName: "north" });
    await mode("manual");
    expect((await install("agent-north", "by-name:north", "north")).status).toBe(201);
    await mode("sealed");
    expect(await code(await answer("agent-north", NORTH, "north"))).toBe("server_not_asked");
    expect(matched()).toEqual([]);
  });

  it("installs a new agent once the person says the server is another one", async () => {
    const polar = platform.addDatabase({
      name: "orders",
      mainPassword: Secret.of("main"),
      server: serverRef("s-polar"),
      serverName: "polar",
    });
    await mode("manual");
    expect((await install("agent-north", "by-name:north", "north")).status).toBe(201);
    await mode("sealed");
    expect(await code(await install("agent-polar", "s-polar", "polar"))).toBe("server_question");
    expect((await install("agent-polar", "s-polar", "polar", true)).status).toBe(201);
    expect((await listed(polar.ref)).agent?.id).toBe("agent-polar");
  });

  it("refuses by hand a name an agent installed by hand and one installed with a key both answer to", async () => {
    const orders = platform.addDatabase({
      name: "orders",
      mainPassword: Secret.of("main"),
      server: serverRef("s-1"),
      serverName: "south",
    });
    await mode("manual");
    expect((await install("agent-hand", "by-name:north", "north")).status).toBe(201);
    await mode("sealed");
    expect(await code(await install("agent-key", "s-1", "south"))).toBe("server_question");
    expect((await install("agent-key", "s-1", "south", true)).status).toBe(201);
    // The platform renames the server north: the agent follows it when a procedure is prepared.
    platform.databases.set(orders.ref, { ...orders, serverName: "north" });
    installed("agent-key");
    expect(await code(await install("agent-third", "s-1", "north"))).toBe("agent_exists");
    expect(renamed()).toEqual([]);
    expect((await protect(orders.ref)).status).toBe(201);
    expect(serverOf("agent-key")).toEqual({ ref: "s-1", name: "north" });
    expect(renamed()).toMatchObject([{ accountId: ada.id, details: { agentId: "agent-key" } }]);

    // By hand, north is the agent installed by hand's server, and the agent installed with a key's: no guess.
    await mode("manual");
    expect(await byHand("north")).toMatchObject({ agent: null, serverAmbiguous: true });
    expect(await code(await install("agent-fourth", "by-name:north", "north"))).toBe("server_ambiguous");
  });
});

describe("the server of an agent installed by hand, for a procedure with a key", () => {
  it("stops a run before anything when the agent's name points at no single server", async () => {
    platform.addDatabase({ name: "orders", mainPassword: Secret.of("main"), server: NORTH, serverName: "north" });
    await mode("manual");
    const planned = await install("agent-north", "by-name:north", "north");
    const { procedureId } = (await planned.json()) as { procedureId: string };
    await mode("sealed");
    platform.servers.set(serverRef("s-twin"), "north");
    const run = () => ada.browser.post(`/api/procedures/${procedureId}/run`, { acknowledged: false });
    expect(await code(await run())).toBe("agent_server_unmatched");
    const view = (await (await ada.browser.get(`/api/procedures/${procedureId}`)).json()) as { state: string };
    expect(view.state).toBe("ready");
    expect(auditRows().filter((row) => row.action === "procedure_run")).toEqual([]);
    expect(serverOf("agent-north")?.ref).toBe("by-name:north");
    // Once the name points at one server, the run matches the agent first, then asks for what it needs next.
    platform.servers.delete(serverRef("s-twin"));
    expect(await code(await run())).toBe("signing_key_needed");
    expect(serverOf("agent-north")?.ref).toBe(NORTH);
    expect(matched()).toMatchObject([{ details: { agentId: "agent-north", automatic: true } }]);
  });

  it("is refused on a server its name points at that has another agent, and asked about on its own", async () => {
    await mode("manual");
    expect((await install("agent-hand", "by-name:north", "north")).status).toBe(201);
    installed("agent-hand");
    const planned = await protect(undefined, details("north"));
    const { databaseId } = (await planned.json()) as { databaseId: string };
    protectedNow(databaseId);
    // With a key, another server gets an agent of its own, then the platform shows it under the name north: it is not
    // the agent installed by hand's server.
    const taken = platform.addDatabase({
      name: "billing",
      mainPassword: Secret.of("main"),
      server: serverRef("s-1"),
      serverName: "south",
    });
    await mode("sealed");
    expect((await install("agent-key", "s-1", "south", true)).status).toBe(201);
    platform.databases.set(taken.ref, { ...taken, serverName: "north" });
    expect(await code(await deactivate(databaseId))).toBe("agent_server_unmatched");
    expect((await listed(taken.ref)).agent?.id).toBe("agent-key");
    // The agent installed by hand ran on a server now shown under another name: protecting a database of it asks.
    const polar = platform.addDatabase({
      name: "ledger",
      mainPassword: Secret.of("main"),
      server: serverRef("s-2"),
      serverName: "polar",
    });
    expect((await listed(polar.ref)).serverQuestion).toEqual([{ id: "agent-hand", serverName: "north" }]);
    expect((await answer("agent-hand", "s-2", "polar")).status).toBe(204);
    expect((await deactivate(databaseId)).status).toBe(201);
  });
});

describe("leaving the modes with a key", () => {
  it("has every agent follow the name its server is shown under now, so that by hand nothing is guessed", async () => {
    const orders = platform.addDatabase({
      name: "orders",
      mainPassword: Secret.of("main"),
      server: serverRef("s-1"),
      serverName: "south",
    });
    await mode("manual");
    expect((await install("agent-hand", "by-name:north", "north")).status).toBe(201);
    await mode("sealed");
    expect((await install("agent-key", "s-1", "south", true)).status).toBe(201);
    // The platform renames the server north; the list is read, which writes nothing.
    platform.databases.set(orders.ref, { ...orders, serverName: "north" });
    expect((await listed(orders.ref)).agent?.id).toBe("agent-key");
    expect(serverOf("agent-key")?.name).toBe("south");

    // Back by hand, the key still held as the mode changes: the agent's server is north now, as the agent installed
    // by hand's was named.
    await mode("manual");
    expect(serverOf("agent-key")).toEqual({ ref: "s-1", name: "north" });
    expect(renamed()).toMatchObject([{ accountId: ada.id, details: { agentId: "agent-key" } }]);
    expect(await byHand("north")).toMatchObject({ agent: null, serverAmbiguous: true });
    expect(await code(await install("agent-third", "by-name:north", "north"))).toBe("server_ambiguous");
    // Saving manual mode again reads nothing of the platform.
    await mode("manual");
    expect(renamed()).toHaveLength(1);
  });
});

describe("leaving the modes with a key when the platform fails", () => {
  for (const failure of ["does not answer", "refuses the key"] as const) {
    it(`goes to manual mode all the same when the platform ${failure}, every name kept`, async () => {
      const orders = platform.addDatabase({
        name: "orders",
        mainPassword: Secret.of("main"),
        server: serverRef("s-1"),
        serverName: "south",
      });
      await mode("sealed");
      expect((await install("agent-key", "s-1", "south")).status).toBe(201);
      platform.databases.set(orders.ref, { ...orders, serverName: "north" });
      const open = platform.open.bind(platform);
      vi.spyOn(platform, "open").mockImplementation((key) => {
        if (failure === "refuses the key") throw new Error("The fake platform refuses this key.");
        return { ...open(key), listServers: () => Promise.reject(new Error("The platform did not answer.")) };
      });

      await mode("manual");
      expect(serverOf("agent-key")).toEqual({ ref: "s-1", name: "south" });
      expect(renamed()).toEqual([]);
      expect(auditRows().filter((row) => row.action === "agent_server_names_unread")).toMatchObject([
        { accountId: ada.id, details: { reason: "platform_unreachable" } },
      ]);
    });
  }
});

describe("the agent of a server installed with a key, seen by hand", () => {
  it("is found under its server's name, and follows the person's answer for a renamed server", async () => {
    const orders = platform.addDatabase({
      name: "orders",
      mainPassword: Secret.of("main"),
      server: NORTH,
      serverName: "north",
    });
    await mode("sealed");
    expect((await install("agent-north", NORTH, " north ")).status).toBe(201);
    // The name is kept as the platform shows it.
    expect(serverOf("agent-north")).toEqual({ ref: NORTH, name: "north" });

    await mode("manual");
    expect((await byHand("north")).agent?.id).toBe("agent-north");
    // The person names the server as the platform shows it now: the agent may be on it.
    expect(await byHand("polar")).toMatchObject({
      agent: null,
      serverQuestion: [{ id: "agent-north", serverName: "north" }],
    });
    expect(await code(await install("agent-second", "by-name:polar", "polar"))).toBe("server_question");
    expect((await answer("agent-north", null, "polar")).status).toBe(204);
    expect((await byHand("polar")).agent?.id).toBe("agent-north");

    // With a key again, the agent kept the platform's reference: found, and its name follows the platform's once a
    // procedure is prepared.
    await mode("sealed");
    expect((await listed(orders.ref)).agent?.id).toBe("agent-north");
    expect(serverOf("agent-north")).toEqual({ ref: NORTH, name: "polar" });
    installed("agent-north");
    expect((await protect(orders.ref)).status).toBe(201);
    expect(serverOf("agent-north")).toEqual({ ref: NORTH, name: "north" });
    await mode("manual");
    expect((await byHand("north")).agent?.id).toBe("agent-north");
  });

  it("matches nothing by hand on a name two agents' servers had", async () => {
    platform.addDatabase({ name: "orders", mainPassword: Secret.of("main"), server: NORTH, serverName: "north" });
    platform.addDatabase({
      name: "billing",
      mainPassword: Secret.of("main"),
      server: serverRef("s-twin"),
      serverName: "north",
    });
    await mode("sealed");
    expect((await install("agent-north", NORTH, "north")).status).toBe(201);
    expect((await install("agent-twin", "s-twin", "north")).status).toBe(201);
    await mode("manual");
    expect(await byHand("north")).toMatchObject({ agent: null, serverAmbiguous: true });
    expect(await code(await install("agent-third", "by-name:north", "north"))).toBe("server_ambiguous");
  });
});

describe("the platform's own server", () => {
  it("has its agent found in both modes, and no agent the platform placed elsewhere is asked about", async () => {
    const own = platform.addDatabase({ name: "orders", mainPassword: Secret.of("main") });
    platform.addDatabase({ name: "billing", mainPassword: Secret.of("main"), server: NORTH, serverName: "north" });
    await mode("sealed");
    expect((await install("agent-north", NORTH, "north")).status).toBe(201);
    expect((await listed(own.ref)).serverQuestion).toBeNull();
    expect((await install("agent-own", FakePlatform.OWN_SERVER, "")).status).toBe(201);
    await mode("manual");
    expect((await byHand("")).agent?.id).toBe("agent-own");
  });

  it("is asked about while an agent installed by hand under a name may be on it", async () => {
    const own = platform.addDatabase({ name: "orders", mainPassword: Secret.of("main") });
    // The person typed the label the platform shows for its own server, rather than leaving the name empty.
    await mode("manual");
    expect((await install("agent-panel", "by-name:Platform Server", "Platform Server")).status).toBe(201);
    expect(await byHand("")).toMatchObject({
      agent: null,
      serverQuestion: [{ id: "agent-panel", serverName: "Platform Server" }],
    });
    expect(await code(await install("agent-own", FakePlatform.OWN_SERVER, ""))).toBe("server_question");

    await mode("sealed");
    expect((await listed(own.ref)).serverQuestion).toEqual([{ id: "agent-panel", serverName: "Platform Server" }]);
    expect(await code(await install("agent-own", FakePlatform.OWN_SERVER, ""))).toBe("server_question");
    expect((await answer("agent-panel", FakePlatform.OWN_SERVER, "")).status).toBe(204);
    expect((await listed(own.ref)).agent?.id).toBe("agent-panel");
    await mode("manual");
    expect((await byHand("")).agent?.id).toBe("agent-panel");
  });
});

describe("the database's reference", () => {
  it("is formed as the listing gives it, so that a database is protected once in either mode", async () => {
    const orders = platform.addDatabase({ name: "orders", mainPassword: Secret.of("main") });
    const billing = platform.addDatabase({ name: "billing", mainPassword: Secret.of("main") });
    await mode("manual");
    expect((await install("agent-own", FakePlatform.OWN_SERVER, "")).status).toBe(201);
    installed("agent-own");
    expect(await code(await ada.browser.post("/api/manual/databases/check", details("", "two words")))).toBe(
      "database_ref_invalid",
    );
    // The address of the database's page, pasted by hand.
    const page = `https://panel.example.test/databases/${orders.ref}?tab=general`;
    const planned = await protect(undefined, details("", page));
    expect(planned.status).toBe(201);
    protectedNow(((await planned.json()) as { databaseId: string }).databaseId);
    expect((await byHand("", orders.ref)).protection).not.toBeNull();

    // With a key, the database protected by hand is the one listed, and the other way round.
    await mode("sealed");
    expect((await listed(orders.ref)).protection).not.toBeNull();
    expect(await code(await protect(orders.ref))).toBe("database_protected");
    const keyed = await protect(billing.ref);
    expect(keyed.status).toBe(201);
    protectedNow(((await keyed.json()) as { databaseId: string }).databaseId);
    await mode("manual");
    expect(await code(await protect(undefined, details("", billing.ref)))).toBe("database_protected");
  });
});

describe("a database protected twice", () => {
  it.each(["sealed", "disposable", "manual"] as const)(
    "is refused in %s mode, under the same reference, another one, or another agent's server",
    async (chosen) => {
      const orders = platform.addDatabase({ name: "orders", mainPassword: Secret.of("main") });
      platform.addDatabase({ name: "billing", mainPassword: Secret.of("main"), server: NORTH, serverName: "north" });
      await mode(chosen);
      expect((await install("agent-own", FakePlatform.OWN_SERVER, "")).status).toBe(201);
      installed("agent-own");
      expect((await install("agent-north", chosen === "manual" ? "by-name:north" : NORTH, "north")).status).toBe(201);
      installed("agent-north");
      const again = async (ref: string, serverName = ""): Promise<Response> =>
        chosen === "manual" ? protect(undefined, details(serverName, ref)) : protect(ref);
      const first = await again(orders.ref);
      expect(first.status, await first.clone().text()).toBe(201);
      // Refused while its activation goes on, and once it is protected.
      expect(await code(await again(orders.ref))).toBe("database_protected");
      protectedNow(((await first.json()) as { databaseId: string }).databaseId);
      expect(await code(await again(orders.ref))).toBe("database_protected");
      if (chosen === "manual") {
        // The address of its page names it too, and so does another server's name: another agent's.
        expect(await code(await again(`https://panel.example.test/databases/${orders.ref}`))).toBe(
          "database_protected",
        );
        expect(await code(await again(orders.ref, "north"))).toBe("database_protected");
      }
      expect(
        registry()
          .select()
          .from(protectedDatabases)
          .all()
          .filter((row) => row.platformRef === orders.ref),
      ).toHaveLength(1);
    },
  );

  it("is refused to the second of two requests sent at once", async () => {
    const orders = platform.addDatabase({ name: "orders", mainPassword: Secret.of("main") });
    await mode("sealed");
    expect((await install("agent-own", FakePlatform.OWN_SERVER, "")).status).toBe(201);
    installed("agent-own");
    // Both read the database before either registers it: each saw it unprotected.
    const held: (() => void)[] = [];
    const open = platform.open.bind(platform);
    vi.spyOn(platform, "open").mockImplementation((key) => {
      const session = open(key);
      return {
        ...session,
        readDatabase: async (handle) => {
          await new Promise<void>((resolve) => {
            held.push(resolve);
            if (held.length === 2) for (const release of held) release();
          });
          return session.readDatabase(handle);
        },
      };
    });
    const answers = await Promise.all([protect(orders.ref), protect(orders.ref)]);
    expect(held).toHaveLength(2);
    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 409]);
    const refused = answers.find((answer) => answer.status !== 201);
    expect(refused === undefined ? undefined : await code(refused)).toBe("database_protected");
  });
});

describe("the platform's release", () => {
  it("is given with the databases, and one the adapter does not support is told, not refused", async () => {
    platform.addDatabase({ name: "orders", mainPassword: Secret.of("main") });
    await mode("sealed");
    const supported = (await (await ada.browser.get("/api/platform/databases")).json()) as { release: unknown };
    expect(supported.release).toEqual({ name: "fake-1", supported: true });
    platform.release = { name: "fake-0", supported: false };
    const response = await ada.browser.get("/api/platform/databases");
    expect(response.status).toBe(200);
    const listing = (await response.json()) as { release: unknown; databases: { name: string }[] };
    expect(listing.release).toEqual({ name: "fake-0", supported: false });
    expect(listing.databases.map((database) => database.name)).toEqual(["orders"]);
  });
});
