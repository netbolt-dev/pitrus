import { generateKeyPairSync, type KeyObject, sign } from "node:crypto";

import type {
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/server";

import type { FakePasskey } from "../fake-passkey.test-support.js";
import { BROWSER_PROOF_HEADER, browserProofMessage } from "../security/browser-proof.js";
import { Browser, SETUP_TOKEN } from "../server.test-support.js";
import { type Admin, confirmed } from "./keys.test-support.js";

// A browser that remembers the keys, for the tests (docs/adr/0054): it holds a signing key of its own and signs each
// request that writes, as the interface does.

export function newSigningKey(): { readonly publicKey: string; readonly privateKey: KeyObject } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { x = "", y = "" } = publicKey.export({ format: "jwk" });
  const point = Buffer.concat([Buffer.of(4), Buffer.from(x, "base64url"), Buffer.from(y, "base64url")]);
  return { publicKey: point.toString("base64url"), privateKey };
}

/** The proof of one request, on a challenge of the server. */
export function proofOf(
  privateKey: KeyObject,
  request: { readonly challenge: string; readonly method: string; readonly path: string; readonly body?: unknown },
): Record<string, string> {
  const body = request.body === undefined ? "" : JSON.stringify(request.body);
  const message = browserProofMessage({ ...request, body: Buffer.from(body, "utf8") });
  const signature = sign("sha256", message, { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
  return { [BROWSER_PROOF_HEADER]: `${request.challenge}.${signature}` };
}

export async function challengeFor(browser: Browser): Promise<string> {
  const response = await browser.post("/api/session/challenge");
  return ((await response.json()) as { challenge: string }).challenge;
}

export class RememberingBrowser extends Browser {
  key = newSigningKey();
  #signs = false;

  /** Signs in with the passkey, giving the browser's public key. */
  override async signInWithPasskey(passkey: FakePasskey): Promise<Response> {
    const options = (await (await this.post("/api/sign-in/options")).json()) as PublicKeyCredentialRequestOptionsJSON;
    const response = await this.post("/api/sign-in/verify", {
      credential: passkey.authenticate(options),
      browserKey: this.key.publicKey,
    });
    this.#signs = response.ok;
    return response;
  }

  /** Creates the first account, giving the browser's public key: what the first visit does from its first step. */
  async startVisit(passkey: FakePasskey): Promise<{ readonly id: string; readonly confirmation: string }> {
    const setup = { setupToken: SETUP_TOKEN, name: "Ada" };
    const options = (await (
      await this.post("/api/setup/options", setup)
    ).json()) as PublicKeyCredentialCreationOptionsJSON;
    const response = await this.post("/api/setup/verify", {
      credential: passkey.register(options),
      browserKey: this.key.publicKey,
    });
    if (response.status !== 200) throw new Error(`Creating the first account answered ${String(response.status)}.`);
    this.#signs = true;
    const { account, confirmation } = (await response.json()) as { account: { id: string }; confirmation: string };
    return { id: account.id, confirmation };
  }

  /** From now on, signs each request that writes. */
  signs(): void {
    this.#signs = true;
  }

  private async proof(method: string, path: string, body: unknown): Promise<Record<string, string>> {
    if (!this.#signs || path === "/api/session/challenge") return {};
    return proofOf(this.key.privateKey, { challenge: await challengeFor(this), method, path, body });
  }

  override async post(path: string, body: unknown = {}, headers: Record<string, string> = {}): Promise<Response> {
    return super.post(path, body, { ...(await this.proof("POST", path, body)), ...headers });
  }

  override async put(path: string, body: unknown = {}, headers: Record<string, string> = {}): Promise<Response> {
    return super.put(path, body, { ...(await this.proof("PUT", path, body)), ...headers });
  }

  override async delete(path: string, headers: Record<string, string> = {}, body?: unknown): Promise<Response> {
    return super.delete(path, { ...(await this.proof("DELETE", path, body)), ...headers }, body);
  }
}

export type Duration = "one_hour" | "eight_hours" | "one_day" | "until_sign_out";

/** Sets the simple level, confirmed by the admin's passkey. */
export async function setSimple(admin: Admin, duration: Duration = "until_sign_out"): Promise<void> {
  const response = await admin.browser.put(
    "/api/settings/key-opening",
    { keyOpening: { level: "simple", duration } },
    await confirmed(admin),
  );
  if (response.status !== 200) throw new Error(`Setting the simple level answered ${String(response.status)}.`);
}

export async function setStrict(admin: Admin): Promise<void> {
  const response = await admin.browser.put(
    "/api/settings/key-opening",
    { keyOpening: { level: "strict" } },
    await confirmed(admin),
  );
  if (response.status !== 200) throw new Error(`Setting the strict level answered ${String(response.status)}.`);
}

/** The admin in another browser, signed in there, which remembers the keys at the simple level. */
export async function remembering(admin: Admin): Promise<Admin & { readonly browser: RememberingBrowser }> {
  const browser = new RememberingBrowser();
  const response = await browser.signInWithPasskey(admin.passkey);
  if (response.status !== 200) throw new Error(`Signing in answered ${String(response.status)}.`);
  return { ...admin, browser };
}
