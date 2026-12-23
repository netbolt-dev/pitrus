import { Body, Controller, Get, HttpCode, Inject, Param, Put, Req, UseGuards } from "@nestjs/common";
import { z } from "zod";

import { Confirmed } from "../keys/confirmations.js";
import type { SignedInRequest } from "../security/request.js";
import { SignedInGuard } from "../security/signed-in.guard.js";
import { parse } from "../security/validation.js";
import { pastedKey } from "../settings/settings.js";
import { type AgentSummary, type DatabaseSummary, RegistryService } from "./registry.service.js";

/**
 * A heartbeat address: http or https, without user or fragment. A query is allowed, since some services take their
 * token there; the address is a secret as a whole.
 */
export const heartbeatAddress = z
  .string()
  .trim()
  .max(2048)
  .refine((text) => {
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      return false;
    }
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      url.username === "" &&
      url.password === "" &&
      url.hash === ""
    );
  });

export const agentIdParameter = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u);

/**
 * The agents and the protected databases. The heartbeat address and the secret of an agent's own key go in, and never
 * come back out.
 */
@Controller("api")
@UseGuards(SignedInGuard)
export class RegistryController {
  constructor(@Inject(RegistryService) private readonly registry: RegistryService) {}

  @Get("agents")
  agents(): { agents: AgentSummary[] } {
    return { agents: this.registry.agents() };
  }

  @Get("databases")
  databases(): { databases: DatabaseSummary[] } {
    return { databases: this.registry.databases() };
  }

  @Put("agents/:id/heartbeat")
  @Confirmed()
  @HttpCode(204)
  async setHeartbeat(@Param("id") id: string, @Body() body: unknown, @Req() request: SignedInRequest): Promise<void> {
    const agentId = parse(agentIdParameter, id);
    const { url } = parse(z.strictObject({ url: heartbeatAddress.nullable() }), body);
    await this.registry.setHeartbeat(
      { account: { id: request.account.id, name: request.account.name }, ipAddress: request.ip },
      agentId,
      url,
    );
  }

  /** Sets, or clears, the agent's own key of the object storage. The secret goes in, and never comes back out. */
  @Put("agents/:id/storage-key")
  @Confirmed()
  @HttpCode(204)
  setStorageKey(@Param("id") id: string, @Body() body: unknown, @Req() request: SignedInRequest): void {
    const agentId = parse(agentIdParameter, id);
    const { key } = parse(
      z.strictObject({ key: z.strictObject({ accessKeyId: pastedKey, secretAccessKey: pastedKey }).nullable() }),
      body,
    );
    this.registry.setStorageKey(
      { account: { id: request.account.id, name: request.account.name }, ipAddress: request.ip },
      agentId,
      key,
    );
  }
}
