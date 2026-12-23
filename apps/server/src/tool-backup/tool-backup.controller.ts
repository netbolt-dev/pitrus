import { Body, Controller, Get, HttpCode, Inject, Post, Query, Req, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import type { Request } from "express";
import { z } from "zod";

import { ATTEMPTS } from "../accounts/accounts.controller.js";
import { CLOCK, type Clock } from "../clock.js";
import { WithoutConfirmation } from "../keys/confirmations.js";
import type { SignedInRequest } from "../security/request.js";
import { SignedInGuard } from "../security/signed-in.guard.js";
import { parse, secret } from "../security/validation.js";
import { storage } from "../settings/settings.js";
import { RestoreService } from "./restore.service.js";
import { ToolBackupService } from "./tool-backup.service.js";

/** A signed document of the repository, as text: an interface certificate. */
const signedDocument = z.string().min(1).max(4096);
const verifyingKey = z.string().min(1).max(200);
/** The storage as the restore reaches it: who deletes old backups comes back with the settings restored. */
const restoreStorage = storage.omit({ retention: true });

/** The tool backups as the overview shows them, the certificate of the interface key, and a backup on demand. */
@Controller("api/tool-backup")
@UseGuards(SignedInGuard)
export class ToolBackupController {
  constructor(
    @Inject(ToolBackupService) private readonly backups: ToolBackupService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @Get()
  status() {
    return this.backups.status();
  }

  /** The journal of the attempts of the last `days` days, 14 by default: what the bar of days shows. */
  @Get("journal")
  journal(@Query() query: unknown) {
    const { days } = parse(z.object({ days: z.coerce.number().int().min(1).max(366).default(14) }), query);
    return { attempts: this.backups.journal(new Date(this.clock.now().getTime() - days * 86_400_000)) };
  }

  /** Makes a backup now: a few times a minute at most. */
  @Post("run")
  @WithoutConfirmation("makes a tool backup now: it changes no setting and no key")
  @HttpCode(200)
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  async run() {
    const outcome = await this.backups.backUp();
    return { outcome: outcome.status, status: this.backups.status() };
  }

  @Post("certificate")
  @WithoutConfirmation("takes a certificate that only the certification key signs: no session can forge it")
  @HttpCode(204)
  certify(@Body() body: unknown, @Req() request: SignedInRequest): void {
    const { certificate } = parse(z.strictObject({ certificate: signedDocument }), body);
    this.backups.certify(
      { account: { id: request.account.id, name: request.account.name }, ipAddress: request.ip },
      certificate,
    );
  }
}

/**
 * The restore of the tool data on an installation that has no account yet, with the setup token (docs/adr/0032): the
 * backups found with the certification key the browser derived, then the restore of one of them.
 */
@Controller("api/setup/restore")
@Throttle(ATTEMPTS)
export class RestoreController {
  constructor(@Inject(RestoreService) private readonly restoreService: RestoreService) {}

  @Post("backups")
  @HttpCode(200)
  @WithoutConfirmation("restores the tool data before any account exists: there is no session yet")
  backups(@Body() body: unknown, @Req() request: Request) {
    const input = parse(
      z.strictObject({ setupToken: secret, storage: restoreStorage, certificationKey: verifyingKey }),
      body,
    );
    return this.restoreService.candidates(input.setupToken, input.storage, input.certificationKey, request.ip);
  }

  @Post()
  @HttpCode(200)
  @WithoutConfirmation("restores the tool data before any account exists: there is no session yet")
  restore(@Body() body: unknown, @Req() request: Request) {
    const input = parse(
      z.strictObject({
        setupToken: secret,
        storage: restoreStorage,
        certificationKey: verifyingKey,
        interface: z.string().min(1).max(63),
        backup: z.string().min(1).max(32),
        backupKey: secret,
        certificate: signedDocument,
        retirement: signedDocument,
      }),
      body,
    );
    return this.restoreService.restore(input, request.ip);
  }
}
