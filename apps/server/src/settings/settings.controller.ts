import { Body, Controller, Get, HttpCode, Inject, Put, Req, UseGuards } from "@nestjs/common";

import { Confirmed } from "../keys/confirmations.js";
import { ProceduresService } from "../procedures/procedures.service.js";
import { RetentionService } from "../retention/retention.service.js";
import { ApiError } from "../security/api-error.js";
import type { SignedInRequest } from "../security/request.js";
import { SignedInGuard } from "../security/signed-in.guard.js";
import { parse } from "../security/validation.js";
import {
  namesTyped,
  samePlace,
  alertChannelInput,
  PLATFORM_INTERNAL_PANEL_ADDRESS,
  PLATFORM_NAME,
  platformAccess,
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
  ) {}

  @Get()
  read() {
    return {
      platform: PLATFORM_NAME,
      internalPanelAddress: PLATFORM_INTERNAL_PANEL_ADDRESS,
      platformAccess: this.settings.platformAccess() ?? null,
      storage: this.settings.storage() ?? null,
      alertChannel: this.settings.alertChannel() ?? null,
    };
  }

  @Put("platform-access")
  @Confirmed()
  @HttpCode(204)
  async setPlatformAccess(@Body() body: unknown, @Req() request: SignedInRequest): Promise<void> {
    const value = parse(platformAccess, body);
    // Manual mode finds an agent by the name its server is shown under, and sees no renaming: the names are read once
    // more while the key is there (docs/adr/0027).
    if (value.mode === "manual") await this.procedures.followServerNames(actor(request), request.sessionToken);
    await this.settings.setPlatformAccess(actor(request), value);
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
