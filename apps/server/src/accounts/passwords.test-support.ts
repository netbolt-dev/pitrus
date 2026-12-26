import { createHash, randomBytes } from "node:crypto";

import { ageStreamEncryption, passwordMessage, type PasswordUse, SigningKey } from "@pitrus/core";

import { CONFIRMATION_HEADER } from "../keys/confirmations.js";
import { passphraseCopy } from "../keys/keys.test-support.js";
import { type Browser, clock, ORIGIN, SETUP_TOKEN } from "../server.test-support.js";
import type { PasswordSetup } from "./accounts.service.js";
import type { PasswordOptions } from "./passwords.service.js";
import { totpCode, totpStep } from "./totp.js";

// Passwords through the API, for the tests (docs/adr/0057). The server never sees a password, nor how the browser
// derives a key from it: a hash stands for Argon2id here, and the tests of the browser check the real derivation.

/** The key a browser would derive from this password, under this salt. */
function passwordKey(password: string, salt: string): SigningKey {
  return SigningKey.fromSeed(createHash("sha256").update(`${password}\n${salt}`, "utf8").digest());
}

/** What a browser sends for a new password: what checks it, and the copy of the account key it opens. */
export function newPasswordFor(password: string) {
  const sealed = passphraseCopy();
  const { salt, t, m, p } = sealed.kdf;
  return { password: { salt, t, m, p, verifyingKey: passwordKey(password, salt).verifyingKey as string }, sealed };
}

/** The answer of a browser to a challenge; `changes` forges what is signed. */
export function answerFor(
  password: string,
  options: PasswordOptions,
  changes: { readonly use?: PasswordUse; readonly origin?: string; readonly installationId?: string } = {},
): string {
  const { installationId, challenge } = options;
  const message = passwordMessage({ use: "sign-in", origin: ORIGIN, installationId, challenge, ...changes });
  return Buffer.from(passwordKey(password, options.kdf.salt).sign(message)).toString("base64url");
}

/** The code an application shows now, or `steps` of thirty seconds from now. */
export function codeOf(secret: string, steps = 0): string {
  return totpCode(secret, totpStep(clock.now()) + steps);
}

/** What a browser sends to create an account with a password. */
export async function newAccountWith(password: string, code?: string) {
  const { publicKey } = await ageStreamEncryption.generateKeyPair();
  const made = newPasswordFor(password);
  return {
    password: made.password,
    accountKey: { publicKey, sealed: made.sealed },
    ...(code === undefined ? {} : { code }),
  };
}

/** The first account, created with a password; its TOTP secret when it has one. */
export async function setUpWithPassword(
  browser: Browser,
  password: string,
  { name = "Ada", totp = false } = {},
): Promise<string | undefined> {
  const started = await browser.post("/api/setup/password/options", { setupToken: SETUP_TOKEN, name, totp });
  const setup = (await started.json()) as PasswordSetup;
  const secret = setup.totp?.secret;
  const code = secret === undefined ? undefined : codeOf(secret);
  const created = await browser.post("/api/setup/password/verify", await newAccountWith(password, code));
  if (created.status !== 200) {
    throw new Error(`Creating the first account answered ${String(created.status)}: ${await created.text()}`);
  }
  return secret;
}

/** An address of its own for each attempt, so that the limit of each address does not answer first. */
export function fromElsewhere(): Record<string, string> {
  const [one = 0, two = 0] = randomBytes(2);
  return { "x-forwarded-for": `198.18.${String(one)}.${String(two)}` };
}

export async function passwordOptions(browser: Browser, name: string, headers = fromElsewhere()) {
  return browser.post("/api/sign-in/password/options", { name }, headers);
}

/** A sign-in with a name and a password, up to the code. */
export async function signInWith(
  browser: Browser,
  name: string,
  password: string,
  body: Record<string, unknown> = {},
): Promise<Response> {
  const started = await passwordOptions(browser, name);
  if (started.status !== 200) return started;
  const signature = answerFor(password, (await started.json()) as PasswordOptions);
  return browser.post("/api/sign-in/password/verify", { signature, ...body }, fromElsewhere());
}

export function giveCode(browser: Browser, code: string): Promise<Response> {
  return browser.post("/api/sign-in/password/code", { code }, fromElsewhere());
}

/** The answer of the password to a confirmation, with a code when given. */
export async function confirmWith(browser: Browser, password: string, code?: string): Promise<Response> {
  const started = await browser.post("/api/keys/unlock/password/options", {}, fromElsewhere());
  if (started.status !== 200) return started;
  const signature = answerFor(password, (await started.json()) as PasswordOptions, { use: "confirmation" });
  return browser.post("/api/keys/confirm", { password: { signature, code } }, fromElsewhere());
}

/** The header of a fresh confirmation by the password, for one change. */
export async function confirmedWith(
  browser: Browser,
  password: string,
  code?: string,
): Promise<Record<string, string>> {
  const response = await confirmWith(browser, password, code);
  if (response.status !== 200) {
    throw new Error(`The confirmation answered ${String(response.status)}: ${await response.text()}`);
  }
  const { confirmation } = (await response.json()) as { confirmation: string };
  return { [CONFIRMATION_HEADER]: confirmation };
}
