import { agentId, ageStreamEncryption, type KeyPair, openSecret, type PublicKey, SigningKey } from "@pitrus/core";
import type { PublicKeyCredentialCreationOptionsJSON } from "@simplewebauthn/server";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import {
  accountKeyCopies,
  accountKeys,
  accounts,
  agents,
  passwords,
  rescuedSigningKeys,
  sealedSecrets,
  sealedSigningKeys,
  totpSecrets,
} from "../database/schema.js";
import type { FakePasskey } from "../fake-passkey.test-support.js";
import { RECOVERY_GRACE } from "../keys/confirmations.js";
import {
  type Admin,
  code,
  confirmed,
  createAccountKey,
  createMasterKey,
  firstAdmin,
  invitedAdmin,
  openSealed,
  prfCopy,
  proveHolding,
  rescueCopyFor,
  sealTo,
  unlock,
} from "../keys/keys.test-support.js";
import {
  app,
  auditRows,
  Browser,
  clock,
  newPasskey,
  recoveryCodesOf,
  startServer,
  stopServer,
} from "../server.test-support.js";
import type { NewTotp } from "./accounts.service.js";
import { codeOf, confirmedWith, newPasswordFor, setUpWithPassword, signInWith } from "./passwords.test-support.js";

// Losing every way in, and coming back with the rescue file (docs/adr/0057): its codes sign in, and its master key,
// which these tests hold as the browser does, opens the backups and the agents' keys for a new way in.

const PASSWORD = "seven lanterns over the quay";
const OTHER = "nine kites above the harbour";
const AGENT = "agent-one";

let ada: Admin;
let master: KeyPair;
let codes: string[];
let signingKey: SigningKey;

const database = () => app.get<Database>(DATABASE);
const actions = () => auditRows().map((row) => row.action);
const enter = (browser: Browser, given: readonly string[]) =>
  browser.post("/api/sign-in/recovery-code", { codes: given });

/** An agent installed by the admin: its key is sealed to their account key and to the master key. */
async function installAgent(accountKey: PublicKey, state: "installed" | "retired" = "installed", id = AGENT) {
  const key = SigningKey.generate();
  database()
    .insert(agents)
    .values({
      id,
      resourceName: id,
      serverRef: `ref-${id}`,
      serverName: `server of ${id}`,
      verifyingKey: key.verifyingKey,
      image: "image",
      state,
      createdAt: "now",
      updatedAt: "now",
    })
    .run();
  const sealed = await sealTo(accountKey, key.toText().reveal());
  database().insert(sealedSigningKeys).values({ agentId: id, accountId: ada.id, sealed, createdAt: "now" }).run();
  const copy = await rescueCopyFor(ada, id, key, master.publicKey);
  database().insert(rescuedSigningKeys).values({ agentId: id, sealed: copy.sealed, createdAt: "now" }).run();
  return key;
}

beforeEach(async () => {
  await startServer();
  ada = await firstAdmin();
  const accountKey = await createAccountKey(ada);
  master = await createMasterKey(ada, accountKey);
  codes = await recoveryCodesOf(ada.browser, (await confirmed(ada))["pitrus-confirmation"] ?? "");
  signingKey = await installAgent(accountKey.publicKey);
});
afterEach(stopServer);

interface RescueOptions {
  readonly installationId: string;
  readonly masterKey: { readonly publicKey: string; readonly kept: boolean };
  readonly signingKeys: Record<string, { readonly sealed: string; readonly verifyingKey: string }>;
}

/** What the browser makes with the master key of the file: everything it opens, sealed to the new account key. */
async function rescueFor(browser: Browser, publicKey: PublicKey, holding = master, accountId = ada.id) {
  const options = (await (await browser.post("/api/keys/rescue/options")).json()) as RescueOptions;
  const signingKeys: Record<string, string> = {};
  for (const [id, { sealed }] of Object.entries(options.signingKeys)) {
    const label = {
      installationId: options.installationId,
      usage: "agent-signing-key" as const,
      agent: agentId(id),
    };
    signingKeys[id] = await sealTo(publicKey, await openSecret(sealed, master.privateKey, label));
  }
  const proof = await proveHolding({ browser, id: accountId, passkey: ada.passkey }, holding, "recover");
  return { proof, masterKey: await sealTo(publicKey, master.privateKey.reveal()), signingKeys };
}

/** Comes back with the file, and makes a passkey the only way in the person has left. */
async function backWithPasskey(): Promise<{ browser: Browser; passkey: FakePasskey; pair: KeyPair }> {
  const browser = new Browser();
  const passkey = newPasskey();
  expect((await enter(browser, codes)).status).toBe(200);
  expect((await browser.register("/api/account/passkeys", {}, passkey)).status).toBe(204);
  return { browser, passkey, pair: await ageStreamEncryption.generateKeyPair() };
}

const passkeyCopy = (passkey: FakePasskey) => ({
  method: "passkey",
  credentialId: passkey.id.toString("base64url"),
  sealed: prfCopy(),
});
const reset = (browser: Browser, body: object, headers: Record<string, string> = {}) =>
  browser.post("/api/keys/account-key/reset", body, headers);

describe("the codes of a rescue file", () => {
  it("sign in with the first still valid, which alone is used up", async () => {
    const [first = "", second = "", third = ""] = codes;
    expect((await enter(new Browser(), [first])).status).toBe(200);
    const browser = new Browser();
    expect(
      (await enter(browser, ["not a code", "AAAA-BBBB-CCCC-DDDD", first, second.toLowerCase(), third])).status,
    ).toBe(200);
    const { recoveryCodesLeft } = (await (await browser.get("/api/account")).json()) as { recoveryCodesLeft: number };
    expect(recoveryCodesLeft).toBe(codes.length - 2);
    expect((await enter(new Browser(), [second])).status).toBe(401);
    expect((await enter(new Browser(), [third])).status).toBe(200);
  });

  it("are refused together when none is valid, and past what a file holds", async () => {
    expect(await code(await enter(new Browser(), ["AAAA-BBBB-CCCC-DDDD", "nothing"]))).toBe("invalid_recovery_code");
    expect(await code(await enter(new Browser(), []))).toBe("invalid_request");
    const many = Array.from({ length: 21 }, () => "AAAA-BBBB-CCCC-DDDD");
    expect(await code(await enter(new Browser(), many))).toBe("invalid_request");
  });
});

describe("an account that lost everything but its rescue file", () => {
  it("opens the backups and the agents' keys again, with a passkey made in place of the lost one", async () => {
    const { browser, passkey, pair } = await backWithPasskey();
    const rescue = await rescueFor(browser, pair.publicKey);
    const response = await reset(browser, { publicKey: pair.publicKey, copy: passkeyCopy(passkey), rescue });
    expect(response.status).toBe(204);
    expect(await (await browser.get("/api/session")).json()).toMatchObject({ method: "passkey" });

    const again: Admin = { browser: new Browser(), passkey, id: ada.id };
    expect((await again.browser.signInWithPasskey(passkey)).status).toBe(200);
    const material = (await (await unlock(again)).json()) as {
      publicKey: string;
      masterKey: string;
      platformKey: string | null;
      signingKeys: Record<string, string>;
      passkeyCopy: unknown;
    };
    expect(material.publicKey).toBe(pair.publicKey);
    expect(material.passkeyCopy).not.toBeNull();
    expect(await openSealed(material.masterKey, pair.privateKey)).toBe(master.privateKey.reveal());
    const opened = await openSealed(material.signingKeys[AGENT] ?? "", pair.privateKey);
    expect(SigningKey.parse(opened).verifyingKey).toBe(signingKey.verifyingKey);
    // The platform's key is not in the file.
    expect(material.platformKey).toBeNull();

    // The proof confirms the new key: nobody else has to vouch for it. Pitrus still keeps the master key.
    const overview = await (await browser.get("/api/keys")).json();
    expect(overview).toMatchObject({ masterKey: { kept: true }, administrators: [{ keyConfirmed: true }] });
    expect(actions().slice(-5)).toEqual(
      expect.arrayContaining(["account_key_reset", "account_recovered", "signed_in", "keys_unlocked"]),
    );
    expect(auditRows().find((row) => row.action === "account_recovered")?.details).toEqual({ agents: 1 });
  });

  it("keeps the passkeys it had, which sign in and open nothing any more, until they are removed", async () => {
    const { browser, passkey, pair } = await backWithPasskey();
    const rescue = await rescueFor(browser, pair.publicKey);
    await reset(browser, { publicKey: pair.publicKey, copy: passkeyCopy(passkey), rescue });
    const lost: Admin = { browser: new Browser(), passkey: ada.passkey, id: ada.id };
    expect((await lost.browser.signInWithPasskey(ada.passkey)).status).toBe(200);
    expect(await (await unlock(lost)).json()).toMatchObject({ passkeyCopy: null, passphraseCopy: null });

    const back: Admin = { browser, passkey, id: ada.id };
    const path = `/api/account/passkeys/${ada.passkey.id.toString("base64url")}`;
    expect((await browser.delete(path, await confirmed(back))).status).toBe(204);
    expect((await new Browser().signInWithPasskey(ada.passkey)).status).toBe(401);
  });

  it("may choose a password and its TOTP instead, in one request", async () => {
    const browser = new Browser();
    await enter(browser, codes);
    const { secret } = (await (await browser.post("/api/account/password/totp")).json()) as NewTotp;
    const pair = await ageStreamEncryption.generateKeyPair();
    const { password, sealed } = newPasswordFor(PASSWORD);
    const body = { publicKey: pair.publicKey, copy: { method: "passphrase", sealed }, password };
    const refused = await reset(browser, { ...body, code: codeOf(secret, 9) });
    expect(await code(refused)).toBe("totp_refused");
    expect(database().select().from(passwords).all()).toEqual([]);
    expect(database().select().from(accountKeys).get()?.publicKey).not.toBe(pair.publicKey);

    const rescue = await rescueFor(browser, pair.publicKey);
    expect((await reset(browser, { ...body, code: codeOf(secret), rescue })).status).toBe(204);
    expect(await (await browser.get("/api/session")).json()).toMatchObject({ method: "password" });
    expect(await (await signInWith(new Browser(), "Ada", PASSWORD)).json()).toEqual({ codeAwaited: true });
    expect(actions()).toEqual(expect.arrayContaining(["password_set", "totp_turned_on", "account_recovered"]));
  });

  it("finds in Pitrus only the agents in service", async () => {
    await installAgent((await ageStreamEncryption.generateKeyPair()).publicKey, "retired", "agent-gone");
    const browser = new Browser();
    await enter(browser, codes);
    const options = (await (await browser.post("/api/keys/rescue/options")).json()) as RescueOptions;
    expect(options.masterKey).toEqual({ publicKey: master.publicKey, kept: true });
    expect(Object.keys(options.signingKeys)).toEqual([AGENT]);
    expect(options.signingKeys[AGENT]?.verifyingKey).toBe(signingKey.verifyingKey);

    const pair = await ageStreamEncryption.generateKeyPair();
    const rescue = await rescueFor(browser, pair.publicKey);
    const { password, sealed } = newPasswordFor(PASSWORD);
    const body = { publicKey: pair.publicKey, copy: { method: "passphrase", sealed }, password };
    const signingKeys = { ...rescue.signingKeys, "agent-gone": rescue.signingKeys[AGENT] };
    expect(await code(await reset(browser, { ...body, rescue: { ...rescue, signingKeys } }))).toBe("agent_not_found");
  });
});

describe("a recovery without the file", () => {
  it("leaves a new key that another administrator confirms, or that the file opens later", async () => {
    const { browser, passkey, pair } = await backWithPasskey();
    const body = { publicKey: pair.publicKey, copy: passkeyCopy(passkey) };
    expect((await reset(browser, body)).status).toBe(204);
    // Nobody holds the master key any more.
    expect(await (await browser.get("/api/keys")).json()).toMatchObject({
      masterKey: { kept: false },
      administrators: [{ keyConfirmed: false, masterKey: false }],
    });
    expect(actions()).not.toContain("account_recovered");

    const rescue = await rescueFor(browser, pair.publicKey);
    expect(await code(await browser.post("/api/keys/rescue", rescue))).toBe("confirmation_required");
    const back: Admin = { browser, passkey, id: ada.id };
    expect((await browser.post("/api/keys/rescue", rescue, await confirmed(back))).status).toBe(204);
    expect(await (await browser.get("/api/keys")).json()).toMatchObject({
      masterKey: { kept: true },
      administrators: [{ keyConfirmed: true, masterKey: true }],
    });
    const material = (await (await unlock(back)).json()) as { signingKeys: Record<string, string> };
    expect(await openSealed(material.signingKeys[AGENT] ?? "", pair.privateKey)).toBe(signingKey.toText().reveal());
  });

  it("takes nothing from the other administrators", async () => {
    const grace = await invitedAdmin(ada, "Grace");
    const graceKey = await createAccountKey(grace);
    const sealed = await sealTo(graceKey.publicKey, master.privateKey.reveal());
    database()
      .insert(sealedSecrets)
      .values({ secret: "master_key", accountId: grace.id, sealed, createdAt: "now" })
      .run();
    const { browser, passkey, pair } = await backWithPasskey();
    await reset(browser, { publicKey: pair.publicKey, copy: passkeyCopy(passkey) });
    expect(await grace.browser.signedIn()).toBe(true);
    expect(await (await grace.browser.get("/api/keys")).json()).toMatchObject({ masterKey: { kept: true } });
  });
});

describe("the TOTP of a lost phone", () => {
  /** An account whose password asks for a code, and its recovery codes. */
  async function withTotp(): Promise<string[]> {
    await stopServer();
    await startServer();
    const browser = new Browser();
    const secret = (await setUpWithPassword(browser, PASSWORD, { totp: true })) ?? "";
    clock.advance(60_000);
    const headers = await confirmedWith(browser, PASSWORD, codeOf(secret));
    return recoveryCodesOf(browser, headers["pitrus-confirmation"] ?? "");
  }

  it("goes with the password it protected, when the new one is chosen without a TOTP", async () => {
    const browser = new Browser();
    await enter(browser, await withTotp());
    const pair = await ageStreamEncryption.generateKeyPair();
    const { password, sealed } = newPasswordFor(OTHER);
    const body = { publicKey: pair.publicKey, copy: { method: "passphrase", sealed }, password };
    expect((await reset(browser, body)).status).toBe(204);
    expect(database().select().from(totpSecrets).all()).toEqual([]);
    expect((await signInWith(new Browser(), "Ada", OTHER)).status).toBe(200);
    expect(actions()).toEqual(expect.arrayContaining(["password_changed", "totp_turned_off"]));
  });

  it("goes with the password too when a passkey takes their place", async () => {
    const browser = new Browser();
    await enter(browser, await withTotp());
    const passkey = newPasskey();
    await browser.register("/api/account/passkeys", {}, passkey);
    const { publicKey } = await ageStreamEncryption.generateKeyPair();
    expect((await reset(browser, { publicKey, copy: passkeyCopy(passkey) })).status).toBe(204);
    expect(database().select().from(passwords).all()).toEqual([]);
    expect(database().select().from(totpSecrets).all()).toEqual([]);
    expect((await signInWith(new Browser(), "Ada", PASSWORD)).status).toBe(401);
    expect((await new Browser().signInWithPasskey(passkey)).status).toBe(200);
    expect(actions()).toContain("password_removed");
  });

  it("stays when the person confirmed otherwise, without having lost anything", async () => {
    await createPasswordWithTotp();
    const pair = await ageStreamEncryption.generateKeyPair();
    const { password, sealed } = newPasswordFor(OTHER);
    const body = { publicKey: pair.publicKey, copy: { method: "passphrase", sealed }, password };
    expect((await reset(ada.browser, body, await confirmed(ada))).status).toBe(204);
    expect(database().select().from(totpSecrets).all()).toHaveLength(1);
  });

  async function createPasswordWithTotp(): Promise<void> {
    const { secret } = (await (await ada.browser.post("/api/account/password/totp")).json()) as NewTotp;
    const body = { ...newPasswordFor(PASSWORD), code: codeOf(secret) };
    expect((await ada.browser.put("/api/account/password", body, await confirmed(ada))).status).toBe(204);
  }
});

describe("what a recovery refuses", () => {
  it("is a proof made with another key, for another action or another account, and nothing changes then", async () => {
    const grace = await invitedAdmin(ada, "Grace");
    const { browser, passkey, pair } = await backWithPasskey();
    const before = database().select().from(accountKeys).all();
    const good = await rescueFor(browser, pair.publicKey);
    const back: Admin = { browser, passkey, id: ada.id };
    const other = await ageStreamEncryption.generateKeyPair();
    const forged = [
      await proveHolding(back, other, "recover"),
      await proveHolding(back, master, "keep"),
      await proveHolding(back, master, "recover", { action: "keep" }),
      await proveHolding(back, master, "recover", { accountId: grace.id }),
      await proveHolding(grace, master, "recover", { accountId: ada.id }),
    ];
    for (const proof of forged) {
      const body = { publicKey: pair.publicKey, copy: passkeyCopy(passkey), rescue: { ...good, proof } };
      expect(await code(await reset(browser, body))).toBe("possession_refused");
    }
    expect(database().select().from(accountKeys).all()).toEqual(before);
    expect(database().select().from(accountKeyCopies).all()).toHaveLength(1);

    const body = { publicKey: pair.publicKey, copy: passkeyCopy(passkey), rescue: good };
    expect((await reset(browser, body)).status).toBe(204);
    // The proof served: it does not serve again.
    expect(await code(await browser.post("/api/keys/rescue", good, await confirmed(back)))).toBe("possession_refused");
  });

  it("is a change made long after the code, without a confirmation", async () => {
    const { browser, passkey, pair } = await backWithPasskey();
    clock.advance(RECOVERY_GRACE);
    const body = { publicKey: pair.publicKey, copy: passkeyCopy(passkey) };
    expect(await code(await reset(browser, body))).toBe("confirmation_required");
  });

  it("is a code without the password it goes with", async () => {
    const { browser, passkey, pair } = await backWithPasskey();
    const body = { publicKey: pair.publicKey, copy: passkeyCopy(passkey), code: "123456" };
    expect(await code(await reset(browser, body))).toBe("invalid_request");
  });

  it("is anyone who is not signed in, and an installation without a master key", async () => {
    expect(await code(await new Browser().post("/api/keys/rescue/options"))).toBe("not_signed_in");
    await stopServer();
    await startServer();
    const first = await firstAdmin();
    expect(await code(await first.browser.post("/api/keys/rescue/options"))).toBe("master_key_missing");
  });
});

describe("a passkey", () => {
  it("comes with the copy of the account key it opens, in one confirmed request", async () => {
    const second = newPasskey();
    const add = async (sealed: object, headers: Record<string, string>) => {
      const options = (await (
        await ada.browser.post("/api/account/passkeys/options")
      ).json()) as PublicKeyCredentialCreationOptionsJSON;
      return ada.browser.post(
        "/api/account/passkeys/verify",
        { credential: second.register(options), sealed },
        headers,
      );
    };
    expect(await code(await add(prfCopy(), {}))).toBe("confirmation_required");
    expect(await code(await add({ sealed: "nothing" }, await confirmed(ada)))).toBe("invalid_request");
    expect((await add(prfCopy(), await confirmed(ada))).status).toBe(204);
    const { accountKey } = (await (await ada.browser.get("/api/keys")).json()) as {
      accountKey: { passkeys: string[] };
    };
    expect(accountKey.passkeys).toContain(second.id.toString("base64url"));
    expect(actions()).toEqual(expect.arrayContaining(["passkey_added", "unlock_method_added"]));
  });

  it("says the kind of device it was made on", async () => {
    const browser = new Browser();
    await enter(browser, codes);
    const userAgent = "Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 Chrome/143.0 Mobile Safari/537.36";
    await browser.register("/api/account/passkeys", {}, newPasskey(), { "user-agent": userAgent });
    const { passkeys } = (await (await browser.get("/api/account")).json()) as {
      passkeys: { device: string | null }[];
    };
    expect(passkeys.map(({ device }) => device)).toEqual([null, "android"]);
    expect(database().select().from(accounts).where(eq(accounts.id, ada.id)).all()).toHaveLength(1);
  });
});
