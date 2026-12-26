// What this browser hands over again alone, when it remembers the keys (docs/adr/0054): the platform's key, the key of
// an agent, the keys of a restore's backups. The server holds each for a short while only; once it lacks one, it says
// so, and the browser gives it without asking the person anything. At the strict level, or once the vault is lost,
// nothing here answers: the screen then says which key is missing, as it always did.

import { api, ApiFailure, type ErrorCode, type ProcedureView } from "../api.js";
import { vaultState } from "./browser-vault.js";
import { handOverChainKeys, handOverSealedPlatformKey, handOverSigningKey } from "./flows.js";
import { lightConfirmation, reopenKeys, unlockKeys } from "./unlock.js";

/** Whether this browser opens the keys without a passkey. */
export async function remembersKeys(): Promise<boolean> {
  return (await vaultState())?.holdsKey === true;
}

/** Hands over the key a refusal names, for the procedure given; false when this browser has no such key to give. */
async function answer(code: ErrorCode, procedure?: ProcedureView): Promise<boolean> {
  if (!["platform_key_needed", "signing_key_needed", "chain_keys_needed"].includes(code)) {
    return false;
  }
  const keys = await reopenKeys();
  if (keys === undefined) {
    return false;
  }
  try {
    if (code === "platform_key_needed") {
      await handOverSealedPlatformKey(keys);
    } else if (procedure === undefined) {
      return false;
    } else if (code === "signing_key_needed") {
      await handOverSigningKeyOf(procedure, keys);
    } else {
      await handOverChainKeys(procedure.id, undefined, keys);
    }
    return true;
  } catch (failure) {
    // Nothing sealed for this administrator, or a master key Pitrus does not keep: the person gives it.
    if (
      failure instanceof ApiFailure &&
      ["platform_key_missing", "signing_key_needed", "master_key_needed"].includes(failure.code)
    ) {
      return false;
    }
    throw failure;
  }
}

/** Hands over the key of the agent of a procedure. */
export async function handOverSigningKeyOf(
  procedure: ProcedureView,
  keys?: Awaited<ReturnType<typeof reopenKeys>>,
): Promise<void> {
  const agent = (await api.agents()).agents.find((candidate) => candidate.id === procedure.agentId);
  if (agent === undefined) {
    throw new Error("The agent is not listed.");
  }
  await handOverSigningKey(agent.id, agent.verifyingKey, keys);
}

/**
 * Runs an action, handing over alone each key the server says it lacks, then running it again: each key once, so that
 * a refusal that comes back is the person's to see. A confirmation serves once: only the first run sends it, the
 * signature of this browser, which gave a key, being enough for the next.
 */
export async function withKeys<T>(
  action: (confirmation?: string) => Promise<T>,
  { procedure, confirmation }: { readonly procedure?: ProcedureView; readonly confirmation?: string | undefined } = {},
): Promise<T> {
  const given = new Set<ErrorCode>();
  for (let token = confirmation; ; token = undefined) {
    try {
      return await action(token);
    } catch (failure) {
      if (!(failure instanceof ApiFailure) || given.has(failure.code) || !(await answer(failure.code, procedure))) {
        throw failure;
      }
      given.add(failure.code);
    }
  }
}

/**
 * Runs a gesture that destroys nothing on the platform, such as a rename (docs/adr/0056) or an update of Pitrus
 * (docs/adr/0058). `sealed`: Pitrus keeps the platform's key sealed; `keyNeeded`: the server lacked it when the page was
 * read. One gesture of the person then opens the key and confirms.
 */
export async function withPlatformKey<T>(
  action: (confirmation?: string) => Promise<T>,
  { sealed, keyNeeded }: { readonly sealed: boolean; readonly keyNeeded: boolean },
): Promise<T> {
  if (!sealed || !keyNeeded) {
    try {
      return await withKeys(action, { confirmation: await lightConfirmation() });
    } catch (failure) {
      // Held when the page was read, forgotten since: the person opens it now.
      if (!sealed || !(failure instanceof ApiFailure) || failure.code !== "platform_key_needed") throw failure;
    }
  }
  const keys = await unlockKeys();
  await handOverSealedPlatformKey(keys);
  return withKeys(action, { confirmation: keys.confirmation });
}
