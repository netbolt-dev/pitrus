import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants.js";
import { ModulesContainer } from "@nestjs/core";
import { deriveCertificationKey } from "@pitrus/core";
import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BROWSER_CHALLENGE_LIFETIME, BROWSER_PROOF_HEADER, BROWSER_PROOF_RULE } from "../security/browser-proof.js";
import { app, clock, newPasskey, startServer, startServerWith, stopServer } from "../server.test-support.js";
import { type ByBrowser, CONFIRMATION_RULE, type ConfirmationRule } from "./confirmations.js";
import { challengeFor, newSigningKey, proofOf, remembering, setSimple, setStrict } from "./key-opening.test-support.js";
import {
  code,
  confirmed,
  createAccountKey,
  createMasterKey,
  firstAdmin,
  sealTo,
  toolDataDump,
} from "./keys.test-support.js";

// The attacks on a browser that remembers the keys (docs/adr/0054): a copy of the disk, a session cookie copied to
// another computer, a signature replayed or moved to another request, a level lowered without a passkey. What each one
// still gives is written in docs/guides/security-model.md; the rest must be refused here.

beforeEach(startServer);
afterEach(stopServer);

/**
 * The gestures that the browser's signature confirms in place of the passkey: always, or only to fill an empty place,
 * as each step of the first visit does (docs/adr/0057). A route added to either is a decision.
 */
const BY_BROWSER = [
  "POST /api/agents",
  "POST /api/agents/:id/server",
  "POST /api/agents/:id/update",
  "POST /api/procedures/:id/copy-back",
  "POST /api/protections",
  "POST /api/restored/:id/repoint",
  "POST /api/restores",
  "POST /api/settings/alert-channel/trial",
  "POST /api/update",
  "PUT /api/databases/:id/name",
];
const TO_FILL = [
  "POST /api/account/recovery-codes",
  "POST /api/keys/master-key",
  "PUT /api/settings/alert-channel",
  "PUT /api/settings/platform-access",
  "PUT /api/settings/storage",
];

/** The routes of a session that do without the browser's signature. */
const WITHOUT_PROOF = [
  "POST /api/keys/confirm",
  "POST /api/keys/unlock/options",
  "POST /api/keys/unlock/password/options",
  "POST /api/keys/unlock/verify",
  "POST /api/session/challenge",
  "POST /api/sign-out",
];

/** The routes that write before any session. */
const WITHOUT_SESSION = /^POST \/api\/(?:setup|sign-in|invitations\/(?:check|options|verify|password))/u;

const STORAGE = {
  endpoint: "https://s3.example.test",
  region: "eu-west-1",
  bucket: "backups-for-tests",
  prefix: "pitrus",
  pathStyle: true,
  accessKeyId: "ACCESS-KEY-ID",
  secretAccessKey: "storage-secret-key-of-the-tests",
  retention: "lifecycle_rules",
};

interface Route {
  readonly name: string;
  readonly method: RequestMethod;
  readonly path: string;
  readonly confirmation: ConfirmationRule | undefined;
  readonly withoutProof: string | undefined;
}

/** The routes of a session that write, from the controllers the application registered. */
function writingRoutes(): Route[] {
  const route = (...parts: unknown[]) =>
    `/${parts
      .flatMap((part) => (typeof part === "string" ? part.split("/") : []))
      .filter(Boolean)
      .join("/")}`;
  const routes: Route[] = [];
  for (const module of app.get(ModulesContainer).values()) {
    for (const wrapper of module.controllers.values()) {
      const controller = wrapper.metatype as (new (...args: never[]) => unknown) | null;
      if (controller === null) continue;
      const prototype = controller.prototype as Record<string, unknown>;
      for (const handler of Object.getOwnPropertyNames(prototype).map((key) => prototype[key])) {
        if (typeof handler !== "function") continue;
        const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
        if (method === undefined || method === RequestMethod.GET) continue;
        const path = route(Reflect.getMetadata(PATH_METADATA, controller), Reflect.getMetadata(PATH_METADATA, handler));
        routes.push({
          name: `${RequestMethod[method]} ${path}`,
          method,
          path: path.replace(/:\w+/gu, "some-id"),
          confirmation: Reflect.getMetadata(CONFIRMATION_RULE, handler) as ConfirmationRule | undefined,
          withoutProof: Reflect.getMetadata(BROWSER_PROOF_RULE, handler) as string | undefined,
        });
      }
    }
  }
  return routes.filter((route) => !WITHOUT_SESSION.test(route.name));
}

type Sender = Awaited<ReturnType<typeof firstAdmin>>["browser"];

function call(browser: Sender, route: Route, headers: Record<string, string> = {}): Promise<Response> {
  if (route.method === RequestMethod.DELETE) return browser.delete(route.path, headers);
  if (route.method === RequestMethod.PUT) return browser.put(route.path, {}, headers);
  return browser.post(route.path, {}, headers);
}

/** An administrator whose keys are made, and the same one in a browser that remembers them. */
async function remembered() {
  const ada = await firstAdmin();
  const accountKey = await createAccountKey(ada);
  const master = await createMasterKey(ada, accountKey);
  await setSimple(ada);
  return { ada, accountKey, master, here: await remembering(ada) };
}

describe("a session cookie copied to another computer", () => {
  it("writes nothing: every route of the session wants the signature of the browser", async () => {
    const { here } = await remembered();
    const thief = here.browser.stolen();
    // The price of the simple level: the cookie alone still reads the lists.
    expect(await thief.signedIn()).toBe(true);
    const routes = writingRoutes();
    expect(routes.length).toBeGreaterThan(30);
    expect(
      routes
        .filter((route) => route.withoutProof !== undefined)
        .map((route) => route.name)
        .sort(),
    ).toEqual(WITHOUT_PROOF);
    for (const route of routes.filter(({ withoutProof }) => withoutProof === undefined)) {
      expect(await code(await call(thief, route)), route.name).toBe("browser_proof_required");
    }
  });

  it("opens no key, and binds no browser of the thief's without a passkey of the account", async () => {
    const { here } = await remembered();
    const thief = here.browser.stolen();
    expect(await code(await thief.post("/api/keys/reopen"))).toBe("browser_proof_required");
    const theirs = newSigningKey();
    const signed = proofOf(theirs.privateKey, {
      challenge: await challengeFor(thief),
      method: "POST",
      path: "/api/keys/reopen",
      body: {},
    });
    expect(await code(await thief.post("/api/keys/reopen", {}, signed))).toBe("browser_proof_required");

    const options = (await (
      await thief.post("/api/keys/unlock/options")
    ).json()) as PublicKeyCredentialRequestOptionsJSON;
    const bound = await thief.post("/api/keys/unlock/verify", {
      credential: newPasskey().authenticate(options),
      browserKey: theirs.publicKey,
    });
    expect(await code(bound)).toBe("unknown_passkey");
  });

  it("copied before the browser was bound, opens nothing any more", async () => {
    const ada = await firstAdmin();
    await createAccountKey(ada);
    await setSimple(ada);
    const thief = ada.browser.stolen();
    const options = (await (
      await ada.browser.post("/api/keys/unlock/options")
    ).json()) as PublicKeyCredentialRequestOptionsJSON;
    const bound = await ada.browser.post("/api/keys/unlock/verify", {
      credential: ada.passkey.authenticate(options),
      browserKey: newSigningKey().publicKey,
    });
    expect(((await bound.json()) as { vaultHalf: string }).vaultHalf).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(await ada.browser.signedIn()).toBe(true);
    expect(await thief.signedIn()).toBe(false);
  });
});

describe("the signature of the browser", () => {
  it("serves once, for one request, for a minute, in its own session", async () => {
    const { ada, here } = await remembered();
    const { privateKey } = here.browser.key;
    // The same cookies without the signing: what the network between them would carry.
    const wire = here.browser.stolen();
    const request = { method: "POST", path: "/api/keys/reopen", body: {} };

    const once = proofOf(privateKey, { challenge: await challengeFor(wire), ...request });
    expect((await wire.post(request.path, {}, once)).status).toBe(200);
    expect(await code(await wire.post(request.path, {}, once))).toBe("browser_proof_required");

    const signedFor = async (changed: object) =>
      proofOf(privateKey, { challenge: await challengeFor(wire), ...request, ...changed });
    for (const changed of [{ path: "/api/monitoring/check" }, { method: "PUT" }, { body: { other: 1 } }]) {
      expect(await code(await wire.post(request.path, {}, await signedFor(changed)))).toBe("browser_proof_required");
    }

    const late = await signedFor({});
    clock.advance(BROWSER_CHALLENGE_LIFETIME);
    expect(await code(await wire.post(request.path, {}, late))).toBe("browser_proof_required");

    const elsewhere = await remembering(ada);
    const foreign = proofOf(privateKey, { challenge: await challengeFor(elsewhere.browser.stolen()), ...request });
    expect(await code(await wire.post(request.path, {}, foreign))).toBe("browser_proof_required");

    const [challenge] = (await signedFor({}))[BROWSER_PROOF_HEADER]?.split(".") ?? [];
    for (const header of ["", ".", `${challenge ?? ""}.`, "no-dot", `${challenge ?? ""}.AAAA.BBBB`]) {
      const refused = await wire.post(request.path, {}, { [BROWSER_PROOF_HEADER]: header });
      expect(await code(refused), header).toBe("browser_proof_required");
    }
  });

  it("confirms only the gestures listed, which delete nothing and change no key", async () => {
    const { here } = await remembered();
    const guarded = writingRoutes().filter((route) => route.confirmation?.kind === "confirmed");
    const named = (byBrowser: ByBrowser) =>
      guarded
        .filter(({ confirmation }) => confirmation?.kind === "confirmed" && confirmation.byBrowser === byBrowser)
        .map((route) => route.name)
        .sort();
    expect(named("always")).toEqual(BY_BROWSER);
    expect(named("to_fill")).toEqual(TO_FILL);
    for (const route of guarded) {
      // The next test tries these with every place taken.
      if (TO_FILL.includes(route.name)) continue;
      const answered = await code(await call(here.browser, route));
      if (BY_BROWSER.includes(route.name)) {
        expect(answered, route.name).not.toBe("confirmation_required");
      } else {
        expect(answered, route.name).toBe("confirmation_required");
      }
    }
  });

  it("fills a place, and replaces nothing: each one taken wants the person", async () => {
    const { ada, here, accountKey, master } = await remembered();
    const key = "platform-key-of-the-tests";
    const sealed = { key, copies: { [ada.id]: await sealTo(accountKey.publicKey, key) } };
    const steps: Record<string, () => Promise<Response>> = {
      "POST /api/account/recovery-codes": () => here.browser.post("/api/account/recovery-codes"),
      "POST /api/keys/master-key": async () =>
        here.browser.post("/api/keys/master-key", {
          publicKey: master.publicKey,
          certificationKey: deriveCertificationKey(master.privateKey).verifyingKey,
          kept: true,
          copies: { [ada.id]: await sealTo(accountKey.publicKey, "master-key") },
        }),
      "PUT /api/settings/alert-channel": () =>
        here.browser.put("/api/settings/alert-channel", { format: "json", url: "https://hooks.example.test/a" }),
      "PUT /api/settings/platform-access": () =>
        here.browser.put("/api/settings/platform-access", {
          mode: "sealed",
          panelUrl: "https://panel.example.test",
          sealed,
        }),
      "PUT /api/settings/storage": () => here.browser.put("/api/settings/storage", STORAGE),
    };
    expect(Object.keys(steps).sort()).toEqual(TO_FILL);
    // The first settings, one by one, on the signature alone; the account and the master key are there already.
    for (const name of TO_FILL.filter((step) => step.startsWith("PUT"))) {
      expect((await steps[name]?.())?.status, name).toBe(204);
    }
    const before = toolDataDump();
    for (const [name, step] of Object.entries(steps)) {
      expect(await code(await step()), name).toBe(
        name === "POST /api/keys/master-key" ? "master_key_exists" : "confirmation_required",
      );
    }
    const settled = (dump: string) => dump.split("\n").filter((table) => /recovery|settings|sealed/u.test(table));
    expect(settled(toolDataDump())).toEqual(settled(before));
  });

  it("does not stand in for a confirmation that is wrong", async () => {
    const { here } = await remembered();
    const forged = await here.browser.post("/api/restores", {}, { "pitrus-confirmation": "made-up" });
    expect(await code(forged)).toBe("confirmation_required");
  });
});

describe("the level", () => {
  it("is not lowered, nor its duration made longer, without a passkey", async () => {
    const ada = await firstAdmin();
    await createAccountKey(ada);
    const simple = { keyOpening: { level: "simple", duration: "until_sign_out" } };
    expect(await code(await ada.browser.put("/api/settings/key-opening", simple))).toBe("confirmation_required");
    await setSimple(ada, "one_hour");
    const here = await remembering(ada);
    expect(await code(await here.browser.put("/api/settings/key-opening", simple))).toBe("confirmation_required");
  });

  it("made longer, opens again no session already over, whose half is gone", async () => {
    const ada = await firstAdmin();
    await createAccountKey(ada);
    await setSimple(ada, "one_hour");
    const shared = await remembering(ada);
    const { vaultHalf } = (await (await shared.browser.post("/api/keys/reopen")).json()) as { vaultHalf: string };
    clock.advance(48 * 3_600_000);
    const mine = await remembering(ada);
    expect(toolDataDump()).not.toContain(vaultHalf);
    await setSimple(mine, "until_sign_out");
    expect((await shared.browser.post("/api/keys/reopen")).status).toBe(401);
  });

  it("made shorter then longer, gives no session its first duration back", async () => {
    const ada = await firstAdmin();
    await createAccountKey(ada);
    await setSimple(ada);
    const shared = await remembering(ada);
    await setSimple(ada, "one_hour");
    await setSimple(ada, "until_sign_out");
    clock.advance(3_600_000);
    expect(await shared.browser.signedIn()).toBe(false);
  });

  it("made strict, closes every session whose browser remembers the keys, and forgets its half", async () => {
    const { ada, here } = await remembered();
    const elsewhere = await remembering(ada);
    await setStrict(here);
    expect(await elsewhere.browser.signedIn()).toBe(false);
    expect(await here.browser.signedIn()).toBe(true);
    const rows = JSON.parse(
      toolDataDump()
        .split("\n")
        .find((table) => table.includes("vault_half")) ?? "[]",
    ) as { vault_half: string | null }[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.vault_half === null)).toBe(true);
  });

  it("strict, binds no browser: the key it gives is ignored, and each gesture wants the passkey", async () => {
    const ada = await firstAdmin();
    await createAccountKey(ada);
    await setStrict(ada);
    const here = await remembering(ada);
    expect(await code(await here.browser.post("/api/keys/reopen"))).toBe("browser_not_remembered");
    expect(await code(await here.browser.post("/api/restores"))).toBe("confirmation_required");
  });
});

describe("a copy of the disk", () => {
  it("holds no account key, no master key and no session, only a half that opens nothing", async () => {
    const { accountKey, master, here } = await remembered();
    const reopened = (await (await here.browser.post("/api/keys/reopen")).json()) as { vaultHalf: string };
    const dump = toolDataDump();
    expect(dump).toContain(reopened.vaultHalf);
    expect(dump).toContain(here.browser.key.publicKey);
    expect(dump).not.toContain(accountKey.privateKey.reveal());
    expect(dump).not.toContain(master.privateKey.reveal());
    const { d = "" } = here.browser.key.privateKey.export({ format: "jwk" });
    expect(dump).not.toContain(d);
  });

  it("loses the half at the sign-out", async () => {
    const { here } = await remembered();
    const { vaultHalf } = (await (await here.browser.post("/api/keys/reopen")).json()) as { vaultHalf: string };
    expect((await here.browser.post("/api/sign-out")).status).toBe(204);
    expect(toolDataDump()).not.toContain(vaultHalf);
  });

  it("loses the half in the files too: neither the database nor its log keeps what the sign-out deleted", async () => {
    await stopServer();
    const folder = mkdtempSync(join(tmpdir(), "pitrus-half-"));
    const path = join(folder, "pitrus.sqlite");
    const onDisk = (text: string) =>
      [path, `${path}-wal`].some((file) => existsSync(file) && readFileSync(file).includes(text));
    try {
      await startServerWith(undefined, { databasePath: path });
      const { here } = await remembered();
      const { vaultHalf } = (await (await here.browser.post("/api/keys/reopen")).json()) as { vaultHalf: string };
      expect(onDisk(vaultHalf)).toBe(true);
      await here.browser.post("/api/sign-out");
      expect(onDisk(vaultHalf)).toBe(false);
    } finally {
      await stopServer();
      rmSync(folder, { recursive: true });
      await startServer();
    }
  });
});

describe("the change of the panel's address", () => {
  it("keeps the key only when the browser sealed it again for that address, confirmed by a passkey", async () => {
    const { ada, here } = await remembered();
    const access = { mode: "sealed", panelUrl: "https://panel.example.test" };
    const moved = { ...access, panelUrl: "https://other.example.test" };
    expect((await here.browser.put("/api/settings/platform-access", access)).status).toBe(204);
    const refused = await here.browser.put("/api/settings/platform-access", moved);
    expect(await code(refused)).toBe("confirmation_required");
    const sealed = { key: "platform-key-of-the-tests", copies: {} };
    const manual = { mode: "manual", panelUrl: null, sealed };
    expect(await code(await ada.browser.put("/api/settings/platform-access", manual, await confirmed(ada)))).toBe(
      "platform_key_not_used",
    );
    const none = await ada.browser.put("/api/settings/platform-access", { ...moved, sealed }, await confirmed(ada));
    expect(await code(none)).toBe("own_copy_missing");
  });
});
