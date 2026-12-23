import { Inject, Injectable } from "@nestjs/common";
import { eq, lt } from "drizzle-orm";

import { CLOCK, later, type Clock } from "../clock.js";
import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import { ceremonies } from "../database/schema.js";
import { hashToken, newToken } from "../tokens.js";

/** How long a person has between the options of a ceremony and its answer. */
export const CEREMONY_LIFETIME = 5 * 60 * 1000;

export type Ceremony = typeof ceremonies.$inferSelect;
export type CeremonyKind = Ceremony["kind"];
type CeremonyData = Omit<typeof ceremonies.$inferInsert, "tokenHash" | "kind" | "challenge" | "expiresAt">;

/** Started ceremony: the options for the browser, and the token for its cookie. */
export interface StartedCeremony<Options> {
  readonly options: Options;
  readonly ceremonyToken: string;
}

/** WebAuthn ceremonies under way. The browser holds the token in a cookie; each ceremony is used once. */
@Injectable()
export class CeremoniesService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Records a ceremony and returns its token, for the cookie. */
  start(kind: CeremonyKind, challenge: string, data: CeremonyData = {}): string {
    const token = newToken();
    const now = this.clock.now();
    this.database.delete(ceremonies).where(lt(ceremonies.expiresAt, now.toISOString())).run();
    this.database
      .insert(ceremonies)
      .values({ ...data, tokenHash: hashToken(token), kind, challenge, expiresAt: later(now, CEREMONY_LIFETIME) })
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
}
