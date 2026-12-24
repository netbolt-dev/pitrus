import { Inject, Injectable, type OnModuleDestroy } from "@nestjs/common";
import { Secret } from "@pitrus/core";

import { CLOCK, type Clock } from "../clock.js";
import { hashToken } from "../tokens.js";

/**
 * How long the server holds a platform API key handed over for a procedure: long enough for the steps of one
 * procedure, short enough that a key left behind does not outlive the person's attention. A procedure that needs
 * longer asks for the key again.
 */
export const PLATFORM_KEY_LIFETIME = 15 * 60 * 1000;

/** How the key reached the server: unsealed by an administrator, or pasted for one procedure. */
export type HandoverMode = "sealed" | "disposable";

interface Held {
  readonly accountId: string;
  readonly mode: HandoverMode;
  readonly expiresAt: number;
  key: Secret | undefined;
  readonly timer: ReturnType<typeof setTimeout>;
}

/**
 * The platform API keys handed over by the browser (docs/adr/0011): in this process's memory only, one per session,
 * for {@link PLATFORM_KEY_LIFETIME} at most. Never written to the tool data, a log, an error or the audit log. Signing
 * out, a closed session and the end of the lifetime forget the key.
 */
@Injectable()
export class PlatformKeyHolder implements OnModuleDestroy {
  /** By the hash of the session token, so that the map holds no session token either. */
  private readonly held = new Map<string, Held>();

  constructor(@Inject(CLOCK) private readonly clock: Clock) {}

  /** Holds the key for the session, in place of any it held, and says until when. */
  hold(sessionToken: string, accountId: string, key: Secret, mode: HandoverMode): Date {
    const expiresAt = this.clock.now().getTime() + PLATFORM_KEY_LIFETIME;
    this.keep(hashToken(sessionToken), { accountId, mode, expiresAt, key });
    return new Date(expiresAt);
  }

  /** Gives the key a session holds to the one that replaces it, for the time it had left. */
  move(fromToken: string, toToken: string): void {
    const from = hashToken(fromToken);
    const held = this.current(from);
    if (held === undefined) return;
    const { accountId, mode, expiresAt, key } = held;
    this.forget(from);
    this.keep(hashToken(toToken), { accountId, mode, expiresAt, key });
  }

  private keep(sessionHash: string, held: Omit<Held, "timer">): void {
    this.forget(sessionHash);
    // The timer runs on the real time, the expiry on the clock: either one forgets the key.
    const timer = setTimeout(() => {
      this.forget(sessionHash);
    }, held.expiresAt - this.clock.now().getTime());
    timer.unref();
    this.held.set(sessionHash, { ...held, timer });
  }

  /** The key the session holds, for a step of a procedure; undefined once it is forgotten or expired. */
  use(sessionToken: string): Secret | undefined {
    return this.current(hashToken(sessionToken))?.key;
  }

  /** Whether the session holds a key, how, and until when: never the key. */
  status(sessionToken: string): { readonly mode: HandoverMode; readonly expiresAt: Date } | undefined {
    const held = this.current(hashToken(sessionToken));
    return held === undefined ? undefined : { mode: held.mode, expiresAt: new Date(held.expiresAt) };
  }

  /** Forgets the key of the session; whether it held one. */
  release(sessionToken: string): boolean {
    const sessionHash = hashToken(sessionToken);
    const had = this.current(sessionHash) !== undefined;
    this.forget(sessionHash);
    return had;
  }

  /** Forgets the keys of every session of an account, but the one of `keepToken`, when given. */
  releaseAccount(accountId: string, keepToken?: string): void {
    const keep = keepToken === undefined ? undefined : hashToken(keepToken);
    for (const [sessionHash, held] of this.held) {
      if (held.accountId === accountId && sessionHash !== keep) {
        this.forget(sessionHash);
      }
    }
  }

  /** Forgets every key: when the platform access changes, and when the server stops. */
  releaseAll(): void {
    for (const sessionHash of [...this.held.keys()]) {
      this.forget(sessionHash);
    }
  }

  onModuleDestroy(): void {
    this.releaseAll();
  }

  private current(sessionHash: string): Held | undefined {
    const held = this.held.get(sessionHash);
    if (held !== undefined && held.expiresAt <= this.clock.now().getTime()) {
      this.forget(sessionHash);
      return undefined;
    }
    return held;
  }

  private forget(sessionHash: string): void {
    const held = this.held.get(sessionHash);
    if (held !== undefined) {
      clearTimeout(held.timer);
      // A JavaScript string cannot be wiped: dropping the last reference lets the collector reclaim it.
      held.key = undefined;
      this.held.delete(sessionHash);
    }
  }
}
