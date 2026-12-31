// The procedures this page has just planned, after the person confirmed them in a dialog: their page starts them at
// once, without a second button. Kept in memory and taken once, never in the address: a link, a reload or another
// tab starts nothing.

/** The protection that follows the installation of an agent, asked with it. */
export interface NextProtection {
  readonly name: string;
  readonly ref: string;
  readonly version: string;
  readonly restoreRiskAccepted: boolean;
  /** Its own kept duration, in days; null for the general one. */
  readonly keepDays: number | null;
}

export interface Planned {
  /** The person accepted beforehand that the database restarts, in the dialog that asked for the protection. */
  readonly restartAccepted?: boolean;
  readonly next?: NextProtection;
}

const planned = new Map<string, Planned>();

/** Has the page of the procedure start it on arrival. */
export function startOnArrival(procedureId: string, options: Planned = {}): void {
  planned.set(procedureId, options);
}

/** What was planned for the procedure, once: its page starts it if there is something. */
export function takePlanned(procedureId: string): Planned | undefined {
  const found = planned.get(procedureId);
  planned.delete(procedureId);
  return found;
}
