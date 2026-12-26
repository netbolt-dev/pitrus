import { type OwnImageEnd, Secret } from "@pitrus/core";
import { FakePlatform } from "@pitrus/core/testing";
import { afterEach, describe, expect, it } from "vitest";

import type { Config } from "../config.js";
import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import { agents, procedures } from "../database/schema.js";
import { type Admin, code, confirmed, firstAdmin } from "../keys/keys.test-support.js";
import { app, auditRows, get, startServerWithUpdates, stopServer } from "../server.test-support.js";
import { ProceduresService } from "../procedures/procedures.service.js";
import type { Release } from "./releases.js";
import type { UpdateStatus } from "./update.service.js";

// The updates of Pitrus itself (docs/adr/0058), through the API: a fake registry, and a fake platform which runs the
// server's own service. The image of the version comes with it, and only that image is asked for.

const PLATFORM_KEY = "platform-key-of-the-tests";
const CONTAINER = "c0de00000001";
const image = (version: string) => `registry.test/pitrus/pitrus-server:${version}@sha256:${"a".repeat(64)}`;
const release = (version: string): Release => ({ version, image: image(version) });

let ada: Admin;
let platform: FakePlatform;
let own: { container: string; image: string };
/** What the registry answers next: a version, none, or a failure. */
let published: Release | undefined | Error;
let looks: number;

async function start(changes: Partial<Config> = {}, mode: "sealed" | "manual" = "sealed"): Promise<void> {
  platform = new FakePlatform({ apiKey: Secret.of(PLATFORM_KEY) });
  own = { container: CONTAINER, image: image("1.2.0") };
  platform.ownService = own;
  published = release("1.3.0");
  looks = 0;
  const latest = () => {
    looks += 1;
    return published instanceof Error ? Promise.reject(published) : Promise.resolve(published);
  };
  await startServerWithUpdates(platform, { latest, container: CONTAINER }, changes);
  ada = await firstAdmin();
  const panelUrl = mode === "manual" ? null : "https://panel.example.test";
  const access = await ada.browser.put("/api/settings/platform-access", { mode, panelUrl }, await confirmed(ada));
  expect(access.status).toBe(204);
}

afterEach(stopServer);

const handOver = async () => {
  expect((await ada.browser.post("/api/platform-key/handover", { key: PLATFORM_KEY })).status).toBe(200);
};
const status = async () => (await (await ada.browser.get("/api/update")).json()) as UpdateStatus;
const check = async () => (await (await ada.browser.post("/api/update/check")).json()) as UpdateStatus;
const update = async (version: string) => ada.browser.post("/api/update", { version }, await confirmed(ada));
const offered = async () =>
  ((await (await ada.browser.get("/api/installation")).json()) as { updateAvailable: string | null }).updateAvailable;
const updates = () =>
  auditRows()
    .filter(({ action }) => action.startsWith("update_"))
    .map(({ action, details }) => ({ action, details }));

/** Ends the update when the test says, as a deployment that takes its time. */
function endLater(): (end: OwnImageEnd | Error) => Promise<void> {
  let end: (value: OwnImageEnd | Error) => void = () => undefined;
  const given = new Promise<OwnImageEnd | Error>((resolve) => {
    end = resolve;
  });
  platform.ownImageEnd = async () => {
    const value = await given;
    if (value instanceof Error) throw value;
    return value;
  };
  return async (value) => {
    end(value);
    await expect.poll(async () => (await status()).run?.state).not.toBe("deploying");
  };
}

describe("the newest version", () => {
  it("is known once looked for, and told on every page when it comes after this one", async () => {
    await start();
    expect(await status()).toEqual({
      current: "1.2.0",
      latest: null,
      available: false,
      checkedAt: null,
      checkFailed: false,
      automatic: false,
      access: "sealed",
      run: null,
    } satisfies UpdateStatus);
    expect(await offered()).toBeNull();
    expect(await check()).toMatchObject({ latest: release("1.3.0"), available: true, checkFailed: false });
    expect(await offered()).toBe("1.3.0");
  });

  it.each(["1.2.0", "1.1.0"])("offers nothing when it is %s, this one or an older one", async (version) => {
    await start();
    published = release(version);
    expect(await check()).toMatchObject({ latest: release(version), available: false });
    expect(await offered()).toBeNull();
  });

  it("stays as last read when the registry does not answer, which the page tells", async () => {
    await start();
    await check();
    published = new Error("https://registry.test answered nothing");
    expect(await check()).toMatchObject({ latest: release("1.3.0"), available: true, checkFailed: true });
    published = release("1.4.0");
    expect(await check()).toMatchObject({ latest: release("1.4.0"), checkFailed: false });
  });

  it("is looked for by the server itself, unless it is turned off or built from sources", async () => {
    await start({ updateCheckEvery: 20 });
    await expect.poll(offered).toBe("1.3.0");
    published = release("1.4.0");
    await expect.poll(offered).toBe("1.4.0");
    await stopServer();
    await start({ updateCheckEvery: 20, version: undefined });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(looks).toBe(0);
    expect(await check()).toMatchObject({ current: null, latest: release("1.3.0"), available: false });
    expect(await code(await update("1.3.0"))).toBe("update_not_available");
  });

  it("is told to administrators alone", async () => {
    await start();
    expect((await get("/api/update")).status).toBe(401);
  });
});

describe("an update", () => {
  it("has the platform run the version's image in place of this one, with a line in the audit log", async () => {
    await start();
    await check();
    await handOver();
    const asked = await update("1.3.0");
    expect(asked.status).toBe(202);
    expect(((await asked.json()) as UpdateStatus).run).toEqual({ version: "1.3.0", state: "deploying" });
    expect(own.image).toBe(image("1.3.0"));
    expect(updates()).toEqual([{ action: "update_started", details: { from: "1.2.0", to: "1.3.0" } }]);
    expect(await code(await update("1.3.0"))).toBe("update_running");
  });

  it("needs a confirmation, and the platform's key", async () => {
    await start();
    await check();
    expect(await code(await ada.browser.post("/api/update", { version: "1.3.0" }))).toBe("confirmation_required");
    expect(await code(await update("1.3.0"))).toBe("platform_key_needed");
    expect(own.image).toBe(image("1.2.0"));
  });

  it("installs only the version the person read, never one published since nor an older one", async () => {
    await start();
    await handOver();
    expect(await code(await update("1.3.0"))).toBe("update_not_available");
    await check();
    for (const other of ["1.4.0", "1.1.0", "1.3.0@sha256:0"]) {
      expect(await code(await update(other)), other).toBe("update_not_available");
    }
    expect(own.image).toBe(image("1.2.0"));
    expect(updates()).toEqual([]);
  });

  it.each([
    ["the key does not see its service", "unseen", "update_service_unseen"],
    ["the platform holds no file to change", "not-editable", "update_not_editable"],
    ["the platform kept the former file", "not-taken", "update_not_taken"],
  ] as const)("changes nothing when %s, and can be asked again", async (_why, refusal, expected) => {
    await start();
    await check();
    await handOver();
    platform.ownImageRefusal = refusal;
    expect(await code(await update("1.3.0"))).toBe(expected);
    expect(await status()).toMatchObject({ available: true, run: null });
    expect(updates()).toEqual([]);
    platform.ownImageRefusal = undefined;
    expect((await update("1.3.0")).status).toBe(202);
  });

  it("is not made with a key by hand", async () => {
    await start({}, "manual");
    expect(await check()).toMatchObject({ available: true, access: "manual" });
    expect(await code(await update("1.3.0"))).toBe("manual_mode_not_supported");
  });

  it.each([
    ["the deployment failed", "failed", "failed"],
    ["the platform said it was done, this server still there", "deployed", "stuck"],
    ["it did not end in time", "late", "stuck"],
    ["the platform stopped answering", new Error("https://panel.example.test: no answer"), "stuck"],
  ] as const)("is told unfinished when %s, and can be asked again", async (_why, end, state) => {
    await start();
    await check();
    await handOver();
    const finish = endLater();
    expect((await update("1.3.0")).status).toBe(202);
    await finish(end);
    expect((await status()).run).toEqual({ version: "1.3.0", state });
    expect(updates().at(-1)).toEqual({ action: "update_failed", details: { to: "1.3.0" } });
    expect((await update("1.3.0")).status).toBe(202);
  });

  it("is refused while a procedure runs, and refuses to run one until it ends", async () => {
    await start();
    await check();
    await handOver();
    // A run held in the service, as one that a step keeps busy.
    const { runs } = app.get<{ runs: Map<string, Promise<void>> }>(ProceduresService);
    runs.set("p1", Promise.resolve());
    expect(await code(await update("1.3.0"))).toBe("update_procedure_running");
    runs.delete("p1");

    const at = new Date().toISOString();
    const tool = app.get<Database>(DATABASE);
    tool
      .insert(agents)
      .values({
        id: "agent-test1",
        resourceName: "pitrus-agent-test1",
        serverRef: "server",
        serverName: "",
        verifyingKey: "unused",
        image: "registry.test/pitrus/agent:1",
        state: "installed",
        createdAt: at,
        updatedAt: at,
      })
      .run();
    tool
      .insert(procedures)
      .values({
        id: "p2",
        kind: "install-agent",
        agentId: "agent-test1",
        input: {},
        state: "finished",
        answers: {},
        createdAt: at,
        updatedAt: at,
      })
      .run();
    const run = async () => code(await ada.browser.post("/api/procedures/p2/run", { acknowledged: false }));
    const finish = endLater();
    expect((await update("1.3.0")).status).toBe(202);
    expect(await run()).toBe("update_running");
    await finish("failed");
    // Back to what it answers without an update: this one has nothing left to do.
    expect(await run()).toBe("procedure_finished");
  });
});
