// The working settings of a repointed copy (docs/adr/0036): the task that gives the copy back, from the original as it
// runs, the settings the restore kept off, and the reading of its output.

import {
  type DatabaseAccess,
  type JobTask,
  type KeptOffReason,
  UnreadableWorkingSettingsError,
  type WorkingRefusal,
  type WorkingRefusalCode,
  type WorkingSettingsReport,
} from "@pitrus/core";

import { WORKING_SETTINGS } from "./scripts.js";

const KEPT_OFF_REASONS: ReadonlySet<string> = new Set<KeptOffReason>([
  "waits-for-standbys",
  "gives-secret-by-command",
  "reads-restored-file",
]);

const REFUSAL_CODES: ReadonlySet<string> = new Set<WorkingRefusalCode>([
  "library-missing",
  "library-by-path",
  "settings-locked",
]);

/** The task that gives the copy its working settings, with the main account of each, on the agent's image. */
export function workingSettingsTask(copy: DatabaseAccess, original: DatabaseAccess): JobTask {
  return {
    name: "working-settings",
    image: "agent",
    script: WORKING_SETTINGS,
    variables: [
      { name: "PGHOST", value: copy.host },
      { name: "PGPORT", value: String(copy.port) },
      { name: "PGUSER", value: copy.account },
      { name: "PGPASSWORD", value: copy.password },
      { name: "PITRUS_ORIGINAL_HOST", value: original.host },
      { name: "PITRUS_ORIGINAL_PORT", value: String(original.port) },
      { name: "PITRUS_ORIGINAL_ACCOUNT", value: original.account },
      { name: "PITRUS_ORIGINAL_PASSWORD", value: original.password },
    ],
    network: true,
    after: [],
  };
}

/** A name as the scripts write it, read back: `\\`, `\t`, `\n` and `\r` give a backslash, a tab, a line feed, a return. */
function unescape(text: string): string {
  return text.replace(/\\([\\tnr])/gu, (_, letter: string) =>
    letter === "t" ? "\t" : letter === "n" ? "\n" : letter === "r" ? "\r" : "\\",
  );
}

/**
 * Reads the output of {@link workingSettingsTask}, whatever else the job's log holds around it.
 *
 * @throws {@link UnreadableWorkingSettingsError} If the output neither ends nor refuses, or a line of its own is not
 *   one it writes.
 */
export function readWorkingSettings(output: readonly string[]): WorkingSettingsReport {
  const givenBack: string[] = [];
  const keptOff: { setting: string; reason: KeptOffReason }[] = [];
  const subscriptionsDisabled: { database: string; subscription: string }[] = [];
  const refused: WorkingRefusal[] = [];
  let done = false;
  for (const line of output) {
    const fields = line.replace(/\r$/u, "").split("\t");
    const [kind, first, second] = fields;
    switch (kind) {
      case "pitrus-given-back":
        if (first === undefined || fields.length !== 2) throw new UnreadableWorkingSettingsError();
        givenBack.push(first);
        break;
      case "pitrus-kept-off":
        if (first === undefined || second === undefined || !KEPT_OFF_REASONS.has(second) || fields.length !== 3) {
          throw new UnreadableWorkingSettingsError();
        }
        keptOff.push({ setting: first, reason: second as KeptOffReason });
        break;
      case "pitrus-subscription-disabled":
        if (first === undefined || second === undefined || fields.length !== 3) {
          throw new UnreadableWorkingSettingsError();
        }
        subscriptionsDisabled.push({ database: unescape(first), subscription: unescape(second) });
        break;
      case "pitrus-refused":
        if (first === undefined || !REFUSAL_CODES.has(first) || fields.length !== 3) {
          throw new UnreadableWorkingSettingsError();
        }
        refused.push({
          code: first as WorkingRefusalCode,
          ...(second === undefined || second === "" ? {} : { name: unescape(second) }),
        });
        break;
      case "pitrus-working-done":
        done = true;
        break;
      default:
        break;
    }
  }
  if (!done && refused.length === 0) {
    throw new UnreadableWorkingSettingsError();
  }
  return { givenBack, keptOff, subscriptionsDisabled, refused };
}
