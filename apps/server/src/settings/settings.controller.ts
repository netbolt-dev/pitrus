import { Body, Controller, Get, HttpCode, Inject, Post, Put, Req, Res, UseGuards } from "@nestjs/common";
import type { Response } from "express";

import { giveSession } from "../accounts/accounts.controller.js";
import { Confirmed } from "../keys/confirmations.js";
import { KeyOpeningPolicy } from "../keys/key-opening-policy.js";
import { ProceduresService } from "../procedures/procedures.service.js";
import { RetentionService } from "../retention/retention.service.js";
import { ApiError } from "../security/api-error.js";
import type { SignedInRequest } from "../security/request.js";
import { SessionsService } from "../security/sessions.service.js";
import { SignedInGuard } from "../security/signed-in.guard.js";
import { parse } from "../security/validation.js";
import {
  namesTyped,
  samePlace,
  alertChannelInput,
  firstSettings,
  keyOpeningChange,
  PLATFORM_INTERNAL_PANEL_ADDRESS,
  PLATFORM_NAME,
  platformAccessChange,
  retentionChange,
  storageChange,
} from "./settings.js";
import { SettingsService } from "./settings.service.js";

/** The settings of the installation. Secrets go in, and never come back out: the answers say whether one is set. */
@Controller("api/settings")
@UseGuards(SignedInGuard)
export class SettingsController {
  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(RetentionService) private readonly retention: RetentionService,
    @Inject(ProceduresService) private readonly procedures: ProceduresService,
    @Inject(KeyOpeningPolicy) private readonly keyOpening: KeyOpeningPolicy,
    @Inject(SessionsService) private readonly sessions: SessionsService,
  ) {}

  @Get()
  read() {
    return {
      platform: PLATFORM_NAME,
      internalPanelAddress: PLATFORM_INTERNAL_PANEL_ADDRESS,
      platformAccess: this.settings.platformAccess() ?? null,
      storage: this.settings.storage() ?? null,
      alertChannel: this.settings.alertChannel() ?? null,
      keyOpening: this.keyOpening.current(),
    };
  }

  /**
   * The settings of the first visit, saved at once under one confirmation (docs/adr/0054). At the simple level, the
   * browser that saves them remembers the keys from then on.
   */
  @Post("first")
  @Confirmed()
  @HttpCode(200)
  async saveFirst(
    @Body() body: unknown,
    @Req() request: SignedInRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ vaultHalf: string | null }> {
    const value = parse(firstSettings, body);
    const asked = this.retention.confirmationNames(value.storage);
    if (!namesTyped(asked, value.storage.deletionConfirmation)) {
      throw new ApiError("retention_confirmation_required", { field: "storage" });
    }
    await this.settings.saveFirst(actor(request), value, asked.length > 0);
    void this.retention.inspect().catch(() => undefined);
    return this.bind(request, response, value.browserKey);
  }

  /**
   * How often Pitrus asks for the keys (docs/adr/0054). Always confirmed by the person, so that a stolen session cannot
   * lower it. At the strict level, no browser remembers the keys any more: every session bound to one closes, but this
   * one, which goes on as a short one. A shorter duration ends the open ones sooner; a longer one prolongs only this one.
   */
  @Put("key-opening")
  @Confirmed()
  @HttpCode(200)
  setKeyOpening(
    @Body() body: unknown,
    @Req() request: SignedInRequest,
    @Res({ passthrough: true }) response: Response,
  ): { vaultHalf: string | null } {
    const value = parse(keyOpeningChange, body);
    this.settings.setKeyOpening(actor(request), value.keyOpening);
    if (value.keyOpening.level === "strict") this.sessions.closeRemembered(request.sessionToken);
    else this.sessions.shortenRemembered();
    return this.bind(request, response, value.browserKey);
  }

  /** Opens a new session for this browser, bound to it at the simple level when it gave its public key. */
  private bind(request: SignedInRequest, response: Response, browserKey: string | undefined) {
    const method = request.confirmedBy === "passkey" ? "passkey" : "password";
    const session = this.sessions.renew(request.sessionToken, request.account.id, method, browserKey);
    giveSession(response, session);
    return { vaultHalf: session.vaultHalf };
  }

  @Put("platform-access")
  @Confirmed()
  @HttpCode(204)
  async setPlatformAccess(@Body() body: unknown, @Req() request: SignedInRequest): Promise<void> {
    const { copies, ...value } = parse(platformAccessChange, body);
    // Manual mode finds an agent by the name its server is shown under, and sees no renaming: the names are read once
    // more while the key is there (docs/adr/0027).
    if (value.mode === "manual") await this.procedures.followServerNames(actor(request), request.sessionToken);
    await this.settings.setPlatformAccess(actor(request), value, copies);
  }

  @Put("storage")
  @Confirmed()
  @HttpCode(204)
  async setStorage(@Body() body: unknown, @Req() request: SignedInRequest): Promise<void> {
    const { deletionConfirmation, ...value } = parse(storageChange, body);
    const previous = this.settings.storage();
    // A change of settings deletes nothing by itself: one that lets Pitrus delete more than the settings saved is
    // confirmed by typing the name of each database that would lose backups, after what it would delete is shown, or
    // the path of the installation in the bucket when Pitrus cannot tell which (docs/adr/0035, amended on 21/12/2026).
    const asked = this.retention.confirmationNames(value);
    if (!namesTyped(asked, deletionConfirmation)) {
      throw new ApiError("retention_confirmation_required");
    }
    await this.settings.setStorage(actor(request), value, asked.length > 0);
    if (
      !samePlace(previous, value) ||
      previous?.accessKeyId !== value.accessKeyId ||
      value.secretAccessKey !== undefined
    ) {
      // A new key or a new place: what the key may do is checked again at once, in the background.
      void this.retention.inspect().catch(() => undefined);
    }
  }

  /**
   * The retention alone, the rest of the storage as saved: refused before the storage is saved, and confirmed by the
   * names typed when it lets Pitrus delete more, as a change of the whole storage (docs/adr/0035).
   */
  @Put("retention")
  @Confirmed()
  @HttpCode(204)
  setRetention(@Body() body: unknown, @Req() request: SignedInRequest): void {
    const { deletionConfirmation, ...value } = parse(retentionChange, body);
    const previous = this.settings.storage();
    if (previous === undefined) {
      throw new ApiError("storage_missing");
    }
    const asked = this.retention.confirmationNames(value);
    if (!namesTyped(asked, deletionConfirmation)) {
      throw new ApiError("retention_confirmation_required");
    }
    this.settings.setRetention(actor(request), value, asked.length > 0);
  }

  @Put("alert-channel")
  @Confirmed()
  @HttpCode(204)
  async setAlertChannel(@Body() body: unknown, @Req() request: SignedInRequest): Promise<void> {
    const value = parse(alertChannelInput, body);
    await this.settings.setAlertChannel(actor(request), value);
  }
}

function actor(request: SignedInRequest) {
  return { account: { id: request.account.id, name: request.account.name }, ipAddress: request.ip };
}
