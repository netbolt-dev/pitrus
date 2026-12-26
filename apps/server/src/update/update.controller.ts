import { Body, Controller, Get, HttpCode, Inject, Post, Req, UseGuards } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { z } from "zod";

import { Confirmed, WithoutConfirmation } from "../keys/confirmations.js";
import type { SignedInRequest } from "../security/request.js";
import { SignedInGuard } from "../security/signed-in.guard.js";
import { parse } from "../security/validation.js";
import { UpdateService, type UpdateStatus } from "./update.service.js";

/** The updates of Pitrus itself (docs/adr/0058). */
@Controller("api/update")
@UseGuards(SignedInGuard)
export class UpdateController {
  constructor(@Inject(UpdateService) private readonly updates: UpdateService) {}

  @Get()
  status(): UpdateStatus {
    return this.updates.status();
  }

  /** Looks now for a newer version. Each look calls the registry: a few a minute are enough. */
  @Post("check")
  @WithoutConfirmation("reads which version is the newest: it changes no setting and no key")
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  async check(): Promise<UpdateStatus> {
    await this.updates.check();
    return this.updates.status();
  }

  /** Has the platform run a newer version in the place of this server: answered before it is replaced. */
  @Post()
  @Confirmed({ byBrowser: "always" })
  @HttpCode(202)
  async start(@Body() body: unknown, @Req() request: SignedInRequest): Promise<UpdateStatus> {
    const { version } = parse(z.strictObject({ version: z.string().min(1).max(32) }), body);
    const actor = { account: { id: request.account.id, name: request.account.name }, ipAddress: request.ip };
    await this.updates.start(actor, request.sessionToken, version);
    return this.updates.status();
  }
}
