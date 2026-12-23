import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Req, Res, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import type { Request, Response } from "express";
import { z } from "zod";

import { Confirmed, WithoutConfirmation } from "../keys/confirmations.js";
import { CEREMONY_COOKIE, clearedCookieOptions, cookieOptions, SESSION_COOKIE } from "../security/cookies.js";
import { cookie, type SignedInRequest } from "../security/request.js";
import { SESSION_LIFETIME } from "../security/sessions.service.js";
import { SignedInGuard } from "../security/signed-in.guard.js";
import { accountName, authenticationResponse, parse, registrationResponse, secret } from "../security/validation.js";
import { AccountsService, type OpenedSession, type RemovedAccount, type StartedCeremony } from "./accounts.service.js";
import { CEREMONY_LIFETIME } from "./ceremonies.service.js";

/** The routes that try a secret: ten attempts a minute from one address. */
export const ATTEMPTS = { default: { limit: 10, ttl: 60_000 } };

export function startCeremony<Options>(response: Response, started: StartedCeremony<Options>): Options {
  response.cookie(CEREMONY_COOKIE, started.ceremonyToken, cookieOptions(CEREMONY_LIFETIME));
  return started.options;
}

export function ceremonyToken(request: Request, response: Response): string | undefined {
  response.clearCookie(CEREMONY_COOKIE, clearedCookieOptions());
  return cookie(request, CEREMONY_COOKIE);
}

function openSession(response: Response, session: OpenedSession): { account: { id: string; name: string } } {
  response.cookie(SESSION_COOKIE, session.sessionToken, cookieOptions(SESSION_LIFETIME));
  return { account: session.account };
}

@Controller("api")
export class StatusController {
  constructor(@Inject(AccountsService) private readonly accounts: AccountsService) {}

  /** What the first screen needs: whether the first account is still to create. */
  @Get("status")
  status(): { setupRequired: boolean; setupTokenConfigured: boolean } {
    return { setupRequired: !this.accounts.hasAccounts(), setupTokenConfigured: this.accounts.setupTokenConfigured() };
  }
}

@Controller("api/setup")
@Throttle(ATTEMPTS)
export class SetupController {
  constructor(@Inject(AccountsService) private readonly accounts: AccountsService) {}

  @Post("options")
  @HttpCode(200)
  @WithoutConfirmation("creates the first account: there is no session yet")
  async options(@Body() body: unknown, @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const { setupToken, name } = parse(z.object({ setupToken: secret, name: accountName }), body);
    return startCeremony(response, await this.accounts.startSetup(setupToken, name, request.ip));
  }

  @Post("verify")
  @HttpCode(200)
  @WithoutConfirmation("creates the first account: there is no session yet")
  async verify(@Body() body: unknown, @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const { credential } = parse(z.object({ credential: registrationResponse }), body);
    const created = await this.accounts.finishSetup(ceremonyToken(request, response), credential, request.ip);
    return { ...openSession(response, created), recoveryCodes: created.recoveryCodes };
  }
}

@Controller("api/invitations")
export class InvitationsController {
  constructor(@Inject(AccountsService) private readonly accounts: AccountsService) {}

  @Post()
  @HttpCode(201)
  @Confirmed()
  @UseGuards(SignedInGuard)
  create(@Req() request: SignedInRequest): { token: string; expiresAt: string } {
    return this.accounts.createInvitation(request.account, request.ip);
  }

  /** Says on arrival whether a link still opens, so that a used or expired one is said before the form. */
  @Post("check")
  @HttpCode(204)
  @Throttle(ATTEMPTS)
  @WithoutConfirmation("checks an invitation: there is no session yet")
  check(@Body() body: unknown): void {
    const { token } = parse(z.object({ token: secret }), body);
    this.accounts.checkInvitation(token);
  }

  @Post("options")
  @HttpCode(200)
  @Throttle(ATTEMPTS)
  @WithoutConfirmation("accepts an invitation: there is no session yet")
  async options(@Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const { token, name } = parse(z.object({ token: secret, name: accountName }), body);
    return startCeremony(response, await this.accounts.startInvitation(token, name));
  }

  @Post("verify")
  @HttpCode(200)
  @Throttle(ATTEMPTS)
  @WithoutConfirmation("accepts an invitation: there is no session yet")
  async verify(@Body() body: unknown, @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const { credential } = parse(z.object({ credential: registrationResponse }), body);
    const created = await this.accounts.finishInvitation(ceremonyToken(request, response), credential, request.ip);
    return { ...openSession(response, created), recoveryCodes: created.recoveryCodes };
  }
}

@Controller("api")
export class SessionController {
  constructor(@Inject(AccountsService) private readonly accounts: AccountsService) {}

  @Get("session")
  @UseGuards(SignedInGuard)
  session(@Req() request: SignedInRequest) {
    return { account: { id: request.account.id, name: request.account.name }, method: request.account.method };
  }

  @Post("sign-in/options")
  @HttpCode(200)
  @Throttle(ATTEMPTS)
  @WithoutConfirmation("signs in: there is no session yet")
  async signInOptions(@Res({ passthrough: true }) response: Response) {
    return startCeremony(response, await this.accounts.startSignIn());
  }

  @Post("sign-in/verify")
  @HttpCode(200)
  @Throttle(ATTEMPTS)
  @WithoutConfirmation("signs in: there is no session yet")
  async signIn(@Body() body: unknown, @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const { credential } = parse(z.object({ credential: authenticationResponse }), body);
    return openSession(
      response,
      await this.accounts.finishSignIn(ceremonyToken(request, response), credential, request.ip),
    );
  }

  @Post("sign-in/recovery-code")
  @HttpCode(200)
  @Throttle(ATTEMPTS)
  @WithoutConfirmation("signs in: there is no session yet")
  signInWithRecoveryCode(
    @Body() body: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { code } = parse(z.object({ code: z.string().max(64) }), body);
    return openSession(response, this.accounts.signInWithRecoveryCode(code, request.ip));
  }

  @Post("sign-out")
  @HttpCode(204)
  @WithoutConfirmation("ends the session: it only takes away")
  @UseGuards(SignedInGuard)
  signOut(@Req() request: SignedInRequest, @Res({ passthrough: true }) response: Response): void {
    response.clearCookie(SESSION_COOKIE, clearedCookieOptions());
    this.accounts.signOut(request.account, request.sessionToken, request.ip);
  }
}

@Controller("api/account")
@UseGuards(SignedInGuard)
export class AccountController {
  constructor(@Inject(AccountsService) private readonly accounts: AccountsService) {}

  @Get()
  account(@Req() request: SignedInRequest) {
    return { id: request.account.id, name: request.account.name, ...this.accounts.details(request.account.id) };
  }

  @Post("passkeys/options")
  @HttpCode(200)
  @WithoutConfirmation("starts a ceremony; the passkey it registers needs a confirmation")
  async passkeyOptions(@Req() request: SignedInRequest, @Res({ passthrough: true }) response: Response) {
    return startCeremony(response, await this.accounts.startAddPasskey(request.account));
  }

  @Post("passkeys/verify")
  @HttpCode(204)
  @Confirmed({ unlessRecovering: true })
  async addPasskey(
    @Body() body: unknown,
    @Req() request: SignedInRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<void> {
    const { credential } = parse(z.object({ credential: registrationResponse }), body);
    await this.accounts.finishAddPasskey(
      request.account,
      request.sessionToken,
      ceremonyToken(request, response),
      credential,
      request.ip,
    );
  }

  @Delete("passkeys/:id")
  @HttpCode(204)
  @Confirmed()
  removePasskey(@Param("id") id: string, @Req() request: SignedInRequest): void {
    const passkeyId = parse(
      z
        .string()
        .min(1)
        .max(1024)
        .regex(/^[A-Za-z0-9_-]+$/u),
      id,
    );
    this.accounts.removePasskey(request.account, request.sessionToken, passkeyId, request.ip);
  }

  @Post("recovery-codes")
  @HttpCode(200)
  @Confirmed()
  replaceRecoveryCodes(@Req() request: SignedInRequest): { recoveryCodes: string[] } {
    return { recoveryCodes: this.accounts.replaceRecoveryCodes(request.account, request.sessionToken, request.ip) };
  }
}

@Controller("api/accounts")
@UseGuards(SignedInGuard)
export class AccountsController {
  constructor(@Inject(AccountsService) private readonly accounts: AccountsService) {}

  @Get()
  list(): { accounts: { id: string; name: string; createdAt: string }[] } {
    return { accounts: this.accounts.list() };
  }

  /** Removes another administrator, whose name is typed again: a destructive action (architecture, section 6). */
  @Delete(":id")
  @HttpCode(200)
  @Confirmed()
  remove(@Param("id") id: string, @Body() body: unknown, @Req() request: SignedInRequest): RemovedAccount {
    const accountId = parse(
      z
        .string()
        .min(1)
        .max(64)
        .regex(/^[A-Za-z0-9_-]+$/u),
      id,
    );
    const { name } = parse(z.strictObject({ name: z.string().max(256) }), body);
    return this.accounts.removeAccount(request.account, accountId, name, request.ip);
  }
}
