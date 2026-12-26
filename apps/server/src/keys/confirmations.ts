import {
  applyDecorators,
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  SetMetadata,
  UseGuards,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";

import { CLOCK, type Clock } from "../clock.js";
import { ApiError } from "../security/api-error.js";
import type { ConfirmedBy, SignedInRequest } from "../security/request.js";
import { hashToken, newToken } from "../tokens.js";

/** How long a confirmation stays usable: long enough for a passkey prompt or a passphrase, then one request. */
export const CONFIRMATION_LIFETIME = 5 * 60 * 1000;

/** The header that carries a confirmation, on every request that changes a key or a setting with a secret. */
export const CONFIRMATION_HEADER = "pitrus-confirmation";

/** A session opened by a recovery code may set a new way to sign in without a confirmation for this long. */
export const RECOVERY_GRACE = 15 * 60 * 1000;

interface Pending {
  readonly by: ConfirmedBy;
  readonly accountId: string;
  readonly sessionHash: string;
  readonly expiresAt: number;
}

/**
 * Fresh confirmations (docs/adr/0011): a session alone does not change the keys. A passkey of the account answers an
 * account-bound ceremony with user verification, or its password does (docs/adr/0057), and the server gives back a token
 * that one request may use, from the same session, within a few minutes. Kept in memory: a restart only asks again.
 */
@Injectable()
export class Confirmations {
  readonly #pending = new Map<string, Pending>();

  constructor(@Inject(CLOCK) private readonly clock: Clock) {}

  /** A token for one change, after a passkey or the password of the account confirmed in this session. */
  issue(accountId: string, sessionToken: string, by: ConfirmedBy): { confirmation: string; expiresAt: string } {
    this.prune();
    const token = newToken();
    const expiresAt = this.clock.now().getTime() + CONFIRMATION_LIFETIME;
    this.#pending.set(hashToken(token), { by, accountId, sessionHash: hashToken(sessionToken), expiresAt });
    return { confirmation: token, expiresAt: new Date(expiresAt).toISOString() };
  }

  /**
   * Uses up the confirmation the request carries, and says what gave it.
   *
   * @throws {ApiError} `confirmation_required` if it carries none, or one that is unknown, used, expired, or of another
   *   account or session.
   */
  take(request: SignedInRequest): ConfirmedBy {
    const header = request.headers[CONFIRMATION_HEADER];
    const token = typeof header === "string" ? header : undefined;
    const pending = token === undefined ? undefined : this.#pending.get(hashToken(token));
    if (token !== undefined) {
      this.#pending.delete(hashToken(token));
    }
    if (
      pending === undefined ||
      pending.expiresAt <= this.clock.now().getTime() ||
      pending.accountId !== request.account.id ||
      pending.sessionHash !== hashToken(request.sessionToken)
    ) {
      throw new ApiError("confirmation_required");
    }
    return pending.by;
  }

  /**
   * As {@link take}, but a session opened by a recovery code a short while ago passes without one: the person lost
   * their ways to sign in, and sets one.
   */
  takeUnlessRecovering(request: SignedInRequest): ConfirmedBy | "recovery_code" {
    const recovering =
      request.account.method === "recovery_code" &&
      this.clock.now().getTime() - Date.parse(request.account.signedInAt) < RECOVERY_GRACE;
    return recovering ? "recovery_code" : this.take(request);
  }

  private prune(): void {
    const now = this.clock.now().getTime();
    for (const [hash, pending] of this.#pending) {
      if (pending.expiresAt <= now) {
        this.#pending.delete(hash);
      }
    }
  }
}

/**
 * Whether the signature of a browser that remembers the keys confirms in place of the person: never, always, or only to
 * fill an empty place, which the service checks in the transaction that writes (`request.confirmedBy`).
 */
export type ByBrowser = false | "always" | "to_fill";

/** What a route that writes says of confirmations: it needs one, or it does without, for a reason. */
export type ConfirmationRule =
  | { readonly kind: "confirmed"; readonly unlessRecovering: boolean; readonly byBrowser: ByBrowser }
  | { readonly kind: "exempt"; readonly reason: string };

export const CONFIRMATION_RULE = "pitrus:confirmation-rule";

/**
 * Takes the confirmation of the request before the handler runs, so that no route can forget it once it says it
 * needs one. Placed after the guard that resolves the session.
 */
@Injectable()
export class ConfirmationGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(Confirmations) private readonly confirmations: Confirmations,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const rule = this.reflector.get<ConfirmationRule | undefined>(CONFIRMATION_RULE, context.getHandler());
    const request = context.switchToHttp().getRequest<Partial<SignedInRequest>>();
    if (request.account === undefined || request.sessionToken === undefined) {
      throw new ApiError("not_signed_in");
    }
    const carried = request.headers?.[CONFIRMATION_HEADER] !== undefined;
    if (rule?.kind === "confirmed" && rule.byBrowser !== false && request.provenByBrowser === true && !carried) {
      request.confirmedBy = "browser";
    } else if (rule?.kind === "confirmed" && rule.unlessRecovering) {
      request.confirmedBy = this.confirmations.takeUnlessRecovering(request as SignedInRequest);
    } else {
      request.confirmedBy = this.confirmations.take(request as SignedInRequest);
    }
    return true;
  }
}

/**
 * The route changes a key, a sealed copy, a setting with a secret, or who may do so: it needs a fresh confirmation
 * (docs/adr/0011), taken before anything else. With `unlessRecovering`, a session opened by a recovery code a short
 * while ago passes without one. With `byBrowser`, the signature of a browser that remembers the keys confirms in place
 * of the person, at the simple level only (docs/adr/0054): `always` for a gesture that deletes nothing and changes
 * neither a key nor who administers; `to_fill` for what the first visit puts in an empty place, each step without a
 * passkey (docs/adr/0057). The handler of a `to_fill` route passes {@link filling} to its service, which refuses with
 * `confirmation_required` when the place is taken.
 */
export function Confirmed({
  unlessRecovering = false,
  byBrowser = false,
}: { readonly unlessRecovering?: boolean; readonly byBrowser?: ByBrowser } = {}) {
  return applyDecorators(
    SetMetadata(CONFIRMATION_RULE, { kind: "confirmed", unlessRecovering, byBrowser } satisfies ConfirmationRule),
    UseGuards(ConfirmationGuard),
  );
}

/** Whether the browser alone confirmed the request, on a `to_fill` route: it may then only fill an empty place. */
export function filling(request: SignedInRequest): boolean {
  return request.confirmedBy === "browser";
}

/** The route writes, but needs no confirmation, for the reason given: read by the test of every route. */
export function WithoutConfirmation(reason: string) {
  return SetMetadata(CONFIRMATION_RULE, { kind: "exempt", reason } satisfies ConfirmationRule);
}
