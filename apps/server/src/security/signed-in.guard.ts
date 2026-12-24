import { type CanActivate, type ExecutionContext, Inject, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request, Response } from "express";

import { ApiError } from "./api-error.js";
import { BROWSER_PROOF_RULE, BrowserProofs } from "./browser-proof.js";
import { clearedCookieOptions, SESSION_COOKIE } from "./cookies.js";
import { cookie, type SignedInRequest } from "./request.js";
import { SessionsService } from "./sessions.service.js";

/**
 * Lets a request through only with a valid session, and puts its account on the request. A cookie whose session no
 * longer lives (expired, closed by a sign-in with a recovery code, or by the removal of the account) is refused as
 * `session_ended`, and cleared, so that the sign-in page says once that the session ended; without a cookie, the
 * request is `not_signed_in`.
 *
 * In a session bound to a browser that remembers the keys (docs/adr/0054), a request that writes must also carry that
 * browser's signature, unless its route says why it does without.
 */
@Injectable()
export class SignedInGuard implements CanActivate {
  constructor(
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(BrowserProofs) private readonly proofs: BrowserProofs,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const token = cookie(request, SESSION_COOKIE);
    const account = token === undefined ? undefined : this.sessions.resolve(token);
    if (token === undefined) {
      throw new ApiError("not_signed_in");
    }
    if (account === undefined) {
      context.switchToHttp().getResponse<Response>().clearCookie(SESSION_COOKIE, clearedCookieOptions());
      throw new ApiError("session_ended");
    }
    const writes = !["GET", "HEAD", "OPTIONS"].includes(request.method);
    const exempt = this.reflector.get<string | undefined>(BROWSER_PROOF_RULE, context.getHandler()) !== undefined;
    const provenByBrowser = account.browserKey !== null && writes && !exempt;
    if (provenByBrowser) {
      this.proofs.check(request, token, account.browserKey);
    }
    Object.assign(request, { account, sessionToken: token, provenByBrowser } satisfies Pick<
      SignedInRequest,
      "account" | "sessionToken" | "provenByBrowser"
    >);
    return true;
  }
}
