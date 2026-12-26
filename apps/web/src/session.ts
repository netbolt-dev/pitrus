import { computed, reactive } from "vue";

import { api, ApiFailure, type Installation, type Session, type Status } from "./api.js";
import { endVisit } from "./first-visit.js";
import { forgetVault, setBound, vaultState } from "./keys/browser-vault.js";
import { endRecovery } from "./keys/recovered.js";
import { manualDraft } from "./procedures/manual-draft.js";

/**
 * What the interface knows of the server, of who is signed in and of where the installation stands. Never a secret:
 * Vue's developer tools show this state.
 */
export const state = reactive<{
  status: Status | undefined;
  session: Session | undefined;
  installation: Installation | undefined;
  /** The last session ended on its own (expired, or closed from elsewhere): the sign-in page says so once. */
  sessionEnded: boolean;
}>({
  status: undefined,
  session: undefined,
  installation: undefined,
  sessionEnded: false,
});

/** The platform Pitrus drives, by its name: the screens name it, and nothing else of it. */
export const platformName = computed(() => state.installation?.platform ?? state.status?.platform ?? "");

/** The account the draft of manual mode was entered under. */
let draftOwner: string | undefined;

/** Reads the status and the session from the server. */
export async function refresh(): Promise<void> {
  // Read first: what another tab stores meanwhile, signing in, is not forgotten below.
  const vault = await vaultState();
  state.status = await api.status();
  // A server that refused to start answers nothing but its status (docs/adr/0038).
  if (state.status.refused !== undefined) {
    state.session = undefined;
    state.installation = undefined;
    return;
  }
  try {
    state.session = await api.session();
    state.sessionEnded = false;
  } catch (error) {
    if (!(error instanceof ApiFailure && (error.code === "not_signed_in" || error.code === "session_ended"))) {
      throw error;
    }
    // The server clears the cookie of a session that ended: it says so once, then answers not_signed_in.
    if (error.code === "session_ended") state.sessionEnded = true;
    state.session = undefined;
  }
  // What a person entered is theirs: signed out, or another account signed in, it is forgotten.
  if (state.session?.account.id !== draftOwner) {
    manualDraft.value = undefined;
    draftOwner = state.session?.account.id;
  }
  if (state.session === undefined) {
    endVisit();
    endRecovery();
  }
  state.installation = state.session === undefined ? undefined : await api.installation();
  const remembered = state.installation?.remembered === true;
  setBound(remembered);
  if (vault !== undefined && !remembered) {
    // The session ended, or is no longer bound to this browser: what it remembered opens nothing any more.
    await forgetVault(vault.publicKey);
  } else if (remembered && (await vaultState()) === undefined) {
    // The browser lost its keys while the session lives, as Safari does after a week without a visit: nothing it
    // sends would pass. Signing in again gives it new ones.
    await api.signOut();
    setBound(false);
    state.session = undefined;
    state.installation = undefined;
    state.sessionEnded = true;
  }
}

/** Closes the session, and has this browser forget the keys, even when the server cannot be reached. */
export async function signOut(): Promise<void> {
  await api.signOut().catch(() => undefined);
  await forgetVault();
  await refresh().catch(() => undefined);
}
