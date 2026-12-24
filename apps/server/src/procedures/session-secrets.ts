import { Inject, Injectable, type OnModuleDestroy } from "@nestjs/common";
import type { Secret } from "@pitrus/core";

import { CLOCK, type Clock } from "../clock.js";
import { PLATFORM_KEY_LIFETIME } from "../keys/platform-key-holder.js";
import { hashToken } from "../tokens.js";
import type { PendingRequest } from "./pending-request.js";

/**
 * What a session hands over for its procedures, besides the platform key: the signing key of an agent, unsealed in
 * the browser (`signing-key:<agent>`), in manual mode the main password of a database the person entered
 * (`main-password:<database>`), and the keys of the chains a restore reads, opened in the browser with the master key
 * (`chain-key:<procedure>:<chain>`, docs/adr/0033).
 */
export type SessionSecretName = `signing-key:${string}` | `main-password:${string}` | `chain-key:${string}`;

/** In manual mode, the step a procedure waits for the session to apply and report, its secrets included. */
type RequestName = `request:${string}`;

interface Held {
  readonly accountId: string;
  readonly expiresAt: number;
  value: Secret | PendingRequest | undefined;
  readonly timer: ReturnType<typeof setTimeout>;
}

/**
 * The secrets handed over for the procedures of a session (docs/adr/0027), held as the platform key is: in this
 * process's memory only, for {@link PLATFORM_KEY_LIFETIME} at most, never written to the tool data, a log, an error
 * or the audit log. Signing out, removing the account and the end of the lifetime forget them.
 */
@Injectable()
export class SessionSecrets implements OnModuleDestroy {
  /** By the hash of the session token, then by name: the map holds no session token. */
  private readonly held = new Map<string, Map<SessionSecretName | RequestName, Held>>();

  constructor(@Inject(CLOCK) private readonly clock: Clock) {}

  /** Holds a secret for the session, in place of the one of that name, and says until when. */
  hold(sessionToken: string, accountId: string, name: SessionSecretName, value: Secret): Date {
    return this.keep(sessionToken, accountId, name, value);
  }

  /**
   * Holds, in manual mode, the step a procedure waits for the session to report, with the secrets of its instruction:
   * no other session sees it, and it is forgotten as the session's secrets are. It replaces the request any session
   * held for that procedure.
   */
  holdRequest(sessionToken: string, accountId: string, procedure: string, request: PendingRequest): Date {
    this.forgetRequest(procedure);
    return this.keep(sessionToken, accountId, `request:${procedure}`, request);
  }

  /** The step a procedure waits for this session to report, while the session holds it. */
  request(sessionToken: string, procedure: string): PendingRequest | undefined {
    const value = this.current(hashToken(sessionToken), `request:${procedure}`);
    return value === undefined || isSecretValue(value) ? undefined : value;
  }

  /** Forgets the step a procedure waited for, whichever session held it. */
  forgetRequest(procedure: string): void {
    for (const sessionHash of [...this.held.keys()]) this.forget(sessionHash, `request:${procedure}`);
  }

  /**
   * Forgets, in every session, the secrets whose name starts with `prefix`, such as the chain keys of a restore
   * (`chain-key:<procedure>:`) once no step reads them.
   */
  forgetNamed(prefix: `chain-key:${string}:`): void {
    for (const [sessionHash, secrets] of [...this.held]) {
      for (const name of [...secrets.keys()]) {
        if (name.startsWith(prefix)) this.forget(sessionHash, name);
      }
    }
  }

  private keep(
    sessionToken: string,
    accountId: string,
    name: SessionSecretName | RequestName,
    value: Secret | PendingRequest,
  ): Date {
    const expiresAt = this.clock.now().getTime() + PLATFORM_KEY_LIFETIME;
    this.put(hashToken(sessionToken), name, { accountId, expiresAt, value });
    return new Date(expiresAt);
  }

  private put(sessionHash: string, name: SessionSecretName | RequestName, held: Omit<Held, "timer">): void {
    this.forget(sessionHash, name);
    const timer = setTimeout(() => {
      this.forget(sessionHash, name);
    }, held.expiresAt - this.clock.now().getTime());
    timer.unref();
    const secrets = this.held.get(sessionHash) ?? new Map<SessionSecretName | RequestName, Held>();
    secrets.set(name, { ...held, timer });
    this.held.set(sessionHash, secrets);
  }

  /** Gives what a session holds to the one that replaces it, each for the time it had left. */
  move(fromToken: string, toToken: string): void {
    const from = hashToken(fromToken);
    for (const [name, held] of [...(this.held.get(from) ?? [])]) {
      const { accountId, expiresAt } = held;
      const value = this.current(from, name);
      this.forget(from, name);
      if (value !== undefined) this.put(hashToken(toToken), name, { accountId, expiresAt, value });
    }
  }

  /** The secret of that name, while the session holds it. */
  use(sessionToken: string, name: SessionSecretName): Secret | undefined {
    const value = this.current(hashToken(sessionToken), name);
    return value !== undefined && isSecretValue(value) ? value : undefined;
  }

  private current(sessionHash: string, name: SessionSecretName | RequestName): Secret | PendingRequest | undefined {
    const held = this.held.get(sessionHash)?.get(name);
    if (held !== undefined && held.expiresAt <= this.clock.now().getTime()) {
      this.forget(sessionHash, name);
      return undefined;
    }
    return held?.value;
  }

  /** Forgets every secret of the session. */
  release(sessionToken: string): void {
    this.releaseHash(hashToken(sessionToken));
  }

  /** Forgets every secret of every session of an account, but the one of `keepToken`, when given. */
  releaseAccount(accountId: string, keepToken?: string): void {
    const keep = keepToken === undefined ? undefined : hashToken(keepToken);
    for (const [sessionHash, secrets] of [...this.held]) {
      if (sessionHash === keep) continue;
      for (const [name, held] of [...secrets]) {
        if (held.accountId === accountId) this.forget(sessionHash, name);
      }
    }
  }

  onModuleDestroy(): void {
    for (const sessionHash of [...this.held.keys()]) this.releaseHash(sessionHash);
  }

  private releaseHash(sessionHash: string): void {
    for (const name of [...(this.held.get(sessionHash)?.keys() ?? [])]) this.forget(sessionHash, name);
  }

  private forget(sessionHash: string, name: SessionSecretName | RequestName): void {
    const secrets = this.held.get(sessionHash);
    const held = secrets?.get(name);
    if (secrets === undefined || held === undefined) return;
    clearTimeout(held.timer);
    held.value = undefined;
    secrets.delete(name);
    if (secrets.size === 0) this.held.delete(sessionHash);
  }
}

/** Whether a held value is a secret rather than a request: a request has a kind. */
function isSecretValue(value: Secret | PendingRequest): value is Secret {
  return !("kind" in value);
}
