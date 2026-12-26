import {
  ageStreamEncryption,
  deriveCertificationKey,
  type KeyPair,
  type ObjectStorage,
  type Platform,
  type Secret,
  STORAGE_TRIAL_KEY,
} from "@pitrus/core";
import { FakeEngine, FakePlatform, MemoryObjectStorage } from "@pitrus/core/testing";
import { DokployError, DokployKeyRefused } from "@pitrus/platform-dokploy";
import { S3StorageError } from "@pitrus/storage-s3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CONFIRMATION_HEADER } from "../keys/confirmations.js";
import { RememberingBrowser } from "../keys/key-opening.test-support.js";
import { type Admin, code, confirmed, prfCopy, sealTo, toolDataDump } from "../keys/keys.test-support.js";
import type { MonitoringPorts } from "../monitoring/monitoring.ports.js";
import { auditRows, newPasskey, startServerWithTrials, stopServer } from "../server.test-support.js";

// The first visit (docs/adr/0057), a step at a time: each is saved when it ends, on the signature of the browser that
// created the account, once what it gives was tried. The interface's part is in apps/web/e2e.

const KEY = "platform-key-of-the-tests";
const WEBHOOK = "https://hooks.example.test/secret-path";
const STORAGE = {
  endpoint: "https://s3.example.test",
  region: "eu-west-1",
  bucket: "backups-for-tests",
  prefix: "pitrus",
  pathStyle: true,
  accessKeyId: "ACCESS-KEY-ID",
  secretAccessKey: "storage-secret-key-of-the-tests",
  retention: "lifecycle_rules",
  keepDays: 30,
};
const PANEL = { mode: "sealed", panelUrl: "https://panel.example.test" };

/** What the server reaches, which each test changes. */
let storage: ObjectStorage;
let storageCalls: number;
let platform: Platform;
let sent: { readonly url: string; readonly body: string }[];
let channelAnswers: boolean;

const monitoring: MonitoringPorts = {
  storage: () => {
    storageCalls += 1;
    return storage;
  },
  inspect: (_access, _rule, now) => Promise.resolve({ checkedAt: now }),
  send: (url, request) => {
    if (!channelAnswers) return Promise.reject(new Error("The channel's address answered the alert with 404."));
    sent.push({ url: url.reveal(), body: request.body });
    return Promise.resolve();
  },
  engine: () => undefined,
};

beforeEach(async () => {
  storage = new MemoryObjectStorage();
  storageCalls = 0;
  platform = new FakePlatform();
  sent = [];
  channelAnswers = true;
  await startServerWithTrials({
    monitoring,
    ports: { platform: () => platform, engine: new FakeEngine({ versions: ["1"] }), storage: () => storage },
  });
});
afterEach(stopServer);

interface Visitor extends Admin {
  readonly browser: RememberingBrowser;
  readonly accountKey: KeyPair;
}

/** The first step: the account, with a passkey, and its key. */
async function visitor(): Promise<Visitor> {
  const browser = new RememberingBrowser();
  const passkey = newPasskey();
  const { id, confirmation } = await browser.startVisit(passkey);
  const accountKey = await ageStreamEncryption.generateKeyPair();
  const copy = { method: "passkey", credentialId: passkey.id.toString("base64url"), sealed: prfCopy() };
  const body = { publicKey: accountKey.publicKey, copy };
  const made = await browser.post("/api/keys/account-key", body, { [CONFIRMATION_HEADER]: confirmation });
  expect(made.status).toBe(204);
  return { browser, passkey, id, accountKey };
}

const inPlace = async ({ browser }: Admin) =>
  (await (await browser.get("/api/installation")).json()) as {
    inPlace: object;
    masterKey: string;
    remembered: boolean;
  };
const sealedKey = async (ada: Visitor) => ({
  key: KEY,
  copies: { [ada.id]: await sealTo(ada.accountKey.publicKey, KEY) },
});
const answer = async (response: Response) => ({ status: response.status, body: await response.json() });

describe("the first visit", () => {
  it("saves each step on the signature of the browser, without another passkey", async () => {
    const ada = await visitor();
    const { browser } = ada;
    const nothing = { storage: false, platformAccess: false, alertChannel: false, recoveryCodes: false };
    expect(await inPlace(ada)).toMatchObject({ remembered: true, masterKey: "missing", inPlace: nothing });

    expect((await browser.put("/api/settings/storage", STORAGE)).status).toBe(204);
    expect(await inPlace(ada)).toMatchObject({ inPlace: { ...nothing, storage: true } });

    const access = await browser.put("/api/settings/platform-access", { ...PANEL, sealed: await sealedKey(ada) });
    expect(access.status).toBe(204);

    const made = await browser.post("/api/account/recovery-codes");
    expect(((await made.json()) as { recoveryCodes: string[] }).recoveryCodes).toHaveLength(10);
    const master = await ageStreamEncryption.generateKeyPair();
    const kept = await browser.post("/api/keys/master-key", {
      publicKey: master.publicKey,
      certificationKey: deriveCertificationKey(master.privateKey).verifyingKey,
      kept: true,
      copies: { [ada.id]: await sealTo(ada.accountKey.publicKey, master.privateKey.reveal()) },
    });
    expect(kept.status).toBe(204);

    expect((await browser.put("/api/settings/alert-channel", { format: "discord", url: WEBHOOK })).status).toBe(204);
    expect(await inPlace(ada)).toMatchObject({
      masterKey: "kept",
      inPlace: { storage: true, platformAccess: true, alertChannel: true, recoveryCodes: true },
    });
    expect(auditRows().map((row) => row.action)).toEqual([
      "account_created",
      "account_key_created",
      "storage_changed",
      "platform_access_changed",
      "platform_key_sealed",
      "recovery_codes_created",
      "master_key_created",
      "alert_channel_changed",
    ]);
    // The key was tried, and only its sealed copies stay; no secret goes to the audit log.
    expect(toolDataDump()).not.toContain(KEY);
    expect(JSON.stringify(auditRows())).not.toMatch(/secret/u);
  });

  it("goes on in another browser, which signs in", async () => {
    const ada = await visitor();
    expect((await ada.browser.put("/api/settings/storage", STORAGE)).status).toBe(204);
    const phone = new RememberingBrowser();
    expect((await phone.signInWithPasskey(ada.passkey)).status).toBe(200);
    expect(await inPlace({ ...ada, browser: phone })).toMatchObject({ inPlace: { storage: true } });
    expect((await phone.put("/api/settings/platform-access", { mode: "manual", panelUrl: null })).status).toBe(204);
  });

  it("wants the person in a browser that cannot remember the keys", async () => {
    const ada = await visitor();
    const other = new RememberingBrowser();
    await other.signInWithPasskey(ada.passkey);
    const thief = other.stolen();
    expect(await code(await thief.put("/api/settings/storage", STORAGE))).toBe("browser_proof_required");
    expect(await inPlace(ada)).toMatchObject({ inPlace: { storage: false } });
  });
});

describe("the storage", () => {
  /** A storage that answers a write, or the reading back, with an error. */
  class Refusing extends MemoryObjectStorage {
    constructor(
      private readonly phase: "write" | "read",
      private readonly status?: number,
      private readonly code?: string,
    ) {
      super();
    }

    private refusal(): S3StorageError {
      return new S3StorageError("the trial", this.status, this.code, STORAGE_TRIAL_KEY);
    }

    override put(key: string, content: Uint8Array | ReadableStream<Uint8Array>): Promise<void> {
      return this.phase === "write" ? Promise.reject(this.refusal()) : super.put(key, content);
    }

    override get(key: string) {
      return this.phase === "read" ? Promise.reject(this.refusal()) : super.get(key);
    }
  }

  it("is tried by a small object written and read back, which stays", async () => {
    const { browser } = await visitor();
    const memory = new MemoryObjectStorage();
    storage = memory;
    expect((await browser.put("/api/settings/storage", STORAGE)).status).toBe(204);
    expect(memory.keys()).toEqual([STORAGE_TRIAL_KEY]);
  });

  it.each([
    ["no answer", ["write"], "storage_address_refused", "endpoint"],
    ["a web page", ["write", 404], "storage_address_refused", "endpoint"],
    ["another region", ["write", 400, "AuthorizationHeaderMalformed"], "storage_region_refused", "region"],
    ["a redirection to the bucket's region", ["write", 301, "PermanentRedirect"], "storage_region_refused", "region"],
    ["no such bucket", ["write", 404, "NoSuchBucket"], "storage_bucket_refused", "bucket"],
    ["a key with no right there", ["write", 403, "AccessDenied"], "storage_bucket_refused", "bucket"],
    ["a wrong key ID", ["write", 403, "InvalidAccessKeyId"], "storage_key_refused", "secretAccessKey"],
    ["a wrong secret key", ["write", 403, "SignatureDoesNotMatch"], "storage_key_refused", "secretAccessKey"],
    ["a key that may not read", ["read", 403, "AccessDenied"], "storage_read_refused", "secretAccessKey"],
  ] as const)("says what to correct when it answers %s, and saves nothing", async (_name, refusal, refused, field) => {
    const ada = await visitor();
    storage = new Refusing(...(refusal as unknown as ConstructorParameters<typeof Refusing>));
    const response = await ada.browser.put("/api/settings/storage", STORAGE);
    expect(await answer(response)).toEqual({ status: 422, body: { code: refused, field } });
    expect(await inPlace(ada)).toMatchObject({ inPlace: { storage: false } });
    expect(auditRows().map((row) => row.action)).not.toContain("storage_changed");
  });

  it("is refused when it gives back something else than what was written", async () => {
    const { browser } = await visitor();
    storage = new (class extends MemoryObjectStorage {
      override put(key: string): Promise<void> {
        return super.put(key, new Uint8Array([1, 2, 3]));
      }
    })();
    expect(await code(await browser.put("/api/settings/storage", STORAGE))).toBe("storage_read_refused");
  });

  it("is tried again when its place or its key changes, and not when only what it keeps does", async () => {
    const ada = await visitor();
    const { secretAccessKey, ...rest } = STORAGE;
    const save = async (change: object) => {
      const before = storageCalls;
      const response = await ada.browser.put("/api/settings/storage", { ...rest, ...change }, await confirmed(ada));
      expect(response.status).toBe(204);
      return storageCalls - before;
    };
    expect(await save({ secretAccessKey })).toBe(1);
    expect(await save({ keepDays: 60 })).toBe(0);
    expect(await save({ secretAccessKey, keepDays: 60 })).toBe(0);
    expect(await save({ prefix: "elsewhere", keepDays: 60 })).toBe(1);
    expect(await save({ secretAccessKey: "another-secret-key", prefix: "elsewhere", keepDays: 60 })).toBe(1);
    expect(await save({ secretAccessKey, bucket: "other-backups" })).toBe(1);
  });
});

describe("the platform's key", () => {
  /** A platform whose first call fails. */
  class Failing extends FakePlatform {
    constructor(private readonly error: Error) {
      super();
    }

    override open(apiKey: Secret) {
      return Object.assign(super.open(apiKey), { release: () => Promise.reject(this.error) });
    }
  }

  const REFUSALS: readonly (readonly [string, Error, string, string])[] = [
    ["refused", new DokployKeyRefused(), "platform_key_refused", "key"],
    [
      "sent to an address that does not answer",
      new DokployError("settings.getDokployVersion", 0, "no answer"),
      "platform_address_refused",
      "panelUrl",
    ],
    ["sent to something else", new SyntaxError("Unexpected token <"), "platform_address_refused", "panelUrl"],
  ];

  it.each(REFUSALS)("%s, is not kept, and the answer says what to correct", async (_name, error, refused, field) => {
    const ada = await visitor();
    platform = new Failing(error);
    const body = { ...PANEL, sealed: await sealedKey(ada) };
    const response = await ada.browser.put("/api/settings/platform-access", body);
    expect(await answer(response)).toEqual({ status: 422, body: { code: refused, field } });
    expect(await inPlace(ada)).toMatchObject({ inPlace: { platformAccess: false } });
    expect(await (await ada.browser.get("/api/keys")).json()).toMatchObject({ platformKeySealed: false });
  });

  it("replaced in the settings, is tried too, and the former one stays when it is refused", async () => {
    const ada = await visitor();
    await ada.browser.put("/api/settings/platform-access", { ...PANEL, sealed: await sealedKey(ada) });
    platform = new Failing(new DokployKeyRefused());
    const refused = await ada.browser.post("/api/keys/platform-key", await sealedKey(ada), await confirmed(ada));
    expect(await code(refused)).toBe("platform_key_refused");
    expect(await (await ada.browser.get("/api/keys")).json()).toMatchObject({ platformKeySealed: true });
  });

  it("is never an age private key, nor sealed without being given to try", async () => {
    const ada = await visitor();
    const sealed = await sealedKey(ada);
    // Shaped like the private key of a rescue file, pasted in the wrong field.
    const ageIdentity = "AGE-SECRET-KEY-PQ-1ABC";
    for (const wrong of [{ ...sealed, key: ageIdentity }, { copies: sealed.copies }]) {
      const response = await ada.browser.put("/api/settings/platform-access", { ...PANEL, sealed: wrong });
      expect(await code(response)).toBe("invalid_request");
    }
  });
});

describe("the alert channel", () => {
  const trial = (ada: Admin, body: object) => ada.browser.post("/api/settings/alert-channel/trial", body);

  it("is tried by a message, before it is saved or after, and keeps nothing", async () => {
    const ada = await visitor();
    expect((await trial(ada, { format: "discord", url: WEBHOOK })).status).toBe(204);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe(WEBHOOK);
    expect(sent[0]?.body).toContain("trial message");
    expect(await inPlace(ada)).toMatchObject({ inPlace: { alertChannel: false } });

    expect(await code(await trial(ada, { format: "discord" }))).toBe("invalid_request");
    await ada.browser.put("/api/settings/alert-channel", { format: "slack", url: WEBHOOK });
    expect((await trial(ada, { format: "slack" })).status).toBe(204);
    expect(sent).toHaveLength(2);
  });

  it("says that the message did not leave, without the address", async () => {
    const ada = await visitor();
    channelAnswers = false;
    const response = await trial(ada, { format: "json", url: WEBHOOK });
    expect(await answer(response)).toEqual({ status: 422, body: { code: "alert_not_sent", field: "url" } });
    expect(await code(await trial(ada, { format: "json", url: "https://127.0.0.1/hook" }))).toBe(
      "outbound_address_refused",
    );
  });
});

describe("the recovery codes", () => {
  it("are made once on the signature of the browser: new ones want the person", async () => {
    const ada = await visitor();
    expect((await ada.browser.post("/api/account/recovery-codes")).status).toBe(200);
    expect(await code(await ada.browser.post("/api/account/recovery-codes"))).toBe("confirmation_required");
    expect((await ada.browser.post("/api/account/recovery-codes", {}, await confirmed(ada))).status).toBe(200);
    expect(
      auditRows()
        .map((row) => row.action)
        .slice(-2),
    ).toEqual(["recovery_codes_created", "recovery_codes_replaced"]);
  });
});
