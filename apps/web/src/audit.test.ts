import { describe, expect, it } from "vitest";

import type { AuditEntry } from "./api.js";
import { describeEntry } from "./audit.js";

// The text of the entries of the procedures (docs/adr/0027): each action of the server has its own, never the text of
// an unknown action.

function entry(action: string, details: Record<string, unknown>): AuditEntry {
  return { id: 1, at: "2026-12-20T10:00:00.000Z", action, account: null, ipAddress: null, details };
}

const describe_ = (action: string, details: Record<string, unknown> = {}) =>
  describeEntry(
    entry(action, details),
    (iso) => `at ${iso}`,
    (kind) => `kind ${String(kind)}`,
  );

describe("the audit log's entries of the procedures", () => {
  it("tell a run the screen made on its own from a run a person made", () => {
    expect(describe_("procedure_run", { procedureId: "p", phase: "run" }).key).toBe("audit.actions.procedureRun");
    expect(describe_("procedure_run", { procedureId: "p", phase: "clean-up" }).key).toBe(
      "audit.actions.procedureCleanUpRun",
    );
    expect(describe_("procedure_run", { procedureId: "p", phase: "run", automatic: true }).key).toBe(
      "audit.actions.procedureRunAutomatic",
    );
  });

  it("name the kind of procedure, and a restore accepted as impossible", () => {
    expect(describe_("procedure_planned", { kind: "activate" })).toEqual({
      key: "audit.actions.procedurePlanned",
      values: { kind: "kind activate" },
    });
    expect(describe_("procedure_planned", { kind: "deactivate", restoreRiskAccepted: true }).key).toBe(
      "audit.actions.procedurePlannedRiskAccepted",
    );
    expect(describe_("procedure_finished", { kind: "install-agent" }).values).toEqual({ kind: "kind install-agent" });
    expect(describe_("procedure_planned", { kind: "restore", target: "2026-12-20T09:30:00.000Z" })).toEqual({
      key: "audit.actions.procedurePlannedTarget",
      values: { kind: "kind restore", date: "at 2026-12-20T09:30:00.000Z" },
    });
    expect(
      describe_("procedure_planned", {
        kind: "update-agent",
        from: "registry.test/pitrus/agent:1.2.0@sha256:0123",
        to: "registry.test/pitrus/agent:1.3.0@sha256:4567",
      }),
    ).toEqual({
      key: "audit.actions.procedurePlannedVersions",
      values: { kind: "kind update-agent", from: "1.2.0", to: "1.3.0" },
    });
    expect(describe_("procedure_cleaned_up", { kind: "activate" }).key).toBe("audit.actions.procedureCleanedUp");
    expect(describe_("signing_key_handed_over", { expiresAt: "2026-12-20T10:15:00.000Z" }).values).toEqual({
      date: "at 2026-12-20T10:15:00.000Z",
    });
  });

  it("tell the keys a browser remembered from the keys a passkey opened, and the level chosen", () => {
    expect(describe_("keys_unlocked").key).toBe("audit.actions.keysUnlocked");
    expect(describe_("keys_unlocked", { remembered: true }).key).toBe("audit.actions.keysReopened");
    expect(describe_("key_opening_changed", { level: "simple", duration: "one_day" }).key).toBe(
      "audit.actions.keyOpeningSimple",
    );
    expect(describe_("key_opening_changed", { level: "strict" }).key).toBe("audit.actions.keyOpeningStrict");
  });

  it("say who matched an agent with its server: its name, or the person", () => {
    expect(describe_("agent_server_matched", { agentId: "agent-a", automatic: true }).key).toBe(
      "audit.actions.agentServerMatchedAutomatic",
    );
    expect(describe_("agent_server_matched", { agentId: "agent-a" }).key).toBe("audit.actions.agentServerMatched");
  });

  it("describe every action of the procedures and of the updates", () => {
    for (const action of [
      "procedure_planned",
      "procedure_run",
      "procedure_blocked",
      "procedure_finished",
      "procedure_cleaned_up",
      "procedure_secret_shown",
      "procedure_step_reported",
      "signing_key_handed_over",
      "main_password_handed_over",
      "agent_server_matched",
      "agent_server_renamed",
      "database_renamed",
      "agent_server_names_unread",
      "chain_keys_handed_over",
      "restored_database_kept",
      "update_started",
      "update_failed",
    ]) {
      expect(describe_(action).key, action).not.toBe("audit.actions.unknown");
    }
  });
});

describe("the audit log's entries of the storage", () => {
  it("name the database whose kept duration changed, and its days", () => {
    expect(describe_("database_retention_changed", { databaseId: "d", name: "orders", keepDays: 12 })).toEqual({
      key: "audit.actions.databaseRetentionChanged",
      values: { name: "orders", days: 12 },
    });
    expect(describe_("database_retention_changed", { databaseId: "d", name: "orders", keepDays: 1 }).key).toBe(
      "audit.actions.databaseRetentionOneDay",
    );
    expect(describe_("database_retention_changed", { databaseId: "d", name: "orders", keepDays: null })).toEqual({
      key: "audit.actions.databaseRetentionGeneral",
      values: { name: "orders" },
    });
  });

  it("say that the names were typed to let Pitrus delete more, never the names", () => {
    expect(describe_("storage_changed", { retention: "pitrus_deletes" }).key).toBe(
      "audit.actions.storageChangedPitrusDeletes",
    );
    expect(describe_("storage_changed", { retention: "pitrus_deletes", namesConfirmed: true })).toEqual({
      key: "audit.actions.storageChangedPitrusDeletesConfirmed",
      values: {},
    });
  });
});
