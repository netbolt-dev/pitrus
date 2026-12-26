import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Req, Res, UseGuards } from "@nestjs/common";
import { Secret } from "@pitrus/core";
import { Throttle } from "@nestjs/throttler";
import type { Response } from "express";
import { z } from "zod";

import {
  ATTEMPTS,
  ceremonyToken,
  choice,
  endChoice,
  giveSession,
  startCeremony,
} from "../accounts/accounts.controller.js";
import { AccountsService } from "../accounts/accounts.service.js";
import { newPassword, passwordSignature, PasswordsService, totpCodeText } from "../accounts/passwords.service.js";
import { AuditLogService } from "../audit/audit-log.service.js";
import { CONFIG } from "../config.module.js";
import type { Config } from "../config.js";
import { RetentionService } from "../retention/retention.service.js";
import { ApiError } from "../security/api-error.js";
import { browserKey, WithoutBrowserProof } from "../security/browser-proof.js";
import type { ConfirmedBy, SignedInRequest } from "../security/request.js";
import { SessionsService } from "../security/sessions.service.js";
import { SignedInGuard } from "../security/signed-in.guard.js";
import { authenticationResponse, parse } from "../security/validation.js";
import { SettingsService } from "../settings/settings.service.js";
import { PLATFORM_NAME, platformApiKey, sealedPlatformKey } from "../settings/settings.js";
import { UpdateService } from "../update/update.service.js";
import { Confirmations, Confirmed, WithoutConfirmation } from "./confirmations.js";
import { KeyOpeningPolicy } from "./key-opening-policy.js";
import { type Actor, KeysService, type NewCopy } from "./keys.service.js";
import { PlatformKeyHolder } from "./platform-key-holder.js";
import { accountId, rescueCopy, sealedCopy, sealedSecret, sealedSecretsByAccount } from "./sealed-forms.js";

/**
 * The ceremonies of a signed-in administrator: each change of the keys or of a setting with a secret asks for one, so
 * a few changes in a row go past the limit of the sign-in. An answer must be signed by a passkey of the account,
 * which no number of attempts forges: the limit only bounds the ceremonies kept open. The attempts with a password are
 * counted by name (PasswordAttempts).
 */
const CEREMONIES = { default: { limit: 30, ttl: 60_000 } };

const credentialId = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[A-Za-z0-9_-]+$/u);

const newCopy: z.ZodType<NewCopy> = z.discriminatedUnion("method", [
  z.strictObject({ method: z.literal("passkey"), credentialId, sealed: sealedCopy }),
  z.strictObject({ method: z.literal("passphrase"), sealed: sealedCopy }),
]);

const publicKey = z.string().min(1).max(4096);

const signingKeysByAgent = z.record(z.string().min(1).max(64), sealedSecret);

const possessionProof = z.strictObject({
  challenge: z
    .string()
    .length(43)
    .regex(/^[A-Za-z0-9_-]+$/u),
  signature: z
    .string()
    .length(86)
    .regex(/^[A-Za-z0-9_-]+$/u),
});

/** What the rescue file gives back to the account, sealed to its key. */
const rescue = z.strictObject({
  proof: possessionProof,
  masterKey: sealedSecret.optional(),
  signingKeys: signingKeysByAgent,
});

/** What a person confirms with: the answer of a passkey, or of the password with the code of an account that has one. */
const gesture = {
  credential: authenticationResponse.optional(),
  password: z.strictObject({ signature: passwordSignature, code: totpCodeText.optional() }).optional(),
};
type Gesture = Pick<z.infer<z.ZodObject<typeof gesture>>, keyof typeof gesture>;
const oneGesture = (given: Gesture) => (given.credential === undefined) !== (given.password === undefined);

function actor(request: SignedInRequest): Actor {
  return { account: { id: request.account.id, name: request.account.name }, ipAddress: request.ip };
}

/** What every screen needs once signed in: where the first visit stands, and the warnings to show on every page. */
@Controller("api/installation")
@UseGuards(SignedInGuard)
export class InstallationController {
  constructor(
    @Inject(KeysService) private readonly keys: KeysService,
    @Inject(RetentionService) private readonly retention: RetentionService,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(KeyOpeningPolicy) private readonly keyOpening: KeyOpeningPolicy,
    @Inject(AccountsService) private readonly accounts: AccountsService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(UpdateService) private readonly updates: UpdateService,
  ) {}

  @Get()
  installation(@Req() request: SignedInRequest) {
    return {
      ...this.keys.summary(request.account.id),
      // What the first visit still misses (docs/adr/0057), beside the keys.
      inPlace: { ...this.settings.inPlace(), recoveryCodes: this.accounts.hasRecoveryCodes(request.account.id) },
      accountId: request.account.id,
      // Whenever Pitrus can delete: by the choice, or by what the check of its key found (docs/adr/0035).
      historyUnprotected: this.retention.historyUnprotected(),
      // The hosts called in clear on a development server (docs/adr/0034), which every page warns of.
      clearOutboundHosts: this.config.clearOutboundHosts,
      platform: PLATFORM_NAME,
      // The passkeys' relying party, which the browser names to ask a passkey for its PRF output alone.
      rpId: this.config.rpId,
      // How often Pitrus asks for the keys, and whether this browser remembers them (docs/adr/0054).
      keyOpening: this.keyOpening.current(),
      remembered: request.account.browserKey !== null,
      // What this account may confirm with (docs/adr/0057).
      waysIn: this.accounts.waysIn(request.account.id),
      version: this.config.version ?? null,
      // The newer version of Pitrus every page tells of (docs/adr/0058).
      updateAvailable: this.updates.offered()?.version ?? null,
    };
  }
}

/** The sealed keys (docs/adr/0011): the server stores and hands out sealed forms, which the browser opens. */
@Controller("api/keys")
@UseGuards(SignedInGuard)
export class KeysController {
  constructor(
    @Inject(KeysService) private readonly keys: KeysService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(Confirmations) private readonly confirmations: Confirmations,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(KeyOpeningPolicy) private readonly keyOpening: KeyOpeningPolicy,
    @Inject(PasswordsService) private readonly passwords: PasswordsService,
    @Inject(AccountsService) private readonly accounts: AccountsService,
  ) {}

  /** Checks the gesture of a person who confirms: what they used, and their passkey if it was one. */
  private async checkGesture(
    { credential, password }: Gesture,
    request: SignedInRequest,
    response: Response,
  ): Promise<{ readonly by: ConfirmedBy; readonly credentialId: string | null }> {
    const token = ceremonyToken(request, response);
    if (credential !== undefined) {
      return { by: "passkey", credentialId: await this.keys.verifyAssertion(request.account, token, credential) };
    }
    if (password === undefined) {
      throw new ApiError("invalid_request");
    }
    return { by: this.passwords.confirm(request.account, token, password), credentialId: null };
  }

  @Get()
  overview(@Req() request: SignedInRequest) {
    return this.keys.overview(request.account.id);
  }

  @Post("account-key")
  @Confirmed()
  @HttpCode(204)
  createAccountKey(@Body() body: unknown, @Req() request: SignedInRequest): void {
    const input = parse(z.strictObject({ publicKey, copy: newCopy }), body);
    this.keys.createAccountKey(actor(request), input.publicKey, input.copy);
  }

  /**
   * Replaces the account key that nothing opens any more: by whoever has just come back with a recovery code, or in the
   * last resort. What the rescue file opens comes with it, or later ({@link rescue}).
   */
  @Post("account-key/reset")
  @Confirmed({ unlessRecovering: true })
  @HttpCode(204)
  resetAccountKey(
    @Body() body: unknown,
    @Req() request: SignedInRequest,
    @Res({ passthrough: true }) response: Response,
  ): void {
    const input = parse(
      z.strictObject({
        publicKey,
        copy: newCopy,
        password: newPassword.optional(),
        code: totpCodeText.optional(),
        rescue: rescue.optional(),
      }),
      body,
    );
    const { account, confirmedBy, ip } = request;
    const session = this.accounts.resetAccountKey(account, confirmedBy, input, choice(request), ip);
    endChoice(response);
    giveSession(response, session);
  }

  /** The copies the master key of a rescue file opens, in the browser, and the challenge that proves it is held. */
  @Post("rescue/options")
  @WithoutConfirmation("gives a challenge, and copies that only the master key of the rescue file opens")
  @HttpCode(200)
  @Throttle(ATTEMPTS)
  rescueOptions(@Req() request: SignedInRequest) {
    return this.keys.rescueOptions(actor(request));
  }

  /** Gives the account what the rescue file opens, without replacing its key. */
  @Post("rescue")
  @Confirmed()
  @HttpCode(204)
  rescue(@Body() body: unknown, @Req() request: SignedInRequest): void {
    this.keys.rescue(actor(request), parse(rescue, body));
  }

  @Post("unlock-methods")
  @Confirmed()
  @HttpCode(204)
  addUnlockMethod(@Body() body: unknown, @Req() request: SignedInRequest): void {
    const { copy } = parse(z.strictObject({ copy: newCopy }), body);
    this.keys.addUnlockMethod(actor(request), copy);
  }

  @Put("unlock-methods/passphrase")
  @Confirmed()
  @HttpCode(204)
  changePassphrase(
    @Body() body: unknown,
    @Req() request: SignedInRequest,
    @Res({ passthrough: true }) response: Response,
  ): void {
    const { sealed } = parse(z.strictObject({ sealed: sealedCopy }), body);
    giveSession(response, this.keys.changePassphrase(actor(request), sealed));
  }

  @Delete("unlock-methods/:protectorId")
  @Confirmed()
  @HttpCode(204)
  removeUnlockMethod(@Param("protectorId") protectorId: string, @Req() request: SignedInRequest): void {
    const protector = parse(z.union([credentialId, z.literal("passphrase")]), protectorId);
    this.keys.removeUnlockMethod(actor(request), protector);
  }

  @Post("unlock/options")
  @WithoutConfirmation("starts the ceremony that confirms")
  @WithoutBrowserProof("a passkey of the account answers it")
  @HttpCode(200)
  @Throttle(CEREMONIES)
  async unlockOptions(@Req() request: SignedInRequest, @Res({ passthrough: true }) response: Response) {
    return startCeremony(response, await this.keys.startUnlock(request.account));
  }

  /** The same for the password of the account (docs/adr/0057); `totp`: its code goes with the answer. */
  @Post("unlock/password/options")
  @WithoutConfirmation("starts the ceremony that confirms")
  @WithoutBrowserProof("the password of the account answers it")
  @HttpCode(200)
  @Throttle(CEREMONIES)
  unlockPasswordOptions(@Req() request: SignedInRequest, @Res({ passthrough: true }) response: Response) {
    return startCeremony(response, this.passwords.startConfirmation(request.account));
  }

  /**
   * Gives the sealed forms once a passkey, or the password, confirmed. A browser that gives its public key at the simple level is bound to
   * a new session, and remembers the keys from then on (docs/adr/0054).
   */
  @Post("unlock/verify")
  @WithoutConfirmation("is the ceremony that confirms: it gives a confirmation")
  @WithoutBrowserProof("a passkey or the password of the account answers it")
  @HttpCode(200)
  @Throttle(CEREMONIES)
  async unlock(@Body() body: unknown, @Req() request: SignedInRequest, @Res({ passthrough: true }) response: Response) {
    const input = parse(z.strictObject({ ...gesture, browserKey: browserKey.optional() }).refine(oneGesture), body);
    const { by, credentialId } = await this.checkGesture(input, request, response);
    const material = this.keys.unlocked(actor(request), credentialId);
    let session = { token: request.sessionToken, vaultHalf: this.sessions.vaultHalf(request.sessionToken) };
    if (input.browserKey !== undefined && this.keyOpening.current().level === "simple") {
      const renewed = this.sessions.renew(
        request.sessionToken,
        request.account.id,
        by === "passkey" ? "passkey" : "password",
        input.browserKey,
      );
      giveSession(response, renewed);
      session = renewed;
    }
    return {
      ...material,
      vaultHalf: session.vaultHalf,
      ...this.confirmations.issue(request.account.id, session.token, by),
    };
  }

  /**
   * The sealed forms and the server's half of the vault, for the browser that remembers the keys: its signature stands
   * for the passkey (docs/adr/0054). No confirmation comes with them.
   */
  @Post("reopen")
  @WithoutConfirmation("gives sealed forms to the browser that signed for them; changes nothing")
  @HttpCode(200)
  reopen(@Req() request: SignedInRequest) {
    const vaultHalf = this.sessions.vaultHalf(request.sessionToken);
    if (!request.provenByBrowser || vaultHalf === null) {
      throw new ApiError("browser_not_remembered");
    }
    return { ...this.keys.reopen(actor(request)), vaultHalf };
  }

  /**
   * A fresh confirmation without the sealed forms: a passkey or the password of the account answers the unlock options,
   * and the token it gives allows one change of the keys or of a setting with a secret.
   */
  @Post("confirm")
  @WithoutConfirmation("is the ceremony that confirms: it gives a confirmation")
  @WithoutBrowserProof("a passkey or the password of the account answers it")
  @HttpCode(200)
  @Throttle(CEREMONIES)
  async confirm(
    @Body() body: unknown,
    @Req() request: SignedInRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const input = parse(z.strictObject(gesture).refine(oneGesture), body);
    const { by, credentialId } = await this.checkGesture(input, request, response);
    return { credentialId, ...this.confirmations.issue(request.account.id, request.sessionToken, by) };
  }

  @Post("master-key")
  @Confirmed({ byBrowser: "to_fill" })
  @HttpCode(204)
  createMasterKey(@Body() body: unknown, @Req() request: SignedInRequest): void {
    const input = parse(
      z.strictObject({
        publicKey,
        certificationKey: publicKey,
        kept: z.boolean(),
        copies: sealedSecretsByAccount,
      }),
      body,
    );
    this.keys.createMasterKey(actor(request), input);
  }

  /** A challenge for one proof that the browser holds the master key, for the action named. */
  @Post("master-key/challenge")
  @WithoutConfirmation("gives a challenge; the change that uses it needs a confirmation")
  @HttpCode(200)
  @Throttle(ATTEMPTS)
  possessionChallenge(@Body() body: unknown, @Req() request: SignedInRequest) {
    const { action } = parse(z.strictObject({ action: z.enum(["keep", "stop_keeping"]) }), body);
    return this.keys.possessionChallenge(actor(request), action);
  }

  @Post("master-key/keep")
  @Confirmed()
  @HttpCode(204)
  keepMasterKey(@Body() body: unknown, @Req() request: SignedInRequest): void {
    const input = parse(z.strictObject({ proof: possessionProof, copies: sealedSecretsByAccount }), body);
    this.keys.keepMasterKey(actor(request), input.proof, input.copies);
  }

  @Post("master-key/stop-keeping")
  @Confirmed()
  @HttpCode(204)
  stopKeepingMasterKey(@Body() body: unknown, @Req() request: SignedInRequest): void {
    const { proof } = parse(z.strictObject({ proof: possessionProof }), body);
    this.keys.stopKeepingMasterKey(actor(request), proof);
  }

  @Post("platform-key")
  @Confirmed()
  @HttpCode(204)
  async sealPlatformKey(@Body() body: unknown, @Req() request: SignedInRequest): Promise<void> {
    await this.settings.sealPlatformKey(actor(request), parse(sealedPlatformKey, body));
  }

  @Post("share")
  @Confirmed()
  @HttpCode(204)
  share(@Body() body: unknown, @Req() request: SignedInRequest): void {
    const input = parse(
      z.strictObject({
        accountId,
        publicKey,
        confirmKey: z.boolean(),
        masterKey: sealedSecret.optional(),
        platformKey: sealedSecret.optional(),
        signingKeys: signingKeysByAgent.optional(),
      }),
      body,
    );
    this.keys.share(actor(request), input);
  }

  /** The rescue copies of the agents installed before they existed, made by a browser that opened their keys. */
  @Post("rescue-copies")
  @WithoutConfirmation(
    "fills what is missing with copies that only the agents' own keys sign: no session can forge one",
  )
  @HttpCode(204)
  addRescueCopies(@Body() body: unknown, @Req() request: SignedInRequest): void {
    const { copies } = parse(z.strictObject({ copies: z.record(z.string().min(1).max(64), rescueCopy) }), body);
    this.keys.addRescueCopies(actor(request), copies);
  }
}

/**
 * The platform API key handed over for a procedure (docs/adr/0011): held in memory for this session, for a bounded
 * time. The answers say whether a key is held and until when, never the key.
 */
@Controller("api/platform-key")
@UseGuards(SignedInGuard)
export class PlatformKeyController {
  constructor(
    @Inject(PlatformKeyHolder) private readonly holder: PlatformKeyHolder,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(AuditLogService) private readonly audit: AuditLogService,
  ) {}

  @Get()
  status(@Req() request: SignedInRequest): { held: boolean; mode: string | null; expiresAt: string | null } {
    const held = this.holder.status(request.sessionToken);
    return { held: held !== undefined, mode: held?.mode ?? null, expiresAt: held?.expiresAt.toISOString() ?? null };
  }

  @Post("handover")
  @WithoutConfirmation("hands the platform key over for a while, in memory; changes nothing kept")
  @HttpCode(200)
  handOver(@Body() body: unknown, @Req() request: SignedInRequest): { expiresAt: string } {
    const { key } = parse(z.strictObject({ key: platformApiKey }), body);
    const mode = this.settings.platformAccess()?.mode;
    if (mode !== "sealed" && mode !== "disposable") {
      throw new ApiError("platform_key_not_used");
    }
    const expiresAt = this.holder.hold(request.sessionToken, request.account.id, Secret.of(key), mode).toISOString();
    this.audit.record("platform_key_handed_over", actor(request), { mode, expiresAt });
    return { expiresAt };
  }

  @Delete()
  @WithoutConfirmation("forgets the platform key held in memory: it only takes away")
  @HttpCode(204)
  release(@Req() request: SignedInRequest): void {
    if (this.holder.release(request.sessionToken)) {
      this.audit.record("platform_key_released", actor(request), {});
    }
  }
}
