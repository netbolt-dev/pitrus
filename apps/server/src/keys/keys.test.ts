import { ageStreamEncryption, deriveCertificationKey } from "@pitrus/core";
import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/server";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { auditRows, Browser, clock, newPasskey, startServer, stopServer } from "../server.test-support.js";
import {
  type Admin,
  b64,
  code,
  confirmed,
  createAccountKey,
  createMasterKey,
  firstAdmin,
  invitedAdmin,
  passphraseCopy,
  prfCopy,
  proveHolding,
  sealTo,
  toolDataDump,
  unlock,
} from "./keys.test-support.js";
import { PLATFORM_KEY_LIFETIME } from "./platform-key-holder.js";

// The sealed keys through the API (docs/adr/0011): what the server accepts, gives back, and refuses. The attacks of
// the security review are in keys.attacks.test.ts.

beforeEach(startServer);
afterEach(stopServer);

describe("the account key", () => {
  it("is created once, with a sealed copy for a passkey of the account, and shown in the overview", async () => {
    const ada = await firstAdmin();
    expect(await (await ada.browser.get("/api/installation")).json()).toMatchObject({
      masterKey: "missing",
      accountKey: false,
      historyUnprotected: false,
      clearOutboundHosts: [],
      platform: "Dokploy",
    });
    const pair = await createAccountKey(ada);
    const overview = (await (await ada.browser.get("/api/keys")).json()) as Record<string, unknown>;
    expect(overview).toMatchObject({
      masterKey: null,
      accountKey: { publicKey: pair.publicKey, passkeys: [ada.passkey.id.toString("base64url")], passphrase: false },
      platformKeySealed: false,
    });
    const again = await ada.browser.post(
      "/api/keys/account-key",
      { publicKey: pair.publicKey, copy: { method: "passphrase", sealed: passphraseCopy() } },
      await confirmed(ada),
    );
    expect(again.status).toBe(409);
    expect(await code(again)).toBe("account_key_exists");
    expect(auditRows().map((row) => row.action)).toContain("account_key_created");
  });

  it("refuses a public key that is not hybrid, a copy of the wrong shape, and a passkey of another account", async () => {
    const ada = await firstAdmin();
    const grace = await invitedAdmin(ada, "Grace");
    const { publicKey } = await ageStreamEncryption.generateKeyPair();
    const attempts = [
      { publicKey: "age1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq", copy: passphraseCopy() },
      { publicKey, copy: { ...passphraseCopy(), version: 2 } },
      { publicKey, copy: { ...passphraseCopy(), kdf: { name: "argon2id", salt: b64(16), t: 1, m: 1024, p: 1 } } },
      { publicKey, copy: { ...prfCopy(), extra: "field" } },
    ];
    for (const { publicKey: key, copy } of attempts) {
      const response = await ada.browser.post(
        "/api/keys/account-key",
        { publicKey: key, copy: { method: "passphrase", sealed: copy } },
        await confirmed(ada),
      );
      expect(response.status).toBe(400);
    }
    const foreign = await ada.browser.post(
      "/api/keys/account-key",
      {
        publicKey,
        copy: { method: "passkey", credentialId: grace.passkey.id.toString("base64url"), sealed: prfCopy() },
      },
      await confirmed(ada),
    );
    expect(foreign.status).toBe(404);
    expect(await code(foreign)).toBe("passkey_not_found");
  });

  it("keeps one copy per passkey and one for the passphrase, and refuses to remove the last one", async () => {
    const ada = await firstAdmin();
    await createAccountKey(ada);
    const copy = { method: "passphrase", sealed: passphraseCopy() };
    expect((await ada.browser.post("/api/keys/unlock-methods", { copy }, await confirmed(ada))).status).toBe(204);
    const overview = (await (await ada.browser.get("/api/keys")).json()) as { accountKey: { passphrase: boolean } };
    expect(overview.accountKey.passphrase).toBe(true);

    // A new passphrase replaces the copy of the previous one, and renews every session: the others close, a copy of
    // this one too, and this browser gets a new one.
    const phone = new Browser();
    expect((await phone.signInWithPasskey(ada.passkey)).status).toBe(200);
    const copied = ada.browser.stolen();
    expect(
      (await ada.browser.put("/api/keys/unlock-methods/passphrase", { sealed: passphraseCopy() }, await confirmed(ada)))
        .status,
    ).toBe(204);
    expect(await phone.signedIn()).toBe(false);
    expect(await copied.signedIn()).toBe(false);
    expect(await ada.browser.signedIn()).toBe(true);
    expect(auditRows().at(-1)?.action).toBe("passphrase_changed");

    expect(
      (
        await ada.browser.delete(
          `/api/keys/unlock-methods/${ada.passkey.id.toString("base64url")}`,
          await confirmed(ada),
        )
      ).status,
    ).toBe(204);
    const last = await ada.browser.delete("/api/keys/unlock-methods/passphrase", await confirmed(ada));
    expect(last.status).toBe(409);
    expect(await code(last)).toBe("last_unlock_method");
  });
});

describe("unlocking", () => {
  it("gives the sealed forms after a passkey of the account confirms, and records it", async () => {
    const ada = await firstAdmin();
    const accountKey = await createAccountKey(ada);
    await createMasterKey(ada, accountKey);
    const response = await unlock(ada);
    expect(response.status).toBe(200);
    const material = (await response.json()) as Record<string, unknown>;
    expect(material).toMatchObject({
      credentialId: ada.passkey.id.toString("base64url"),
      publicKey: accountKey.publicKey,
      passkeyCopy: { format: "pitrus-sealed-key", kdf: { name: "prf-hkdf-sha256" } },
      passphraseCopy: null,
      platformKey: null,
    });
    expect(typeof material.masterKey).toBe("string");
    expect(auditRows().at(-1)).toMatchObject({ action: "keys_unlocked", details: {} });
  });

  it("refuses the passkey of another account, and a ceremony started by another session", async () => {
    const ada = await firstAdmin();
    await createAccountKey(ada);
    const grace = await invitedAdmin(ada, "Grace");
    const stranger = await unlock(ada, grace.passkey);
    expect(stranger.status).toBe(401);
    expect(await code(stranger)).toBe("unknown_passkey");

    const options = (await (
      await ada.browser.post("/api/keys/unlock/options")
    ).json()) as PublicKeyCredentialRequestOptionsJSON;
    expect(options.allowCredentials?.map((credential) => credential.id)).toEqual([
      ada.passkey.id.toString("base64url"),
    ]);
    const elsewhere = await grace.browser.post("/api/keys/unlock/verify", {
      credential: ada.passkey.authenticate(options),
    });
    expect(elsewhere.status).toBe(400);
    expect(await code(elsewhere)).toBe("ceremony_expired");
  });

  it("refuses any WebAuthn answer that carries a PRF output, which must stay in the browser", async () => {
    const ada = await firstAdmin();
    await createAccountKey(ada);
    const options = (await (
      await ada.browser.post("/api/keys/unlock/options")
    ).json()) as PublicKeyCredentialRequestOptionsJSON;
    const credential = ada.passkey.authenticate(options);
    // What JSON makes of an ArrayBuffer: the output is lost, but its presence shows the mistake.
    const withOutput = { ...credential, clientExtensionResults: { prf: { results: { first: {} } } } };
    const refused = await ada.browser.post("/api/keys/unlock/verify", { credential: withOutput });
    expect(refused.status).toBe(400);
    expect(await code(refused)).toBe("invalid_request");

    const signIn = (await (
      await new Browser().post("/api/sign-in/options")
    ).json()) as PublicKeyCredentialRequestOptionsJSON;
    const signedIn = await new Browser().post("/api/sign-in/verify", {
      credential: {
        ...ada.passkey.authenticate(signIn),
        clientExtensionResults: { prf: { results: { first: "AAAA" } } },
      },
    });
    expect(signedIn.status).toBe(400);

    // Whether the passkey has a PRF is no secret.
    const enabled = await unlock(ada);
    expect(enabled.status).toBe(200);
  });

  it("replaces the account key after a passkey confirms, and drops the secrets sealed to the old one", async () => {
    const ada = await firstAdmin();
    const accountKey = await createAccountKey(ada);
    await createMasterKey(ada, accountKey);
    const replacement = await ageStreamEncryption.generateKeyPair();
    const reset = await ada.browser.post(
      "/api/keys/account-key/reset",
      { publicKey: replacement.publicKey, copy: { method: "passphrase", sealed: passphraseCopy() } },
      await confirmed(ada),
    );
    expect(reset.status).toBe(204);
    const overview = (await (await ada.browser.get("/api/keys")).json()) as {
      accountKey: { publicKey: string; passkeys: string[]; passphrase: boolean };
      administrators: { masterKey: boolean; keyConfirmed: boolean }[];
    };
    expect(overview.accountKey).toMatchObject({ publicKey: replacement.publicKey, passkeys: [], passphrase: true });
    expect(overview.administrators[0]).toMatchObject({ masterKey: false, keyConfirmed: false });
  });
});

describe("the master key", () => {
  it("is recorded once, sealed for its creator, and refused without the creator's copy", async () => {
    const ada = await firstAdmin();
    const accountKey = await createAccountKey(ada);
    const master = await ageStreamEncryption.generateKeyPair();
    const withoutCopy = await ada.browser.post(
      "/api/keys/master-key",
      {
        publicKey: master.publicKey,
        certificationKey: deriveCertificationKey(master.privateKey).verifyingKey,
        kept: true,
        copies: {},
      },
      await confirmed(ada),
    );
    expect(await code(withoutCopy)).toBe("own_copy_missing");
    await createMasterKey(ada, accountKey);
    expect(await (await ada.browser.get("/api/installation")).json()).toMatchObject({
      masterKey: "kept",
      accountKey: true,
    });
    const again = await ada.browser.post(
      "/api/keys/master-key",
      {
        publicKey: master.publicKey,
        certificationKey: deriveCertificationKey(master.privateKey).verifyingKey,
        kept: false,
        copies: {},
      },
      await confirmed(ada),
    );
    expect(await code(again)).toBe("master_key_exists");
  });

  it("refuses a secret sealed to a key that is not hybrid", async () => {
    const ada = await firstAdmin();
    await createAccountKey(ada);
    const master = await ageStreamEncryption.generateKeyPair();
    const x25519Header =
      "age-encryption.org/v1\n-> X25519 c29tZSBzaGFyZQ\nYm9keSBvZiB0aGUgc3RhbnphIGZvciB0aGUgdGVzdHM\n--- bWFj\n";
    const forged = Buffer.concat([Buffer.from(x25519Header), randomBytes(64)]).toString("base64url");
    const response = await ada.browser.post(
      "/api/keys/master-key",
      {
        publicKey: master.publicKey,
        certificationKey: deriveCertificationKey(master.privateKey).verifyingKey,
        kept: true,
        copies: { [ada.id]: forged },
      },
      await confirmed(ada),
    );
    expect(response.status).toBe(400);
    expect(await code(response)).toBe("invalid_request");
  });

  it("stops being kept only when the browser proves it holds the key, then is kept again the same way", async () => {
    const ada = await firstAdmin();
    const accountKey = await createAccountKey(ada);
    const master = await createMasterKey(ada, accountKey);
    const other = await ageStreamEncryption.generateKeyPair();

    const refused = await ada.browser.post(
      "/api/keys/master-key/stop-keeping",
      { proof: await proveHolding(ada, other, "stop_keeping") },
      await confirmed(ada),
    );
    expect(refused.status).toBe(403);
    expect(await code(refused)).toBe("possession_refused");
    const proof = await proveHolding(ada, master, "stop_keeping");
    expect(await code(await ada.browser.post("/api/keys/master-key/stop-keeping", { proof }))).toBe(
      "confirmation_required",
    );
    expect((await ada.browser.post("/api/keys/master-key/stop-keeping", { proof }, await confirmed(ada))).status).toBe(
      204,
    );
    expect(await (await ada.browser.get("/api/installation")).json()).toMatchObject({ masterKey: "not_kept" });
    expect(((await (await unlock(ada)).json()) as { masterKey: unknown }).masterKey).toBeNull();

    const copies = { [ada.id]: await sealTo(accountKey.publicKey, master.privateKey.reveal()) };
    expect(
      (
        await ada.browser.post(
          "/api/keys/master-key/keep",
          { proof: await proveHolding(ada, other, "keep"), copies },
          await confirmed(ada),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await ada.browser.post(
          "/api/keys/master-key/keep",
          { proof: await proveHolding(ada, master, "keep"), copies },
          await confirmed(ada),
        )
      ).status,
    ).toBe(204);
    expect(await (await ada.browser.get("/api/installation")).json()).toMatchObject({ masterKey: "kept" });
    const kept = auditRows()
      .filter((row) => row.action === "master_key_kept")
      .map((row) => row.details);
    expect(kept).toEqual([{ kept: false }, { kept: true }]);
  });
});

describe("sharing", () => {
  it("seals the secrets for another administrator whose key the sharer checked, and never replaces a copy", async () => {
    const ada = await firstAdmin();
    const adaKey = await createAccountKey(ada);
    const master = await createMasterKey(ada, adaKey);
    const grace = await invitedAdmin(ada, "Grace");

    const tooEarly = await ada.browser.post(
      "/api/keys/share",
      {
        accountId: grace.id,
        publicKey: adaKey.publicKey,
        confirmKey: true,
        masterKey: await sealTo(adaKey.publicKey, master.privateKey.reveal()),
      },
      await confirmed(ada),
    );
    expect(await code(tooEarly)).toBe("unknown_recipient");

    const graceKey = await createAccountKey(grace);
    const sealed = await sealTo(graceKey.publicKey, master.privateKey.reveal());
    const share = { accountId: grace.id, publicKey: graceKey.publicKey, confirmKey: true, masterKey: sealed };
    expect((await ada.browser.post("/api/keys/share", share, await confirmed(ada))).status).toBe(204);
    const material = (await (await unlock(grace)).json()) as { masterKey: string };
    expect(material.masterKey).toBe(sealed);

    const replaced = await sealTo(graceKey.publicKey, "something else");
    await ada.browser.post("/api/keys/share", { ...share, masterKey: replaced }, await confirmed(ada));
    expect(((await (await unlock(grace)).json()) as { masterKey: string }).masterKey).toBe(sealed);
    expect(auditRows().find((row) => row.action === "keys_shared")?.details).toEqual({
      withAccountId: grace.id,
      withAccountName: "Grace",
    });
  });
});

describe("passkeys", () => {
  it("removes a passkey with its copy, closes the other sessions, and refuses the last passkey or way to unlock", async () => {
    const ada = await firstAdmin();
    await createAccountKey(ada);
    const second = newPasskey();
    expect((await ada.browser.register("/api/account/passkeys", {}, second, await confirmed(ada))).status).toBe(204);
    const secondId = second.id.toString("base64url");
    const firstId = ada.passkey.id.toString("base64url");

    // The first passkey is the only way to unlock the account key.
    const lastWay = await ada.browser.delete(`/api/account/passkeys/${firstId}`, await confirmed(ada));
    expect(await code(lastWay)).toBe("last_unlock_method");

    const phone = new Browser();
    expect((await phone.signInWithPasskey(ada.passkey)).status).toBe(200);
    expect((await ada.browser.delete(`/api/account/passkeys/${secondId}`, await confirmed(ada))).status).toBe(204);
    expect(await phone.signedIn()).toBe(false);
    expect(await ada.browser.signedIn()).toBe(true);
    const account = (await (await ada.browser.get("/api/account")).json()) as { passkeys: { id: string }[] };
    expect(account.passkeys.map((passkey) => passkey.id)).toEqual([firstId]);

    const last = await ada.browser.delete(`/api/account/passkeys/${firstId}`, await confirmed(ada));
    expect(await code(last)).toBe("last_sign_in_method");
    expect(auditRows().map((row) => row.action)).toContain("passkey_removed");
  });
});

describe("the platform API key", () => {
  const KEY = "platform-api-key-for-the-tests-0123456789";

  async function signedInWithMode(mode: string): Promise<Admin> {
    const ada = await firstAdmin();
    const response = await ada.browser.put(
      "/api/settings/platform-access",
      { mode, panelUrl: mode === "manual" ? null : "https://panel.example.test" },
      await confirmed(ada),
    );
    expect(response.status).toBe(204);
    return ada;
  }

  it("is sealed only in the sealed mode, and leaving that mode deletes it", async () => {
    const ada = await signedInWithMode("disposable");
    const accountKey = await createAccountKey(ada);
    const sealed = { key: KEY, copies: { [ada.id]: await sealTo(accountKey.publicKey, KEY) } };
    expect(await code(await ada.browser.post("/api/keys/platform-key", sealed, await confirmed(ada)))).toBe(
      "platform_key_not_used",
    );

    await ada.browser.put(
      "/api/settings/platform-access",
      { mode: "sealed", panelUrl: "https://panel.example.test" },
      await confirmed(ada),
    );
    expect((await ada.browser.post("/api/keys/platform-key", sealed, await confirmed(ada))).status).toBe(204);
    expect(toolDataDump()).not.toContain(KEY);
    expect(
      ((await (await ada.browser.get("/api/keys")).json()) as { platformKeySealed: boolean }).platformKeySealed,
    ).toBe(true);

    await ada.browser.put("/api/settings/platform-access", { mode: "manual", panelUrl: null }, await confirmed(ada));
    expect(
      ((await (await ada.browser.get("/api/keys")).json()) as { platformKeySealed: boolean }).platformKeySealed,
    ).toBe(false);
  });

  it("is held in memory for fifteen minutes for the session that handed it over, and never shown", async () => {
    const ada = await signedInWithMode("disposable");
    const handover = await ada.browser.post("/api/platform-key/handover", { key: KEY });
    expect(handover.status).toBe(200);
    const { expiresAt } = (await handover.json()) as { expiresAt: string };
    expect(Date.parse(expiresAt) - clock.now().getTime()).toBe(PLATFORM_KEY_LIFETIME);

    const status = await (await ada.browser.get("/api/platform-key")).text();
    expect(JSON.parse(status)).toEqual({ held: true, mode: "disposable", expiresAt });
    expect(status).not.toContain(KEY);

    // Another session of the same account does not hold it.
    const phone = new Browser();
    expect((await phone.signInWithPasskey(ada.passkey)).status).toBe(200);
    expect(await (await phone.get("/api/platform-key")).json()).toMatchObject({ held: false });

    clock.advance(PLATFORM_KEY_LIFETIME - 1000);
    expect(await (await ada.browser.get("/api/platform-key")).json()).toMatchObject({ held: true });
    clock.advance(1000);
    expect(await (await ada.browser.get("/api/platform-key")).json()).toMatchObject({ held: false });

    // Nowhere in the tool data, nor in the audit log.
    expect(toolDataDump()).not.toContain(KEY);
    expect(auditRows().find((row) => row.action === "platform_key_handed_over")?.details).toEqual({
      mode: "disposable",
      expiresAt,
    });
  });

  it("is forgotten when its session signs out, and when it is released", async () => {
    const ada = await signedInWithMode("sealed");
    await ada.browser.post("/api/platform-key/handover", { key: KEY });
    expect((await ada.browser.delete("/api/platform-key")).status).toBe(204);
    expect(await (await ada.browser.get("/api/platform-key")).json()).toMatchObject({ held: false });
    expect(auditRows().at(-1)?.action).toBe("platform_key_released");

    await ada.browser.post("/api/platform-key/handover", { key: KEY });
    const cookieBefore = new Browser();
    expect((await cookieBefore.signInWithPasskey(ada.passkey)).status).toBe(200);
    await ada.browser.post("/api/sign-out");
    expect((await ada.browser.signInWithPasskey(ada.passkey)).status).toBe(200);
    expect(await (await ada.browser.get("/api/platform-key")).json()).toMatchObject({ held: false });
  });

  it("is refused by hand, where Pitrus holds no key", async () => {
    const ada = await signedInWithMode("manual");
    const refused = await ada.browser.post("/api/platform-key/handover", { key: KEY });
    expect(refused.status).toBe(409);
    expect(await code(refused)).toBe("platform_key_not_used");
  });
});

describe("the settings", () => {
  const SECRET_KEY = "storage-secret-key-for-the-tests-0123456789";
  const WEBHOOK = "https://chat.example.test/hooks/secret-path-0123456789";
  const STORAGE = {
    endpoint: "https://s3.example.test",
    region: "eu-west-1",
    bucket: "backups-for-tests",
    prefix: "pitrus",
    pathStyle: true,
    accessKeyId: "ACCESS-KEY-ID",
    retention: "lifecycle_rules",
  };

  it("take the storage secret key and the alert address, and never give them back", async () => {
    const ada = await firstAdmin();
    expect(await code(await ada.browser.put("/api/settings/storage", STORAGE, await confirmed(ada)))).toBe(
      "storage_secret_missing",
    );
    expect(
      (
        await ada.browser.put(
          "/api/settings/storage",
          { ...STORAGE, secretAccessKey: SECRET_KEY },
          await confirmed(ada),
        )
      ).status,
    ).toBe(204);
    // Left out, the secret key stays as it was. Letting Pitrus delete, before it knows the chains, is confirmed by the
    // path of the installation in the bucket.
    expect(
      (
        await ada.browser.put(
          "/api/settings/storage",
          { ...STORAGE, retention: "pitrus_deletes", deletionConfirmation: [`${STORAGE.bucket}/${STORAGE.prefix}`] },
          await confirmed(ada),
        )
      ).status,
    ).toBe(204);
    expect(
      (await ada.browser.put("/api/settings/alert-channel", { format: "discord", url: WEBHOOK }, await confirmed(ada)))
        .status,
    ).toBe(204);

    const shown = await (await ada.browser.get("/api/settings")).text();
    expect(JSON.parse(shown)).toEqual({
      platform: "Dokploy",
      internalPanelAddress: "http://dokploy:3000",
      platformAccess: null,
      storage: { ...STORAGE, retention: "pitrus_deletes", keepDays: 30, secretAccessKeySet: true },
      alertChannel: { format: "discord", urlSet: true },
      keyOpening: { level: "simple", duration: "until_sign_out" },
    });
    expect(shown).not.toContain(SECRET_KEY);
    expect(shown).not.toContain("secret-path");
    expect(await (await ada.browser.get("/api/installation")).json()).toMatchObject({ historyUnprotected: true });

    const audit = JSON.stringify(auditRows());
    expect(audit).not.toContain(SECRET_KEY);
    expect(audit).not.toContain("secret-path");
    expect(
      auditRows()
        .filter((row) => row.action === "storage_changed")
        .map((row) => row.details),
    ).toEqual([
      {
        retention: "lifecycle_rules",
        keepDays: 30,
        endpoint: STORAGE.endpoint,
        bucket: STORAGE.bucket,
        prefix: STORAGE.prefix,
        accessKeyId: STORAGE.accessKeyId,
      },
      {
        retention: "pitrus_deletes",
        keepDays: 30,
        endpoint: STORAGE.endpoint,
        bucket: STORAGE.bucket,
        prefix: STORAGE.prefix,
        accessKeyId: STORAGE.accessKeyId,
        namesConfirmed: true,
      },
    ]);
  });

  it("refuse an address that carries credentials or a query, and an invalid bucket, naming the field alone", async () => {
    const ada = await firstAdmin();
    for (const [storage, field] of [
      [{ ...STORAGE, endpoint: "https://user:password@s3.example.test" }, "endpoint"],
      [{ ...STORAGE, endpoint: "ftp://s3.example.test" }, "endpoint"],
      [{ ...STORAGE, bucket: "No_Such" }, "bucket"],
      [{ ...STORAGE, prefix: "/pitrus/" }, "prefix"],
      [{ ...STORAGE, region: "Not A Region" }, "region"],
    ] as const) {
      const refused = await ada.browser.put(
        "/api/settings/storage",
        { ...storage, secretAccessKey: SECRET_KEY },
        await confirmed(ada),
      );
      expect(refused.status).toBe(400);
      const body = await refused.text();
      expect(JSON.parse(body)).toEqual({ code: "invalid_request", field });
      expect(body).not.toContain("password");
    }
    const query = await ada.browser.put(
      "/api/settings/alert-channel",
      { format: "json", url: `${WEBHOOK}?token=x` },
      await confirmed(ada),
    );
    expect(query.status).toBe(400);
  });

  it("refuse an address the server must never call, or would call in clear (docs/adr/0028)", async () => {
    const ada = await firstAdmin();
    const refusals = [
      ["/api/settings/storage", { ...STORAGE, endpoint: "http://169.254.169.254", secretAccessKey: SECRET_KEY }],
      ["/api/settings/storage", { ...STORAGE, endpoint: "https://127.0.0.1:9000", secretAccessKey: SECRET_KEY }],
      ["/api/settings/storage", { ...STORAGE, endpoint: "https://[::ffff:a9fe:a9fe]", secretAccessKey: SECRET_KEY }],
      ["/api/settings/platform-access", { mode: "sealed", panelUrl: "https://[::1]:3000" }],
      ["/api/settings/alert-channel", { format: "json", url: "http://0.0.0.0/hook" }],
    ] as const;
    for (const [path, body] of refusals) {
      const refused = await ada.browser.put(path, body, await confirmed(ada));
      expect(refused.status).toBe(400);
      expect(await code(refused)).toBe("outbound_address_refused");
    }
    const inClear = await ada.browser.put(
      "/api/settings/platform-access",
      { mode: "sealed", panelUrl: "http://203.0.113.5:3000" },
      await confirmed(ada),
    );
    expect(await code(inClear)).toBe("outbound_address_in_clear");
    // Over http, a private address is allowed: the panel inside the platform's network, on a single server.
    for (const panelUrl of ["http://10.0.1.2:3000", "http://dokploy.invalid:3000"]) {
      expect(
        (await ada.browser.put("/api/settings/platform-access", { mode: "sealed", panelUrl }, await confirmed(ada)))
          .status,
      ).toBe(204);
    }
    expect(auditRows().filter((row) => row.action === "storage_changed")).toEqual([]);
  });

  it("are behind a session", async () => {
    const anonymous = new Browser();
    expect((await anonymous.get("/api/settings")).status).toBe(401);
    expect((await anonymous.put("/api/settings/storage", STORAGE)).status).toBe(401);
    expect((await anonymous.get("/api/keys")).status).toBe(401);
    expect((await anonymous.post("/api/platform-key/handover", { key: "x" })).status).toBe(401);
  });
});
