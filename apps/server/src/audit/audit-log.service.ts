import { Inject, Injectable } from "@nestjs/common";
import { and, desc, eq, inArray, isNotNull, isNull, lt, max, type SQL } from "drizzle-orm";

import { CLOCK, type Clock } from "../clock.js";
import type { Database } from "../database/database.js";
import { auditLog } from "../database/schema.js";
import { DATABASE } from "../database/database.module.js";
import { actionsOf, type AuditAction, type AuditDetailsByAction, type AuditKind } from "./audit-actions.js";

/** Who acted: an account, or nobody yet (a failed sign-in). */
export interface Actor {
  readonly account: { readonly id: string; readonly name: string } | null;
  readonly ipAddress: string | undefined;
}

export interface AuditEntry {
  readonly id: number;
  readonly at: string;
  readonly action: string;
  readonly account: { readonly id: string; readonly name: string } | null;
  readonly ipAddress: string | null;
  readonly details: unknown;
}

@Injectable()
export class AuditLogService {
  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  record<A extends AuditAction>(action: A, actor: Actor, details: AuditDetailsByAction[A]): void {
    this.database
      .insert(auditLog)
      .values({
        at: this.clock.now().toISOString(),
        action,
        accountId: actor.account?.id ?? null,
        accountName: actor.account?.name ?? null,
        ipAddress: actor.ipAddress ?? null,
        details,
      })
      .run();
  }

  /**
   * The most recent entries first, older than `before` when given; of one account, or of nobody signed in (`null`),
   * when `account` is given; of one kind of action when `kind` is.
   */
  list(options: {
    readonly before: number | undefined;
    readonly limit: number;
    readonly account?: string | null;
    readonly kind?: AuditKind;
  }): AuditEntry[] {
    const conditions: SQL[] = [];
    if (options.before !== undefined) conditions.push(lt(auditLog.id, options.before));
    if (options.account === null) conditions.push(isNull(auditLog.accountId));
    else if (options.account !== undefined) conditions.push(eq(auditLog.accountId, options.account));
    if (options.kind !== undefined) conditions.push(inArray(auditLog.action, actionsOf(options.kind)));
    const rows = this.database
      .select()
      .from(auditLog)
      .where(and(...conditions))
      .orderBy(desc(auditLog.id))
      .limit(options.limit)
      .all();
    return rows.map((row) => ({
      id: row.id,
      at: row.at,
      action: row.action,
      account: row.accountId === null ? null : { id: row.accountId, name: row.accountName ?? "" },
      ipAddress: row.ipAddress,
      details: row.details,
    }));
  }

  /**
   * Everyone who acted in the log, the accounts removed since included, each under the name of their latest entry,
   * in the order of their names; and whether some entry has nobody signed in.
   */
  people(): { accounts: { readonly id: string; readonly name: string }[]; nobody: boolean } {
    const latest = this.database
      .select({ id: auditLog.accountId, last: max(auditLog.id) })
      .from(auditLog)
      .where(isNotNull(auditLog.accountId))
      .groupBy(auditLog.accountId)
      .all();
    const ids = latest.flatMap((row) => (row.last === null ? [] : [row.last]));
    const accounts =
      ids.length === 0
        ? []
        : this.database
            .select({ id: auditLog.accountId, name: auditLog.accountName })
            .from(auditLog)
            .where(inArray(auditLog.id, ids))
            .all()
            .map((row) => ({ id: row.id ?? "", name: row.name ?? "" }))
            .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    const nobody =
      this.database.select({ id: auditLog.id }).from(auditLog).where(isNull(auditLog.accountId)).limit(1).get() !==
      undefined;
    return { accounts, nobody };
  }
}
