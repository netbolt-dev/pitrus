import { Inject, Injectable } from "@nestjs/common";
import { and, eq, isNotNull, lte, ne } from "drizzle-orm";

import { CLOCK, later, type Clock } from "../clock.js";
import { type Database, eraseDeleted } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import { accounts, sessions } from "../database/schema.js";
import { KeyOpeningPolicy } from "../keys/key-opening-policy.js";
import { PlatformKeyHolder } from "../keys/platform-key-holder.js";
import { SessionSecrets } from "../procedures/session-secrets.js";
import { hashToken, newToken } from "../tokens.js";

/** A session whose browser does not remember the keys ends after this long without a request. */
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
  /** The public key of the browser that remembers the keys, which signs each request that writes (docs/adr/0054). */
  readonly browserKey: string | null;
}

/** A session just opened: the token for its cookie, how long the cookie lives, and the server's half of the vault. */
export interface NewSession {
  readonly token: string;
  readonly cookieLifetime: number;
  /** For a session bound to a browser: what the browser closes its vault with, besides the half it keeps. */
  readonly vaultHalf: string | null;
}

/**
 * Sessions kept in the tool data, known by the SHA-256 of their token: the cookie alone holds the token. A session
 * that ends forgets the platform API key handed over to it.
 *
 * At the simple level (docs/adr/0054), a session is bound to a browser that remembers the keys: it lasts as long as the
 * duration chosen, counted from its start, and holds the server's half of the browser's vault, which goes with it, from
 * the file too (`eraseDeleted`). Any other session is short, at both levels.
 */
@Injectable()
export class SessionsService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(PlatformKeyHolder) private readonly platformKeys: PlatformKeyHolder,
    @Inject(SessionSecrets) private readonly sessionSecrets: SessionSecrets,
    @Inject(KeyOpeningPolicy) private readonly keyOpening: KeyOpeningPolicy,
  ) {}

  /**
   * Opens a session. With the public key of a browser, at the simple level, the session is bound to it; at the strict
   * level, the key is ignored.
   */
  open(accountId: string, method: SessionMethod, browserKey?: string): NewSession {
    const token = newToken();
    const now = this.clock.now();
    const remembered = browserKey === undefined ? undefined : this.keyOpening.lifetime();
    const vaultHalf = remembered === undefined ? null : newToken();
    const lifetime = remembered ?? SESSION_LIFETIME;
    this.database
      .insert(sessions)
      .values({
        tokenHash: hashToken(token),
        accountId,
        method,
        createdAt: now.toISOString(),
        lastSeenAt: now.toISOString(),
        expiresAt: later(now, lifetime),
        ...(vaultHalf === null ? {} : { browserKey, vaultHalf }),
      })
      .run();
    return { token, cookieLifetime: lifetime, vaultHalf };
  }

  /**
   * Closes the session of `token` and opens another of the same account, once the person confirmed: a copy of the cookie made earlier opens nothing any more. The keys handed over for the procedures go to the new one.
   */
  renew(token: string, accountId: string, method: "passkey" | "password", browserKey?: string): NewSession {
    const renewed = this.open(accountId, method, browserKey);
    this.platformKeys.move(token, renewed.token);
    this.sessionSecrets.move(token, renewed.token);
    this.close(token);
    return renewed;
  }

  /**
   * Applies the duration now in force to the sessions already open: a shorter one ends them sooner. A longer one gives
   * them nothing more: it counts from the next sign-in, so that no session already over opens again.
   */
  shortenRemembered(): void {
    const lifetime = this.keyOpening.lifetime();
    if (lifetime === undefined) return;
    this.database.transaction((tx) => {
      for (const session of tx.select().from(sessions).where(isNotNull(sessions.browserKey)).all()) {
        const end = later(new Date(session.createdAt), lifetime);
        if (end < session.expiresAt) {
          tx.update(sessions).set({ expiresAt: end }).where(eq(sessions.tokenHash, session.tokenHash)).run();
        }
      }
    });
    this.prune();
  }

  /** The server's half of the vault of the browser bound to this session. */
  vaultHalf(token: string): string | null {
    return (
      this.database
        .select({ half: sessions.vaultHalf })
        .from(sessions)
        .where(eq(sessions.tokenHash, hashToken(token)))
        .get()?.half ?? null
    );
  }

  /** Closes every session whose browser remembers the keys, of every account, but the one of `keepToken`. */
  closeRemembered(keepToken: string): void {
    const closed = this.database
      .delete(sessions)
      .where(and(isNotNull(sessions.browserKey), ne(sessions.tokenHash, hashToken(keepToken))))
      .returning({ accountId: sessions.accountId })
      .all();
    for (const accountId of new Set(closed.map((session) => session.accountId))) {
      this.platformKeys.releaseAccount(accountId, keepToken);
      this.sessionSecrets.releaseAccount(accountId, keepToken);
    }
    eraseDeleted(this.database);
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
    if (row.session.expiresAt <= now.toISOString() || this.over(row.session, now.getTime(), idleSince)) {
      this.close(token);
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
      browserKey: row.session.browserKey,
    };
  }

  /**
   * Whether a session is over before its absolute end: idle for too long; or, bound to a browser, at a level where no
   * browser remembers the keys any more.
   */
  private over(session: typeof sessions.$inferSelect, now: number, idleSince: number): boolean {
    return session.browserKey === null
      ? now - idleSince >= SESSION_IDLE_TIMEOUT
      : this.keyOpening.lifetime() === undefined;
  }

  close(token: string): void {
    const closed = this.database
      .delete(sessions)
      .where(eq(sessions.tokenHash, hashToken(token)))
      .returning({ vaultHalf: sessions.vaultHalf })
      .get();
    if (typeof closed?.vaultHalf === "string") eraseDeleted(this.database);
    this.platformKeys.release(token);
    this.sessionSecrets.release(token);
  }

  /**
   * Closes every session of an account but the one of `keepToken`, when given: after a recovery code, a new passkey or
   * new recovery codes, since the passkey or the codes may have been lost or stolen; once the account is removed, whose
   * sessions went with it.
   */
  closeOthers(accountId: string, keepToken?: string): void {
    const ofAccount = eq(sessions.accountId, accountId);
    this.database
      .delete(sessions)
      .where(keepToken === undefined ? ofAccount : and(ofAccount, ne(sessions.tokenHash, hashToken(keepToken))))
      .run();
    this.platformKeys.releaseAccount(accountId, keepToken);
    this.sessionSecrets.releaseAccount(accountId, keepToken);
    eraseDeleted(this.database);
  }

  /** Removes the expired sessions of every account, so that neither they nor their halves of a vault pile up. */
  prune(): void {
    const ended = this.database
      .delete(sessions)
      .where(lte(sessions.expiresAt, this.clock.now().toISOString()))
      .returning({ vaultHalf: sessions.vaultHalf })
      .all();
    if (ended.some((session) => session.vaultHalf !== null)) eraseDeleted(this.database);
  }
}
