import { ageStreamEncryption, parsePublicKey } from "@pitrus/core";
import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import { settings } from "../database/schema.js";
import { SESSION_IDLE_TIMEOUT } from "../security/sessions.service.js";
import {
  app,
  auditRows,
  Browser,
  clock,
  newPasskey,
  SETUP_TOKEN,
  startServer,
  stopServer,
} from "../server.test-support.js";
import { CONFIRMATION_HEADER } from "./confirmations.js";
import { KEY_OPENING_LIFETIMES } from "./key-opening.js";
import { newSigningKey, remembering, RememberingBrowser, setSimple } from "./key-opening.test-support.js";
import {
  type Admin,
  code,
  confirmed,
  createAccountKey,
  createMasterKey,
  firstAdmin,
  prfCopy,
  sealTo,
} from "./keys.test-support.js";

// How often Pitrus asks for the keys (docs/adr/0054): at each gesture, the strict level, or at the sign-in, the simple
// one. The attacks are in key-opening.attacks.test.ts.

beforeEach(startServer);
afterEach(stopServer);

const HOUR = 3_600_000;
const HALF = /^[A-Za-z0-9_-]{43}$/u;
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

const installation = async (browser: Browser) =>
  (await (await browser.get("/api/installation")).json()) as { keyOpening: unknown; remembered: boolean };
const signInOptions = async (browser: Browser) =>
  (await (await browser.post("/api/sign-in/options")).json()) as PublicKeyCredentialRequestOptionsJSON;
const actions = () => auditRows().map((row) => row.action);

describe("an installation that never chose", () => {
  it("is strict: one that Pitrus updates asks for the passkey as before", async () => {
    const ada = await firstAdmin();
    await createAccountKey(ada);
    expect(await installation(ada.browser)).toMatchObject({ keyOpening: { level: "strict" }, remembered: false });
    // The sign-in asks nothing more of the passkey, and gives no sealed key.
    expect((await signInOptions(new Browser())).extensions).toBeUndefined();
    const response = await new RememberingBrowser().signInWithPasskey(ada.passkey);
    expect(await response.json()).toMatchObject({ vaultHalf: null, keys: null });
  });

  it("stays strict when its setting cannot be read", async () => {
    const ada = await firstAdmin();
    app
      .get<Database>(DATABASE)
      .insert(settings)
      .values({ name: "key_opening", value: { level: "simple", duration: "forever" }, updatedAt: "" })
      .run();
    expect(await installation(ada.browser)).toMatchObject({ keyOpening: { level: "strict" } });
  });
});

describe("the simple level", () => {
  it("opens the keys at the sign-in, then again on the signature of the browser", async () => {
    const ada = await firstAdmin();
    const accountKey = await createAccountKey(ada);
    await createMasterKey(ada, accountKey);
    await setSimple(ada);
    expect((await signInOptions(new Browser())).extensions).toEqual({ prf: {} });

    const browser = new RememberingBrowser();
    const signedIn = (await (await browser.signInWithPasskey(ada.passkey)).json()) as {
      vaultHalf: string;
      keys: Record<string, unknown>;
    };
    expect(signedIn.vaultHalf).toMatch(HALF);
    expect(signedIn.keys).toMatchObject({
      credentialId: ada.passkey.id.toString("base64url"),
      publicKey: accountKey.publicKey,
      passkeyCopy: { format: "pitrus-sealed-key" },
      passphraseCopy: null,
      signingKeys: {},
      withoutRescueCopy: null,
    });
    expect(await installation(browser)).toMatchObject({
      keyOpening: { level: "simple", duration: "until_sign_out" },
      remembered: true,
    });

    const reopened = (await (await browser.post("/api/keys/reopen")).json()) as Record<string, unknown>;
    expect(reopened).toEqual({
      vaultHalf: signedIn.vaultHalf,
      publicKey: accountKey.publicKey,
      masterKey: signedIn.keys.masterKey,
      platformKey: null,
      signingKeys: {},
      withoutRescueCopy: null,
    });
    const unlocks = auditRows().filter((row) => row.action === "keys_unlocked");
    expect(unlocks.map((row) => row.details)).toEqual([{}, { remembered: true }]);
  });

  it("without the key of a browser, opens a short session that asks for the passkey", async () => {
    const ada = await firstAdmin();
    await createAccountKey(ada);
    await setSimple(ada);
    const browser = new Browser();
    expect(await (await browser.signInWithPasskey(ada.passkey)).json()).toMatchObject({ vaultHalf: null, keys: null });
    expect(await code(await browser.post("/api/restores"))).toBe("confirmation_required");
    clock.advance(SESSION_IDLE_TIMEOUT);
    expect(await browser.signedIn()).toBe(false);
  });

  it("refuses a key that is no point of the curve", async () => {
    const ada = await firstAdmin();
    await setSimple(ada);
    const browser = new Browser();
    const options = await signInOptions(browser);
    const response = await browser.post("/api/sign-in/verify", {
      credential: ada.passkey.authenticate(options),
      browserKey: Buffer.concat([Buffer.of(4), Buffer.alloc(64, 1)]).toString("base64url"),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ code: "invalid_request", field: "browserKey" });
  });

  it.each([
    ["one_hour", 1],
    ["eight_hours", 8],
    ["one_day", 24],
    ["until_sign_out", 30 * 24],
  ] as const)("remembers for the duration %s, however active or idle", async (duration, hours) => {
    const ada = await firstAdmin();
    await createAccountKey(ada);
    await setSimple(ada, duration);
    const { browser } = await remembering(ada);
    expect(KEY_OPENING_LIFETIMES[duration]).toBe(hours * HOUR);
    clock.advance(hours * HOUR - 60_000);
    expect(await browser.signedIn()).toBe(true);
    clock.advance(60_000);
    expect(await browser.signedIn()).toBe(false);
  });

  it("applies a shorter duration to the sessions already open", async () => {
    const ada = await firstAdmin();
    await createAccountKey(ada);
    await setSimple(ada);
    const { browser } = await remembering(ada);
    clock.advance(2 * HOUR - 60_000);
    expect(await browser.signedIn()).toBe(true);
    await setSimple(ada, "one_hour");
    expect(await browser.signedIn()).toBe(false);
    expect(await ada.browser.signedIn()).toBe(true);
  });

  it("keeps the keys handed over for a procedure when an unlock binds the browser", async () => {
    const ada = await firstAdmin();
    await createAccountKey(ada);
    const access = { mode: "disposable", panelUrl: "https://panel.example.test" };
    await ada.browser.put("/api/settings/platform-access", access, await confirmed(ada));
    await setSimple(ada);
    await ada.browser.post("/api/platform-key/handover", { key: "a-disposable-key-of-the-platform" });
    const held = async () => await (await ada.browser.get("/api/platform-key")).json();
    const before = await held();
    expect(before).toMatchObject({ held: true });
    const options = await (await ada.browser.post("/api/keys/unlock/options")).json();
    const unlocked = await ada.browser.post("/api/keys/unlock/verify", {
      credential: ada.passkey.authenticate(options as PublicKeyCredentialRequestOptionsJSON),
      browserKey: newSigningKey().publicKey,
    });
    expect(unlocked.status).toBe(200);
    // For the time it had left, not for fifteen minutes more.
    expect(await held()).toEqual(before);
  });

  it("plans a restore on the signature alone, as far as the strict level does after the passkey", async () => {
    const ada = await firstAdmin();
    await createAccountKey(ada);
    await setSimple(ada);
    const { browser } = await remembering(ada);
    const body = { databaseId: "db-none", target: "2026-12-19T09:00:00.000Z", image: null };
    const simple = await browser.post("/api/restores", body);
    const strict = await ada.browser.post("/api/restores", body, await confirmed(ada));
    expect(simple.status).toBe(strict.status);
    expect(await simple.json()).toEqual(await strict.json());
  });
});

describe("the first visit", () => {
  /** The first administrator as the interface leads them: one passkey for the account and its key. */
  async function created(): Promise<Admin & { readonly publicKey: string }> {
    const browser = new Browser();
    const passkey = newPasskey();
    const response = await browser.register("/api/setup", { setupToken: SETUP_TOKEN, name: "Ada" }, passkey);
    const { account, confirmation } = (await response.json()) as { account: { id: string }; confirmation: string };
    const pair = await ageStreamEncryption.generateKeyPair();
    const copy = { method: "passkey", credentialId: passkey.id.toString("base64url"), sealed: prfCopy() };
    const body = { publicKey: pair.publicKey, copy };
    const header = { [CONFIRMATION_HEADER]: confirmation };
    expect((await browser.post("/api/keys/account-key", body, header)).status).toBe(204);
    // Used once, as any confirmation.
    expect(await code(await browser.post("/api/keys/account-key", body, header))).toBe("confirmation_required");
    return { browser, passkey, id: account.id, publicKey: pair.publicKey };
  }

  const first = (changes: object = {}) => ({
    platformAccess: { mode: "sealed", panelUrl: "https://panel.example.test" },
    storage: STORAGE,
    alertChannel: null,
    keyOpening: { level: "simple", duration: "until_sign_out" },
    ...changes,
  });

  it("creates the account key with the passkey just made, then saves every setting under one confirmation", async () => {
    const ada = await created();
    const copies = { [ada.id]: await sealTo(parsePublicKey(ada.publicKey), "platform-key") };
    const key = newSigningKey();
    const body = first({
      platformAccess: { mode: "sealed", panelUrl: "https://panel.example.test", copies },
      alertChannel: { format: "discord", url: "https://hooks.example.test/secret-path" },
      browserKey: key.publicKey,
    });
    const response = await ada.browser.post("/api/settings/first", body, await confirmed(ada));
    expect(response.status).toBe(200);
    expect(((await response.json()) as { vaultHalf: string }).vaultHalf).toMatch(HALF);
    expect(response.headers.get("set-cookie")).toMatch(/Max-Age=2592000/u);

    expect(await installation(ada.browser)).toMatchObject({ remembered: true, keyOpening: body.keyOpening });
    const shown = await (await ada.browser.get("/api/settings")).text();
    expect(JSON.parse(shown)).toMatchObject({
      platformAccess: { mode: "sealed", panelUrl: "https://panel.example.test" },
      storage: { bucket: STORAGE.bucket, keepDays: 30, secretAccessKeySet: true },
      alertChannel: { format: "discord", urlSet: true },
    });
    expect(shown).not.toContain("secret-path");
    expect(shown).not.toContain(STORAGE.secretAccessKey);
    expect(await (await ada.browser.get("/api/keys")).json()).toMatchObject({ platformKeySealed: true });
    expect(actions()).toEqual(
      expect.arrayContaining([
        "platform_access_changed",
        "platform_key_sealed",
        "storage_changed",
        "alert_channel_changed",
        "key_opening_changed",
      ]),
    );
    expect(JSON.stringify(auditRows())).not.toContain("secret-path");
  });

  it("saves nothing when one part is refused, and names that part", async () => {
    const ada = await created();
    for (const [changes, refused] of [
      [
        { platformAccess: { mode: "sealed", panelUrl: "https://127.0.0.1" } },
        { code: "outbound_address_refused", field: "platformAccess" },
      ],
      [
        { storage: { ...STORAGE, endpoint: "https://127.0.0.1" } },
        { code: "outbound_address_refused", field: "storage" },
      ],
      [
        { alertChannel: { format: "json", url: "https://127.0.0.1" } },
        { code: "outbound_address_refused", field: "alertChannel" },
      ],
      [{ storage: { ...STORAGE, secretAccessKey: undefined } }, { code: "storage_secret_missing", field: "storage" }],
    ] as const) {
      const response = await ada.browser.post("/api/settings/first", first(changes), await confirmed(ada));
      expect(await response.json()).toEqual(refused);
    }
    const copies = {
      "account-unknown": await sealTo((await ageStreamEncryption.generateKeyPair()).publicKey, "platform-key"),
    };
    const unknown = first({ platformAccess: { mode: "sealed", panelUrl: "https://panel.example.test", copies } });
    expect((await ada.browser.post("/api/settings/first", unknown, await confirmed(ada))).status).toBe(400);
    expect(await (await ada.browser.get("/api/settings")).json()).toMatchObject({
      platformAccess: null,
      storage: null,
      alertChannel: null,
      keyOpening: { level: "strict" },
    });
    expect(actions()).not.toContain("storage_changed");
  });

  it("is saved once: an installation already set keeps its settings", async () => {
    const ada = await created();
    const strict = first({ keyOpening: { level: "strict" } });
    expect((await ada.browser.post("/api/settings/first", strict, await confirmed(ada))).status).toBe(200);
    expect(await code(await ada.browser.post("/api/settings/first", first(), await confirmed(ada)))).toBe(
      "settings_done",
    );
    expect(await installation(ada.browser)).toMatchObject({ keyOpening: { level: "strict" }, remembered: false });
  });
});

describe("a new address of the panel", () => {
  it("forgets the key, unless the browser sealed it again for that address", async () => {
    const ada = await firstAdmin();
    const accountKey = await createAccountKey(ada);
    const copies = { [ada.id]: await sealTo(accountKey.publicKey, "platform-key") };
    const put = async (body: object) =>
      (await ada.browser.put("/api/settings/platform-access", body, await confirmed(ada))).status;
    const sealed = async () =>
      ((await (await ada.browser.get("/api/keys")).json()) as { platformKeySealed: boolean }).platformKeySealed;

    expect(await put({ mode: "sealed", panelUrl: "https://panel.example.test", copies })).toBe(204);
    expect(await sealed()).toBe(true);
    expect(await put({ mode: "sealed", panelUrl: "https://new.example.test", copies })).toBe(204);
    expect(await sealed()).toBe(true);
    expect(await put({ mode: "sealed", panelUrl: "https://newer.example.test" })).toBe(204);
    expect(await sealed()).toBe(false);
  });
});
