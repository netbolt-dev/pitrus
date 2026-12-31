import { type AgentId, agentId, type DatabaseId, databaseId } from "@pitrus/core";
import { desc, eq } from "drizzle-orm";

import type { Database } from "../database/database.js";
import { databaseRetention, restoredDatabases } from "../database/schema.js";

type Reader = Pick<Database, "select">;
type Writer = Pick<Database, "insert">;

/** The kept duration of a database's own, for the folder of its backups (docs/adr/0063). */
export interface OwnRetention {
  readonly agent: AgentId;
  readonly database: DatabaseId;
  readonly keepDays: number;
  readonly changedAt: Date;
}

/** The kept durations of their own that databases have, by `<agent>/<database>`. */
export function ownRetentions(database: Reader): ReadonlyMap<string, OwnRetention> {
  const own = new Map<string, OwnRetention>();
  for (const row of database.select().from(databaseRetention).all()) {
    if (row.keepDays === null) continue;
    own.set(`${row.agentId}/${row.databaseId}`, {
      agent: agentId(row.agentId),
      database: databaseId(row.databaseId),
      keepDays: row.keepDays,
      changedAt: new Date(row.changedAt),
    });
  }
  return own;
}

/** Gives a database a kept duration of its own, or none: `null`, and it follows the general one. */
export function writeOwnRetention(
  database: Writer,
  given: {
    readonly agentId: string;
    readonly databaseId: string;
    readonly platformRef: string;
    readonly keepDays: number | null;
  },
  now: Date,
): void {
  const changedAt = now.toISOString();
  database
    .insert(databaseRetention)
    .values({ ...given, changedAt })
    .onConflictDoUpdate({
      target: [databaseRetention.agentId, databaseRetention.databaseId],
      set: { platformRef: given.platformRef, keepDays: given.keepDays, changedAt },
    })
    .run();
}

/**
 * The kept duration of its own a database of the platform last had, which a new protection of it starts from: its
 * backups go to a new folder, and a duration forgotten there would be a promise dropped unseen. A restored copy starts
 * from its original's, whose data it holds.
 */
export function lastOwnKeepDays(database: Reader, platformRef: string): number | null {
  const last = database
    .select({ keepDays: databaseRetention.keepDays })
    .from(databaseRetention)
    .where(eq(databaseRetention.platformRef, platformRef))
    .orderBy(desc(databaseRetention.changedAt))
    .get();
  if (last !== undefined) return last.keepDays;
  const copied = database
    .select({ keepDays: databaseRetention.keepDays })
    .from(restoredDatabases)
    .innerJoin(databaseRetention, eq(databaseRetention.databaseId, restoredDatabases.databaseId))
    .where(eq(restoredDatabases.platformRef, platformRef))
    .orderBy(desc(restoredDatabases.createdAt))
    .get();
  return copied?.keepDays ?? null;
}
