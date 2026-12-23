import { Controller, Get, Inject, Query, UseGuards } from "@nestjs/common";
import { z } from "zod";

import { SignedInGuard } from "../security/signed-in.guard.js";
import { parse } from "../security/validation.js";
import { AUDIT_KINDS } from "./audit-actions.js";
import { type AuditEntry, AuditLogService } from "./audit-log.service.js";

const PAGE = 50;

@Controller("api/audit-log")
@UseGuards(SignedInGuard)
export class AuditLogController {
  constructor(@Inject(AuditLogService) private readonly audit: AuditLogService) {}

  /**
   * A page of the audit log, the most recent first; `before` is the `next` of the previous page. `account` keeps the
   * entries of one account, or with `none` those of nobody signed in; `kind`, those of one kind of action. The people
   * of the whole log come with each page, the accounts removed since among them, for the filter by person.
   */
  @Get()
  list(@Query() query: unknown) {
    const { before, account, kind } = parse(
      z.object({
        before: z.coerce.number().int().positive().optional(),
        account: z.string().min(1).max(64).optional(),
        kind: z.enum(AUDIT_KINDS).optional(),
      }),
      query,
    );
    const entries: AuditEntry[] = this.audit.list({
      before,
      limit: PAGE + 1,
      ...(account === undefined ? {} : { account: account === "none" ? null : account }),
      ...(kind === undefined ? {} : { kind }),
    });
    const page = entries.slice(0, PAGE);
    return {
      entries: page,
      next: entries.length > PAGE ? (page.at(-1)?.id ?? null) : null,
      people: this.audit.people(),
    };
  }
}
