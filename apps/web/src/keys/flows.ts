// The actions of the interface on the keys (docs/adr/0011), from what the person does to what the server stores. Each
// one holds the keys it opens in local variables, for its own duration, and wipes the bytes it can. Every change goes
// with a fresh confirmation by a passkey of the account: a session alone does not change the keys.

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

import { api, ApiFailure, type KeysOverview, type PasskeyInfo } from "../api.js";
import { newAgentId } from "./agent-id.js";
import { utf8 } from "./encoding.js";
import { readMasterKey } from "./master-key-file.js";
import { type PossessionAction, proveHolding } from "./possession.js";
import { type Opener, seal } from "./sealing.js";
import {
  confirmation,
  confirmWithPasskey,
  copyContext,
  evaluatePrf,
  keyContext,
  openSigningKey,
  secretLabel,
  signingKeyLabel,
  type UnlockedKeys,
  unlockKeys,
} from "./unlock.js";

async function sealedAccountKey(pair: KeyPair, opener: Opener, protectorId: string) {
  const text = utf8(pair.privateKey.reveal());
  try {
    return await seal(text, opener, copyContext(protectorId));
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
  const token = await confirmation();
  await api.keepMasterKey(await proof(masterKey, publicKey, "keep"), copies, token);
}

/** Has Pitrus stop keeping the master key, proving with the key the person provided that someone holds it. */
export async function stopKeepingMasterKey(masterKey: PrivateKey, publicKey: PublicKey): Promise<void> {
  const token = await confirmation();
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
  await api.sealPlatformKey(copies, await confirmation());
}

/** Unlocks the sealed platform API key and hands it to the server for the time of a procedure. */
export async function handOverSealedPlatformKey(): Promise<{ expiresAt: string }> {
  const keys = await unlockKeys();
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
      await confirmation(),
    );
    return;
  }
  const keys = await unlockKeys();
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
    keys.confirmation,
  );
}

/** Lets one more passkey of the account unlock its account key: unlocks it, then seals it with that passkey's PRF. */
export async function letPasskeyUnlock(rpId: string, passkey: PasskeyInfo): Promise<void> {
  const keys = await unlockKeys();
  const { credentialId, prfOutput } = await evaluatePrf(rpId, [passkey]);
  if (prfOutput === undefined) {
    throw new ApiFailure("prf_unavailable");
  }
  try {
    const sealed = await keys.sealAccountKey({ prfOutput }, credentialId);
    await api.addUnlockMethod({ method: "passkey", credentialId, sealed }, keys.confirmation);
  } finally {
    prfOutput.fill(0);
  }
}

/** Sets the passphrase that unlocks the account key, or changes it. */
export async function setPassphrase(passphrase: string, existing: boolean): Promise<void> {
  const keys = await unlockKeys();
  const sealed = await keys.sealAccountKey({ passphrase }, "passphrase");
  await (existing
    ? api.changePassphrase(sealed, keys.confirmation)
    : api.addUnlockMethod({ method: "passphrase", sealed }, keys.confirmation));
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
      heartbeatUrl: target.heartbeatUrl,
      ...(target.otherServer === true ? { otherServer: true } : {}),
    },
    keys.confirmation,
  );
  await api.handOverSigningKey(agent, text);
  return procedureId;
}

/** Unlocks the signing key of an agent this administrator holds and hands it to the server for a while. */
export async function handOverSigningKey(agent: string, verifyingKey: string): Promise<void> {
  const keys = await unlockKeys();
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
export async function handOverChainKeys(procedureId: string, masterKeyText?: string): Promise<void> {
  const masterKey = await masterKeyOf(masterKeyText === undefined ? await unlockKeys() : undefined, masterKeyText);
  await openChainKeys(procedureId, masterKey);
}
