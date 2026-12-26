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
  type FirstSettings,
  type KeyOpening,
  type KeysOverview,
  type NewCopy,
  type NewPasswordAccount,
  type NewTotp,
  type PasskeyInfo,
  type PasswordSetup,
  type PlatformAccessMode,
} from "../api.js";
import { createPasskeyWithPrf } from "../passkeys.js";
import { newAgentId } from "./agent-id.js";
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

/** An account just created with a passkey: its recovery codes, shown once, and its account key. */
export interface NewAccount {
  readonly recoveryCodes: readonly string[];
  /** The account key; undefined when the passkey opens no key: a passphrase must protect it instead. */
  readonly accountKey: PrivateKey | undefined;
  /** Creates the account key under a passphrase, when the passkey opens no key. */
  protectWithPassphrase(passphrase: string): Promise<PrivateKey>;
}

/**
 * Creates an account with a passkey, whose one gesture also seals its account key when the passkey opens keys
 * (docs/adr/0054): its registration confirms the account key made next. At the simple level, an invited administrator's
 * browser remembers it from then on.
 */
export async function createAccount(
  options: () => Promise<PublicKeyCredentialCreationOptionsJSON>,
  verify: (credential: RegistrationResponseJSON, browserKey: string | undefined) => Promise<CreatedAccount>,
): Promise<NewAccount> {
  const browser = await prepareBrowser();
  const { answer: raw, hasPrf } = await createPasskeyWithPrf(options);
  const { answer, prfOutput: given } = takePrfOutput(raw);
  let prfOutput = given;
  try {
    const { recoveryCodes, confirmation: token, vaultHalf } = await verify(answer, browser?.publicKey);
    if (vaultHalf !== null) {
      await browser?.adopt();
    }
    const installation = await api.installation();
    const create = async (opener: Opener, copy: (sealed: NewCopy["sealed"]) => NewCopy, protectorId: string) => {
      const pair = await ageStreamEncryption.generateKeyPair();
      const sealed = await sealedAccountKey(pair, opener, protectorId, installation);
      return { pair, copy: copy(sealed) };
    };
    const record = async (made: Awaited<ReturnType<typeof create>>, confirmed: string): Promise<PrivateKey> => {
      await api.createAccountKey(made.pair.publicKey, made.copy, confirmed);
      await rememberAccountKey(made.pair.privateKey, vaultHalf, installation);
      return made.pair.privateKey;
    };
    if (prfOutput === undefined && hasPrf) {
      // The passkey has a PRF and gave no output when it was made: asked again. Refused, the passphrase does.
      const asked = await evaluatePrf(installation.rpId, [{ id: answer.id, transports: [] }]).catch(() => undefined);
      prfOutput = asked?.prfOutput;
    }
    let unused: string | undefined = token;
    let accountKey: PrivateKey | undefined;
    if (prfOutput !== undefined) {
      const credentialId = answer.id;
      const made = await create({ prfOutput }, (sealed) => ({ method: "passkey", credentialId, sealed }), credentialId);
      unused = undefined;
      accountKey = await record(made, token);
    }
    return {
      recoveryCodes,
      accountKey,
      protectWithPassphrase: async (passphrase) => {
        const made = await create({ passphrase }, (sealed) => ({ method: "passphrase", sealed }), "passphrase");
        const first = unused;
        unused = undefined;
        if (first !== undefined) {
          try {
            return await record(made, first);
          } catch (failure) {
            // The registration confirms for a few minutes: whoever took longer to choose confirms again.
            if (!(failure instanceof ApiFailure && failure.code === "confirmation_required")) throw failure;
          }
        }
        return record(made, await confirmation());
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
): Promise<{ readonly created: CreatedAccount; readonly accountKey: PrivateKey }> {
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
    return { created, accountKey: pair.privateKey };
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

/** Records the master key created in this browser; when Pitrus keeps it, sealed for every administrator. */
export async function recordMasterKey(pair: KeyPair, kept: boolean): Promise<void> {
  const copies = kept ? await sealForEveryone(pair.privateKey.reveal(), "master-key") : {};
  await api.createMasterKey(
    {
      publicKey: pair.publicKey,
      certificationKey: deriveCertificationKey(pair.privateKey).verifyingKey,
      kept,
      copies,
    },
    await confirmation(),
  );
}

async function proof(masterKey: PrivateKey, publicKey: PublicKey, action: PossessionAction) {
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

/** Seals the platform API key for every administrator, in place of the one sealed before. */
export async function sealPlatformKey(key: string): Promise<void> {
  const copies = await sealForEveryone(checkPlatformKey(key), "platform-key");
  await api.sealPlatformKey(copies, await confirmation("platformAccess"));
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
    await api.setPlatformAccess(access, await confirmation("platformAccess"));
    return;
  }
  const keys = await unlockKeys("platformAccess");
  const key = await keys.platformKey();
  if (key === undefined) {
    throw new ApiFailure("platform_key_missing");
  }
  const copies = await sealForEveryone(key, "platform-key");
  await api.setPlatformAccess({ ...access, copies }, await keys.confirmed("platformAccess"));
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

/**
 * Lets the account sign in with a password, or changes it (docs/adr/0057): the account key is opened, then sealed under
 * it. `code`: the first one of the TOTP that comes with it, when the person chose one. Every other session closes, and
 * this one goes on, bound to no browser until the next unlock.
 */
export async function setPassword(password: string, code?: string): Promise<void> {
  const keys = await unlockKeys("password");
  const made = await keys.sealUnderPassword(password);
  await api.setPassword({ ...made, code }, await keys.confirmed("password"));
  await forgetVault();
}

/** Stops signing in with the password: a passkey does from then on. */
export async function removePassword(): Promise<void> {
  await api.removePassword(await confirmation("passwordRemoval"));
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

/** The platform access as the settings receive it, with its key sealed for every administrator when there is one. */
export type PlatformAccessInput = Omit<FirstSettings["platformAccess"], "copies"> & { readonly key?: string };

/**
 * Saves the settings of the first visit all at once, with one passkey: the platform's key is sealed here first. At the
 * simple level, this browser remembers the account key from then on: `accountKey` when the visit still holds it, else
 * the one the same passkey unlocks.
 */
export async function saveFirstSettings(
  {
    platformAccess,
    ...settings
  }: Omit<FirstSettings, "platformAccess" | "browserKey"> & {
    readonly platformAccess: PlatformAccessInput;
  },
  accountKey: PrivateKey | undefined,
): Promise<void> {
  const { key, ...access } = platformAccess;
  const copies = key === undefined ? undefined : await sealForEveryone(checkPlatformKey(key), "platform-key");
  const browser = settings.keyOpening.level === "simple" ? await prepareBrowser() : undefined;
  const keys = browser !== undefined && accountKey === undefined ? await unlockKeys() : undefined;
  const token = keys === undefined ? await confirmation() : await keys.confirmed();
  const { vaultHalf } = await api.saveFirstSettings(
    {
      ...settings,
      platformAccess: { ...access, ...(copies === undefined ? {} : { copies }) },
      browserKey: browser?.publicKey,
    },
    token,
  );
  if (browser !== undefined && vaultHalf !== null) {
    await browser.adopt();
    if (accountKey !== undefined) await rememberAccountKey(accountKey, vaultHalf);
    else await keys?.remember(vaultHalf);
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
