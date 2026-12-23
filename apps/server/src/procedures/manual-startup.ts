// The start-up of a protected database in manual mode, which the server never reads on the platform: what the person
// read before its activation, with the arguments the activation's `configure` step had them add. A restore gives its
// copy that start-up, and a repoint checks that the copy has the settings in effect, as with a key, where the
// platform's adapter reads the database as it stands.
import type { Plan } from "@pitrus/core";

/** The arguments an activation's `configure` step adds to a database's start-up, if its plan has such a step. */
export function configuredArguments(plan: Plan): readonly string[] | undefined {
  for (const step of plan.steps) {
    if (step.kind !== "platform" || step.id !== "configure") continue;
    const { platform } = step;
    // An activation's configure step is known at planning; a step built from facts learnt on the way is not this one.
    if ("build" in platform) continue;
    if (platform.kind !== "configure-database" || platform.presence !== "present") continue;
    return platform.rendered.channel === "arguments" ? [...platform.rendered.arguments] : undefined;
  }
  return undefined;
}

/** Where a run of items starts in a list, or -1. */
function runIndex(list: readonly string[], items: readonly string[]): number {
  for (let at = 0; at + items.length <= list.length; at += 1) {
    if (items.every((item, offset) => list[at + offset] === item)) return at;
  }
  return -1;
}

/**
 * The arguments of a database once its activation configured it: those read before, then the activation's, unless
 * they are there already, as the step asks the person to add them.
 */
export function configuredStartup(before: readonly string[], configured: readonly string[]): readonly string[] {
  if (configured.length === 0 || runIndex(before, configured) >= 0) return before;
  return [...before, ...configured];
}
