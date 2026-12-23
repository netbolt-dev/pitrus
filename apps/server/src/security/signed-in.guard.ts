import { type CanActivate, type ExecutionContext, Inject, Injectable } from "@nestjs/common";
import type { Request, Response } from "express";

import { ApiError } from "./api-error.js";
import { clearedCookieOptions, SESSION_COOKIE } from "./cookies.js";
import { cookie, type SignedInRequest } from "./request.js";
import { SessionsService } from "./sessions.service.js";

/**
 * Lets a request through only with a valid session, and puts its account on the request. A cookie whose session no
 * longer lives (expired, closed by a sign-in with a recovery code, or by the removal of the account) is refused as
 * `session_ended`, and cleared, so that the sign-in page says once that the session ended; without a cookie, the
 * request is `not_signed_in`.
 */
@Injectable()
export class SignedInGuard implements CanActivate {
  constructor(@Inject(SessionsService) private readonly sessions: SessionsService) {}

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
    Object.assign(request, { account, sessionToken: token } satisfies Pick<
      SignedInRequest,
      "account" | "sessionToken"
    >);
    return true;
  }
}
