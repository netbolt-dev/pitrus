import { and, eq, isNull, ne, or } from "drizzle-orm";

import type { Database } from "../database/database.js";
import { protectedDatabases } from "../database/schema.js";

/** How the platform shows a database: its name, and where it is, from the widest group to the narrowest. */
export interface LabelRead {
  readonly ref: string;
  readonly name: string;
  readonly place: readonly string[];
}

/** How the screens and the alerts show a database. */
export interface Label {
  readonly name: string;
  /** Its place as last read, empty when Pitrus never read it. */
  readonly place: readonly string[];
  readonly host: string;
}

/** How a protected database is shown, or `undefined` for one the registry does not know. */
export function labelOf(database: Database, id: string): Label | undefined {
  const row = database
    .select({ name: protectedDatabases.name, place: protectedDatabases.place, host: protectedDatabases.host })
    .from(protectedDatabases)
    .where(eq(protectedDatabases.id, id))
    .get();
  return row === undefined ? undefined : { ...row, place: row.place ?? [] };
}

/**
 * Follows the name and the place of the databases Pitrus protects or protected (docs/adr/0055), each time a session
 * reads the platform: a database protected before its place was kept gets one, and one renamed, moved, or whose place
 * was renamed takes the new ones. Labels, which no procedure finds a database by: they are written on a read too, and
 * without a line in the audit log. What the platform does not give keeps the last one known.
 */
export function followLabels(database: Database, read: readonly LabelRead[]): void {
  for (const { ref, name, place } of read) {
    if (name !== "") {
      database
        .update(protectedDatabases)
        .set({ name })
        .where(and(eq(protectedDatabases.platformRef, ref), ne(protectedDatabases.name, name)))
        .run();
    }
    if (place.length > 0) {
      const now = [...place];
      database
        .update(protectedDatabases)
        .set({ place: now })
        .where(
          and(
            eq(protectedDatabases.platformRef, ref),
            or(isNull(protectedDatabases.place), ne(protectedDatabases.place, now)),
          ),
        )
        .run();
    }
  }
}
