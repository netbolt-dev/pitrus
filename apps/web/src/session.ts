import { reactive } from "vue";

import { api, ApiFailure, type Installation, type Session, type Status } from "./api.js";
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

/** The account the draft of manual mode was entered under. */
let draftOwner: string | undefined;

/** Reads the status and the session from the server. */
export async function refresh(): Promise<void> {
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
  state.installation = state.session === undefined ? undefined : await api.installation();
}
