import { Inject, Injectable } from "@nestjs/common";
import { eq } from "drizzle-orm";

import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import { settings } from "../database/schema.js";
import { KEY_OPENING_LIFETIMES, type KeyOpening, keyOpening } from "./key-opening.js";

/**
 * The level in force, read from the settings each time, so that a change applies at once to every session. An
 * installation that never chose, one made before the levels existed among them, is strict; so is one whose setting this
 * version cannot read.
 */
@Injectable()
export class KeyOpeningPolicy {
  constructor(@Inject(DATABASE) private readonly database: Database) {}

  current(): KeyOpening {
    const row = this.database
      .select({ value: settings.value })
      .from(settings)
      .where(eq(settings.name, "key_opening"))
      .get();
    const parsed = keyOpening.safeParse(row?.value);
    return parsed.success ? parsed.data : { level: "strict" };
  }

  /**
   * What a new installation starts with (docs/adr/0057): the simple level, until the sign-out, with its first account.
   * An installation that has a setting keeps it.
   */
  start(tx: Pick<Database, "insert">, now: Date): void {
    const value: KeyOpening = { level: "simple", duration: "until_sign_out" };
    tx.insert(settings)
      .values({ name: "key_opening", value, updatedAt: now.toISOString() })
      .onConflictDoNothing()
      .run();
  }

  /** How long a browser remembers the keys, in milliseconds; undefined at the strict level, where none does. */
  lifetime(): number | undefined {
    const opening = this.current();
    return opening.level === "simple" ? KEY_OPENING_LIFETIMES[opening.duration] : undefined;
  }
}
