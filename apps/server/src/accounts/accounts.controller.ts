import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Req, Res, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import type { Request, Response } from "express";
import { z } from "zod";

import { Confirmations, Confirmed, filling, WithoutConfirmation } from "../keys/confirmations.js";
import { sealedCopy } from "../keys/sealed-forms.js";
import { browserKey, BrowserProofs, WithoutBrowserProof } from "../security/browser-proof.js";
import {
  CEREMONY_COOKIE,
  CHOICE_COOKIE,
  clearedCookieOptions,
  cookieOptions,
  SESSION_COOKIE,
} from "../security/cookies.js";
import { type ConfirmedBy, cookie, type SignedInRequest } from "../security/request.js";
import type { NewSession } from "../security/sessions.service.js";
import { SignedInGuard } from "../security/signed-in.guard.js";
import { accountName, authenticationResponse, parse, registrationResponse, secret } from "../security/validation.js";
import {
  AccountsService,
  type OpenedSession,
  PASSWORD_SETUP_LIFETIME,
  type RemovedAccount,
  type SignedInSession,
  type StartedCeremony,
} from "./accounts.service.js";
import { CEREMONY_LIFETIME } from "./ceremonies.service.js";
import { deviceOf } from "./device.js";
import { PLATFORM_NAME } from "../settings/settings.js";
import { newPassword, passwordSignature, totpCodeText } from "./passwords.service.js";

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

/** Gives the browser the token of its session. */
export function giveSession(response: Response, session: NewSession): void {
  response.cookie(SESSION_COOKIE, session.token, cookieOptions(session.cookieLifetime));
}

function openSession(response: Response, opened: OpenedSession): { account: { id: string; name: string } } {
  giveSession(response, opened.session);
  return { account: opened.account };
}

/**
 * The answer to an account just created. Its passkey has just been made, with user verification: it confirms the account
 * key the browser creates next, without a second gesture (docs/adr/0054). So does a password just chosen, for what the
 * first visit does next.
 */
function openCreated(
  response: Response,
  created: OpenedSession,
  confirmations: Confirmations,
  by: ConfirmedBy = "passkey",
) {
  return {
    ...openSession(response, created),
    vaultHalf: created.session.vaultHalf,
    ...confirmations.issue(created.account.id, created.session.token, by),
  };
}

/** The kind of device a passkey is being made on. */
function device(request: Request) {
  return deviceOf(request.headers["user-agent"]);
}

/** The answer to a sign-in: with the server's half of the vault and the sealed keys, for a browser that keeps them. */
function openSignedIn(response: Response, opened: SignedInSession) {
  return { ...openSession(response, opened), vaultHalf: opened.session.vaultHalf, keys: opened.keys };
}

/** An account created with a password: its key, sealed for it, and the code of its TOTP when it has one. */
const newPasswordAccount = z.strictObject({
  password: newPassword,
  accountKey: z.strictObject({ publicKey: z.string().min(1).max(4096), sealed: sealedCopy }),
  code: totpCodeText.optional(),
  browserKey: browserKey.optional(),
});

function confirmedBy({ code }: { readonly code?: string | undefined }): ConfirmedBy {
  return code === undefined ? "password" : "password_totp";
}

/**
 * Starts the choice of a password or of a TOTP, in a cookie of its own: it lasts longer than a ceremony, and the person
 * confirms before it ends, by a ceremony that would take its place.
 */
function startChoice<Options>(response: Response, started: StartedCeremony<Options>): Options {
  response.cookie(CHOICE_COOKIE, started.ceremonyToken, cookieOptions(PASSWORD_SETUP_LIFETIME));
  return started.options;
}

/** The choice under way, which stays in the browser until it ends: a TOTP code typed wrong is typed again. */
export function choice(request: Request): string | undefined {
  return cookie(request, CHOICE_COOKIE);
}

export function endChoice(response: Response): void {
  response.clearCookie(CHOICE_COOKIE, clearedCookieOptions());
}

@Controller("api")
export class StatusController {
  constructor(@Inject(AccountsService) private readonly accounts: AccountsService) {}

  /** What the first screen needs: whether the first account is still to create, and the platform it speaks of. */
  @Get("status")
  status(): { setupRequired: boolean; setupTokenConfigured: boolean; platform: string } {
    return {
      setupRequired: !this.accounts.hasAccounts(),
      setupTokenConfigured: this.accounts.setupTokenConfigured(),
      platform: PLATFORM_NAME,
    };
  }
}

@Controller("api/setup")
@Throttle(ATTEMPTS)
export class SetupController {
  constructor(
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(Confirmations) private readonly confirmations: Confirmations,
  ) {}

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
    const input = parse(z.object({ credential: registrationResponse, browserKey: browserKey.optional() }), body);
    const created = await this.accounts.finishSetup(
      ceremonyToken(request, response),
      input.credential,
      request.ip,
      input.browserKey,
      device(request),
    );
    return openCreated(response, created, this.confirmations);
  }

  /** The same with a password (docs/adr/0057): what its account key is sealed for, and its TOTP secret, shown once. */
  @Post("password/options")
  @HttpCode(200)
  @WithoutConfirmation("creates the first account: there is no session yet")
  passwordOptions(@Body() body: unknown, @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const input = parse(z.strictObject({ setupToken: secret, name: accountName, totp: z.boolean() }), body);
    const started = this.accounts.startPasswordSetup(input.setupToken, input.name, input.totp, request.ip);
    return startChoice(response, started);
  }

  @Post("password/verify")
  @HttpCode(200)
  @WithoutConfirmation("creates the first account: there is no session yet")
  passwordVerify(@Body() body: unknown, @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const input = parse(newPasswordAccount, body);
    const created = this.accounts.finishPasswordSetup(choice(request), input, request.ip);
    endChoice(response);
    return openCreated(response, created, this.confirmations, confirmedBy(input));
  }
}

@Controller("api/invitations")
export class InvitationsController {
  constructor(
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(Confirmations) private readonly confirmations: Confirmations,
  ) {}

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
    const input = parse(z.object({ credential: registrationResponse, browserKey: browserKey.optional() }), body);
    const created = await this.accounts.finishInvitation(
      ceremonyToken(request, response),
      input.credential,
      request.ip,
      input.browserKey,
      device(request),
    );
    return openCreated(response, created, this.confirmations);
  }

  @Post("password/options")
  @HttpCode(200)
  @Throttle(ATTEMPTS)
  @WithoutConfirmation("accepts an invitation: there is no session yet")
  passwordOptions(@Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const input = parse(z.strictObject({ token: secret, name: accountName, totp: z.boolean() }), body);
    const started = this.accounts.startPasswordInvitation(input.token, input.name, input.totp);
    return startChoice(response, started);
  }

  @Post("password/verify")
  @HttpCode(200)
  @Throttle(ATTEMPTS)
  @WithoutConfirmation("accepts an invitation: there is no session yet")
  passwordVerify(@Body() body: unknown, @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const input = parse(newPasswordAccount, body);
    const created = this.accounts.finishPasswordInvitation(choice(request), input, request.ip);
    endChoice(response);
    return openCreated(response, created, this.confirmations, confirmedBy(input));
  }
}

@Controller("api")
export class SessionController {
  constructor(
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(BrowserProofs) private readonly proofs: BrowserProofs,
  ) {}

  @Get("session")
  @UseGuards(SignedInGuard)
  session(@Req() request: SignedInRequest) {
    return { account: { id: request.account.id, name: request.account.name }, method: request.account.method };
  }

  /** What a browser that remembers the keys signs in its next request that writes (docs/adr/0054), used once. */
  @Post("session/challenge")
  @HttpCode(200)
  @WithoutConfirmation("gives a challenge that only the browser bound to the session can sign")
  @WithoutBrowserProof("gives the challenge that the signature needs")
  @UseGuards(SignedInGuard)
  challenge(@Req() request: SignedInRequest): { challenge: string } {
    return { challenge: this.proofs.challenge(request.sessionToken) };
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
    const input = parse(z.object({ credential: authenticationResponse, browserKey: browserKey.optional() }), body);
    const opened = await this.accounts.finishSignIn(
      ceremonyToken(request, response),
      input.credential,
      request.ip,
      input.browserKey,
    );
    return openSignedIn(response, opened);
  }

  /** What the browser answers with a name and a password: the same for a name that has no account (docs/adr/0057). */
  @Post("sign-in/password/options")
  @HttpCode(200)
  @Throttle(ATTEMPTS)
  @WithoutConfirmation("signs in: there is no session yet")
  passwordOptions(@Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const { name } = parse(z.strictObject({ name: z.string().min(1).max(256) }), body);
    return startCeremony(response, this.accounts.startPasswordSignIn(name));
  }

  /** Signs in, or answers that the TOTP code is still to give. */
  @Post("sign-in/password/verify")
  @HttpCode(200)
  @Throttle(ATTEMPTS)
  @WithoutConfirmation("signs in: there is no session yet")
  signInWithPassword(@Body() body: unknown, @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const input = parse(z.strictObject({ signature: passwordSignature, browserKey: browserKey.optional() }), body);
    const token = ceremonyToken(request, response);
    const opened = this.accounts.finishPasswordSignIn(token, input.signature, request.ip, input.browserKey);
    if ("ceremonyToken" in opened) {
      return startCeremony(response, { options: { codeAwaited: true as const }, ceremonyToken: opened.ceremonyToken });
    }
    return openSignedIn(response, opened);
  }

  @Post("sign-in/password/code")
  @HttpCode(200)
  @Throttle(ATTEMPTS)
  @WithoutConfirmation("signs in: there is no session yet")
  signInWithCode(@Body() body: unknown, @Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const input = parse(z.strictObject({ code: totpCodeText, browserKey: browserKey.optional() }), body);
    const opened = this.accounts.finishTotpSignIn(
      cookie(request, CEREMONY_COOKIE),
      input.code,
      request.ip,
      input.browserKey,
    );
    response.clearCookie(CEREMONY_COOKIE, clearedCookieOptions());
    return openSignedIn(response, opened);
  }

  /** Signs in with a recovery code: the browser sends those of a rescue file, and one alone serves (docs/adr/0057). */
  @Post("sign-in/recovery-code")
  @HttpCode(200)
  @Throttle(ATTEMPTS)
  @WithoutConfirmation("signs in: there is no session yet")
  signInWithRecoveryCode(
    @Body() body: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { codes } = parse(z.strictObject({ codes: z.array(z.string().max(64)).min(1).max(20) }), body);
    return openSession(response, this.accounts.signInWithRecoveryCode(codes, request.ip));
  }

  @Post("sign-out")
  @HttpCode(204)
  @WithoutConfirmation("ends the session: it only takes away")
  @WithoutBrowserProof("ends the session: it only takes away")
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
    const input = parse(z.object({ credential: registrationResponse, sealed: sealedCopy.optional() }), body);
    await this.accounts.finishAddPasskey(
      request.account,
      request.sessionToken,
      ceremonyToken(request, response),
      request.ip,
      { ...input, device: device(request) },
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

  /** A TOTP secret for the password being chosen; the password it comes with needs the confirmation. */
  @Post("password/totp")
  @HttpCode(200)
  @WithoutConfirmation("shows a TOTP secret, kept only with a password that needs a confirmation")
  passwordTotp(@Req() request: SignedInRequest, @Res({ passthrough: true }) response: Response) {
    return startChoice(response, this.accounts.startPasswordTotp(request.account));
  }

  /** Lets the account sign in with a password, or changes it (docs/adr/0057). */
  @Put("password")
  @HttpCode(204)
  @Confirmed({ unlessRecovering: true })
  setPassword(
    @Body() body: unknown,
    @Req() request: SignedInRequest,
    @Res({ passthrough: true }) response: Response,
  ): void {
    const input = parse(
      z.strictObject({ password: newPassword, sealed: sealedCopy, code: totpCodeText.optional() }),
      body,
    );
    const session = this.accounts.setPassword(request.account, request.confirmedBy, input, choice(request), request.ip);
    endChoice(response);
    giveSession(response, session);
  }

  @Delete("password")
  @HttpCode(204)
  @Confirmed()
  removePassword(@Req() request: SignedInRequest): void {
    this.accounts.removePassword(request.account, request.sessionToken, request.ip);
  }

  /** Starts a TOTP for the account's password, or its move to another phone: the current code confirms the latter. */
  @Post("totp/options")
  @HttpCode(200)
  @Confirmed({ unlessRecovering: true })
  totpOptions(@Req() request: SignedInRequest, @Res({ passthrough: true }) response: Response) {
    const started = this.accounts.beginTotp(request.account, request.confirmedBy);
    return startChoice(response, started);
  }

  @Post("totp")
  @HttpCode(204)
  @Throttle(ATTEMPTS)
  @WithoutConfirmation("ends what a confirmation started, with a code of the secret it showed")
  finishTotp(
    @Body() body: unknown,
    @Req() request: SignedInRequest,
    @Res({ passthrough: true }) response: Response,
  ): void {
    const { code } = parse(z.strictObject({ code: totpCodeText }), body);
    this.accounts.finishTotp(request.account, request.sessionToken, choice(request), code, request.ip);
    endChoice(response);
  }

  @Delete("totp")
  @HttpCode(204)
  @Confirmed()
  removeTotp(@Req() request: SignedInRequest): void {
    this.accounts.removeTotp(request.account, request.confirmedBy, request.ip);
  }

  @Post("recovery-codes")
  @HttpCode(200)
  @Confirmed({ byBrowser: "to_fill" })
  makeRecoveryCodes(@Req() request: SignedInRequest): { recoveryCodes: string[] } {
    const { account, sessionToken, ip } = request;
    return { recoveryCodes: this.accounts.makeRecoveryCodes(account, sessionToken, filling(request), ip) };
  }
}

@Controller("api/accounts")
@UseGuards(SignedInGuard)
export class AccountsController {
  constructor(@Inject(AccountsService) private readonly accounts: AccountsService) {}

  @Get()
  list() {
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
