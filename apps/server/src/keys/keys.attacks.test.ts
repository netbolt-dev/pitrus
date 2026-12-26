import { createHash, sign } from "node:crypto";

import { ageStreamEncryption } from "@pitrus/core";
import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { auditRows, Browser, clock, newPasskey, setUp, startServer, stopServer } from "../server.test-support.js";
import { CONFIRMATION_HEADER, CONFIRMATION_LIFETIME, RECOVERY_GRACE } from "./confirmations.js";
import { POSSESSION_CHALLENGE_LIFETIME } from "./keys.service.js";
import {
  type Admin,
  code,
  confirm,
  confirmed,
  createAccountKey,
  createMasterKey,
  firstAdmin,
  invitedAdmin,
  passphraseCopy,
  prfCopy,
  proveHolding,
  sealTo,
  unlock,
} from "./keys.test-support.js";

// The attacks of the security reviews of step S15 (docs/adr/0011): a stolen session cookie, a replayed proof of
// possession, a moved panel or storage, a share of secrets one does not hold (first review, A to F); new recovery codes
// or an invitation from a stolen cookie, an empty share that vouches for a key, a recovery grace that starts over, a
// storage moved by its region or path style (second review, N1 to N6). Each one succeeded before its correction; each
// must now be refused.

beforeEach(startServer);
afterEach(stopServer);

const STORAGE = {
  endpoint: "https://s3.example.test",
  region: "eu-west-1",
  bucket: "backups-for-tests",
  prefix: "pitrus",
  pathStyle: true,
  accessKeyId: "ACCESS-KEY-ID",
  retention: "lifecycle_rules",
};

async function overview(admin: Admin) {
  return (await (await admin.browser.get("/api/keys")).json()) as {
    platformKeySealed: boolean;
    administrators: { id: string; publicKey: string | null; keyConfirmed: boolean; masterKey: boolean }[];
  };
}

describe("A: a stolen session", () => {
  it("cannot add a passkey, nor replace the account key, nor confirm with a passkey of its own", async () => {
    const ada = await firstAdmin();
    const adaKey = await createAccountKey(ada);
    await createMasterKey(ada, adaKey);
    const grace = await invitedAdmin(ada, "Grace");
    await createAccountKey(grace);
    const thief = grace.browser; // Grace's session cookie only
    const thiefPasskey = newPasskey();

    const added = await thief.register("/api/account/passkeys", {}, thiefPasskey);
    expect(added.status).toBe(403);
    expect(await code(added)).toBe("confirmation_required");

    const thiefKey = await ageStreamEncryption.generateKeyPair();
    const reset = await thief.post("/api/keys/account-key/reset", {
      publicKey: thiefKey.publicKey,
      copy: { method: "passphrase", sealed: passphraseCopy() },
    });
    expect(await code(reset)).toBe("confirmation_required");

    const ownPasskey = await confirm(grace, thiefPasskey);
    expect(await code(ownPasskey)).toBe("unknown_passkey");
    const listed = (await overview(ada)).administrators.find((admin) => admin.id === grace.id);
    expect(listed?.publicKey).not.toBe(thiefKey.publicKey);
  });

  it("a replaced account key receives nothing until another administrator checks it, and every page says so", async () => {
    const ada = await firstAdmin();
    const adaKey = await createAccountKey(ada);
    const master = await createMasterKey(ada, adaKey);
    const grace = await invitedAdmin(ada, "Grace");
    const firstKey = await createAccountKey(grace);
    expect(
      (
        await ada.browser.post(
          "/api/keys/share",
          {
            accountId: grace.id,
            publicKey: firstKey.publicKey,
            confirmKey: true,
            masterKey: await sealTo(firstKey.publicKey, master.privateKey.reveal()),
          },
          await confirmed(ada),
        )
      ).status,
    ).toBe(204);

    // Grace replaces her key, with her passkey: every session of her account closes, the one a thief copied included,
    // and her browser gets a new one.
    const phone = new Browser();
    expect((await phone.signInWithPasskey(grace.passkey)).status).toBe(200);
    const thief = grace.browser.stolen();
    expect(await thief.signedIn()).toBe(true);
    const replacement = await ageStreamEncryption.generateKeyPair();
    const reset = await grace.browser.post(
      "/api/keys/account-key/reset",
      { publicKey: replacement.publicKey, copy: { method: "passphrase", sealed: passphraseCopy() } },
      await confirmed(grace),
    );
    expect(reset.status).toBe(204);
    expect(await phone.signedIn()).toBe(false);
    expect(await thief.signedIn()).toBe(false);
    expect(await grace.browser.signedIn()).toBe(true);

    const installation = (await (await ada.browser.get("/api/installation")).json()) as {
      unconfirmedKeys: { id: string; name: string; state: string }[];
    };
    expect(installation.unconfirmedKeys).toEqual([
      expect.objectContaining({ id: grace.id, name: "Grace", state: "replaced_key" }),
    ]);
    expect((await overview(ada)).administrators.find((admin) => admin.id === grace.id)).toMatchObject({
      publicKey: replacement.publicKey,
      keyConfirmed: false,
      masterKey: false,
    });

    const sealed = await sealTo(replacement.publicKey, master.privateKey.reveal());
    // Sealed to the key the browser read before the replacement: refused.
    const stale = await ada.browser.post(
      "/api/keys/share",
      { accountId: grace.id, publicKey: firstKey.publicKey, confirmKey: true, masterKey: sealed },
      await confirmed(ada),
    );
    expect(await code(stale)).toBe("key_changed");
    // Without checking the new key's fingerprint: refused.
    const unchecked = await ada.browser.post(
      "/api/keys/share",
      { accountId: grace.id, publicKey: replacement.publicKey, confirmKey: false, masterKey: sealed },
      await confirmed(ada),
    );
    expect(await code(unchecked)).toBe("key_not_confirmed");
    // Nor in the copies Ada makes for everyone when she keeps the master key again.
    const copies = {
      [ada.id]: await sealTo(adaKey.publicKey, master.privateKey.reveal()),
      [grace.id]: sealed,
    };
    const keep = await ada.browser.post(
      "/api/keys/master-key/keep",
      { proof: await proveHolding(ada, master, "keep"), copies },
      await confirmed(ada),
    );
    expect(await code(keep)).toBe("key_not_confirmed");

    // Checked with Grace: shared, and confirmed.
    const checked = await ada.browser.post(
      "/api/keys/share",
      { accountId: grace.id, publicKey: replacement.publicKey, confirmKey: true, masterKey: sealed },
      await confirmed(ada),
    );
    expect(checked.status).toBe(204);
    expect((await overview(ada)).administrators.find((admin) => admin.id === grace.id)?.keyConfirmed).toBe(true);
    expect(
      ((await (await ada.browser.get("/api/installation")).json()) as { unconfirmedKeys: unknown[] }).unconfirmedKeys,
    ).toEqual([]);
  });

  it("stops counting the master key as kept when nobody holds a copy of it any more", async () => {
    const ada = await firstAdmin();
    const adaKey = await createAccountKey(ada);
    await createMasterKey(ada, adaKey);
    const replacement = await ageStreamEncryption.generateKeyPair();
    await ada.browser.post(
      "/api/keys/account-key/reset",
      { publicKey: replacement.publicKey, copy: { method: "passphrase", sealed: passphraseCopy() } },
      await confirmed(ada),
    );
    expect(await (await ada.browser.get("/api/installation")).json()).toMatchObject({ masterKey: "not_kept" });
    expect(auditRows().at(-1)).toMatchObject({ action: "master_key_kept", details: { kept: false } });
  });
});

describe("B: a proof of possession", () => {
  it("serves once, for its action and its account, on a challenge of the server", async () => {
    const ada = await firstAdmin();
    const adaKey = await createAccountKey(ada);
    const master = await createMasterKey(ada, adaKey);
    const copies = { [ada.id]: await sealTo(adaKey.publicKey, master.privateKey.reveal()) };

    const forKeep = await proveHolding(ada, master, "keep");
    const replayedElsewhere = await ada.browser.post(
      "/api/keys/master-key/stop-keeping",
      { proof: forKeep },
      await confirmed(ada),
    );
    expect(await code(replayedElsewhere)).toBe("possession_refused");

    const signedForStop = await proveHolding(ada, master, "keep", { action: "stop_keeping" });
    expect(
      await code(
        await ada.browser.post("/api/keys/master-key/keep", { proof: signedForStop, copies }, await confirmed(ada)),
      ),
    ).toBe("possession_refused");
    const signedForAnother = await proveHolding(ada, master, "stop_keeping", { accountId: "someone-else" });
    expect(
      await code(
        await ada.browser.post("/api/keys/master-key/stop-keeping", { proof: signedForAnother }, await confirmed(ada)),
      ),
    ).toBe("possession_refused");

    const proof = await proveHolding(ada, master, "stop_keeping");
    expect((await ada.browser.post("/api/keys/master-key/stop-keeping", { proof }, await confirmed(ada))).status).toBe(
      204,
    );
    const twice = await ada.browser.post("/api/keys/master-key/stop-keeping", { proof }, await confirmed(ada));
    expect(await code(twice)).toBe("possession_refused");

    const late = await proveHolding(ada, master, "keep");
    clock.advance(POSSESSION_CHALLENGE_LIFETIME);
    expect(
      await code(await ada.browser.post("/api/keys/master-key/keep", { proof: late, copies }, await confirmed(ada))),
    ).toBe("possession_refused");
  });
});

describe("C: the copies of an account key", () => {
  it("are neither added nor removed without a confirmation, never overwritten, and the last one stays", async () => {
    const ada = await firstAdmin();
    await createAccountKey(ada);
    const passphrase = { method: "passphrase", sealed: passphraseCopy() };
    expect(await code(await ada.browser.post("/api/keys/unlock-methods", { copy: passphrase }))).toBe(
      "confirmation_required",
    );
    expect(
      (await ada.browser.post("/api/keys/unlock-methods", { copy: passphrase }, await confirmed(ada))).status,
    ).toBe(204);

    const overwrite = await ada.browser.post(
      "/api/keys/unlock-methods",
      { copy: { method: "passphrase", sealed: passphraseCopy() } },
      await confirmed(ada),
    );
    expect(await code(overwrite)).toBe("unlock_method_exists");
    const passkeyCopy = { method: "passkey", credentialId: ada.passkey.id.toString("base64url"), sealed: prfCopy() };
    expect(
      await code(await ada.browser.post("/api/keys/unlock-methods", { copy: passkeyCopy }, await confirmed(ada))),
    ).toBe("unlock_method_exists");

    expect(await code(await ada.browser.delete("/api/keys/unlock-methods/passphrase"))).toBe("confirmation_required");
    expect((await ada.browser.delete("/api/keys/unlock-methods/passphrase", await confirmed(ada))).status).toBe(204);
    const last = await ada.browser.delete(
      `/api/keys/unlock-methods/${ada.passkey.id.toString("base64url")}`,
      await confirmed(ada),
    );
    expect(await code(last)).toBe("last_unlock_method");
  });
});

describe("D: the panel's address", () => {
  it("moved, deletes the sealed platform key and forgets the one handed over; required but by hand", async () => {
    const ada = await firstAdmin();
    const adaKey = await createAccountKey(ada);
    const panel = { mode: "sealed", panelUrl: "https://panel.example.test" };
    expect(await code(await ada.browser.put("/api/settings/platform-access", panel))).toBe("confirmation_required");
    expect((await ada.browser.put("/api/settings/platform-access", panel, await confirmed(ada))).status).toBe(204);
    const key = "platform-key-for-the-tests";
    const sealed = { key, copies: { [ada.id]: await sealTo(adaKey.publicKey, key) } };
    expect((await ada.browser.post("/api/keys/platform-key", sealed, await confirmed(ada))).status).toBe(204);
    await ada.browser.post("/api/platform-key/handover", { key: "platform-key-for-the-tests" });

    const moved = await ada.browser.put(
      "/api/settings/platform-access",
      { mode: "sealed", panelUrl: "https://elsewhere.example.test" },
      await confirmed(ada),
    );
    expect(moved.status).toBe(204);
    expect((await overview(ada)).platformKeySealed).toBe(false);
    expect(await (await ada.browser.get("/api/platform-key")).json()).toMatchObject({ held: false });
    expect(auditRows().at(-1)).toMatchObject({
      action: "platform_access_changed",
      details: { mode: "sealed", panelUrl: "https://elsewhere.example.test" },
    });

    const missing = await ada.browser.put(
      "/api/settings/platform-access",
      { mode: "disposable", panelUrl: null },
      await confirmed(ada),
    );
    expect(await code(missing)).toBe("panel_address_missing");
  });
});

describe("E: a share", () => {
  it("of secrets the sharer does not hold is refused", async () => {
    const ada = await firstAdmin();
    const adaKey = await createAccountKey(ada);
    await createMasterKey(ada, adaKey);
    const grace = await invitedAdmin(ada, "Grace");
    await createAccountKey(grace);
    const bob = await invitedAdmin(ada, "Bob");
    const bobKey = await createAccountKey(bob);
    const planted = {
      accountId: bob.id,
      publicKey: bobKey.publicKey,
      confirmKey: true,
      masterKey: await sealTo(bobKey.publicKey, "not the master key"),
      platformKey: await sealTo(bobKey.publicKey, "attacker platform key"),
    };
    expect(await code(await grace.browser.post("/api/keys/share", planted))).toBe("confirmation_required");
    // Grace holds nothing: she can neither vouch for Bob's key, nor give a secret she lacks to a confirmed key.
    expect(await code(await grace.browser.post("/api/keys/share", planted, await confirmed(grace)))).toBe(
      "not_a_guarantor",
    );
    const toAda = {
      accountId: ada.id,
      publicKey: adaKey.publicKey,
      confirmKey: false,
      platformKey: await sealTo(adaKey.publicKey, "attacker platform key"),
    };
    expect(await code(await grace.browser.post("/api/keys/share", toAda, await confirmed(grace)))).toBe(
      "own_copy_missing",
    );
    const material = (await (await unlock(bob)).json()) as { masterKey: unknown; platformKey: unknown };
    expect(material).toMatchObject({ masterKey: null, platformKey: null });
    expect(((await (await unlock(ada)).json()) as { platformKey: unknown }).platformKey).toBeNull();
  });
});

describe("F: the storage", () => {
  it("moved elsewhere needs its secret key again, and the change is recorded without it", async () => {
    const ada = await firstAdmin();
    const secret = { ...STORAGE, secretAccessKey: "test-storage-secret" };
    expect(await code(await ada.browser.put("/api/settings/storage", secret))).toBe("confirmation_required");
    expect((await ada.browser.put("/api/settings/storage", secret, await confirmed(ada))).status).toBe(204);
    for (const moved of [
      { ...STORAGE, endpoint: "https://elsewhere.example.test" },
      { ...STORAGE, bucket: "another-bucket" },
      { ...STORAGE, accessKeyId: "ANOTHER-KEY-ID" },
    ]) {
      expect(await code(await ada.browser.put("/api/settings/storage", moved, await confirmed(ada)))).toBe(
        "storage_secret_missing",
      );
    }
    // The retention alone may change without it.
    expect(
      (
        await ada.browser.put(
          "/api/settings/storage",
          { ...STORAGE, retention: "keep_everything" },
          await confirmed(ada),
        )
      ).status,
    ).toBe(204);
    const recorded = auditRows().filter((row) => row.action === "storage_changed");
    expect(recorded.at(-1)?.details).toEqual({
      retention: "keep_everything",
      keepDays: 30,
      endpoint: STORAGE.endpoint,
      bucket: STORAGE.bucket,
      prefix: STORAGE.prefix,
      accessKeyId: STORAGE.accessKeyId,
    });
    expect(JSON.stringify(recorded)).not.toContain("test-storage-secret");
  });
});

describe("a confirmation", () => {
  it("serves once, in its session, for five minutes", async () => {
    const ada = await firstAdmin();
    const headers = await confirmed(ada);
    const copy = { method: "passphrase", sealed: passphraseCopy() };
    const pair = await ageStreamEncryption.generateKeyPair();
    expect((await ada.browser.post("/api/keys/account-key", { publicKey: pair.publicKey, copy }, headers)).status).toBe(
      204,
    );
    expect(await code(await ada.browser.delete("/api/keys/unlock-methods/passphrase", headers))).toBe(
      "confirmation_required",
    );

    const phone = new Browser();
    expect((await phone.signInWithPasskey(ada.passkey)).status).toBe(200);
    const elsewhere = await confirmed(ada);
    expect(
      await code(
        await phone.put("/api/settings/alert-channel", { format: "json", url: "https://x.example.test/h" }, elsewhere),
      ),
    ).toBe("confirmation_required");

    const late = await confirmed(ada);
    clock.advance(CONFIRMATION_LIFETIME);
    expect(
      await code(
        await ada.browser.put("/api/settings/alert-channel", { format: "json", url: "https://x.example.test/h" }, late),
      ),
    ).toBe("confirmation_required");
    // The confirmation is taken before the request is read: an unknown one is refused first, a known one is spent
    // even when the request is then refused.
    expect(await code(await ada.browser.post("/api/keys/account-key", {}, { [CONFIRMATION_HEADER]: "x" }))).toBe(
      "confirmation_required",
    );
    const spent = await confirmed(ada);
    expect(await code(await ada.browser.post("/api/keys/account-key", {}, spent))).toBe("invalid_request");
    expect(await code(await ada.browser.put("/api/settings/alert-channel", { format: "json" }, spent))).toBe(
      "confirmation_required",
    );
  });

  it("is not needed to add a passkey shortly after signing in with a recovery code", async () => {
    const browser = new Browser();
    const lost = newPasskey();
    const [first = "", second = ""] = await setUp(browser, lost);
    await browser.post("/api/sign-out");
    expect((await browser.post("/api/sign-in/recovery-code", { codes: [first] })).status).toBe(200);
    expect((await browser.register("/api/account/passkeys", {}, newPasskey())).status).toBe(204);

    await browser.post("/api/sign-out");
    expect((await browser.post("/api/sign-in/recovery-code", { codes: [second] })).status).toBe(200);
    clock.advance(RECOVERY_GRACE);
    expect(await code(await browser.register("/api/account/passkeys", {}, newPasskey()))).toBe("confirmation_required");
  });
});

describe("the platform key handed over", () => {
  it("is never an age private key", async () => {
    const ada = await firstAdmin();
    await ada.browser.put(
      "/api/settings/platform-access",
      { mode: "disposable", panelUrl: "https://panel.example.test" },
      await confirmed(ada),
    );
    const master = await ageStreamEncryption.generateKeyPair();
    const refused = await ada.browser.post("/api/platform-key/handover", { key: master.privateKey.reveal() });
    expect(await code(refused)).toBe("invalid_request");
  });
});

describe("N1: new recovery codes", () => {
  it("are not given to a stolen cookie, which therefore never signs in by a code of its own", async () => {
    const ada = await firstAdmin();
    await createAccountKey(ada);
    const thief = ada.browser.stolen();
    expect(await code(await thief.post("/api/account/recovery-codes"))).toBe("confirmation_required");
    // Nothing changed: Ada is still signed in, and her codes are still the old ones.
    expect(await ada.browser.signedIn()).toBe(true);
    expect(auditRows().some((row) => row.action === "recovery_codes_replaced")).toBe(false);
    const replaced = await ada.browser.post("/api/account/recovery-codes", {}, await confirmed(ada));
    expect(replaced.status).toBe(200);
  });
});

describe("N2: an invitation", () => {
  it("is not created by a stolen cookie, and a new administrator is shown to the others until vouched for", async () => {
    const ada = await firstAdmin();
    const adaKey = await createAccountKey(ada);
    await createMasterKey(ada, adaKey);
    expect(await code(await ada.browser.stolen().post("/api/invitations"))).toBe("confirmation_required");

    const unconfirmed = async () =>
      ((await (await ada.browser.get("/api/installation")).json()) as { unconfirmedKeys: { state: string }[] })
        .unconfirmedKeys;
    const grace = await invitedAdmin(ada, "Grace");
    expect(await unconfirmed()).toEqual([expect.objectContaining({ id: grace.id, name: "Grace", state: "no_key" })]);
    const graceKey = await createAccountKey(grace);
    expect(await unconfirmed()).toEqual([expect.objectContaining({ id: grace.id, state: "new_key" })]);
    const shared = await ada.browser.post(
      "/api/keys/share",
      {
        accountId: grace.id,
        publicKey: graceKey.publicKey,
        confirmKey: true,
        masterKey: await sealTo(graceKey.publicKey, "the master key, sealed again"),
      },
      await confirmed(ada),
    );
    expect(shared.status).toBe(204);
    expect(await unconfirmed()).toEqual([]);
  });
});

describe("N3: vouching for a key", () => {
  it("takes a share that gives something, by an administrator who holds the master key", async () => {
    const ada = await firstAdmin();
    const adaKey = await createAccountKey(ada);
    await createMasterKey(ada, adaKey);
    const grace = await invitedAdmin(ada, "Grace");
    const graceKey = await createAccountKey(grace);
    const mallory = await invitedAdmin(ada, "Mallory");
    await createAccountKey(mallory);

    // Mallory holds nothing: an empty share confirms nothing, and nor does one of a secret she lacks.
    const empty = { accountId: grace.id, publicKey: graceKey.publicKey, confirmKey: true };
    expect(await code(await mallory.browser.post("/api/keys/share", empty, await confirmed(mallory)))).toBe(
      "nothing_to_share",
    );
    const planted = { ...empty, platformKey: await sealTo(graceKey.publicKey, "attacker platform key") };
    expect(await code(await mallory.browser.post("/api/keys/share", planted, await confirmed(mallory)))).toBe(
      "not_a_guarantor",
    );
    // Even Ada, who holds the master key, gives something when she vouches.
    expect(await code(await ada.browser.post("/api/keys/share", empty, await confirmed(ada)))).toBe("nothing_to_share");
    expect((await overview(ada)).administrators.find((admin) => admin.id === grace.id)?.keyConfirmed).toBe(false);
  });

  it("while nothing at all is sealed, is done by an administrator whose own key is confirmed, and by no other", async () => {
    const ada = await firstAdmin();
    const adaKey = await createAccountKey(ada);
    // Not kept: no copy of the master key, and no platform key sealed.
    await createMasterKey(ada, adaKey, false);
    const grace = await invitedAdmin(ada, "Grace");
    const graceKey = await createAccountKey(grace);
    const bob = await invitedAdmin(ada, "Bob");
    const bobKey = await createAccountKey(bob);

    const vouchForBob = { accountId: bob.id, publicKey: bobKey.publicKey, confirmKey: true };
    expect(await code(await grace.browser.post("/api/keys/share", vouchForBob, await confirmed(grace)))).toBe(
      "not_a_guarantor",
    );
    const vouchForGrace = { accountId: grace.id, publicKey: graceKey.publicKey, confirmKey: true };
    expect((await ada.browser.post("/api/keys/share", vouchForGrace, await confirmed(ada))).status).toBe(204);
    expect((await overview(ada)).administrators.find((admin) => admin.id === grace.id)?.keyConfirmed).toBe(true);
    // A key confirmed already gets nothing from an empty share.
    expect(
      await code(
        await ada.browser.post("/api/keys/share", { ...vouchForGrace, confirmKey: false }, await confirmed(ada)),
      ),
    ).toBe("nothing_to_share");
  });
});

describe("N4: the grace of a recovery code", () => {
  it("does not start over when the sessions are renewed: the new one is a passkey's", async () => {
    const browser = new Browser();
    const lost = newPasskey();
    const [first = ""] = await setUp(browser, lost);
    await browser.post("/api/sign-out");
    expect((await browser.post("/api/sign-in/recovery-code", { codes: [first] })).status).toBe(200);
    const found = newPasskey();
    expect((await browser.register("/api/account/passkeys", {}, found)).status).toBe(204);
    const admin = { browser, passkey: found, id: "" };
    clock.advance(RECOVERY_GRACE - 60_000);
    await createAccountKey(admin);
    const replaced = await ageStreamEncryption.generateKeyPair();
    const reset = await browser.post(
      "/api/keys/account-key/reset",
      { publicKey: replaced.publicKey, copy: { method: "passphrase", sealed: passphraseCopy() } },
      await confirmed(admin),
    );
    expect(reset.status).toBe(204);
    expect(await (await browser.get("/api/session")).json()).toMatchObject({ method: "passkey" });
    // Right after the renewal, and later on, a passkey is added only with a confirmation.
    expect(await code(await browser.register("/api/account/passkeys", {}, newPasskey()))).toBe("confirmation_required");
    clock.advance(RECOVERY_GRACE - 60_000);
    expect(await code(await browser.register("/api/account/passkeys", {}, newPasskey()))).toBe("confirmation_required");
  });
});

describe("N6: the storage", () => {
  it("needs its secret key again when its region or path style changes", async () => {
    const ada = await firstAdmin();
    await ada.browser.put(
      "/api/settings/storage",
      { ...STORAGE, secretAccessKey: "test-storage-secret" },
      await confirmed(ada),
    );
    for (const moved of [{ pathStyle: false }, { region: "us-east-1" }]) {
      expect(
        await code(await ada.browser.put("/api/settings/storage", { ...STORAGE, ...moved }, await confirmed(ada))),
      ).toBe("storage_secret_missing");
    }
  });
});

describe("the confirmation ceremony", () => {
  it("gives nothing for an assertion without user verification", async () => {
    const ada = await firstAdmin();
    expect(await code(await resigned(ada, 0x01))).toBe("passkey_refused");
    expect((await resigned(ada, 0x05)).status).toBe(200);
  });

  it("gives a token that serves once, even sent twice at once", async () => {
    const ada = await firstAdmin();
    const headers = await confirmed(ada);
    const results = await Promise.all(
      [1, 2].map((n) =>
        ada.browser.put(
          "/api/settings/alert-channel",
          { format: "json", url: `https://x.example.test/${String(n)}` },
          headers,
        ),
      ),
    );
    expect(results.map((result) => result.status).sort()).toEqual([204, 403]);
  });

  it("stops at 30 a minute from one address", async () => {
    const ada = await firstAdmin();
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 31; attempt++) {
      statuses.push((await confirm(ada)).status);
    }
    expect(statuses.slice(0, 30).every((status) => status === 200)).toBe(true);
    expect(statuses[30]).toBe(429);
  });
});

/** The passkey's answer to a confirmation, signed again with the flags given (0x05: present and verified; 0x01: present). */
async function resigned(admin: Admin, flags: number): Promise<Response> {
  const options = (await (
    await admin.browser.post("/api/keys/unlock/options")
  ).json()) as PublicKeyCredentialRequestOptionsJSON;
  const answer = admin.passkey.authenticate(options);
  const authenticatorData = Buffer.from(answer.response.authenticatorData, "base64url");
  authenticatorData[32] = flags;
  const clientData = createHash("sha256").update(Buffer.from(answer.response.clientDataJSON, "base64url")).digest();
  const privateKey = (admin.passkey as unknown as { privateKey: Parameters<typeof sign>[2] }).privateKey;
  const signature = sign("sha256", Buffer.concat([authenticatorData, clientData]), privateKey);
  return admin.browser.post("/api/keys/confirm", {
    credential: {
      ...answer,
      response: {
        ...answer.response,
        authenticatorData: authenticatorData.toString("base64url"),
        signature: signature.toString("base64url"),
      },
    },
  });
}
