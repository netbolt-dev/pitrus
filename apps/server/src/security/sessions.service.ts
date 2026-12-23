import { Inject, Injectable } from "@nestjs/common";
import { and, eq, lt, ne } from "drizzle-orm";

import { CLOCK, later, type Clock } from "../clock.js";
import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import { accounts, sessions } from "../database/schema.js";
import { PlatformKeyHolder } from "../keys/platform-key-holder.js";
import { SessionSecrets } from "../procedures/session-secrets.js";
import { hashToken, newToken } from "../tokens.js";

/** A session ends after this long without a request. */
export const SESSION_IDLE_TIMEOUT = 2 * 60 * 60 * 1000;
/** And after this long in any case. */
export const SESSION_LIFETIME = 12 * 60 * 60 * 1000;
/** The last activity of a session is written at most this often. */
const ACTIVITY_PRECISION = 60 * 1000;

export type SessionMethod = (typeof sessions.$inferSelect)["method"];

export interface SignedInAccount {
  readonly id: string;
  readonly name: string;
  /** How the session started: a session opened by a recovery code asks to register a new passkey. */
  readonly method: SessionMethod;
  /** When the session started, ISO 8601 in UTC. */
  readonly signedInAt: string;
}

/**
 * Sessions kept in the tool data, known by the SHA-256 of their token: the cookie alone holds the token. A session
 * that ends forgets the platform API key handed over to it.
 */
@Injectable()
export class SessionsService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(PlatformKeyHolder) private readonly platformKeys: PlatformKeyHolder,
    @Inject(SessionSecrets) private readonly sessionSecrets: SessionSecrets,
  ) {}

  /** Opens a session and returns its token, for the cookie. */
  open(accountId: string, method: SessionMethod): string {
    const token = newToken();
    const now = this.clock.now();
    this.database
      .insert(sessions)
      .values({
        tokenHash: hashToken(token),
        accountId,
        method,
        createdAt: now.toISOString(),
        lastSeenAt: now.toISOString(),
        expiresAt: later(now, SESSION_LIFETIME),
      })
      .run();
    return token;
  }

  /** The account of a valid session, which counts as activity; undefined for an unknown or expired one. */
  resolve(token: string): SignedInAccount | undefined {
    const tokenHash = hashToken(token);
    const row = this.database
      .select({ session: sessions, account: { id: accounts.id, name: accounts.name } })
      .from(sessions)
      .innerJoin(accounts, eq(accounts.id, sessions.accountId))
      .where(eq(sessions.tokenHash, tokenHash))
      .get();
    if (row === undefined) {
      return undefined;
    }
    const now = this.clock.now();
    const idleSince = new Date(row.session.lastSeenAt).getTime();
    if (row.session.expiresAt <= now.toISOString() || now.getTime() - idleSince >= SESSION_IDLE_TIMEOUT) {
      this.database.delete(sessions).where(eq(sessions.tokenHash, tokenHash)).run();
      this.platformKeys.release(token);
      this.sessionSecrets.release(token);
      return undefined;
    }
    if (now.getTime() - idleSince >= ACTIVITY_PRECISION) {
      this.database
        .update(sessions)
        .set({ lastSeenAt: now.toISOString() })
        .where(eq(sessions.tokenHash, tokenHash))
        .run();
    }
    return {
      id: row.account.id,
      name: row.account.name,
      method: row.session.method,
      signedInAt: row.session.createdAt,
    };
  }

  close(token: string): void {
    this.database
      .delete(sessions)
      .where(eq(sessions.tokenHash, hashToken(token)))
      .run();
    this.platformKeys.release(token);
    this.sessionSecrets.release(token);
  }

  /**
   * Closes every session of an account but the one of `keepToken`, when given: after a recovery code, a new passkey or
   * new recovery codes, since the passkey or the codes may have been lost or stolen.
   */
  closeOthers(accountId: string, keepToken?: string): void {
    const ofAccount = eq(sessions.accountId, accountId);
    this.database
      .delete(sessions)
      .where(keepToken === undefined ? ofAccount : and(ofAccount, ne(sessions.tokenHash, hashToken(keepToken))))
      .run();
    this.platformKeys.releaseAccount(accountId, keepToken);
    this.sessionSecrets.releaseAccount(accountId, keepToken);
  }

  /** Removes the expired sessions of an account, so that they do not pile up. */
  prune(accountId: string): void {
    this.database
      .delete(sessions)
      .where(and(eq(sessions.accountId, accountId), lt(sessions.expiresAt, this.clock.now().toISOString())))
      .run();
  }
}
