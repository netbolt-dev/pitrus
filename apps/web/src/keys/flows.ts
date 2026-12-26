// The actions of the interface on the keys (docs/adr/0011), from what the person does to what the server stores. Each
// one holds the keys it opens in local variables, for its own duration, and wipes the bytes it can. Every change goes
// with a fresh confirmation, by a passkey or the password of the account: a session alone does not change the keys.

import {
  agentId,
  ageStreamEncryption,
  certifyAgent,
  deriveCertificationKey,
  type InstallationSecretUsage,
  type KeyPair,
  parsePublicKey,
  type PrivateKey,
  type PublicKey,
  sealSecret,
  SigningKey,
  unsealChainKey,
} from "@pitrus/core";

import type { PublicKeyCredentialCreationOptionsJSON, RegistrationResponseJSON } from "@simplewebauthn/browser";

import {
  api,
  ApiFailure,
  type CreatedAccount,
  type KeyOpening,
  type KeysOverview,
  type NewCopy,
  type NewPasswordAccount,
  type NewTotp,
  type PasskeyInfo,
  type PasswordSetup,
  type PlatformAccessMode,
  type SealedPlatformKey,
} from "../api.js";
import { createPasskey, createPasskeyWithPrf } from "../passkeys.js";
import { newAgentId } from "./agent-id.js";
import type { ConfirmSubject } from "./confirm-prompt.js";
import { forgetVault, prepareBrowser, type VaultContext } from "./browser-vault.js";
import { utf8 } from "./encoding.js";
import { readMasterKey } from "./master-key-file.js";
import { makePassword } from "./password.js";
import { type PossessionAction, proveHolding } from "./possession.js";
import { takePrfOutput } from "./prf.js";
import { rescueCopyOf } from "./rescue-copies.js";
import { type Opener, seal } from "./sealing.js";
import {
  confirmation,
  confirmWithPasskey,
  evaluatePrf,
  keyContext,
  lightConfirmation,
  type OnlyWay,
  openSigningKey,
  rememberAccountKey,
  secretLabel,
  signingKeyLabel,
  type UnlockedKeys,
  unlockKeys,
} from "./unlock.js";

async function sealedAccountKey(pair: KeyPair, opener: Opener, protectorId: string, account?: VaultContext) {
  const text = utf8(pair.privateKey.reveal());
  try {
    const { installationId, accountId } = account ?? keyContext();
    return await seal(text, opener, { installationId, accountId, protectorId });
  } finally {
    text.fill(0);
  }
}

/**
 * A passkey made now, with what it gives to open keys. Some passkeys say that they can and give nothing at first: such
 * a passkey is asked again, a second gesture; refused, it opens no key. The caller wipes the output.
 */
export async function makePasskey(
  options: () => Promise<PublicKeyCredentialCreationOptionsJSON>,
): Promise<{ readonly answer: RegistrationResponseJSON; readonly prfOutput: Uint8Array | undefined }> {
  let rpId = location.hostname;
  const { answer: raw, hasPrf } = await createPasskeyWithPrf(async () => {
    const given = await options();
    rpId = given.rp.id ?? rpId;
    return given;
  });
  const { answer, prfOutput } = takePrfOutput(raw);
  if (prfOutput !== undefined || !hasPrf) return { answer, prfOutput };
  const asked = await evaluatePrf(rpId, [{ id: answer.id, transports: [] }]).catch(() => undefined);
  return { answer, prfOutput: asked?.prfOutput };
}

/** An account just created with a passkey. */
export interface NewAccount {
  /** Whether it has its account key: false when the passkey opens no key, and a passphrase must do instead. */
  readonly protected: boolean;
  /** Creates the account key under a passphrase, when the passkey opens no key. */
  protectWithPassphrase(passphrase: string): Promise<void>;
}

/**
 * Creates an account with a passkey, whose one gesture also seals its account key when the passkey opens keys
 * (docs/adr/0054): its registration confirms the account key made next. At the simple level, this browser remembers it
 * from then on.
 */
export async function createAccount(
  options: () => Promise<PublicKeyCredentialCreationOptionsJSON>,
  verify: (credential: RegistrationResponseJSON, browserKey: string | undefined) => Promise<CreatedAccount>,
): Promise<NewAccount> {
  const browser = await prepareBrowser();
  const { answer, prfOutput } = await makePasskey(options);
  try {
    const { confirmation: token, vaultHalf } = await verify(answer, browser?.publicKey);
    if (vaultHalf !== null) {
      await browser?.adopt();
    }
    const installation = await api.installation();
    const create = async (opener: Opener, copy: (sealed: NewCopy["sealed"]) => NewCopy, protectorId: string) => {
      const pair = await ageStreamEncryption.generateKeyPair();
      const sealed = await sealedAccountKey(pair, opener, protectorId, installation);
      return { pair, copy: copy(sealed) };
    };
    const record = async (made: Awaited<ReturnType<typeof create>>, confirmed: string): Promise<void> => {
      await api.createAccountKey(made.pair.publicKey, made.copy, confirmed);
      await rememberAccountKey(made.pair.privateKey, vaultHalf, installation);
    };
    let unused: string | undefined = token;
    if (prfOutput !== undefined) {
      const credentialId = answer.id;
      const made = await create({ prfOutput }, (sealed) => ({ method: "passkey", credentialId, sealed }), credentialId);
      unused = undefined;
      await record(made, token);
    }
    return {
      protected: prfOutput !== undefined,
      protectWithPassphrase: async (passphrase) => {
        const made = await create({ passphrase }, (sealed) => ({ method: "passphrase", sealed }), "passphrase");
        const first = unused;
        unused = undefined;
        if (first !== undefined) {
          try {
            await record(made, first);
            return;
          } catch (failure) {
            // The registration confirms for a few minutes: whoever took longer to choose confirms again.
            if (!(failure instanceof ApiFailure && failure.code === "confirmation_required")) throw failure;
          }
        }
        await record(made, await confirmation());
      },
    };
  } finally {
    prfOutput?.fill(0);
  }
}

/**
 * Creates an account with a password (docs/adr/0057): the password's key, the account key it opens and, when the choice
 * asks for one, the TOTP code go in one request. `totp_refused` leaves the setup as it is: another code may be given.
 */
export async function createAccountWithPassword(
  setup: PasswordSetup,
  password: string,
  code: string | undefined,
  verify: (account: NewPasswordAccount) => Promise<CreatedAccount>,
): Promise<void> {
  const browser = await prepareBrowser();
  const pair = await ageStreamEncryption.generateKeyPair();
  const text = utf8(pair.privateKey.reveal());
  try {
    const made = await makePassword(password, text, setup);
    const created = await verify({
      password: made.password,
      accountKey: { publicKey: pair.publicKey, sealed: made.sealed },
      code,
      browserKey: browser?.publicKey,
    });
    if (created.vaultHalf !== null) {
      await browser?.adopt();
    }
    await rememberAccountKey(pair.privateKey, created.vaultHalf, setup);
  } finally {
    text.fill(0);
  }
}

/**
 * Creates the administrator's account key, sealed with the PRF output of the passkey that confirms.
 *
 * @returns False if the passkey that answered has no PRF on this device: a passphrase must do instead.
 */
export async function protectWithPasskey(): Promise<boolean> {
  const { confirmation: token, credentialId, prfOutput } = await confirmWithPasskey();
  if (prfOutput === undefined) {
    return false;
  }
  try {
    const pair = await ageStreamEncryption.generateKeyPair();
    const sealed = await sealedAccountKey(pair, { prfOutput }, credentialId);
    await api.createAccountKey(pair.publicKey, { method: "passkey", credentialId, sealed }, token);
    return true;
  } finally {
    prfOutput.fill(0);
  }
}

/** Creates the administrator's account key, sealed with a passphrase, once a passkey confirmed. */
export async function protectWithPassphrase(passphrase: string): Promise<void> {
  const pair = await ageStreamEncryption.generateKeyPair();
  const sealed = await sealedAccountKey(pair, { passphrase }, "passphrase");
  await api.createAccountKey(pair.publicKey, { method: "passphrase", sealed }, await confirmation());
}

/**
 * Has the person make another passkey, where one can open keys, then creates the account key under it.
 *
 * @returns False if the passkey that then answered cannot either.
 */
export async function protectWithAnotherPasskey(): Promise<boolean> {
  const token = await confirmation("passkeyAdded");
  await api.passkeyVerify(await createPasskey(api.passkeyOptions), token);
  return protectWithPasskey();
}

/**
 * Seals a secret for this administrator and for every other whose account key is confirmed: a new or replaced key
 * receives secrets only through a share that checks its fingerprint.
 */
async function sealForEveryone(text: string, usage: InstallationSecretUsage): Promise<Record<string, string>> {
  const { administrators } = await api.keys();
  const { accountId } = keyContext();
  const copies: Record<string, string> = {};
  for (const administrator of administrators) {
    if (administrator.publicKey !== null && (administrator.keyConfirmed || administrator.id === accountId)) {
      copies[administrator.id] = await sealSecret(text, parsePublicKey(administrator.publicKey), secretLabel(usage));
    }
  }
  return copies;
}

/** Records the master key created in this browser, and has Pitrus keep it sealed for every administrator. */
export async function recordMasterKey(pair: KeyPair): Promise<void> {
  await api.createMasterKey(
    {
      publicKey: pair.publicKey,
      certificationKey: deriveCertificationKey(pair.privateKey).verifyingKey,
      kept: true,
      copies: await sealForEveryone(pair.privateKey.reveal(), "master-key"),
    },
    await lightConfirmation("masterKey"),
  );
}

async function proof(masterKey: PrivateKey, publicKey: PublicKey, action: Exclude<PossessionAction, "recover">) {
  const { challenge, installationId } = await api.possessionChallenge(action);
  return proveHolding(masterKey, {
    action,
    accountId: keyContext().accountId,
    masterPublicKey: publicKey,
    installationId,
    challenge,
  });
}

/** Has Pitrus keep the master key sealed for every administrator, from the key the person provided. */
export async function keepMasterKey(masterKey: PrivateKey, publicKey: PublicKey): Promise<void> {
  const copies = await sealForEveryone(masterKey.reveal(), "master-key");
  const token = await confirmation("masterKey");
  await api.keepMasterKey(await proof(masterKey, publicKey, "keep"), copies, token);
}

/** Has Pitrus stop keeping the master key, proving with the key the person provided that someone holds it. */
export async function stopKeepingMasterKey(masterKey: PrivateKey, publicKey: PublicKey): Promise<void> {
  const token = await confirmation("masterKey");
  await api.stopKeepingMasterKey(await proof(masterKey, publicKey, "stop_keeping"), token);
}

/** A platform API key, as pasted: never an age private key, which the server must never receive. */
export function checkPlatformKey(key: string): string {
  if (/^AGE-SECRET-KEY-/iu.test(key.trim())) {
    throw new ApiFailure("wrong_secret");
  }
  return key;
}

/** The key sealed for every administrator, beside the key itself, which the server tries before it saves them. */
async function sealedPlatformKey(key: string): Promise<SealedPlatformKey> {
  return { key, copies: await sealForEveryone(checkPlatformKey(key), "platform-key") };
}

/** Seals the platform API key for every administrator, in place of the one sealed before. */
export async function sealPlatformKey(key: string): Promise<void> {
  await api.sealPlatformKey(await sealedPlatformKey(key), await confirmation("platformAccess"));
}

/** How Pitrus reaches the platform, as its form gives it; `key`: the one it keeps, typed in the same form. */
export interface PlatformAccessInput {
  readonly mode: PlatformAccessMode;
  readonly panelUrl: string | null;
  readonly key?: string | undefined;
}

/**
 * Saves how Pitrus reaches the platform, with its key, in one request. `first`: nothing is saved yet, which the browser
 * that remembers the keys may fill alone (docs/adr/0057).
 */
export async function savePlatformAccess({ key, ...access }: PlatformAccessInput, first: boolean): Promise<void> {
  const sealed = key === undefined ? {} : { sealed: await sealedPlatformKey(key) };
  const token = await (first ? lightConfirmation : confirmation)("platformAccess");
  await api.setPlatformAccess({ ...access, ...sealed }, token);
}

/**
 * Changes how Pitrus reaches the platform. A change of mode or address erases the sealed key, which was sealed for the
 * former panel; with `keepKey`, the person said the new address is the same platform's: the key is unlocked here and
 * sealed again, and follows the address (docs/adr/0054).
 */
export async function changePlatformAccess(
  access: { readonly mode: PlatformAccessMode; readonly panelUrl: string | null },
  keepKey: boolean,
): Promise<void> {
  if (!keepKey) {
    await savePlatformAccess(access, false);
    return;
  }
  const keys = await unlockKeys("platformAccess");
  const key = await keys.platformKey();
  if (key === undefined) {
    throw new ApiFailure("platform_key_missing");
  }
  await api.setPlatformAccess(
    { ...access, sealed: await sealedPlatformKey(key) },
    await keys.confirmed("platformAccess"),
  );
}

/** Unlocks the sealed platform API key and hands it to the server for the time of a procedure. */
export async function handOverSealedPlatformKey(opened?: UnlockedKeys): Promise<{ expiresAt: string }> {
  const keys = opened ?? (await unlockKeys());
  const key = await keys.platformKey();
  if (key === undefined) {
    throw new ApiFailure("platform_key_missing");
  }
  return api.handOverPlatformKey(key);
}

/**
 * Seals for another administrator the secrets this one holds and the other lacks, to the account key the screen
 * showed. While that key awaits a confirmation, `confirmKey` says that its fingerprint was checked with its owner.
 */
export async function shareWith(
  administrator: KeysOverview["administrators"][number] & { readonly publicKey: string },
  own: KeysOverview["administrators"][number],
  masterPublicKey: string | undefined,
  confirmKey: boolean,
): Promise<void> {
  const recipient = parsePublicKey(administrator.publicKey);
  if (!own.masterKey && !own.platformKey) {
    // Nothing is sealed at all: vouching for the key is all there is to do, with a confirmation.
    await api.share(
      { accountId: administrator.id, publicKey: administrator.publicKey, confirmKey },
      await confirmation("sharing"),
    );
    return;
  }
  const keys = await unlockKeys("sharing");
  const masterKey =
    masterPublicKey === undefined || !own.masterKey || administrator.masterKey
      ? undefined
      : await keys.masterKey(parsePublicKey(masterPublicKey));
  const platformKey = !own.platformKey || administrator.platformKey ? undefined : await keys.platformKey();
  // The signing keys of the agents: each one the other lacks is stored, those they hold already are kept.
  const signingKeys = await keys.sealSigningKeysFor(recipient);
  await api.share(
    {
      accountId: administrator.id,
      publicKey: administrator.publicKey,
      confirmKey,
      ...(masterKey === undefined
        ? {}
        : { masterKey: await sealSecret(masterKey.reveal(), recipient, secretLabel("master-key")) }),
      ...(platformKey === undefined
        ? {}
        : { platformKey: await sealSecret(platformKey, recipient, secretLabel("platform-key")) }),
      ...(Object.keys(signingKeys).length === 0 ? {} : { signingKeys }),
    },
    await keys.confirmed("sharing"),
  );
}

/** The keys and a token for one change, or the token alone when nothing the person has here opens the keys. */
async function openedToChange(subject: ConfirmSubject): Promise<{ keys: UnlockedKeys | undefined; token: string }> {
  try {
    const keys = await unlockKeys(subject);
    return { keys, token: await keys.confirmed(subject) };
  } catch (failure) {
    if (!(failure instanceof ApiFailure && failure.code === "cannot_unlock")) throw failure;
    return { keys: undefined, token: await confirmation(subject) };
  }
}

/** A passkey just added to the account. */
export interface AddedPasskey {
  readonly id: string;
  /** Whether it opens the backups: false when its place only knows how to sign in, or when the keys stayed closed. */
  readonly opensKeys: boolean;
}

/** Adds a passkey, which opens the account key too when it can (docs/adr/0057): one confirmation for both. */
export async function addPasskey(): Promise<AddedPasskey> {
  const { keys, token } = await openedToChange("passkeyAdded");
  const { answer, prfOutput } = await makePasskey(api.passkeyOptions);
  try {
    const sealed =
      keys === undefined || prfOutput === undefined ? undefined : await keys.sealAccountKey({ prfOutput }, answer.id);
    await api.passkeyVerify(answer, token, sealed);
    return { id: answer.id, opensKeys: sealed !== undefined };
  } finally {
    prfOutput?.fill(0);
  }
}

/** A rescue file to make: new recovery codes, and the master key when this administrator can open it. */
export interface NewRescueFile {
  readonly codes: readonly string[];
  readonly pair: KeyPair | undefined;
}

/**
 * Makes what a new rescue file holds, in place of the one before: its codes stop working, and the master key is the
 * same. `masterKeyText`: the former file, when Pitrus does not keep the master key.
 */
export async function newRescueFile(masterKeyText?: string): Promise<NewRescueFile> {
  const { masterKey: master } = await api.keys();
  const publicKey = master === null ? undefined : parsePublicKey(master.publicKey);
  // Read before anything is asked or replaced: the wrong file changes nothing.
  const provided = masterKeyText === undefined ? undefined : await readMasterKey(masterKeyText, publicKey);
  const { keys, token } = await openedToChange("recoveryCodes");
  const privateKey = provided ?? (publicKey === undefined ? undefined : await keys?.masterKey(publicKey));
  const { recoveryCodes } = await api.makeRecoveryCodes(token);
  return {
    codes: recoveryCodes,
    pair: publicKey === undefined || privateKey === undefined ? undefined : { publicKey, privateKey },
  };
}

/** Lets one more passkey of the account unlock its account key: unlocks it, then seals it with that passkey's PRF. */
export async function letPasskeyUnlock(rpId: string, passkey: PasskeyInfo): Promise<void> {
  const keys = await unlockKeys("passkeyUnlock");
  const token = await keys.confirmed("passkeyUnlock");
  const { credentialId, prfOutput } = await evaluatePrf(rpId, [passkey]);
  if (prfOutput === undefined) {
    throw new ApiFailure("prf_unavailable");
  }
  try {
    const sealed = await keys.sealAccountKey({ prfOutput }, credentialId);
    await api.addUnlockMethod({ method: "passkey", credentialId, sealed }, token);
  } finally {
    prfOutput.fill(0);
  }
}

/** Sets the passphrase that unlocks the account key, or changes it. */
export async function setPassphrase(passphrase: string, existing: boolean): Promise<void> {
  const keys = await unlockKeys("passphrase");
  const sealed = await keys.sealAccountKey({ passphrase }, "passphrase");
  const token = await keys.confirmed("passphrase");
  if (existing) {
    await api.changePassphrase(sealed, token);
    // The session goes on, bound to no browser: the next unlock has this one remember the key, with the new passphrase.
    await forgetVault();
  } else {
    await api.addUnlockMethod({ method: "passphrase", sealed }, token);
  }
}

/** A password being chosen, once the person confirmed who they are: the account key is open for it. */
export interface PasswordChange {
  /**
   * Lets the account sign in with this password, or changes it (docs/adr/0057): the account key is sealed under it.
   * `code`: the first one of the TOTP that comes with it, when the person chose one. Every other session closes, and
   * this one goes on, bound to no browser until the next unlock.
   */
  save(password: string, code?: string): Promise<void>;
}

/** Confirms, then opens the account key for a new password. Whoever then takes too long to choose confirms again. */
export async function startPassword(subject: "password" | "passwordAdded"): Promise<PasswordChange> {
  const keys = await unlockKeys(subject);
  let token: string | undefined = await keys.confirmed(subject);
  return {
    save: async (password, code) => {
      const input = { ...(await keys.sealUnderPassword(password)), code };
      const first = token;
      token = undefined;
      try {
        await api.setPassword(input, first ?? (await confirmation(subject)));
      } catch (failure) {
        const expired = failure instanceof ApiFailure && failure.code === "confirmation_required";
        if (!expired || first === undefined) throw failure;
        await api.setPassword(input, await confirmation(subject));
      }
      await forgetVault();
    },
  };
}

/** Stops signing in with the password: a passkey does from then on. `tried`: the one made in its place, which answers. */
export async function removePassword(tried?: OnlyWay): Promise<void> {
  const subject = tried === undefined ? "passwordRemoval" : "wayTried";
  await api.removePassword(await confirmation(subject, { only: tried }));
}

/** Removes a passkey. `tried`: the way in made in its place, which has to answer first. */
export async function removePasskey(id: string, tried?: OnlyWay): Promise<void> {
  const subject = tried === undefined ? "passkeyRemoval" : "wayTried";
  await api.removePasskey(id, await confirmation(subject, { only: tried }));
}

/** Starts a TOTP for the password, or its move to another phone, which the current code confirms. */
export async function startTotp(): Promise<NewTotp> {
  return api.totpOptions(await confirmation("totp", { withCode: true }));
}

/** Turns the TOTP off: the password signs in alone. */
export async function removeTotp(): Promise<void> {
  await api.removeTotp(await confirmation("totpRemoval", { withCode: true }));
}

/**
 * Changes how often Pitrus asks for the keys (docs/adr/0054), always confirmed by the person. At the simple level, this browser
 * remembers them from then on; at the strict one, no browser does any more.
 */
export async function changeKeyOpening(keyOpening: KeyOpening): Promise<void> {
  if (keyOpening.level === "strict") {
    await api.setKeyOpening({ keyOpening }, await confirmation("keyOpening"));
    await forgetVault();
    return;
  }
  const keys = await unlockKeys("keyOpening");
  const token = await keys.confirmed("keyOpening");
  const browser = await prepareBrowser();
  const { vaultHalf } = await api.setKeyOpening({ keyOpening, browserKey: browser?.publicKey }, token);
  if (browser !== undefined && vaultHalf !== null) {
    await browser.adopt();
    await keys.remember(vaultHalf);
  } else {
    await forgetVault();
  }
}

/** Where an agent goes: the server of a database, next to it when the platform has places. */
export interface AgentTarget {
  readonly server: string;
  readonly serverName: string;
  readonly placeRef: string | null;
  readonly heartbeatUrl: string | null;
  /** The person said the server is none of those the question named. */
  readonly otherServer?: boolean;
}

function base64(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) {
    text += String.fromCharCode(byte);
  }
  return btoa(text);
}

/**
 * Installs an agent (docs/adr/0027): its signing key is made here, certified with the master key (kept by Pitrus, or
 * the text the person provided), sealed for every administrator whose account key is confirmed, then handed to the
 * server for the time of the procedure. Gives the procedure's identifier.
 */
export async function installAgent(target: AgentTarget, masterKeyText?: string): Promise<string> {
  const { administrators, masterKey: master } = await api.keys();
  if (master === null) {
    throw new ApiFailure("master_key_missing");
  }
  const expected = parsePublicKey(master.publicKey);
  const keys = await unlockKeys();
  const masterKey =
    masterKeyText === undefined ? await keys.masterKey(expected) : await readMasterKey(masterKeyText, expected);
  if (masterKey === undefined) {
    throw new ApiFailure("master_key_needed");
  }
  const agent = newAgentId();
  const signingKey = SigningKey.generate();
  const certificate = certifyAgent(
    { agent: agentId(agent), signingKey: signingKey.verifyingKey, issued: new Date() },
    deriveCertificationKey(masterKey),
  );
  const text = signingKey.toText().reveal();
  const { accountId } = keyContext();
  const sealedCopies: Record<string, string> = {};
  for (const administrator of administrators) {
    if (administrator.publicKey !== null && (administrator.keyConfirmed || administrator.id === accountId)) {
      sealedCopies[administrator.id] = await sealSecret(
        text,
        parsePublicKey(administrator.publicKey),
        signingKeyLabel(agent),
      );
    }
  }
  const { procedureId } = await api.installAgent(
    {
      agentId: agent,
      server: target.server,
      serverName: target.serverName,
      placeRef: target.placeRef,
      verifyingKey: signingKey.verifyingKey,
      certificate: base64(certificate),
      sealedCopies,
      rescueCopy: await rescueCopyOf(agent, signingKey, expected, keyContext().installationId),
      heartbeatUrl: target.heartbeatUrl,
      ...(target.otherServer === true ? { otherServer: true } : {}),
    },
    keys.confirmation,
  );
  await api.handOverSigningKey(agent, text);
  return procedureId;
}

/** Unlocks the signing key of an agent this administrator holds and hands it to the server for a while. */
export async function handOverSigningKey(agent: string, verifyingKey: string, opened?: UnlockedKeys): Promise<void> {
  const keys = opened ?? (await unlockKeys());
  const key = await openSigningKey(keys, agent, verifyingKey);
  await api.handOverSigningKey(agent, key.toText().reveal());
}

function bytesOf(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
}

/**
 * The master key that opens the chain keys: the text the person provided, else the one Pitrus keeps sealed
 * for this administrator, each checked against the installation's public key.
 */
async function masterKeyOf(keys: UnlockedKeys | undefined, masterKeyText: string | undefined): Promise<PrivateKey> {
  const { masterKey: master } = await api.keys();
  if (master === null) {
    throw new ApiFailure("master_key_missing");
  }
  const expected = parsePublicKey(master.publicKey);
  const masterKey =
    masterKeyText === undefined ? await keys?.masterKey(expected) : await readMasterKey(masterKeyText, expected);
  if (masterKey === undefined) {
    throw new ApiFailure("master_key_needed");
  }
  return masterKey;
}

/**
 * Opens here, with the master key, the keys of the chains a restore reads, then hands them to the server for the time
 * of the restore (docs/adr/0033): the server receives the key of each chain, never the master key.
 */
async function openChainKeys(procedureId: string, masterKey: PrivateKey): Promise<void> {
  const { sealed } = await api.sealedChainKeys(procedureId);
  const keys: Record<string, string> = {};
  for (const [chain, text] of Object.entries(sealed)) {
    keys[chain] = (await unsealChainKey(ageStreamEncryption, bytesOf(text), masterKey)).reveal();
  }
  await api.handOverChainKeys(procedureId, keys);
}

/** What restoring a database to a minute takes from the screen. */
export interface RestoreRequest {
  readonly databaseId: string;
  /** The minute, in UTC. */
  readonly target: string;
  readonly image: string | null;
  /** The master key's text, when Pitrus does not keep it. */
  readonly masterKeyText?: string;
  /** In manual mode: the main password of the original, held by the server for the session. */
  readonly mainPassword?: string;
  /** Whether to hand over the platform key sealed for this administrator first, with the same unlock. */
  readonly sealedPlatformKey: boolean;
}

/**
 * Restores a database to a minute (docs/adr/0033): one unlock of the keys gives the master key, the sealed platform
 * key when it is needed, and the confirmation of the restore; the chain keys are then opened here and handed
 * over. Gives the procedure's identifier.
 */
export async function restoreDatabase(request: RestoreRequest): Promise<string> {
  const keys = await unlockKeys();
  const masterKey = await masterKeyOf(keys, request.masterKeyText);
  if (request.sealedPlatformKey) {
    const platformKey = await keys.platformKey();
    if (platformKey === undefined) {
      throw new ApiFailure("platform_key_missing");
    }
    await api.handOverPlatformKey(platformKey);
  }
  if (request.mainPassword !== undefined) {
    await api.handOverMainPassword(request.databaseId, request.mainPassword);
  }
  const { procedureId } = await api.restore(
    { databaseId: request.databaseId, target: request.target, image: request.image },
    keys.confirmation,
  );
  await openChainKeys(procedureId, masterKey);
  return procedureId;
}

/**
 * Hands the keys of a restore's backups over again, once the server no longer holds them: with the master key the
 * person provides, or the one Pitrus keeps, unlocked.
 */
export async function handOverChainKeys(
  procedureId: string,
  masterKeyText?: string,
  opened?: UnlockedKeys,
): Promise<void> {
  const keys = masterKeyText === undefined ? (opened ?? (await unlockKeys())) : undefined;
  const masterKey = await masterKeyOf(keys, masterKeyText);
  await openChainKeys(procedureId, masterKey);
}
