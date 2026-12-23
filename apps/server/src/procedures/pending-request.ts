import type { ManualInstruction } from "@pitrus/core";

// What a procedure waits for the person to do in manual mode, held in memory for the session that runs it
// (SessionSecrets): a type of its own, which both the service and the session's secrets use.

/** Whether a procedure runs or is cleaned up. */
export type Phase = "run" | "clean-up";

/** A step the person has to carry out or report, in manual mode, with its secrets: kept in memory only. */
export type PendingRequest =
  | { readonly kind: "act"; readonly phase: Phase; readonly step: string; readonly action: unknown }
  | {
      readonly kind: "apply";
      readonly phase: Phase;
      readonly step: string;
      readonly instruction: ManualInstruction;
      readonly check?: { readonly task: string; readonly notes: readonly string[] };
      readonly resumed: boolean;
    }
  | {
      readonly kind: "tell";
      readonly phase: Phase;
      readonly step: string;
      readonly facts: readonly string[];
    };

/**
 * Where the person's answer to a request is kept among a procedure's answers. A step may first ask for facts, once for
 * each set of them, then for its report: each answer has a place of its own, never read for another.
 */
export function answerKey(
  request:
    | { readonly kind: "act" | "apply"; readonly phase: Phase; readonly step: string }
    | { readonly kind: "tell"; readonly phase: Phase; readonly step: string; readonly facts: readonly string[] },
): string {
  const place = `${request.phase}:${request.step}`;
  return request.kind === "tell" ? `${place}:tell:${[...request.facts].sort().join(",")}` : place;
}
