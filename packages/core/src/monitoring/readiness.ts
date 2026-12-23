// Whether a protected database can still be restored, as the platform now runs it (docs/adr/0023-monitoring.md): a
// restore takes the original's start-up and network, and refuses what it cannot neutralize (docs/adr/0021). A change
// the person makes on the platform after activation must not be discovered in an emergency: the interface checks it
// whenever it reads the platform, and alerts. Computed without side effects from what the platform reports.

import { type Engine, UnreadableStartupError } from "../seams/engine.js";
import type { DatabaseDetails } from "../seams/platform.js";

/**
 * Why a restore of a database would refuse:
 * - `unreadable-startup`: the engine cannot read or neutralize how the platform starts it (`Engine.restoredStartup`);
 * - `detached`: it no longer joins the platform's network, which the jobs of a restore reach it and its copy by.
 */
export type RestoreRefusal = "unreadable-startup" | "detached";

/** Why a restore of the database, as the platform now runs it, would refuse; undefined when nothing would. */
export function restoreRefusal(engine: Engine, database: DatabaseDetails): RestoreRefusal | undefined {
  try {
    // As a restore would create the copy: the original's image, and the data volume where its container mounts it.
    engine.restoredStartup(database.startup, { image: database.image, dataPath: database.dataPath });
  } catch (error) {
    if (error instanceof UnreadableStartupError) return "unreadable-startup";
    throw error;
  }
  if (database.onPlatformNetwork === false) return "detached";
  return undefined;
}
