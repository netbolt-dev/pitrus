import { ageStreamEncryption } from "@pitrus/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import { accountKeyCopies, passwords, totpSecrets } from "../database/schema.js";
import {
  type Admin,
  code,
  confirmed,
  createAccountKey,
  firstAdmin,
  invitedAdmin,
  prfCopy,
  passphraseCopy,
} from "../keys/keys.test-support.js";
import { app, auditRows, Browser, clock, newPasskey, startServer, stopServer } from "../server.test-support.js";
import type { NewTotp } from "./accounts.service.js";
import type { PasswordOptions } from "./passwords.service.js";
import {
  answerFor,
  codeOf,
  confirmedWith,
  confirmWith,
  fromElsewhere,
  giveCode,
  newPasswordFor,
  setUpWithPassword,
  signInWith,
} from "./passwords.test-support.js";

// The ways an account signs in, and confirms (docs/adr/0057): set, changed, removed, never the last one.

const PASSWORD = "seven lanterns over the quay";
const OTHER = "nine kites above the harbour";
const STEP = 30_000;

beforeEach(startServer);
afterEach(stopServer);

const database = () => app.get<Database>(DATABASE);
const unlockMethods = () =>
  database()
    .select()
    .from(accountKeyCopies)
    .all()
    .map((row) => row.protector)
    .sort();
const actions = () => auditRows().map((row) => row.action);

async function waysIn(browser: Browser): Promise<unknown> {
  return ((await (await browser.get("/api/installation")).json()) as { waysIn: unknown }).waysIn;
}

/** An administrator with a passkey that opens their keys, and a password beside it. */
async function withBoth(totp = false): Promise<Admin & { readonly secret: string }> {
  const ada = await firstAdmin();
  await createAccountKey(ada);
  const { browser } = ada;
  let secret = "";
  let codeGiven: string | undefined;
  if (totp) {
    ({ secret } = (await (await browser.post("/api/account/password/totp")).json()) as NewTotp);
    codeGiven = codeOf(secret);
  }
  const body = { ...newPasswordFor(PASSWORD), ...(codeGiven === undefined ? {} : { code: codeGiven }) };
  const response = await browser.put("/api/account/password", body, await confirmed(ada));
  expect(response.status).toBe(204);
  clock.advance(2 * STEP);
  return { ...ada, secret };
}

describe("a password added to an account that has a passkey", () => {
  it("signs in and opens the keys beside it, and closes the other sessions", async () => {
    const ada = await firstAdmin();
    await createAccountKey(ada);
    const elsewhere = new Browser();
    await elsewhere.signInWithPasskey(ada.passkey);
    const response = await ada.browser.put("/api/account/password", newPasswordFor(PASSWORD), await confirmed(ada));
    expect(response.status).toBe(204);
    expect(await ada.browser.signedIn()).toBe(true);
    expect(await elsewhere.signedIn()).toBe(false);
    expect(await waysIn(ada.browser)).toEqual({ passkeys: 1, password: true, totp: false });
    expect(unlockMethods()).toEqual(["passkey", "passphrase"]);
    expect((await signInWith(new Browser(), "Ada", PASSWORD)).status).toBe(200);
    expect((await new Browser().signInWithPasskey(ada.passkey)).status).toBe(200);
    expect(actions()).toContain("password_set");
  });

  it("takes the place of the passphrase, which no longer changes on its own", async () => {
    const ada = await firstAdmin();
    await createAccountKey(ada);
    const copy = { method: "passphrase", sealed: passphraseCopy() };
    expect((await ada.browser.post("/api/keys/unlock-methods", { copy }, await confirmed(ada))).status).toBe(204);
    const made = newPasswordFor(PASSWORD);
    expect((await ada.browser.put("/api/account/password", made, await confirmed(ada))).status).toBe(204);
    expect(unlockMethods()).toEqual(["passkey", "passphrase"]);
    const kept = database().select().from(accountKeyCopies).all();
    expect(kept.find((row) => row.protector === "passphrase")?.sealed).toBe(JSON.stringify(made.sealed));

    const changed = { sealed: passphraseCopy() };
    const path = "/api/keys/unlock-methods/passphrase";
    expect(await code(await ada.browser.put(path, changed, await confirmed(ada)))).toBe("password_signs_in");
    expect(await code(await ada.browser.delete(path, await confirmed(ada)))).toBe("password_signs_in");
  });

  it("wants an account key to open, and a name no other password signs in with", async () => {
    const ada = await firstAdmin();
    const set = async (admin: Admin) =>
      admin.browser.put("/api/account/password", newPasswordFor(PASSWORD), await confirmed(admin));
    expect(await code(await set(ada))).toBe("account_key_missing");
    expect(database().select().from(passwords).all()).toEqual([]);

    const namesake = await invitedAdmin(ada, "ADA");
    await createAccountKey(ada);
    await createAccountKey(namesake);
    expect((await set(namesake)).status).toBe(204);
    expect(await code(await set(ada))).toBe("name_taken");
    expect((await new Browser().signInWithPasskey(ada.passkey)).status).toBe(200);
  });

  it("comes with its TOTP in one request, or not at all", async () => {
    const ada = await firstAdmin();
    await createAccountKey(ada);
    const { secret } = (await (await ada.browser.post("/api/account/password/totp")).json()) as NewTotp;
    const send = async (given: string) =>
      ada.browser.put("/api/account/password", { ...newPasswordFor(PASSWORD), code: given }, await confirmed(ada));
    expect(await code(await send(codeOf(secret, 9)))).toBe("totp_refused");
    expect(database().select().from(passwords).all()).toEqual([]);
    expect(unlockMethods()).toEqual(["passkey"]);
    expect((await send(codeOf(secret))).status).toBe(204);
    expect(await waysIn(ada.browser)).toEqual({ passkeys: 1, password: true, totp: true });
  });
});

describe("a password changed", () => {
  it("wants the current one, or a passkey; the former signs in no more, and the TOTP stays", async () => {
    const browser = new Browser();
    const secret = (await setUpWithPassword(browser, PASSWORD, { totp: true })) ?? "";
    clock.advance(2 * STEP);
    const change = async (headers: Record<string, string>) =>
      browser.put("/api/account/password", newPasswordFor(OTHER), headers);
    expect(await code(await change({}))).toBe("confirmation_required");
    expect((await change(await confirmedWith(browser, PASSWORD, codeOf(secret)))).status).toBe(204);
    expect(await browser.signedIn()).toBe(true);
    clock.advance(STEP);
    expect((await signInWith(new Browser(), "Ada", PASSWORD)).status).toBe(401);
    const other = new Browser();
    expect(await (await signInWith(other, "Ada", OTHER)).json()).toEqual({ codeAwaited: true });
    expect((await giveCode(other, codeOf(secret))).status).toBe(200);
    expect(actions()).toContain("password_changed");
  });
});

describe("the last way to sign in", () => {
  it("is never removed, whichever it is", async () => {
    const ada = await firstAdmin();
    await createAccountKey(ada);
    const passkeyPath = `/api/account/passkeys/${ada.passkey.id.toString("base64url")}`;
    expect(await code(await ada.browser.delete(passkeyPath, await confirmed(ada)))).toBe("last_sign_in_method");
    const made = newPasswordFor(PASSWORD);
    await ada.browser.put("/api/account/password", made, await confirmed(ada));
    // The password holds the account now: the passkey may go, and then the password no longer.
    expect((await ada.browser.delete(passkeyPath, await confirmed(ada))).status).toBe(204);
    expect(unlockMethods()).toEqual(["passphrase"]);
    const refused = await ada.browser.delete("/api/account/password", await confirmedWith(ada.browser, PASSWORD));
    expect(await code(refused)).toBe("last_sign_in_method");
    expect((await signInWith(new Browser(), "Ada", PASSWORD)).status).toBe(200);
  });

  it("is a passkey once the password goes, with its TOTP and the copy it opened", async () => {
    const ada = await withBoth(true);
    expect((await ada.browser.delete("/api/account/password", await confirmed(ada))).status).toBe(204);
    expect(await waysIn(ada.browser)).toEqual({ passkeys: 1, password: false, totp: false });
    expect(database().select().from(totpSecrets).all()).toEqual([]);
    expect(unlockMethods()).toEqual(["passkey"]);
    expect((await signInWith(new Browser(), "Ada", PASSWORD)).status).toBe(401);
    expect(auditRows().at(-2)).toMatchObject({ action: "password_removed", details: { keptForBackups: false } });
  });

  it("leaves the password as the passphrase of the keys when the passkey opens none", async () => {
    const browser = new Browser();
    await setUpWithPassword(browser, PASSWORD);
    const passkey = newPasskey();
    const token = await confirmedWith(browser, PASSWORD);
    expect((await browser.register("/api/account/passkeys", {}, passkey, token)).status).toBe(204);
    expect((await browser.delete("/api/account/password", await confirmedWith(browser, PASSWORD))).status).toBe(204);
    expect(unlockMethods()).toEqual(["passphrase"]);
    expect(auditRows().at(-1)).toMatchObject({ action: "password_removed", details: { keptForBackups: true } });
    expect((await signInWith(new Browser(), "Ada", PASSWORD)).status).toBe(401);
  });
});

describe("the TOTP of a password", () => {
  it("is turned on with a code of the new secret, and closes the sessions opened without it", async () => {
    const ada = await withBoth();
    const elsewhere = new Browser();
    await signInWith(elsewhere, "Ada", PASSWORD);
    const started = await ada.browser.post("/api/account/totp/options", {}, await confirmed(ada));
    const { secret } = (await started.json()) as NewTotp;
    expect(await code(await ada.browser.post("/api/account/totp", { code: codeOf(secret, 9) }))).toBe("totp_refused");
    expect((await ada.browser.post("/api/account/totp", { code: codeOf(secret) })).status).toBe(204);
    expect(await waysIn(ada.browser)).toEqual({ passkeys: 1, password: true, totp: true });
    expect(await elsewhere.signedIn()).toBe(false);
    expect(auditRows().at(-1)).toMatchObject({ action: "totp_turned_on", details: { replaced: false } });
  });

  it("is replaced or turned off with the current code only, not with a passkey", async () => {
    const ada = await withBoth(true);
    const start = (headers: Record<string, string>) => ada.browser.post("/api/account/totp/options", {}, headers);
    expect(await code(await start(await confirmed(ada)))).toBe("totp_needed");
    expect(await code(await ada.browser.delete("/api/account/totp", await confirmed(ada)))).toBe("totp_needed");

    // Nor along with a new password, which a passkey alone may set.
    const shown = (await (await ada.browser.post("/api/account/password/totp")).json()) as NewTotp;
    const both = { ...newPasswordFor(OTHER), code: codeOf(shown.secret) };
    expect(await code(await ada.browser.put("/api/account/password", both, await confirmed(ada)))).toBe("totp_needed");

    const { secret } = (await (
      await start(await confirmedWith(ada.browser, PASSWORD, codeOf(ada.secret)))
    ).json()) as NewTotp;
    clock.advance(STEP);
    // The former phone serves until the new one gave its first code.
    expect((await confirmWith(ada.browser, PASSWORD, codeOf(ada.secret))).status).toBe(200);
    expect((await ada.browser.post("/api/account/totp", { code: codeOf(secret) })).status).toBe(204);
    clock.advance(STEP);
    expect(await code(await confirmWith(ada.browser, PASSWORD, codeOf(ada.secret)))).toBe("totp_refused");
    const off = await confirmedWith(ada.browser, PASSWORD, codeOf(secret));
    expect((await ada.browser.delete("/api/account/totp", off)).status).toBe(204);
    expect(await waysIn(ada.browser)).toEqual({ passkeys: 1, password: true, totp: false });
    expect(actions().filter((action) => action.startsWith("totp_"))).toEqual([
      "totp_turned_on",
      "totp_turned_on",
      "totp_turned_off",
    ]);
  });

  it("is not finished from another account's session", async () => {
    const ada = await withBoth();
    const grace = await invitedAdmin(ada, "Grace");
    await createAccountKey(grace);
    await grace.browser.put("/api/account/password", newPasswordFor(OTHER), await confirmed(grace));
    const started = await ada.browser.post("/api/account/totp/options", {}, await confirmed(ada));
    const { secret } = (await started.json()) as NewTotp;
    expect(await code(await grace.browser.post("/api/account/totp", { code: codeOf(secret) }))).toBe(
      "ceremony_expired",
    );
  });
});

describe("a confirmation by the password", () => {
  it("gives the sealed forms the password opens, once, in this session", async () => {
    const browser = new Browser();
    await setUpWithPassword(browser, PASSWORD);
    const options = (await (await browser.post("/api/keys/unlock/password/options")).json()) as PasswordOptions;
    const signature = answerFor(PASSWORD, options, { use: "confirmation" });
    const stolen = browser.stolen();
    const opened = await browser.post("/api/keys/unlock/verify", { password: { signature } });
    expect(opened.status).toBe(200);
    expect(await opened.json()).toMatchObject({
      credentialId: null,
      passkeyCopy: null,
      passphraseCopy: { kdf: { name: "argon2id" } },
    });
    // The ceremony is used up, whoever holds its cookie.
    expect(await code(await stolen.post("/api/keys/unlock/verify", { password: { signature } }))).toBe(
      "ceremony_expired",
    );
  });

  it("refuses an answer made to sign in, the password without its code, and neither or both gestures", async () => {
    const browser = new Browser();
    const secret = (await setUpWithPassword(browser, PASSWORD, { totp: true })) ?? "";
    clock.advance(2 * STEP);
    const options = (await (await browser.post("/api/keys/unlock/password/options")).json()) as PasswordOptions & {
      totp: boolean;
    };
    expect(options.totp).toBe(true);
    const signature = answerFor(PASSWORD, options);
    const forSignIn = { password: { signature, code: codeOf(secret) } };
    expect(await code(await browser.post("/api/keys/confirm", forSignIn))).toBe("password_refused");
    expect(await code(await confirmWith(browser, PASSWORD))).toBe("totp_refused");
    expect(await code(await confirmWith(browser, PASSWORD, codeOf(secret, 9)))).toBe("totp_refused");
    expect(await code(await browser.post("/api/keys/confirm", {}))).toBe("invalid_request");
    expect((await confirmWith(browser, PASSWORD, codeOf(secret))).status).toBe(200);
  });

  it("counts with the sign-ins of the name, and a success clears nothing", async () => {
    const browser = new Browser();
    await setUpWithPassword(browser, PASSWORD);
    for (let failure = 0; failure < 3; failure++) await confirmWith(browser, OTHER);
    expect((await confirmWith(browser, PASSWORD)).status).toBe(200);
    for (let failure = 0; failure < 2; failure++) await signInWith(new Browser(), "Ada", OTHER);
    expect(await code(await confirmWith(browser, PASSWORD))).toBe("sign_in_held");
    expect((await signInWith(new Browser(), "Ada", PASSWORD)).status).toBe(429);
  });

  it("is not offered to an account without a password", async () => {
    const ada = await firstAdmin();
    expect(await code(await ada.browser.post("/api/keys/unlock/password/options", {}, fromElsewhere()))).toBe(
      "password_missing",
    );
  });
});

describe("an account key replaced", () => {
  const reset = async (admin: Admin, body: Record<string, unknown>) =>
    admin.browser.post("/api/keys/account-key/reset", body, await confirmed(admin));

  it("drops the password that opened the former one, unless a new one comes with it", async () => {
    const ada = await withBoth(true);
    const { publicKey } = await ageStreamEncryption.generateKeyPair();
    const passkey = { method: "passkey", credentialId: ada.passkey.id.toString("base64url"), sealed: prfCopy() };
    expect((await reset(ada, { publicKey, copy: passkey })).status).toBe(204);
    expect(await waysIn(ada.browser)).toEqual({ passkeys: 1, password: false, totp: false });

    const made = newPasswordFor(OTHER);
    const copy = { method: "passphrase", sealed: made.sealed };
    expect((await reset(ada, { publicKey, copy, password: made.password })).status).toBe(204);
    expect(await waysIn(ada.browser)).toEqual({ passkeys: 1, password: true, totp: false });
    expect((await signInWith(new Browser(), "Ada", OTHER)).status).toBe(200);
  });

  it("is refused where the password was the only way in, and no new one comes", async () => {
    const browser = new Browser();
    await setUpWithPassword(browser, PASSWORD);
    const { publicKey } = await ageStreamEncryption.generateKeyPair();
    const body = { publicKey, copy: { method: "passphrase", sealed: passphraseCopy() } };
    const response = await browser.post("/api/keys/account-key/reset", body, await confirmedWith(browser, PASSWORD));
    expect(await code(response)).toBe("last_sign_in_method");
    expect((await signInWith(new Browser(), "Ada", PASSWORD)).status).toBe(200);
  });
});
