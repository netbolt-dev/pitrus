import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import { agents, procedures, protectedDatabases } from "../database/schema.js";
import { code, confirmed, firstAdmin } from "../keys/keys.test-support.js";
import { app, auditRows, Browser, startServer, stopServer } from "../server.test-support.js";
import { SettingsService } from "../settings/settings.service.js";

// The registry through the API (docs/adr/0027): the agents and protected databases as the screens read them, and the
// heartbeat address of an agent, which goes in and never comes back out.

beforeEach(startServer);
afterEach(stopServer);

const AT = "2026-12-20T10:00:00.000Z";
const HEARTBEAT = "https://heartbeat.example.test/api/push/secret-token-0123?status=up";

function seed(): void {
  const database = app.get<Database>(DATABASE);
  database
    .insert(agents)
    .values([
      {
        id: "agent-2",
        resourceName: "pitrus-agent",
        serverName: "edge",
        serverRef: "server-edge",
        verifyingKey: "edge",
        image: "pitrus-agent:1",
        state: "installed",
        createdAt: AT,
        updatedAt: AT,
      },
      {
        id: "agent-1",
        resourceName: "pitrus-agent-old",
        serverName: "core",
        serverRef: "server-core",
        verifyingKey: "core",
        image: "pitrus-agent:1",
        state: "retired",
        createdAt: AT,
        updatedAt: AT,
      },
    ])
    .run();
  database
    .insert(protectedDatabases)
    .values({
      id: "orders-1",
      agentId: "agent-2",
      platformRef: "postgres-1",
      name: "orders",
      engine: "postgresql",
      version: "17.2",
      host: "orders-db",
      port: 5432,
      replicationUser: "pitrus",
      passwordGeneration: 1,
      state: "protected",
      createdAt: AT,
      updatedAt: AT,
    })
    .run();
}

describe("the registry", () => {
  it("lists the agents and the protected databases", async () => {
    const ada = await firstAdmin();
    seed();
    expect(await (await ada.browser.get("/api/agents")).json()).toEqual({
      agents: [
        {
          id: "agent-1",
          resourceName: "pitrus-agent-old",
          serverName: "core",
          state: "retired",
          image: "pitrus-agent:1",
          updateTo: null,
          updating: null,
          verifyingKey: "core",
          heartbeatSet: false,
          storageKey: null,
          databases: 0,
          createdAt: AT,
        },
        {
          id: "agent-2",
          resourceName: "pitrus-agent",
          serverName: "edge",
          state: "installed",
          image: "pitrus-agent:1",
          // Not the version the interface of the tests installs.
          updateTo: "registry.test/pitrus/agent:1",
          updating: null,
          verifyingKey: "edge",
          heartbeatSet: false,
          storageKey: null,
          databases: 1,
          createdAt: AT,
        },
      ],
    });
    expect(await (await ada.browser.get("/api/databases")).json()).toEqual({
      databases: [
        {
          id: "orders-1",
          name: "orders",
          place: [],
          host: "orders-db",
          engine: "postgresql",
          engineName: "PostgreSQL",
          version: "17.2",
          agentId: "agent-2",
          serverName: "edge",
          state: "protected",
          renamable: true,
          createdAt: AT,
          procedureId: null,
        },
      ],
    });
  });

  it("names the activation under way of a database, and no procedure once it is finished", async () => {
    const ada = await firstAdmin();
    seed();
    const database = app.get<Database>(DATABASE);
    const procedure = (id: string, state: "running" | "finished") => ({
      id,
      kind: "activate" as const,
      agentId: "agent-2",
      databaseId: "orders-1",
      input: {},
      state,
      answers: {},
      createdAt: AT,
      updatedAt: AT,
    });
    database.insert(procedures).values(procedure("activation-done", "finished")).run();
    database.update(protectedDatabases).set({ state: "activating" }).run();
    database.insert(procedures).values(procedure("activation-1", "running")).run();
    const listed = (await (await ada.browser.get("/api/databases")).json()) as {
      databases: { procedureId: string | null }[];
    };
    expect(listed.databases.map((item) => item.procedureId)).toEqual(["activation-1"]);
  });

  it("takes the heartbeat address of an agent with a confirmation, and never gives it back", async () => {
    const ada = await firstAdmin();
    seed();
    expect(await code(await ada.browser.put("/api/agents/agent-2/heartbeat", { url: HEARTBEAT }))).toBe(
      "confirmation_required",
    );
    expect(
      (await ada.browser.put("/api/agents/agent-2/heartbeat", { url: HEARTBEAT }, await confirmed(ada))).status,
    ).toBe(204);
    const shown = await (await ada.browser.get("/api/agents")).text();
    expect(shown).not.toContain("secret-token");
    expect(JSON.parse(shown)).toMatchObject({ agents: [{ id: "agent-1" }, { id: "agent-2", heartbeatSet: true }] });
    expect((await ada.browser.put("/api/agents/agent-2/heartbeat", { url: null }, await confirmed(ada))).status).toBe(
      204,
    );
    expect(JSON.stringify(auditRows())).not.toContain("secret-token");
    expect(
      auditRows()
        .filter((row) => row.action === "heartbeat_address_changed")
        .map((row) => row.details),
    ).toEqual([
      { agentId: "agent-2", set: true },
      { agentId: "agent-2", set: false },
    ]);
  });

  it("takes an agent's own key of the storage with a confirmation, and never gives its secret back", async () => {
    const ada = await firstAdmin();
    seed();
    const key = { accessKeyId: "agent-2-access", secretAccessKey: "agent-2-secret-of-the-storage" };
    expect(await code(await ada.browser.put("/api/agents/agent-2/storage-key", { key }))).toBe("confirmation_required");
    expect((await ada.browser.put("/api/agents/agent-2/storage-key", { key }, await confirmed(ada))).status).toBe(204);
    const shown = await (await ada.browser.get("/api/agents")).text();
    expect(shown).not.toContain(key.secretAccessKey);
    expect(JSON.parse(shown)).toMatchObject({
      agents: [{ id: "agent-1" }, { id: "agent-2", storageKey: key.accessKeyId }],
    });
    expect(
      (await ada.browser.put("/api/agents/agent-1/storage-key", { key }, await confirmed(ada))).status,
      "retired",
    ).toBe(404);
    expect(
      (
        await ada.browser.put(
          "/api/agents/agent-2/storage-key",
          { key: { accessKeyId: "a b", secretAccessKey: "s" } },
          await confirmed(ada),
        )
      ).status,
    ).toBe(400);
    expect((await ada.browser.put("/api/agents/agent-2/storage-key", { key: null }, await confirmed(ada))).status).toBe(
      204,
    );
    expect(JSON.stringify(auditRows())).not.toContain(key.secretAccessKey);
    expect(
      auditRows()
        .filter((row) => row.action === "agent_storage_key_changed")
        .map((row) => row.details),
    ).toEqual([
      { agentId: "agent-2", accessKeyId: key.accessKeyId },
      { agentId: "agent-2", accessKeyId: null },
    ]);
  });

  it("drops the agents' own keys when the storage goes to another bucket: they are limited to the old one", async () => {
    const ada = await firstAdmin();
    seed();
    const place = {
      endpoint: "https://s3.example.test",
      region: "test",
      bucket: "backups",
      prefix: "pitrus",
      pathStyle: true,
      accessKeyId: "interface",
      secretAccessKey: "secret-of-the-interface-key",
      retention: "lifecycle_rules",
    } as const;
    const actor = { account: { id: ada.id, name: "Ada" }, ipAddress: "127.0.0.1" };
    await app.get(SettingsService).setStorage(actor, place);
    const key = { accessKeyId: "agent-2-access", secretAccessKey: "agent-2-secret-of-the-storage" };
    expect((await ada.browser.put("/api/agents/agent-2/storage-key", { key }, await confirmed(ada))).status).toBe(204);
    await app.get(SettingsService).setStorage(actor, { ...place, prefix: "elsewhere" });
    expect(await (await ada.browser.get("/api/agents")).json()).toMatchObject({
      agents: [{ id: "agent-1" }, { id: "agent-2", storageKey: key.accessKeyId }],
    });
    await app.get(SettingsService).setStorage(actor, { ...place, bucket: "other-backups" });
    expect(await (await ada.browser.get("/api/agents")).json()).toMatchObject({
      agents: [{ id: "agent-1" }, { id: "agent-2", storageKey: null }],
    });
  });

  it("refuses a heartbeat address the rule refuses, and an agent retired or unknown", async () => {
    const ada = await firstAdmin();
    seed();
    const refused = [
      ["agent-2", "http://169.254.169.254/ping", "outbound_address_refused"],
      ["agent-2", "http://203.0.113.5/ping", "outbound_address_in_clear"],
      ["agent-2", "https://user:password@heartbeat.example.test/", "invalid_request"],
      ["agent-1", HEARTBEAT, "agent_not_found"],
      ["agent-9", HEARTBEAT, "agent_not_found"],
    ] as const;
    for (const [agent, url, expected] of refused) {
      expect(await code(await ada.browser.put(`/api/agents/${agent}/heartbeat`, { url }, await confirmed(ada)))).toBe(
        expected,
      );
    }
  });

  it("is behind a session", async () => {
    const anonymous = new Browser();
    expect((await anonymous.get("/api/agents")).status).toBe(401);
    expect((await anonymous.get("/api/databases")).status).toBe(401);
    expect((await anonymous.put("/api/agents/agent-2/heartbeat", { url: HEARTBEAT })).status).toBe(401);
  });
});
