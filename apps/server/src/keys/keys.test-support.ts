import { randomBytes } from "node:crypto";

import {
  agentId,
  ageStreamEncryption,
  deriveCertificationKey,
  type KeyPair,
  type PublicKey,
  sealSecret,
  type SigningKey,
  signRescueCopy,
} from "@pitrus/core";
import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/server";

import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import type { FakePasskey } from "../fake-passkey.test-support.js";
import { app, Browser, newPasskey, setUp } from "../server.test-support.js";
import { CONFIRMATION_HEADER } from "./confirmations.js";
import { type PossessionAction, possessionMessage } from "./keys.service.js";

// The sealed keys through the API, for the tests (docs/adr/0011). The server never sees what opens them, so the
// sealed copies here have the right shape and random content; the secrets sealed to an account key are real age
// files, since the server checks their header.

export const b64 = (bytes: number) => randomBytes(bytes).toString("base64url");

function expectStatus(response: Response, status: number, what: string): void {
  if (response.status !== status) {
    throw new Error(`${what}: ${String(response.status)}, expected ${String(status)}`);
  }
}

export function prfCopy() {
  return {
    format: "pitrus-sealed-key",
    version: 1,
    kdf: { name: "prf-hkdf-sha256", salt: b64(32) },
    cipher: { name: "aes-256-gcm", nonce: b64(12) },
    ciphertext: b64(122),
  };
}

export function passphraseCopy() {
  return { ...prfCopy(), kdf: { name: "argon2id", salt: b64(16), t: 3, m: 65536, p: 4 } };
}

export async function sealTo(publicKey: PublicKey, text: string): Promise<string> {
  const plaintext = new Blob([text]).stream();
  const sealed = await ageStreamEncryption.encrypt(plaintext, [publicKey]);
  return Buffer.from(await new Response(sealed).arrayBuffer()).toString("base64url");
}

export async function openSealed(sealed: string, privateKey: KeyPair["privateKey"]): Promise<string> {
  const stream = new Blob([Buffer.from(sealed, "base64url")]).stream();
  const opened = await ageStreamEncryption.decrypt(stream, [privateKey]);
  return new TextDecoder().decode(await new Response(opened).arrayBuffer());
}

/** An administrator in their browser, with a passkey, signed in. */
export interface Admin {
  readonly browser: Browser;
  readonly passkey: FakePasskey;
  readonly id: string;
}

export async function firstAdmin(): Promise<Admin> {
  const browser = new Browser();
  const passkey = newPasskey();
  await setUp(browser, passkey);
  const { account } = (await (await browser.get("/api/session")).json()) as { account: { id: string } };
  return { browser, passkey, id: account.id };
}

export async function invitedAdmin(by: Admin, name: string): Promise<Admin> {
  const { token } = (await (await by.browser.post("/api/invitations", {}, await confirmed(by))).json()) as {
    token: string;
  };
  const browser = new Browser();
  const passkey = newPasskey();
  expectStatus(await browser.register("/api/invitations", { token, name }, passkey), 200, "invitation");
  const { account } = (await (await browser.get("/api/session")).json()) as { account: { id: string } };
  return { browser, passkey, id: account.id };
}

async function unlockOptions(admin: Admin): Promise<PublicKeyCredentialRequestOptionsJSON> {
  return (await (await admin.browser.post("/api/keys/unlock/options")).json()) as PublicKeyCredentialRequestOptionsJSON;
}

/** The answer of the confirmation ceremony, by a passkey of the admin (or another one, to see it refused). */
export async function confirm(admin: Admin, passkey = admin.passkey): Promise<Response> {
  const options = await unlockOptions(admin);
  return admin.browser.post("/api/keys/confirm", { credential: passkey.authenticate(options) });
}

/** The header of a fresh confirmation by the admin's passkey, for one change. */
export async function confirmed(admin: Admin): Promise<Record<string, string>> {
  const response = await confirm(admin);
  expectStatus(response, 200, "confirmation");
  const { confirmation } = (await response.json()) as { confirmation: string };
  return { [CONFIRMATION_HEADER]: confirmation };
}

/** Creates the admin's account key, with a copy for their passkey. */
export async function createAccountKey(admin: Admin): Promise<KeyPair> {
  const pair = await ageStreamEncryption.generateKeyPair();
  const response = await admin.browser.post(
    "/api/keys/account-key",
    {
      publicKey: pair.publicKey,
      copy: { method: "passkey", credentialId: admin.passkey.id.toString("base64url"), sealed: prfCopy() },
    },
    await confirmed(admin),
  );
  expectStatus(response, 204, "account key");
  return pair;
}

export async function unlock(admin: Admin, passkey = admin.passkey): Promise<Response> {
  const options = await unlockOptions(admin);
  return admin.browser.post("/api/keys/unlock/verify", { credential: passkey.authenticate(options) });
}

export async function createMasterKey(admin: Admin, accountKey: KeyPair, kept = true): Promise<KeyPair> {
  const master = await ageStreamEncryption.generateKeyPair();
  const response = await admin.browser.post(
    "/api/keys/master-key",
    {
      publicKey: master.publicKey,
      certificationKey: deriveCertificationKey(master.privateKey).verifyingKey,
      kept,
      copies: kept ? { [admin.id]: await sealTo(accountKey.publicKey, master.privateKey.reveal()) } : {},
    },
    await confirmed(admin),
  );
  expectStatus(response, 204, "master key");
  return master;
}

/** The rescue copy of an agent's signing key, as the browser makes it (docs/adr/0057). */
export async function rescueCopyFor(admin: Admin, agent: string, signingKey: SigningKey, master: PublicKey) {
  const { installationId } = (await (await admin.browser.get("/api/installation")).json()) as {
    installationId: string;
  };
  const label = { installationId, usage: "agent-signing-key" as const, agent: agentId(agent) };
  const sealed = await sealSecret(signingKey.toText().reveal(), master, label);
  const signature = signRescueCopy({ installationId, agent: label.agent, sealed }, signingKey);
  return { sealed, signature: Buffer.from(signature).toString("base64url") };
}

/** A proof that the admin's browser holds the master key, for one action, on a challenge of the server. */
export async function proveHolding(
  admin: Admin,
  master: KeyPair,
  action: PossessionAction,
  signedFor: Partial<{ action: PossessionAction; accountId: string }> = {},
) {
  const [path, body] = action === "recover" ? ["rescue/options", {}] : ["master-key/challenge", { action }];
  const response = await admin.browser.post(`/api/keys/${path}`, body);
  expectStatus(response, 200, "possession challenge");
  const { challenge, installationId } = (await response.json()) as { challenge: string; installationId: string };
  const message = possessionMessage({
    action: signedFor.action ?? action,
    accountId: signedFor.accountId ?? admin.id,
    masterPublicKey: master.publicKey,
    installationId,
    challenge,
  });
  const signature = deriveCertificationKey(master.privateKey).sign(message);
  return { challenge, signature: Buffer.from(signature).toString("base64url") };
}

export async function code(response: Response): Promise<unknown> {
  return ((await response.json()) as { code?: unknown }).code;
}

/** Every value the tool data holds, as text: what a copy of the SQLite file gives away. */
export function toolDataDump(): string {
  const database = app.get<Database>(DATABASE);
  const tables = database.$client
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
    .all()
    .map((row) => String(row.name));
  return tables.map((table) => JSON.stringify(database.$client.prepare(`SELECT * FROM "${table}"`).all())).join("\n");
}
