import { Inject, Injectable } from "@nestjs/common";
import { eq, lt } from "drizzle-orm";

import { CLOCK, later, type Clock } from "../clock.js";
import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import { ceremonies } from "../database/schema.js";
import { hashToken, newToken } from "../tokens.js";

/** How long a person has between the options of a ceremony and its answer, unless the ceremony says otherwise. */
export const CEREMONY_LIFETIME = 5 * 60 * 1000;

export type Ceremony = typeof ceremonies.$inferSelect;
export type CeremonyKind = Ceremony["kind"];
type CeremonyData = Omit<typeof ceremonies.$inferInsert, "tokenHash" | "kind" | "challenge" | "expiresAt">;

/** Started ceremony: the options for the browser, and the token for its cookie. */
export interface StartedCeremony<Options> {
  readonly options: Options;
  readonly ceremonyToken: string;
}

/**
 * The ceremonies under way, of a passkey or of a password (docs/adr/0057). The browser holds the token in a cookie; each
 * ceremony is used once.
 */
@Injectable()
export class CeremoniesService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Records a ceremony and returns its token, for the cookie. */
  start(kind: CeremonyKind, challenge: string, data: CeremonyData = {}, lifetime = CEREMONY_LIFETIME): string {
    const token = newToken();
    const now = this.clock.now();
    this.database.delete(ceremonies).where(lt(ceremonies.expiresAt, now.toISOString())).run();
    this.database
      .insert(ceremonies)
      .values({ ...data, tokenHash: hashToken(token), kind, challenge, expiresAt: later(now, lifetime) })
      .run();
    return token;
  }

  /** Takes a ceremony of this kind out of the store: undefined when it is unknown, expired or of another kind. */
  take(token: string | undefined, kind: CeremonyKind): Ceremony | undefined {
    if (token === undefined) {
      return undefined;
    }
    const tokenHash = hashToken(token);
    const ceremony = this.database.delete(ceremonies).where(eq(ceremonies.tokenHash, tokenHash)).returning().get();
    if (ceremony?.kind !== kind || ceremony.expiresAt <= this.clock.now().toISOString()) {
      return undefined;
    }
    return ceremony;
  }

  /**
   * Looks at a ceremony without using it up: a TOTP code typed wrong is typed again, without the password. Whoever ends
   * it calls {@link take}.
   */
  peek(token: string | undefined, kind: CeremonyKind): Ceremony | undefined {
    if (token === undefined) {
      return undefined;
    }
    const ceremony = this.database
      .select()
      .from(ceremonies)
      .where(eq(ceremonies.tokenHash, hashToken(token)))
      .get();
    return ceremony?.kind !== kind || ceremony.expiresAt <= this.clock.now().toISOString() ? undefined : ceremony;
  }
}
