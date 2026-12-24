import { databaseRef, Secret } from "@pitrus/core";
import { FakeEngine, FakePlatform, MemoryObjectStorage } from "@pitrus/core/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import { agents, procedures, protectedDatabases, restoredDatabases } from "../database/schema.js";
import { code, confirmed, createAccountKey, firstAdmin, type Admin } from "../keys/keys.test-support.js";
import type { ProcedureView, RestoredView } from "../procedures/procedures.service.js";
import { app, auditRows, clock, startServerWithPorts, stopServer } from "../server.test-support.js";
import { followLabels } from "./labels.js";

// Two databases of the same name in two projects of the platform (docs/adr/0055): Pitrus tells them apart by their
// place, read again for the databases protected before it was kept, and followed when a project is renamed, as the name
// is; and it renames one on the platform (docs/adr/0056).

const PLATFORM_KEY = "platform-key-of-the-test-0123456789";
const AGENT = "agent-test1";

let engine: FakeEngine;
let platform: FakePlatform;
let ada: Admin;
let shop: string;
let blog: string;

/** A database already protected, as a version of Pitrus that kept no place left it. */
function protectedBefore(id: string, ref: string, host: string, state: "protected" | "abandoned" = "protected"): void {
  const at = clock.now().toISOString();
  tool()
    .insert(protectedDatabases)
    .values({
      id,
      agentId: AGENT,
      platformRef: ref,
      name: "database",
      engine: engine.name,
      version: "1",
      host,
      port: 5432,
      replicationUser: "pitrus",
      passwordGeneration: 1,
      state,
      createdAt: at,
      updatedAt: at,
    })
    .run();
}

beforeEach(async () => {
  engine = new FakeEngine();
  platform = new FakePlatform({ engine, apiKey: Secret.of(PLATFORM_KEY) });
  await startServerWithPorts({ platform: () => platform, engine, storage: () => new MemoryObjectStorage() });
  ada = await firstAdmin();
  await createAccountKey(ada);
  const saved = await ada.browser.put(
    "/api/settings/platform-access",
    { mode: "sealed", panelUrl: "https://panel.example.test" },
    await confirmed(ada),
  );
  expect(saved.status).toBe(204);
  const mainPassword = Secret.of("main-password-of-the-test");
  const first = platform.addDatabase({ name: "database", place: ["Shop", "production"], mainPassword });
  const second = platform.addDatabase({ name: "database", place: ["Blog", "production"], mainPassword });
  [shop, blog] = [first.ref, second.ref];
  const at = clock.now().toISOString();
  tool()
    .insert(agents)
    .values({
      id: AGENT,
      resourceName: "pitrus-agent-test1",
      serverRef: first.server,
      serverName: "",
      verifyingKey: "unused",
      image: "registry.test/pitrus/agent:1",
      state: "installed",
      createdAt: at,
      updatedAt: at,
    })
    .run();
  protectedBefore("db-shop", shop, "database-aaaaaa");
  protectedBefore("db-blog", blog, "database-bbbbbb");
});

afterEach(stopServer);

function tool(): Database {
  return app.get<Database>(DATABASE);
}

async function places(): Promise<Record<string, { place: readonly string[]; host: string }>> {
  const { databases } = (await (await ada.browser.get("/api/databases")).json()) as {
    databases: { id: string; place: string[]; host: string }[];
  };
  return Object.fromEntries(databases.map(({ id, place, host }) => [id, { place, host }]));
}

async function readPlatform(): Promise<void> {
  expect((await ada.browser.post("/api/platform-key/handover", { key: PLATFORM_KEY })).status).toBe(200);
  expect((await ada.browser.get("/api/platform/databases")).status).toBe(200);
}

/** Renames the project a database is in, as a person does on the platform. */
function moved(ref: string, place: readonly string[]): void {
  const found = platform.databases.get(databaseRef(ref));
  if (found === undefined) throw new Error("No such database.");
  platform.databases.set(found.ref, { ...found, place });
}

describe("the place of a protected database", () => {
  it("is unknown until the platform is read, its host name telling it apart, then read for each", async () => {
    expect(await places()).toEqual({
      "db-shop": { place: [], host: "database-aaaaaa" },
      "db-blog": { place: [], host: "database-bbbbbb" },
    });
    const before = auditRows().length;
    await readPlatform();
    expect(await places()).toEqual({
      "db-shop": { place: ["Shop", "production"], host: "database-aaaaaa" },
      "db-blog": { place: ["Blog", "production"], host: "database-bbbbbb" },
    });
    // A label: following it leaves nothing in the audit log but the key handed over.
    expect(
      auditRows()
        .slice(before)
        .map((row) => row.action),
    ).toEqual(["platform_key_handed_over"]);
  });

  it("follows a project renamed, and keeps the last one known when the platform no longer shows the database", async () => {
    await readPlatform();
    moved(shop, ["Store", "production"]);
    platform.databases.delete(databaseRef(blog));
    await readPlatform();
    expect(await places()).toMatchObject({
      "db-shop": { place: ["Store", "production"] },
      "db-blog": { place: ["Blog", "production"] },
    });
  });

  it("is not erased by a read that gives none, as in manual mode", async () => {
    await readPlatform();
    followLabels(tool(), [{ ref: shop, name: "", place: [] }]);
    expect((await places())["db-shop"]?.place).toEqual(["Shop", "production"]);
  });

  it("is that of each row of the same database, those abandoned included", async () => {
    protectedBefore("db-shop-before", shop, "database-aaaaaa", "abandoned");
    await readPlatform();
    expect((await places())["db-shop-before"]?.place).toEqual(["Shop", "production"]);
  });

  it("is kept when a database is protected", async () => {
    tool().delete(protectedDatabases).run();
    expect((await ada.browser.post("/api/platform-key/handover", { key: PLATFORM_KEY })).status).toBe(200);
    for (const ref of [shop, blog]) {
      const planned = await ada.browser.post(
        "/api/protections",
        { ref, version: "1", restoreRiskAccepted: false },
        await confirmed(ada),
      );
      expect(planned.status).toBe(201);
      const { procedureId } = (await planned.json()) as { procedureId: string };
      const view = (await (await ada.browser.get(`/api/procedures/${procedureId}`)).json()) as ProcedureView;
      const kept = tool().select().from(protectedDatabases).all().at(-1);
      expect(view.subject).toEqual({
        database: "database",
        place: kept?.place,
        host: kept?.host,
        server: null,
      });
      // One procedure at a time on an agent: this one is over before the next is planned.
      tool().update(procedures).set({ state: "finished" }).run();
    }
    expect(
      Object.values(await places())
        .map(({ place }) => place)
        .sort(),
    ).toEqual([
      ["Blog", "production"],
      ["Shop", "production"],
    ]);
  });

  it("names the original of a restored database, and of its procedures", async () => {
    await readPlatform();
    const at = clock.now().toISOString();
    tool()
      .insert(procedures)
      .values({
        id: "r1",
        kind: "restore",
        agentId: AGENT,
        databaseId: "db-blog",
        input: {},
        state: "finished",
        answers: {},
        createdAt: at,
        updatedAt: at,
      })
      .run();
    tool()
      .insert(restoredDatabases)
      .values({
        id: "r1",
        databaseId: "db-blog",
        name: "database-restored",
        target: at,
        state: "restored",
        createdAt: at,
        updatedAt: at,
      })
      .run();
    const { restored } = (await (await ada.browser.get("/api/restored")).json()) as { restored: RestoredView[] };
    expect(restored).toMatchObject([
      { databaseName: "database", databasePlace: ["Blog", "production"], databaseHost: "database-bbbbbb" },
    ]);
  });
});

async function names(): Promise<Record<string, string>> {
  const { databases } = (await (await ada.browser.get("/api/databases")).json()) as {
    databases: { id: string; name: string }[];
  };
  return Object.fromEntries(databases.map(({ id, name }) => [id, name]));
}

async function rename(id: string, name: unknown): Promise<Response> {
  return ada.browser.put(`/api/databases/${id}/name`, { name }, await confirmed(ada));
}

describe("the name of a protected database", () => {
  it("follows a database renamed on the platform, without a line in the audit log", async () => {
    await readPlatform();
    const found = platform.databases.get(databaseRef(shop));
    if (found === undefined) throw new Error("No such database.");
    found.name = "orders";
    const before = auditRows().length;
    expect((await ada.browser.get("/api/platform/databases")).status).toBe(200);
    expect(await names()).toEqual({ "db-shop": "orders", "db-blog": "database" });
    expect(auditRows()).toHaveLength(before);
  });

  it("is changed on the platform and in Pitrus, its host name kept, with a line in the audit log", async () => {
    await readPlatform();
    const host = platform.databases.get(databaseRef(shop))?.host;
    expect((await rename("db-shop", "  Orders of the shop ")).status).toBe(204);
    expect(platform.databases.get(databaseRef(shop))).toMatchObject({ name: "Orders of the shop", host, restarts: 0 });
    expect(platform.databases.get(databaseRef(blog))?.name).toBe("database");
    expect(await names()).toEqual({ "db-shop": "Orders of the shop", "db-blog": "database" });
    expect((await places())["db-shop"]?.place).toEqual(["Shop", "production"]);
    const last = auditRows().at(-1);
    expect(last?.action).toBe("database_renamed");
    expect(last?.details).toEqual({ databaseId: "db-shop", from: "database", to: "Orders of the shop" });
  });

  it("needs a confirmation, and the platform's key", async () => {
    const refused = await ada.browser.put("/api/databases/db-shop/name", { name: "orders" });
    expect(await code(refused)).toBe("confirmation_required");
    expect(await code(await rename("db-shop", "orders"))).toBe("platform_key_needed");
    expect(await names()).toEqual({ "db-shop": "database", "db-blog": "database" });
  });

  it("is not one of those Pitrus gives, nor one that hides a character or spreads over lines", async () => {
    await readPlatform();
    expect(await code(await rename("db-shop", "pitrus-restore-abc"))).toBe("name_reserved");
    for (const name of ["", "   ", "a".repeat(101), "two\nlines", "sho\u202Ep", "sho\u200Bp", 7]) {
      expect(await code(await rename("db-shop", name)), JSON.stringify(name)).toBe("invalid_request");
    }
    expect(platform.databases.get(databaseRef(shop))?.name).toBe("database");
  });

  it("stays when Pitrus restored the database, which it finds by its name, and the list says so", async () => {
    await readPlatform();
    const at = clock.now().toISOString();
    const row = { agentId: AGENT, databaseId: "db-blog", input: {}, answers: {}, createdAt: at, updatedAt: at };
    tool()
      .insert(procedures)
      .values({ ...row, id: "r1", kind: "restore", state: "finished" })
      .run();
    tool()
      .insert(restoredDatabases)
      .values({
        id: "r1",
        databaseId: "db-blog",
        name: "pitrus-restore-r1",
        platformRef: shop,
        target: at,
        state: "working",
        createdAt: at,
        updatedAt: at,
      })
      .run();
    const restored = platform.databases.get(databaseRef(shop));
    if (restored === undefined) throw new Error("No such database.");
    platform.databases.set(restored.ref, { ...restored, createdByPitrus: true });
    const { databases } = (await (await ada.browser.get("/api/databases")).json()) as {
      databases: { id: string; renamable: boolean }[];
    };
    expect(Object.fromEntries(databases.map(({ id, renamable }) => [id, renamable]))).toEqual({
      "db-shop": false,
      "db-blog": true,
    });
    expect(await code(await rename("db-shop", "orders"))).toBe("restored_not_renamed");
    expect(platform.databases.get(databaseRef(shop))?.name).toBe("database");
  });

  it("stays when the database is gone from the platform, no longer protected, or unknown", async () => {
    await readPlatform();
    platform.databases.delete(databaseRef(shop));
    expect(await code(await rename("db-shop", "orders"))).toBe("database_not_on_platform");
    tool().update(protectedDatabases).set({ state: "abandoned" }).run();
    expect(await code(await rename("db-blog", "orders"))).toBe("database_not_found");
    expect(await code(await rename("db-none", "orders"))).toBe("database_not_found");
    expect(await names()).toEqual({ "db-shop": "database", "db-blog": "database" });
  });

  it("is not changed in manual mode, where Pitrus has no access to the platform", async () => {
    const saved = await ada.browser.put(
      "/api/settings/platform-access",
      { mode: "manual", panelUrl: null },
      await confirmed(ada),
    );
    expect(saved.status).toBe(204);
    expect(await code(await rename("db-shop", "orders"))).toBe("manual_mode_not_supported");
  });
});
