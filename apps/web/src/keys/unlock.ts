// Unlocking the keys in the browser (docs/adr/0011): a passkey of the account, or its password (docs/adr/0057),
// confirms to the server, which then gives the sealed forms; the browser opens the account key with the passkey's PRF
// output, with the password just typed, or with the passphrase, and with it the secrets it needs. Nothing that opens them is sent, and what is opened lives as long as one action. At the
// simple level (docs/adr/0054), the sign-in opens the account key and the browser remembers it, encrypted
// (browser-vault.ts): an action then opens it without a gesture.

import {
  agentId,
  type InstallationSecretUsage,
  MislabeledSecretError,
  openSecret,
  parsePublicKey,
  PrivateKey,
  type PublicKey,
  publicKeyOf,
  sealSecret,
  SigningKey,
} from "@pitrus/core";
import { startAuthentication } from "@simplewebauthn/browser";

import {
  api,
  ApiFailure,
  type ConfirmationAnswer,
  type ErrorCode,
  type NewCopy,
  type NewPassword,
  type PasskeyInfo,
  type SealedAccount,
  type SealedKeys,
  type SignedIn,
} from "../api.js";
import { runPasskey } from "../passkeys.js";
import { state } from "../session.js";
import {
  closeInVault,
  forgetVault,
  openVault,
  type PreparedBrowser,
  prepareBrowser,
  type VaultContext,
  vaultState,
} from "./browser-vault.js";
import { askConfirmation, closeConfirmation, type ConfirmSubject } from "./confirm-prompt.js";
import { randomBytes, toBase64url, utf8 } from "./encoding.js";
import { MasterKeyRefused } from "./master-key-file.js";
import { askPassphrase, closePassphrasePrompt } from "./passphrase-prompt.js";
import { answerWithPassword, makePassword } from "./password.js";
import { takePrfOutput, withPrfInput } from "./prf.js";
import { coverAgents } from "./rescue-copies.js";
import { open, type Opener, type SealContext, seal, type Stretched, WrongOpenerError } from "./sealing.js";

/** The installation and the account of the session, which every sealed form is bound to. */
export function keyContext(): { installationId: string; accountId: string } {
  const installation = state.installation;
  if (installation === undefined) {
    throw new ApiFailure("not_signed_in");
  }
  return { installationId: installation.installationId, accountId: installation.accountId };
}

/** The context of the copy of the account key for a passkey, or for the passphrase. */
export function copyContext(protectorId: string): SealContext {
  return { ...keyContext(), protectorId };
}

/** The label of a secret of this installation. */
export function secretLabel(usage: InstallationSecretUsage) {
  return { installationId: keyContext().installationId, usage };
}

/** The label of the signing key of an agent of this installation (docs/adr/0027). */
export function signingKeyLabel(agent: string) {
  return { installationId: keyContext().installationId, usage: "agent-signing-key" as const, agent: agentId(agent) };
}

/** How many passphrases a person may try in one unlock before it stops. */
const PASSPHRASE_ATTEMPTS = 5;

/**
 * The keys of one action, once unlocked: the account's private key, and the sealed secrets it opens. Hold it for the
 * action only, in a local variable, never in Vue's state.
 */
export class UnlockedKeys {
  readonly #accountKey: PrivateKey;
  readonly #material: SealedKeys;
  readonly #account: VaultContext;
  readonly #confirmation: string | undefined;

  constructor(accountKey: PrivateKey, material: SealedKeys, account: VaultContext, confirmed?: string) {
    this.#accountKey = accountKey;
    this.#material = material;
    this.#account = account;
    this.#confirmation = confirmed;
  }

  get withoutRescueCopy(): SealedKeys["withoutRescueCopy"] {
    return this.#material.withoutRescueCopy;
  }

  /** The account's public key: the one the opened key answers to, not only the one the server names. */
  get publicKey(): PublicKey {
    return parsePublicKey(this.#material.publicKey);
  }

  /**
   * The confirmation the person gave with the unlock. None when the browser remembered the keys: its signature is
   * enough for the actions that destroy nothing, and the others ask the person, by `confirmed`.
   */
  get confirmation(): string | undefined {
    return this.#confirmation;
  }

  /** The same, asked of the person now when the unlock gave none: for a change the browser may not confirm alone. */
  async confirmed(subject?: ConfirmSubject): Promise<string> {
    return this.#confirmation ?? (await confirmation(subject));
  }

  /** Has this browser remember the account key, once a change bound the session to it anew. */
  async remember(vaultHalf: string | null): Promise<void> {
    await rememberAccountKey(this.#accountKey, vaultHalf);
  }

  /** Seals the account key again, for another passkey (its credential ID) or a new passphrase (`passphrase`). */
  async sealAccountKey(opener: Opener, protectorId: string): Promise<NewCopy["sealed"]> {
    const text = utf8(this.#accountKey.reveal());
    try {
      return await seal(text, opener, copyContext(protectorId));
    } finally {
      text.fill(0);
    }
  }

  /** A new password, and the account key sealed with it: one run of Argon2id for both. */
  async sealUnderPassword(password: string): Promise<{ password: NewPassword; sealed: NewCopy["sealed"] }> {
    const text = utf8(this.#accountKey.reveal());
    try {
      return await makePassword(password, text, keyContext());
    } finally {
      text.fill(0);
    }
  }

  /**
   * The master private key Pitrus keeps sealed for this administrator, checked against the installation's public key;
   * undefined if Pitrus does not keep it for them.
   */
  async masterKey(expected: PublicKey): Promise<PrivateKey | undefined> {
    if (this.#material.masterKey === null) {
      return undefined;
    }
    const key = PrivateKey.parse(
      await openSecret(this.#material.masterKey, this.#accountKey, this.#label("master-key")).catch(refuseMislabeled),
    );
    if ((await publicKeyOf(key)) !== expected) {
      throw new MasterKeyRefused("wrong_master_key");
    }
    return key;
  }

  /**
   * The platform API key sealed for this administrator, if any. Never an age private key: the browser would hand it
   * to the server.
   */
  async platformKey(): Promise<string | undefined> {
    if (this.#material.platformKey === null) {
      return undefined;
    }
    const key = await openSecret(this.#material.platformKey, this.#accountKey, this.#label("platform-key")).catch(
      refuseMislabeled,
    );
    if (/^AGE-SECRET-KEY-/iu.test(key)) {
      throw new ApiFailure("wrong_secret");
    }
    return key;
  }

  /** The signing key of an agent sealed for this administrator, if they hold it. */
  async signingKey(agent: string): Promise<SigningKey | undefined> {
    const sealed = this.#material.signingKeys[agent];
    if (sealed === undefined) {
      return undefined;
    }
    const { installationId } = this.#account;
    const label = { installationId, usage: "agent-signing-key" as const, agent: agentId(agent) };
    return SigningKey.parse(await openSecret(sealed, this.#accountKey, label).catch(refuseMislabeled));
  }

  #label(usage: InstallationSecretUsage) {
    return { installationId: this.#account.installationId, usage };
  }

  /** Every signing key this administrator holds, sealed again for another account key. */
  async sealSigningKeysFor(recipient: PublicKey): Promise<Record<string, string>> {
    const sealed: Record<string, string> = {};
    for (const agent of Object.keys(this.#material.signingKeys)) {
      const key = await this.signingKey(agent);
      if (key !== undefined) {
        sealed[agent] = await sealSecret(key.toText().reveal(), recipient, signingKeyLabel(agent));
      }
    }
    return sealed;
  }
}

/** The keys just opened; those the rescue file does not give back yet get their copy meanwhile (docs/adr/0057). */
function opened(accountKey: PrivateKey, material: SealedKeys, account: VaultContext, confirmed?: string): UnlockedKeys {
  const keys = new UnlockedKeys(accountKey, material, account, confirmed);
  coverAgents(keys, account.installationId);
  return keys;
}

/** The signing key of an agent this administrator holds, checked against the agent's verifying key. */
export async function openSigningKey(keys: UnlockedKeys, agent: string, verifyingKey: string): Promise<SigningKey> {
  const key = await keys.signingKey(agent);
  if (key?.verifyingKey !== verifyingKey) {
    throw new ApiFailure(key === undefined ? "signing_key_needed" : "wrong_secret");
  }
  return key;
}

function refuseMislabeled(failure: unknown): never {
  throw failure instanceof MislabeledSecretError ? new ApiFailure("wrong_secret") : failure;
}

/** A passkey's answer to the unlock options, without its PRF output, which comes apart. `only`: the one to answer. */
async function askPasskey(only?: string) {
  const options = await api.unlockOptions();
  const optionsJSON =
    only === undefined
      ? options
      : { ...options, allowCredentials: options.allowCredentials?.filter(({ id }) => id === only) ?? [] };
  const raw = await runPasskey(() => startAuthentication({ optionsJSON, overrideGetOptions: withPrfInput }));
  return takePrfOutput(raw);
}

/** What the person's gesture gave to open the account key: the passkey's PRF output, or the password they typed. */
type Gesture = { readonly prfOutput: Uint8Array | undefined } | { readonly stretched: Stretched };

function wipe(gesture: Gesture): void {
  if ("stretched" in gesture) gesture.stretched.root.fill(0);
  else gesture.prfOutput?.fill(0);
}

/** The refusals after which the window asks again; any other ends the action. */
const ASKED_AGAIN = new Set<ErrorCode>([
  "password_refused",
  "totp_refused",
  "totp_used",
  "sign_in_held",
  "passkey_cancelled",
  "passkey_refused",
  "ceremony_expired",
]);

/** Sends the answer of a passkey, or of the password typed, and keeps what the gesture gives to open the keys. */
async function answering<T>(
  gesture: Gesture,
  answer: ConfirmationAnswer,
  send: (answer: ConfirmationAnswer) => Promise<T>,
): Promise<{ given: T; gesture: Gesture }> {
  try {
    return { given: await send(answer), gesture };
  } catch (failure) {
    wipe(gesture);
    throw failure;
  }
}

/** A way in that alone may answer: the one just made, tried before another is removed (docs/adr/0057). */
export type OnlyWay = "password" | { readonly passkey: string };

/** What an answer has to be. `withCode`: the code of the TOTP must come, so a passkey will not do. */
interface Asked {
  readonly withCode?: boolean;
  readonly only?: OnlyWay | undefined;
}

/**
 * Asks who is there: a passkey at once, for an account with passkeys only; in a window, for one with a password
 * (docs/adr/0057), its password and its code, or a passkey when it has both. A wrong answer is asked again there.
 * `send` takes the answer to the server. The caller wipes the gesture.
 */
async function askPerson<T>(
  send: (answer: ConfirmationAnswer) => Promise<T>,
  subject: ConfirmSubject | undefined,
  { withCode = false, only }: Asked = {},
): Promise<{ given: T; gesture: Gesture }> {
  const byPasskey = async () => {
    const { answer, prfOutput } = await askPasskey(typeof only === "object" ? only.passkey : undefined);
    return answering({ prfOutput }, { credential: answer }, send);
  };
  const ways = state.installation?.waysIn;
  if (ways?.password !== true || typeof only === "object") {
    return byPasskey();
  }
  const passkey = ways.passkeys > 0 && only !== "password" && !(withCode && ways.totp);
  const first = passkey && state.session?.method === "passkey" ? "passkey" : "password";
  let error: ErrorCode | undefined;
  try {
    for (;;) {
      const choice = await askConfirmation({ subject, passkey, totp: ways.totp, first }, error);
      try {
        if (choice.way === "passkey") return await byPasskey();
        const options = await api.unlockPasswordOptions();
        const { signature, stretched } = await answerWithPassword(choice.password, "confirmation", options);
        return await answering({ stretched }, { password: { signature, code: choice.code } }, send);
      } catch (failure) {
        if (!(failure instanceof ApiFailure && ASKED_AGAIN.has(failure.code))) throw failure;
        // The name was not typed: only the password is wrong.
        error = failure.code === "password_refused" ? "wrong_password" : failure.code;
      }
    }
  } finally {
    closeConfirmation();
  }
}

/** A fresh confirmation by a passkey of the account, and that passkey's PRF output if it has one here. */
export interface Confirmation {
  readonly confirmation: string;
  readonly credentialId: string;
  readonly prfOutput: Uint8Array | undefined;
}

/**
 * Asks a passkey of the account to confirm a change: the server checks its answer and gives a token for one change.
 * The PRF output, if any, stays here; the caller wipes it. `only`: the passkey that has to answer.
 */
export async function confirmWithPasskey(only?: string): Promise<Confirmation> {
  const { answer, prfOutput } = await askPasskey(only);
  try {
    const { confirmation } = await api.confirm({ credential: answer });
    return { confirmation, credentialId: answer.id, prfOutput };
  } catch (failure) {
    prfOutput?.fill(0);
    throw failure;
  }
}

/**
 * What an action that destroys nothing sends: nothing when this browser remembers the keys, since its signature is
 * enough; else a token the person gives, whose gesture also has the browser remember them at the simple level.
 */
export async function lightConfirmation(subject?: ConfirmSubject): Promise<string | undefined> {
  if ((await vaultState()) !== undefined) {
    return undefined;
  }
  return state.installation?.keyOpening.level === "simple"
    ? (await unlockKeys(subject)).confirmation
    : confirmation(subject);
}

/**
 * A token for one change, from a passkey or the password of the account. `withCode`: what changes is the TOTP itself,
 * which only its current code may replace or turn off. `only`: the way in that has to answer.
 */
export async function confirmation(subject?: ConfirmSubject, asked: Asked = {}): Promise<string> {
  const { given, gesture } = await askPerson(api.confirm, subject, asked);
  wipe(gesture);
  return given.confirmation;
}

async function openWithPassphrase(copy: NewCopy["sealed"], context: SealContext): Promise<Uint8Array> {
  let error: "wrong_passphrase" | undefined;
  for (let attempt = 0; attempt < PASSPHRASE_ATTEMPTS; attempt++) {
    const passphrase = await askPassphrase(error);
    try {
      return await open(copy, { passphrase }, context);
    } catch (failure) {
      if (!(failure instanceof WrongOpenerError)) {
        throw failure;
      }
      error = "wrong_passphrase";
    }
  }
  throw new ApiFailure("wrong_passphrase");
}

async function openWithGesture(
  sealed: SealedAccount,
  gesture: Gesture,
  account: VaultContext,
): Promise<Uint8Array | undefined> {
  try {
    if ("stretched" in gesture) {
      const context = { ...account, protectorId: "passphrase" };
      return sealed.passphraseCopy === null ? undefined : await open(sealed.passphraseCopy, gesture, context);
    }
    const { prfOutput } = gesture;
    if (prfOutput === undefined || sealed.passkeyCopy === null || sealed.credentialId === null) {
      return undefined;
    }
    return await open(sealed.passkeyCopy, { prfOutput }, { ...account, protectorId: sealed.credentialId });
  } catch (failure) {
    if (failure instanceof WrongOpenerError) {
      return undefined;
    }
    throw failure;
  }
}

/** The account key, opened with what the gesture gave, or else with the passphrase. */
async function openAccountKey(sealed: SealedAccount, gesture: Gesture, account: VaultContext): Promise<PrivateKey> {
  let bytes = await openWithGesture(sealed, gesture, account);
  try {
    if (bytes === undefined && sealed.passphraseCopy !== null) {
      bytes = await openWithPassphrase(sealed.passphraseCopy, { ...account, protectorId: "passphrase" });
    }
  } finally {
    closePassphrasePrompt();
  }
  if (bytes === undefined) {
    throw new ApiFailure("cannot_unlock");
  }
  const text = new TextDecoder().decode(bytes);
  bytes.fill(0);
  const key = PrivateKey.parse(text);
  if ((await publicKeyOf(key)) !== sealed.publicKey) {
    throw new ApiFailure("cannot_unlock");
  }
  return key;
}

/**
 * Has this browser remember the account key, once the server bound the session to it and gave the half of its vault
 * (docs/adr/0054). A browser that cannot keep it changes nothing to the action under way: the next one asks again.
 */
export async function rememberAccountKey(
  accountKey: PrivateKey,
  vaultHalf: string | null,
  account: VaultContext = keyContext(),
): Promise<void> {
  if (vaultHalf !== null) {
    await closeInVault(accountKey.reveal(), vaultHalf, account).catch(() => undefined);
  }
}

/** The keys this browser remembers, without a passkey; undefined when it remembers none, or no longer. */
export async function reopenKeys(): Promise<UnlockedKeys | undefined> {
  if ((await vaultState())?.holdsKey !== true) {
    return undefined;
  }
  try {
    const sealed = await api.reopenKeys();
    const text = await openVault(sealed.vaultHalf, keyContext());
    if (text === undefined) {
      return undefined;
    }
    const key = PrivateKey.parse(text);
    // Replaced from another browser meanwhile: the passkey opens the new one.
    return (await publicKeyOf(key)) === sealed.publicKey ? opened(key, sealed, keyContext()) : undefined;
  } catch (failure) {
    const code = failure instanceof ApiFailure ? failure.code : undefined;
    if (code === "browser_not_remembered" || code === "browser_proof_required") {
      return undefined;
    }
    throw failure;
  }
}

/**
 * Unlocks the keys of one action. At the simple level, the browser that remembers them opens them alone. Otherwise a
 * passkey of the account confirms, then its PRF output opens the account key, or else the passphrase does, asked in
 * the dialog; or the password confirms and opens it at once. At the simple level, the browser then remembers it.
 *
 * @throws {ApiFailure} `cannot_unlock` if nothing opens it, `unlock_cancelled` if the person closes a window.
 */
export async function unlockKeys(subject?: ConfirmSubject): Promise<UnlockedKeys> {
  const remembered = await reopenKeys();
  if (remembered !== undefined) {
    return remembered;
  }
  const preparing = state.installation?.keyOpening.level === "simple" ? prepareBrowser() : undefined;
  const { given: material, gesture } = await askPerson(
    async (answer) => api.unlockVerify(answer, (await preparing)?.publicKey),
    subject,
  );
  try {
    const browser = await preparing;
    if (browser !== undefined && material.vaultHalf !== null) {
      await browser.adopt();
    }
    const key = await openAccountKey(material, gesture, keyContext());
    await rememberAccountKey(key, material.vaultHalf);
    return opened(key, material, keyContext(), material.confirmation);
  } finally {
    wipe(gesture);
  }
}

/**
 * Signs in with a passkey. At the simple level, the same gesture opens the account key, or the passphrase asked next
 * does, and this browser remembers it until the session ends (docs/adr/0054). Whoever closes the passphrase dialog is
 * signed in all the same: the first action that needs the keys asks for them again.
 */
export async function signInWithPasskey(): Promise<void> {
  const optionsJSON = await runPasskey(api.signInOptions);
  // The server asks for the PRF only when the sign-in opens the keys.
  const opensKeys = optionsJSON.extensions !== undefined && "prf" in optionsJSON.extensions;
  const browser = opensKeys ? await prepareBrowser() : undefined;
  const raw = await runPasskey(() =>
    startAuthentication({ optionsJSON, ...(browser === undefined ? {} : { overrideGetOptions: withPrfInput }) }),
  );
  const { answer, prfOutput } = takePrfOutput(raw);
  try {
    await openSignedIn(await api.signInVerify(answer, browser?.publicKey), browser, { prfOutput });
  } finally {
    prfOutput?.fill(0);
  }
}

/** Opens the account key with the gesture that signed in, when the server bound the session to this browser. */
async function openSignedIn(
  { vaultHalf, keys }: SignedIn,
  browser: PreparedBrowser | undefined,
  gesture: Gesture,
): Promise<void> {
  if (browser === undefined || vaultHalf === null) {
    return;
  }
  await browser.adopt();
  if (keys === null) {
    return;
  }
  const account = await api.installation();
  await openAccountKey(keys, gesture, account).then(
    async (key) => {
      await rememberAccountKey(key, vaultHalf, account);
      opened(key, keys, account);
    },
    (failure: unknown) => {
      if (!(failure instanceof ApiFailure)) throw failure;
    },
  );
}

/**
 * Signs in with a name and a password, which stays here (docs/adr/0057): it answers a challenge and, at the simple
 * level, opens the account key too. An account with a TOTP then gives its code, asked with the error of the one before;
 * `askCode` rejects when the person gives up.
 */
export async function signInWithPassword(
  name: string,
  password: string,
  askCode: (error?: ErrorCode) => Promise<string>,
): Promise<void> {
  const [options, browser] = await Promise.all([api.passwordSignInOptions(name), prepareBrowser()]);
  const { signature, stretched } = await answerWithPassword(password, "sign-in", options);
  try {
    const answer = await api.passwordSignInVerify(signature, browser?.publicKey);
    const signedIn = "codeAwaited" in answer ? await signInWithCode(askCode, browser?.publicKey) : answer;
    await openSignedIn(signedIn, browser, { stretched });
  } finally {
    stretched.root.fill(0);
  }
}

async function signInWithCode(
  askCode: (error?: ErrorCode) => Promise<string>,
  browserKey: string | undefined,
): Promise<SignedIn> {
  let error: ErrorCode | undefined;
  for (;;) {
    const code = await askCode(error);
    try {
      return await api.passwordSignInCode(code, browserKey);
    } catch (failure) {
      if (!(failure instanceof ApiFailure && (failure.code === "totp_refused" || failure.code === "totp_used"))) {
        throw failure;
      }
      error = failure.code;
    }
  }
}

/**
 * Asks a passkey of the account for its PRF output alone, to seal the account key for it. No server checks this
 * answer, so its challenge is made here; the passkeys are those given, in the relying party of the installation.
 *
 * @returns The passkey that answered, and its output if it has a PRF there.
 */
export async function evaluatePrf(
  rpId: string,
  passkeys: readonly Pick<PasskeyInfo, "id" | "transports">[],
): Promise<{ credentialId: string; prfOutput: Uint8Array | undefined }> {
  const raw = await runPasskey(() =>
    startAuthentication({
      optionsJSON: {
        challenge: toBase64url(randomBytes(32)),
        rpId,
        allowCredentials: passkeys.map((passkey) => ({
          id: passkey.id,
          type: "public-key" as const,
          transports: passkey.transports as AuthenticatorTransport[],
        })),
        userVerification: "required",
        timeout: 5 * 60 * 1000,
      },
      overrideGetOptions: withPrfInput,
    }),
  );
  const { answer, prfOutput } = takePrfOutput(raw);
  return { credentialId: answer.id, prfOutput };
}

/**
 * Replaces an account key that cannot be opened any more: a passkey confirms to the server; the new key is sealed with
 * its PRF output if it gives one, or else with the passphrase given. An account that signs in with a password takes a
 * new one, which seals the new key: the former password opened the former key.
 */
export async function resetAccountKey(
  generate: () => Promise<{ publicKey: PublicKey; privateKey: PrivateKey }>,
  passphrase: () => string | undefined,
): Promise<void> {
  const confirmed = await confirmWithPasskey();
  const { prfOutput } = confirmed;
  const pair = await generate();
  const text = utf8(pair.privateKey.reveal());
  try {
    let copy: NewCopy;
    let password: NewPassword | undefined;
    if (state.installation?.waysIn.password === true) {
      const typed = passphrase();
      if (typed === undefined) {
        throw new ApiFailure("new_password_needed");
      }
      const made = await makePassword(typed, text, keyContext());
      ({ password } = made);
      copy = { method: "passphrase", sealed: made.sealed };
    } else if (prfOutput !== undefined) {
      const sealed = await seal(text, { prfOutput }, copyContext(confirmed.credentialId));
      copy = { method: "passkey", credentialId: confirmed.credentialId, sealed };
    } else {
      const typed = passphrase();
      if (typed === undefined) {
        throw new ApiFailure("prf_unavailable");
      }
      copy = { method: "passphrase", sealed: await seal(text, { passphrase: typed }, copyContext("passphrase")) };
    }
    await api.resetAccountKey({ publicKey: pair.publicKey, copy, password }, confirmed.confirmation);
    // The session goes on, bound to no browser: the next unlock has this one remember the new key.
    await forgetVault();
  } finally {
    text.fill(0);
    prfOutput?.fill(0);
  }
}
