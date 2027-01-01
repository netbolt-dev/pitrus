import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Req, UseGuards } from "@nestjs/common";
import { z } from "zod";

import type { Actor } from "../keys/keys.service.js";
import { Confirmed, WithoutConfirmation } from "../keys/confirmations.js";
import { rescueCopy } from "../keys/sealed-forms.js";
import { agentIdParameter, heartbeatAddress } from "../registry/registry.controller.js";
import { ownKeepDays } from "../retention/retention.controller.js";
import type { SignedInRequest } from "../security/request.js";
import { SignedInGuard } from "../security/signed-in.guard.js";
import { parse } from "../security/validation.js";
import {
  type DatabaseCheck,
  type PlatformDatabase,
  type ProcedureView,
  ProceduresService,
  type RestoredView,
} from "./procedures.service.js";

function actor(request: SignedInRequest): Actor {
  return { account: { id: request.account.id, name: request.account.name }, ipAddress: request.ip };
}

const procedureIdParameter = z.string().regex(/^[a-z0-9]{1,20}$/u);
const databaseIdParameter = agentIdParameter;
const platformRef = z.string().min(1).max(200);
const version = z
  .string()
  .trim()
  .min(1)
  .max(32)
  .regex(/^[0-9A-Za-z.]+$/u);
const base64 = z
  .string()
  .max(16_384)
  .regex(/^[A-Za-z0-9+/]+={0,2}$/u);
const sealed = z.string().min(1).max(16_384);
const line = z.string().max(4096);
/** What the person reads on the platform's screens in manual mode, of a database to protect. */
const manualDetails = z.strictObject({
  ref: platformRef,
  name: z.string().trim().min(1).max(200),
  image: z.string().trim().min(1).max(500),
  /** The server's name as the platform shows it, empty for the platform's own server. */
  server: z.string().trim().max(200),
  placeRef: z.string().trim().min(1).max(200).nullable(),
  host: z.string().trim().min(1).max(253),
  port: z.number().int().min(1).max(65_535),
  mainUser: z.string().trim().min(1).max(200),
  dataPath: z.string().trim().min(1).max(500),
  dataVolumes: z.array(z.string().trim().min(1).max(200)).max(8),
  command: z.array(line).max(64).nullable(),
  arguments: z.array(line).max(256),
  onPlatformNetwork: z.boolean(),
});
const mainPassword = z.string().min(1).max(1024);
/** A name for a database, on one line and without a character no screen shows, which could pass for another name. */
const shownName = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u);
/** A minute in UTC, as ISO 8601: seconds and milliseconds at zero. */
/** A minute to restore to, whole, in UTC: the service checks it again. */
export const minute = z.iso.datetime().refine((text) => new Date(text).getTime() % 60_000 === 0);
const image = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .regex(/^[^\s]+$/u);
const chainIdParameter = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u)
  .max(63);

/** The procedures that install an agent, protect a database and deactivate it (docs/adr/0027). */
@Controller("api")
@UseGuards(SignedInGuard)
export class ProceduresController {
  constructor(@Inject(ProceduresService) private readonly procedures: ProceduresService) {}

  @Get("platform/databases")
  async platformDatabases(
    @Req() request: SignedInRequest,
  ): Promise<{ databases: PlatformDatabase[]; release: { name: string; supported: boolean } }> {
    return this.procedures.platformDatabases(request.sessionToken);
  }

  @Get("platform/databases/:ref")
  async checkDatabase(@Param("ref") ref: string, @Req() request: SignedInRequest): Promise<DatabaseCheck> {
    return this.procedures.checkDatabase(request.sessionToken, parse(platformRef, ref));
  }

  /** Renames a protected database on the platform, and in Pitrus with it (docs/adr/0056). */
  @Put("databases/:id/name")
  @Confirmed({ byBrowser: "always" })
  @HttpCode(204)
  async renameDatabase(@Param("id") id: string, @Body() body: unknown, @Req() request: SignedInRequest): Promise<void> {
    const { name } = parse(z.strictObject({ name: shownName }), body);
    await this.procedures.renameDatabase(actor(request), request.sessionToken, parse(databaseIdParameter, id), name);
  }

  /** Plans an agent's installation: its signing key is sealed for administrators, a secret kept from now on. */
  @Post("agents")
  @Confirmed({ byBrowser: "always" })
  @HttpCode(201)
  async install(@Body() body: unknown, @Req() request: SignedInRequest): Promise<{ procedureId: string }> {
    const input = parse(
      z.strictObject({
        agentId: agentIdParameter,
        server: z.string().min(1).max(200),
        serverName: z.string().max(200),
        placeRef: z.string().min(1).max(200).nullable(),
        verifyingKey: z.string().min(1).max(200),
        certificate: base64,
        sealedCopies: z.record(z.string().min(1).max(64), sealed),
        rescueCopy,
        heartbeatUrl: heartbeatAddress.nullable(),
        otherServer: z.boolean().optional(),
      }),
      body,
    );
    const procedureId = await this.procedures.planInstall(actor(request), request.sessionToken, {
      ...input,
      certificate: new Uint8Array(Buffer.from(input.certificate, "base64")),
      otherServer: input.otherServer === true,
    });
    return { procedureId };
  }

  /** Answers the question of a server without an agent: it is the server of this agent, under another name. */
  @Post("agents/:id/server")
  @Confirmed({ byBrowser: "always" })
  @HttpCode(204)
  async matchServer(@Param("id") id: string, @Body() body: unknown, @Req() request: SignedInRequest): Promise<void> {
    const input = parse(
      z.strictObject({ server: z.string().min(1).max(200).nullable(), serverName: z.string().trim().max(200) }),
      body,
    );
    await this.procedures.matchServer(actor(request), request.sessionToken, parse(agentIdParameter, id), input);
  }

  /** Plans the update of an agent to the version this interface installs (docs/adr/0059). */
  @Post("agents/:id/update")
  @Confirmed({ byBrowser: "always" })
  @HttpCode(201)
  async update(@Param("id") id: string, @Req() request: SignedInRequest): Promise<{ procedureId: string }> {
    const agent = parse(agentIdParameter, id);
    return { procedureId: await this.procedures.planUpdate(actor(request), request.sessionToken, agent) };
  }

  @Post("agents/:id/signing-key")
  @WithoutConfirmation("hands an agent's signing key over for a while, in memory; changes nothing kept")
  @HttpCode(200)
  handOverSigningKey(
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: SignedInRequest,
  ): { expiresAt: string } {
    const { key } = parse(z.strictObject({ key: z.string().min(1).max(200) }), body);
    const expiresAt = this.procedures.holdSigningKey(
      request.sessionToken,
      actor(request),
      parse(agentIdParameter, id),
      key,
    );
    return { expiresAt: expiresAt.toISOString() };
  }

  /** Plans a database's protection: it gives the agent rights in the database. */
  @Post("protections")
  @Confirmed({ byBrowser: "always" })
  @HttpCode(201)
  async protect(
    @Body() body: unknown,
    @Req() request: SignedInRequest,
  ): Promise<{ procedureId: string; databaseId: string }> {
    const input = parse(
      z.strictObject({
        ref: platformRef,
        version,
        restoreRiskAccepted: z.boolean(),
        /** Its own kept duration, in days; `null`, or left out, for the general one (docs/adr/0063). */
        keepDays: ownKeepDays.default(null),
        manual: z.strictObject({ details: manualDetails, mainPassword }).optional(),
      }),
      body,
    );
    const { manual, ...rest } = input;
    return this.procedures.planActivation(
      actor(request),
      request.sessionToken,
      manual === undefined ? rest : { ...rest, manual },
    );
  }

  /** In manual mode, what protecting a database checks first, from what the person read on the platform. */
  @Post("manual/databases/check")
  @WithoutConfirmation("reads what the person entered, and changes nothing")
  @HttpCode(200)
  checkManual(@Body() body: unknown): DatabaseCheck {
    return this.procedures.checkManual(parse(manualDetails, body));
  }

  /** In manual mode, a database's main password, held for the session's procedures: never kept. */
  @Post("protections/:id/main-password")
  @WithoutConfirmation("hands a database's main password over for a while, in memory; changes nothing kept")
  @HttpCode(200)
  handOverMainPassword(
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: SignedInRequest,
  ): { expiresAt: string } {
    const { password } = parse(z.strictObject({ password: mainPassword }), body);
    const expiresAt = this.procedures.holdMainPassword(
      request.sessionToken,
      actor(request),
      parse(databaseIdParameter, id),
      password,
    );
    return { expiresAt: expiresAt.toISOString() };
  }

  @Post("protections/:id/deactivation")
  @Confirmed()
  @HttpCode(201)
  async deactivate(
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: SignedInRequest,
  ): Promise<{ procedureId: string }> {
    const { removeSettings } = parse(z.strictObject({ removeSettings: z.boolean() }), body);
    return {
      procedureId: await this.procedures.planDeactivation(
        actor(request),
        request.sessionToken,
        parse(databaseIdParameter, id),
        removeSettings,
      ),
    };
  }

  /**
   * Plans a database's restore to a minute, next to it (docs/adr/0033): it reads every backup of the minute, a step
   * as sensitive as a protection. Gives the chains whose keys the browser opens next.
   */
  @Post("restores")
  @Confirmed({ byBrowser: "always" })
  @HttpCode(201)
  async restore(
    @Body() body: unknown,
    @Req() request: SignedInRequest,
  ): Promise<{ procedureId: string; chains: readonly string[] }> {
    const input = parse(
      z.strictObject({ databaseId: databaseIdParameter, target: minute, image: image.nullable() }),
      body,
    );
    return this.procedures.planRestore(actor(request), request.sessionToken, input);
  }

  /** The sealed keys of the chains a restore reads, for the browser to open with the master key. */
  @Get("procedures/:id/chain-keys")
  async sealedChainKeys(@Param("id") id: string): Promise<{ sealed: Record<string, string> }> {
    return { sealed: await this.procedures.sealedChainKeys(parse(procedureIdParameter, id)) };
  }

  /** The keys of the chains a restore reads, opened in the browser, held for the session's run: never kept. */
  @Post("procedures/:id/chain-keys")
  @WithoutConfirmation("hands the keys of a restore's chains over for a while, in memory; changes nothing kept")
  @HttpCode(200)
  async handOverChainKeys(
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: SignedInRequest,
  ): Promise<{ expiresAt: string }> {
    const { keys } = parse(z.strictObject({ keys: z.record(chainIdParameter, z.string().min(1).max(16_384)) }), body);
    const expiresAt = await this.procedures.holdChainKeys(
      request.sessionToken,
      actor(request),
      parse(procedureIdParameter, id),
      keys,
    );
    return { expiresAt: expiresAt.toISOString() };
  }

  @Get("restored")
  restored(): { restored: RestoredView[] } {
    return { restored: this.procedures.restoredCopies() };
  }

  /** Plans the discard of a restored copy, confirmed by its name typed: destructive. */
  @Post("restored/:id/discard")
  @Confirmed()
  @HttpCode(201)
  discard(@Param("id") id: string, @Body() body: unknown, @Req() request: SignedInRequest): { procedureId: string } {
    const { confirmation } = parse(z.strictObject({ confirmation: z.string().min(1).max(200) }), body);
    return {
      procedureId: this.procedures.planDiscard(actor(request), parse(procedureIdParameter, id), confirmation),
    };
  }

  /**
   * Plans the check of a copy back from a restored copy (docs/adr/0037): a job that reads both databases and changes
   * nothing, whose findings the copy back is planned from.
   */
  @Post("restored/:id/copy-back-check")
  @WithoutConfirmation("plans a check that reads the copy and the original, and changes nothing")
  @HttpCode(201)
  checkCopyBack(@Param("id") id: string, @Req() request: SignedInRequest): { procedureId: string } {
    return { procedureId: this.procedures.planCopyBackCheck(actor(request), parse(procedureIdParameter, id)) };
  }

  /** Plans the copy back a finished check found possible: destructive, its name typed once its warnings are read. */
  @Post("procedures/:id/copy-back")
  @Confirmed({ byBrowser: "always" })
  @HttpCode(201)
  async copyBack(
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: SignedInRequest,
  ): Promise<{ procedureId: string }> {
    const { copyAgain } = parse(z.strictObject({ copyAgain: z.boolean() }), body);
    const procedureId = await this.procedures.planCopyBack(actor(request), parse(procedureIdParameter, id), copyAgain);
    return { procedureId };
  }

  /**
   * Plans pointing the applications at a restored copy (docs/adr/0036): the copy becomes the protected database, the
   * original abandoned. Destructive, its name typed once its warnings are read.
   */
  @Post("restored/:id/repoint")
  @Confirmed({ byBrowser: "always" })
  @HttpCode(201)
  async repoint(
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: SignedInRequest,
  ): Promise<{ procedureId: string; databaseId: string }> {
    const { stopOriginal } = parse(z.strictObject({ stopOriginal: z.boolean() }), body);
    return this.procedures.planRepoint(actor(request), request.sessionToken, {
      restored: parse(procedureIdParameter, id),
      stopOriginal,
    });
  }

  /** Runs a copy back or a repoint with the original's name, typed once the person read its warnings. */
  @Post("procedures/:id/confirmation")
  @Confirmed()
  @HttpCode(202)
  async confirm(@Param("id") id: string, @Body() body: unknown, @Req() request: SignedInRequest): Promise<void> {
    const { confirmation } = parse(z.strictObject({ confirmation: z.string().min(1).max(200) }), body);
    await this.procedures.confirm(parse(procedureIdParameter, id), request.sessionToken, actor(request), confirmation);
  }

  /** Proposes to keep a restored copy a week more, from now. */
  @Post("restored/:id/keep")
  @WithoutConfirmation("moves the date until which a copy is proposed to be kept; deletes nothing")
  @HttpCode(200)
  keep(@Param("id") id: string, @Req() request: SignedInRequest): { keepUntil: string } {
    return { keepUntil: this.procedures.keepRestored(actor(request), parse(procedureIdParameter, id)) };
  }

  @Get("procedures")
  list(): { procedures: ProcedureView[] } {
    return { procedures: this.procedures.list() };
  }

  @Get("procedures/:id")
  view(@Param("id") id: string, @Req() request: SignedInRequest): ProcedureView {
    return this.procedures.view(parse(procedureIdParameter, id), request.sessionToken);
  }

  @Post("procedures/:id/run")
  @WithoutConfirmation(
    "carries out only what was confirmed when the procedure was planned; it may match its agent with the server the platform shows under the agent's name, written to the audit log",
  )
  @HttpCode(202)
  async run(@Param("id") id: string, @Body() body: unknown, @Req() request: SignedInRequest): Promise<void> {
    const { acknowledged, automatic } = parse(
      z.strictObject({ acknowledged: z.boolean(), automatic: z.boolean().optional() }),
      body,
    );
    await this.procedures.run(
      parse(procedureIdParameter, id),
      request.sessionToken,
      actor(request),
      acknowledged,
      automatic === true,
    );
  }

  @Post("procedures/:id/clean-up")
  @WithoutConfirmation(
    "only removes what the procedure created, or puts back the version an agent ran; it may match its agent with the server the platform shows under the agent's name, written to the audit log",
  )
  @HttpCode(202)
  async cleanUp(@Param("id") id: string, @Req() request: SignedInRequest): Promise<void> {
    await this.procedures.cleanUp(parse(procedureIdParameter, id), request.sessionToken, actor(request));
  }

  /** In manual mode, what the person reports of the step the procedure waits for. */
  @Post("procedures/:id/answers")
  @WithoutConfirmation("records what the person did on the platform, which the next run reads")
  @HttpCode(204)
  answer(@Param("id") id: string, @Body() body: unknown, @Req() request: SignedInRequest): void {
    const { step, report } = parse(
      z.strictObject({ step: z.string().min(1).max(64), report: z.record(z.string(), z.unknown()) }),
      body,
    );
    this.procedures.answer(parse(procedureIdParameter, id), request.sessionToken, actor(request), step, report);
  }

  /** A secret of the instruction the person is shown: shown on request, after a fresh confirmation. */
  @Post("procedures/:id/secret")
  @Confirmed()
  @HttpCode(200)
  secret(@Param("id") id: string, @Body() body: unknown, @Req() request: SignedInRequest): { value: string } {
    const path = parse(
      z.union([
        z.strictObject({ value: z.string().min(1).max(64) }),
        z.strictObject({ file: z.number().int().min(0).max(64) }),
      ]),
      body,
    );
    return {
      value: this.procedures.secretOf(parse(procedureIdParameter, id), request.sessionToken, actor(request), path),
    };
  }
}
