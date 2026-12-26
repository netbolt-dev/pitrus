// Coming back after losing every way in (docs/adr/0057), with the rescue file. Its codes go to the server, which uses
// up the first one still valid and signs in; its master key stays here. The person then makes a new way in: the account
// gets a new key, since nothing opens the former one, and the master key opens for it the backups and the agents' keys.
// A file of codes alone signs in all the same: another administrator then opens the backups, or the file does later.
// The master key is held in memory between the pages (recovered.ts), and nowhere else.
import {
  agentId,
  ageStreamEncryption,
  openSecret,
  parsePublicKey,
  type PrivateKey,
  type PublicKey,
  publicKeyOf,
  sealSecret,
  SigningKey,
} from "@pitrus/core";

import {
  type AccountKeyReset,
  api,
  ApiFailure,
  type NewCopy,
  type NewPassword,
  type NewTotp,
  type Rescue,
} from "../api.js";
import { state } from "../session.js";
import { forgetVault } from "./browser-vault.js";
import { utf8 } from "./encoding.js";
import { makePasskey } from "./flows.js";
import { MasterKeyRefused, readMasterKey, recoveryCodesIn } from "./master-key-file.js";
import { makePassword } from "./password.js";
import { proveHolding } from "./possession.js";
import { endRecovery, recovered } from "./recovered.js";
import { seal } from "./sealing.js";
import {
  confirmation,
  confirmWithPasskey,
  copyContext,
  evaluatePrf,
  keyContext,
  secretLabel,
  signingKeyLabel,
  unlockKeys,
} from "./unlock.js";

/** Whether the file gave its key: the backups open again with the new way in. */
export function holdsMasterKey(): boolean {
  return recovered.masterKey !== undefined;
}

/** The passkey made in this recovery, so that the last page does not offer to remove it. */
export function recoveredPasskey(): string | undefined {
  return recovered.passkey;
}

/**
 * Signs in with the codes of a file, or with one typed, and keeps the file's master key for what follows.
 *
 * @throws {ApiFailure} `not_a_rescue_file` if the text holds no code; `invalid_recovery_code` if none is valid.
 */
export async function signInWithCodes(text: string): Promise<void> {
  endRecovery();
  const typed = text.trim();
  // A code typed by hand may have its dashes forgotten: the server reads it as the person meant it.
  const codes = /^[\s0-9A-Za-z-]{16,24}$/u.test(typed) ? [typed] : recoveryCodesIn(text);
  if (codes.length === 0) {
    throw new ApiFailure("not_a_rescue_file");
  }
  await api.signInWithRecoveryCodes(codes);
  const { masterKey: master } = await api.keys();
  if (master === null) return;
  // A file of codes alone has no key, and that is no fault.
  recovered.masterKey = await readMasterKey(text, parsePublicKey(master.publicKey)).catch((failure: unknown) => {
    if (failure instanceof MasterKeyRefused) return undefined;
    throw failure;
  });
}

/** Takes the master key of a file given after its codes: they were typed, or the page was loaded again since. */
export async function giveFile(text: string): Promise<void> {
  const { masterKey: master } = await api.keys();
  if (master === null) {
    throw new ApiFailure("master_key_missing");
  }
  recovered.masterKey = await readMasterKey(text, parsePublicKey(master.publicKey));
}

/**
 * What the master key of the file opens, sealed to an account key, with the proof that this browser holds it.
 * `keepAgain`: Pitrus keeps the master key from then on, where it kept it no longer.
 */
async function rescueFor(recipient: PublicKey, holding: PrivateKey, keepAgain = false): Promise<Rescue> {
  const { challenge, installationId, masterKey: master, signingKeys } = await api.rescueOptions();
  if ((await publicKeyOf(holding)) !== master.publicKey) {
    throw new MasterKeyRefused("wrong_master_key");
  }
  const opened: Record<string, string> = {};
  for (const [agent, { sealed, verifyingKey }] of Object.entries(signingKeys)) {
    const text = await openSecret(sealed, holding, { ...signingKeyLabel(agent), agent: agentId(agent) });
    if (SigningKey.parse(text).verifyingKey !== verifyingKey) {
      throw new ApiFailure("wrong_secret");
    }
    opened[agent] = await sealSecret(text, recipient, signingKeyLabel(agent));
  }
  const proof = proveHolding(holding, {
    action: "recover",
    accountId: keyContext().accountId,
    masterPublicKey: master.publicKey,
    installationId,
    challenge,
  });
  return {
    proof,
    // An installation that chose not to keep the master key goes on not keeping it.
    masterKey:
      master.kept || keepAgain ? await sealSecret(holding.reveal(), recipient, secretLabel("master-key")) : undefined,
    signingKeys: opened,
  };
}

/** Sends the new account key. A recovery that took too long is confirmed by the passkey it made, if any. */
async function sendNewKey(reset: AccountKeyReset): Promise<void> {
  try {
    await api.resetAccountKey(reset, undefined);
  } catch (failure) {
    const late = failure instanceof ApiFailure && failure.code === "confirmation_required";
    if (!late || recovered.passkey === undefined) throw failure;
    const { confirmation: token, prfOutput } = await confirmWithPasskey(recovered.passkey);
    prfOutput?.fill(0);
    await api.resetAccountKey(reset, token);
  }
  // The session goes on, bound to no browser: the next unlock has this one remember the new key.
  await forgetVault();
}

/** Makes a new account key, sealed as `sealing` says, with what the file opens. */
async function newAccountKey(
  sealing: (text: Uint8Array) => Promise<{ readonly copy: NewCopy; readonly password?: NewPassword }>,
  code?: string,
): Promise<void> {
  const pair = await ageStreamEncryption.generateKeyPair();
  const text = utf8(pair.privateKey.reveal());
  try {
    const sealed = await sealing(text);
    const { masterKey } = recovered;
    const rescue = masterKey === undefined ? undefined : await rescueFor(pair.publicKey, masterKey);
    await sendNewKey({ publicKey: pair.publicKey, ...sealed, code, rescue });
  } finally {
    text.fill(0);
  }
}

/**
 * Makes a passkey the new way in.
 *
 * @returns `done`; or `password_needed` when that passkey cannot decrypt: a password of the backups must do
 *   ({@link recoverWithBackupPassword}); or `password_kept` when the file gave no key and the account still has its
 *   password of the backups, which opens them as before.
 */
export async function recoverWithPasskey(): Promise<"done" | "password_needed" | "password_kept"> {
  const { prfOutput, id } = await newOrSamePasskey();
  try {
    const { accountKey } = await api.keys();
    if (!holdsMasterKey() && accountKey?.passphrase === true && state.installation?.waysIn.password === false) {
      return "password_kept";
    }
    if (prfOutput === undefined) return "password_needed";
    await newAccountKey(async (text) => ({
      copy: { method: "passkey", credentialId: id, sealed: await seal(text, { prfOutput }, copyContext(id)) },
    }));
    return "done";
  } finally {
    prfOutput?.fill(0);
  }
}

/** The same with another passkey, made where one can decrypt. The one before stays, until its owner removes it. */
export function recoverWithAnotherPasskey(): ReturnType<typeof recoverWithPasskey> {
  recovered.passkey = undefined;
  return recoverWithPasskey();
}

async function newOrSamePasskey(): Promise<{ id: string; prfOutput: Uint8Array | undefined }> {
  if (recovered.passkey !== undefined) {
    const rpId = state.installation?.rpId ?? location.hostname;
    const { prfOutput } = await evaluatePrf(rpId, [{ id: recovered.passkey, transports: [] }]);
    return { id: recovered.passkey, prfOutput };
  }
  const { answer, prfOutput } = await makePasskey(api.passkeyOptions);
  await api.passkeyVerify(answer, undefined);
  recovered.passkey = answer.id;
  return { id: answer.id, prfOutput };
}

/** Seals the new account key under a password of the backups, for a passkey that only signs in. */
export function recoverWithBackupPassword(passphrase: string): Promise<void> {
  return newAccountKey(async (text) => ({
    copy: { method: "passphrase", sealed: await seal(text, { passphrase }, copyContext("passphrase")) },
  }));
}

/** The TOTP of the password being chosen, kept once that password comes with one of its codes. */
export function startRecoveryTotp(): Promise<NewTotp> {
  return api.passwordTotp();
}

/** Makes a password the new way in, with the first code of its TOTP when the person chose one. */
export function recoverWithPassword(password: string, code?: string): Promise<void> {
  return newAccountKey(async (text) => {
    const made = await makePassword(password, text, keyContext());
    return { copy: { method: "passphrase", sealed: made.sealed }, password: made.password };
  }, code);
}

/**
 * Opens the backups to an account that came back without the file, or was invited, with the file it has now: its master
 * key gives this account what it gives in a recovery, and nobody else has to vouch for its key. `keepAgain`: Pitrus
 * keeps the master key again, which it lost with the last account that could open it.
 */
export async function openBackupsWithFile(text: string, keepAgain = false): Promise<void> {
  const { masterKey: master } = await api.keys();
  if (master === null) {
    throw new ApiFailure("master_key_missing");
  }
  const holding = await readMasterKey(text, parsePublicKey(master.publicKey));
  const keys = await unlockKeys("rescue");
  const rescue = await rescueFor(keys.publicKey, holding, keepAgain);
  await api.rescue(rescue, keys.confirmation ?? (await confirmation("rescue")));
}
