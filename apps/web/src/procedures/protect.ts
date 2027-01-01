// Plans the protection of a database, whose page then starts it: from the page that protects it, or once the agent of
// its server, installed for it, is in place.

import { api, type ManualDetails } from "../api.js";
import { withKeys } from "../keys/handover.js";
import { lightConfirmation } from "../keys/unlock.js";
import { type NextProtection, startOnArrival } from "./planned.js";

/** Plans the protection, and gives its procedure. The person accepted beforehand that the database restarts. */
export async function planProtection(
  { ref, version, restoreRiskAccepted, keepDays }: Omit<NextProtection, "name">,
  manual?: { readonly details: ManualDetails; readonly mainPassword: string },
): Promise<string> {
  const { procedureId } = await withKeys(
    (token) =>
      api.protect({ ref, version, restoreRiskAccepted, keepDays, ...(manual === undefined ? {} : { manual }) }, token),
    { confirmation: await lightConfirmation() },
  );
  startOnArrival(procedureId, { restartAccepted: true });
  return procedureId;
}
