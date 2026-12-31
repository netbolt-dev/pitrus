import { imageVersion } from "./agent-version.js";
import type { AuditEntry } from "./api.js";
import type { MessageKey } from "./i18n/messages.js";

/** The text of an entry of the audit log: its key and its values. Actions are those of the server (audit-actions.ts). */
export function describeEntry(
  entry: AuditEntry,
  dateTime: (iso: string) => string,
  procedureKind: (kind: unknown) => string,
): { key: MessageKey; values: Record<string, string | number> } {
  const details = entry.details;
  switch (entry.action) {
    case "account_created":
      return {
        key:
          details.via === "invitation"
            ? "audit.actions.accountCreatedInvitation"
            : "audit.actions.accountCreatedSetupToken",
        values: {},
      };
    case "setup_refused":
      return { key: "audit.actions.setupRefused", values: {} };
    case "signed_in":
      return details.method === "recovery_code"
        ? {
            key: "audit.actions.signedInRecoveryCode",
            values: { count: typeof details.recoveryCodesLeft === "number" ? details.recoveryCodesLeft : 0 },
          }
        : {
            key:
              details.method === "password_totp"
                ? "audit.actions.signedInPasswordTotp"
                : details.method === "password"
                  ? "audit.actions.signedInPassword"
                  : "audit.actions.signedInPasskey",
            values: {},
          };
    case "sign_in_failed":
      return {
        key:
          details.method === "recovery_code"
            ? "audit.actions.signInFailedRecoveryCode"
            : details.method === "password_totp"
              ? "audit.actions.signInFailedTotp"
              : details.method === "password"
                ? "audit.actions.signInFailedPassword"
                : "audit.actions.signInFailedPasskey",
        values: {},
      };
    case "signed_out":
      return { key: "audit.actions.signedOut", values: {} };
    case "invitation_created":
      return {
        key: "audit.actions.invitationCreated",
        values: { date: typeof details.expiresAt === "string" ? dateTime(details.expiresAt) : "" },
      };
    case "passkey_added":
      return { key: "audit.actions.passkeyAdded", values: {} };
    case "account_recovered":
      return { key: "audit.actions.accountRecovered", values: {} };
    case "recovery_codes_created":
      return { key: "audit.actions.recoveryCodesCreated", values: {} };
    case "recovery_codes_replaced":
      return { key: "audit.actions.recoveryCodesReplaced", values: {} };
    case "passkey_removed":
      return { key: "audit.actions.passkeyRemoved", values: {} };
    case "account_key_created":
      return {
        key:
          details.method === "passphrase"
            ? "audit.actions.accountKeyCreatedPassphrase"
            : "audit.actions.accountKeyCreatedPasskey",
        values: {},
      };
    case "unlock_method_added":
      return {
        key:
          details.method === "passphrase"
            ? "audit.actions.unlockMethodAddedPassphrase"
            : "audit.actions.unlockMethodAddedPasskey",
        values: {},
      };
    case "unlock_method_removed":
      return {
        key:
          details.method === "passphrase"
            ? "audit.actions.unlockMethodRemovedPassphrase"
            : "audit.actions.unlockMethodRemovedPasskey",
        values: {},
      };
    case "account_key_reset":
      return { key: "audit.actions.accountKeyReset", values: {} };
    case "passphrase_changed":
      return { key: "audit.actions.passphraseChanged", values: {} };
    case "password_set":
      return { key: "audit.actions.passwordSet", values: {} };
    case "password_changed":
      return { key: "audit.actions.passwordChanged", values: {} };
    case "password_removed":
      return {
        key:
          details.keptForBackups === true
            ? "audit.actions.passwordRemovedKeptForBackups"
            : "audit.actions.passwordRemoved",
        values: {},
      };
    case "totp_turned_on":
      return {
        key: details.replaced === true ? "audit.actions.totpReplaced" : "audit.actions.totpTurnedOn",
        values: {},
      };
    case "totp_turned_off":
      return { key: "audit.actions.totpTurnedOff", values: {} };
    case "keys_unlocked":
      return {
        key: details.remembered === true ? "audit.actions.keysReopened" : "audit.actions.keysUnlocked",
        values: {},
      };
    case "master_key_created":
      return {
        key: details.kept === true ? "audit.actions.masterKeyCreatedKept" : "audit.actions.masterKeyCreatedNotKept",
        values: {},
      };
    case "master_key_kept":
      return {
        key: details.kept === true ? "audit.actions.masterKeyKept" : "audit.actions.masterKeyNotKept",
        values: {},
      };
    case "keys_shared":
      return {
        key: "audit.actions.keysShared",
        values: { name: typeof details.withAccountName === "string" ? details.withAccountName : "" },
      };
    case "account_removed":
      return {
        key: "audit.actions.accountRemoved",
        values: { name: typeof details.removedAccountName === "string" ? details.removedAccountName : "" },
      };
    case "platform_access_changed":
      return {
        key:
          details.mode === "sealed"
            ? "audit.actions.platformAccessSealed"
            : details.mode === "disposable"
              ? "audit.actions.platformAccessDisposable"
              : "audit.actions.platformAccessManual",
        values: {},
      };
    case "platform_key_sealed":
      return { key: "audit.actions.platformKeySealed", values: {} };
    case "platform_key_handed_over":
      return {
        key: "audit.actions.platformKeyHandedOver",
        values: { date: typeof details.expiresAt === "string" ? dateTime(details.expiresAt) : "" },
      };
    case "platform_key_released":
      return { key: "audit.actions.platformKeyReleased", values: {} };
    case "storage_changed":
      return {
        key:
          details.retention === "pitrus_deletes"
            ? // The names typed to confirm are never kept: the entry says only that they were (docs/adr/0035).
              details.namesConfirmed === true
              ? "audit.actions.storageChangedPitrusDeletesConfirmed"
              : "audit.actions.storageChangedPitrusDeletes"
            : details.retention === "keep_everything"
              ? "audit.actions.storageChangedKeepEverything"
              : "audit.actions.storageChangedLifecycleRules",
        values: {},
      };
    case "database_retention_changed": {
      const name = typeof details.name === "string" ? details.name : "";
      return typeof details.keepDays === "number"
        ? {
            key:
              details.keepDays === 1
                ? "audit.actions.databaseRetentionOneDay"
                : "audit.actions.databaseRetentionChanged",
            values: { name, days: details.keepDays },
          }
        : { key: "audit.actions.databaseRetentionGeneral", values: { name } };
    }
    case "key_opening_changed":
      return {
        key: details.level === "simple" ? "audit.actions.keyOpeningSimple" : "audit.actions.keyOpeningStrict",
        values: {},
      };
    case "alert_channel_changed":
      return { key: "audit.actions.alertChannelChanged", values: {} };
    case "tool_backup_certified":
      return { key: "audit.actions.toolBackupCertified", values: {} };
    case "tool_backup_rekeyed":
      return { key: "audit.actions.toolBackupRekeyed", values: {} };
    case "tool_restored":
      return {
        key: "audit.actions.toolRestored",
        values: { date: typeof details.created === "string" ? dateTime(details.created) : "" },
      };
    case "heartbeat_address_changed":
      return {
        key: details.set === true ? "audit.actions.heartbeatAddressSet" : "audit.actions.heartbeatAddressRemoved",
        values: {},
      };
    case "agent_storage_key_changed":
      return typeof details.accessKeyId === "string"
        ? { key: "audit.actions.agentStorageKeySet", values: { key: details.accessKeyId } }
        : { key: "audit.actions.agentStorageKeyRemoved", values: {} };
    case "procedure_planned":
      if (typeof details.target === "string") {
        return {
          key: "audit.actions.procedurePlannedTarget",
          values: { kind: procedureKind(details.kind), date: dateTime(details.target) },
        };
      }
      if (typeof details.from === "string" && typeof details.to === "string") {
        return {
          key: "audit.actions.procedurePlannedVersions",
          values: {
            kind: procedureKind(details.kind),
            from: imageVersion(details.from),
            to: imageVersion(details.to),
          },
        };
      }
      return {
        key:
          details.restoreRiskAccepted === true
            ? "audit.actions.procedurePlannedRiskAccepted"
            : "audit.actions.procedurePlanned",
        values: { kind: procedureKind(details.kind) },
      };
    case "procedure_confirmed":
      return { key: "audit.actions.procedureConfirmed", values: { kind: procedureKind(details.kind) } };
    case "procedure_run":
      return {
        key:
          details.automatic === true
            ? "audit.actions.procedureRunAutomatic"
            : details.phase === "clean-up"
              ? "audit.actions.procedureCleanUpRun"
              : "audit.actions.procedureRun",
        values: {},
      };
    case "procedure_blocked":
      return { key: "audit.actions.procedureBlocked", values: {} };
    case "procedure_finished":
      return { key: "audit.actions.procedureFinished", values: { kind: procedureKind(details.kind) } };
    case "procedure_cleaned_up":
      return { key: "audit.actions.procedureCleanedUp", values: { kind: procedureKind(details.kind) } };
    case "procedure_secret_shown":
      return { key: "audit.actions.procedureSecretShown", values: {} };
    case "procedure_step_reported":
      return { key: "audit.actions.procedureStepReported", values: {} };
    case "rescue_copies_added":
      return {
        key: "audit.actions.rescueCopiesAdded",
        values: { agents: typeof details.agents === "number" ? details.agents : 0 },
      };
    case "signing_key_handed_over":
      return {
        key: "audit.actions.signingKeyHandedOver",
        values: { date: typeof details.expiresAt === "string" ? dateTime(details.expiresAt) : "" },
      };
    case "agent_server_matched":
      return {
        key:
          details.automatic === true ? "audit.actions.agentServerMatchedAutomatic" : "audit.actions.agentServerMatched",
        values: {},
      };
    case "agent_server_names_unread":
      return { key: "audit.actions.agentServerNamesUnread", values: {} };
    case "agent_server_renamed":
      return { key: "audit.actions.agentServerRenamed", values: {} };
    case "update_started":
      return {
        key: "audit.actions.updateStarted",
        values: {
          from: typeof details.from === "string" ? details.from : "",
          to: typeof details.to === "string" ? details.to : "",
        },
      };
    case "update_failed":
      return {
        key: "audit.actions.updateFailed",
        values: { to: typeof details.to === "string" ? details.to : "" },
      };
    case "database_renamed":
      return {
        key: "audit.actions.databaseRenamed",
        values: {
          from: typeof details.from === "string" ? details.from : "",
          to: typeof details.to === "string" ? details.to : "",
        },
      };
    case "main_password_handed_over":
      return { key: "audit.actions.mainPasswordHandedOver", values: {} };
    case "chain_keys_handed_over":
      return {
        key: "audit.actions.chainKeysHandedOver",
        values: { date: typeof details.expiresAt === "string" ? dateTime(details.expiresAt) : "" },
      };
    case "restored_database_kept":
      return {
        key: "audit.actions.restoredDatabaseKept",
        values: { date: typeof details.keepUntil === "string" ? dateTime(details.keepUntil) : "" },
      };
    default:
      return { key: "audit.actions.unknown", values: { action: entry.action } };
  }
}

/** The actions that tell of a refusal: an entry of one shows a red mark. */
export const AUDIT_FAILURES: ReadonlySet<string> = new Set(["sign_in_failed", "setup_refused"]);

/** The local day of a time, as year-month-day: the group of an entry of the log. */
export function auditDay(iso: string): string {
  const time = new Date(iso);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${String(time.getFullYear())}-${pad(time.getMonth() + 1)}-${pad(time.getDate())}`;
}
