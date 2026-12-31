// What the audit log records. Each action has its own details, made of closed values only: no free text, and never
// a secret (setup token, recovery code, session, invitation token, WebAuthn challenge). The web interface
// translates each action name; a new action needs its translations there.

import type { KeyOpeningDuration } from "../keys/key-opening.js";

/** `password_totp`: with a password and its TOTP code (docs/adr/0057). */
export type SignInMethod = "passkey" | "password" | "password_totp" | "recovery_code";
/** What opens an account key: a passkey's PRF output, or a passphrase (docs/adr/0011). */
export type UnlockMethod = "passkey" | "passphrase";
export type PlatformAccessMode = "sealed" | "disposable" | "manual";
export type RetentionMode = "lifecycle_rules" | "pitrus_deletes" | "keep_everything";
export type AlertFormat = "discord" | "slack" | "json";

export interface AuditDetailsByAction {
  /** An account was created, with the setup token (the first one) or an invitation link. */
  account_created: { readonly via: "setup_token" | "invitation" };
  /** Someone tried to create the first account with a wrong setup token. */
  setup_refused: Record<string, never>;
  signed_in: { readonly method: SignInMethod; readonly recoveryCodesLeft?: number };
  sign_in_failed: { readonly method: SignInMethod };
  signed_out: Record<string, never>;
  invitation_created: { readonly expiresAt: string };
  passkey_added: Record<string, never>;
  /** The first recovery codes of the account, made for its rescue file. */
  recovery_codes_created: Record<string, never>;
  recovery_codes_replaced: Record<string, never>;
  passkey_removed: Record<string, never>;
  /** An administrator created the account key that the secrets are sealed to, opened by this method. */
  account_key_created: { readonly method: UnlockMethod };
  unlock_method_added: { readonly method: UnlockMethod };
  unlock_method_removed: { readonly method: UnlockMethod };
  /** An administrator replaced an account key they could no longer open, and lost their copies of the secrets. */
  account_key_reset: Record<string, never>;
  /** An administrator got back what the master key of their rescue file opens: the backups, and these agents' keys. */
  account_recovered: { readonly agents: number };
  passphrase_changed: Record<string, never>;
  /** An administrator may now sign in with a password (docs/adr/0057). */
  password_set: Record<string, never>;
  password_changed: Record<string, never>;
  /** Their password no longer signs in; `keptForBackups`: it stays the passphrase of their keys, which only it opens. */
  password_removed: { readonly keptForBackups: boolean };
  /** `replaced`: the application of another phone took over. */
  totp_turned_on: { readonly replaced: boolean };
  totp_turned_off: Record<string, never>;
  /**
   * An administrator received the sealed keys, to open them in the browser: after a passkey confirmed, or `remembered`,
   * on the signature of a browser that remembers the account key (docs/adr/0054).
   */
  keys_unlocked: { readonly remembered?: true };
  master_key_created: { readonly kept: boolean };
  /** Pitrus now keeps the master key sealed, or no longer does. */
  master_key_kept: { readonly kept: boolean };
  /** An administrator sealed secrets for another one, named here as at that time. */
  keys_shared: { readonly withAccountId: string; readonly withAccountName: string };
  /** An administrator removed another's account, named here as at that time. */
  account_removed: { readonly removedAccountId: string; readonly removedAccountName: string };
  platform_access_changed: { readonly mode: PlatformAccessMode; readonly panelUrl: string | null };
  platform_key_sealed: Record<string, never>;
  platform_key_handed_over: { readonly mode: "sealed" | "disposable"; readonly expiresAt: string };
  platform_key_released: Record<string, never>;
  storage_changed: {
    readonly retention: RetentionMode;
    /** The kept duration, in days; absent from the entries written before it existed. */
    readonly keepDays?: number;
    readonly endpoint: string;
    readonly bucket: string;
    readonly prefix: string;
    readonly accessKeyId: string;
  };
  /** A database got a kept duration of its own, in days, or follows the general one again (docs/adr/0063). */
  database_retention_changed: {
    readonly databaseId: string;
    /** The name of the database as at that time. */
    readonly name: string;
    readonly keepDays: number | null;
    /** That its name was typed to confirm, as Pitrus deletes and it would lose backups (docs/adr/0035). */
    readonly namesConfirmed?: true;
  };
  alert_channel_changed: { readonly format: AlertFormat };
  /** How often Pitrus asks for the keys, and for how long a browser remembers them (docs/adr/0054). */
  key_opening_changed:
    { readonly level: "strict" } | { readonly level: "simple"; readonly duration: KeyOpeningDuration };
  /** An administrator certified the key that signs the tool backups, named by its identifier (docs/adr/0032). */
  tool_backup_certified: { readonly interface: string };
  /**
   * A restore elsewhere retired this interface (docs/adr/0032): the server made itself a new interface key, named by its
   * identifier, which waits for its certificate.
   */
  tool_backup_rekeyed: { readonly retired: string; readonly interface: string };
  /** The tool data was restored from a tool backup, named by its identifier and the time it was taken. */
  tool_restored: { readonly backup: string; readonly created: string };
  /** The heartbeat address of an agent was set or cleared; never the address, which is a secret. */
  heartbeat_address_changed: { readonly agentId: string; readonly set: boolean };
  /** An agent's own key of the object storage was set or cleared (docs/adr/0035): its identifier, never its secret. */
  agent_storage_key_changed: { readonly agentId: string; readonly accessKeyId: string | null };
  /**
   * A procedure was planned on an agent (docs/adr/0027); the person accepted that a restore would not be possible. A
   * restore names the minute it restores to, in UTC (docs/adr/0033). A switchover, a check of a copy back and a discard
   * name the restored copy; a copy back, its check and whether it copies again; a repoint, the identifier the copy takes
   * and whether the original is stopped (docs/adr/0037).
   */
  procedure_planned: {
    readonly procedureId: string;
    readonly kind: ProcedureKind;
    readonly agentId: string;
    readonly databaseId?: string;
    readonly restoreRiskAccepted?: true;
    readonly target?: string;
    readonly restoredId?: string;
    readonly working?: true;
    readonly checkProcedure?: string;
    readonly copyAgain?: true;
    readonly copyId?: string;
    readonly stopOriginal?: boolean;
    /** For the update of an agent, the image it ran and the one it is to run (docs/adr/0059). */
    readonly from?: string;
    readonly to?: string;
  };
  /** The person typed the original's name to confirm a switchover, having read its warnings. */
  procedure_confirmed: { readonly procedureId: string; readonly kind: ProcedureKind };
  /**
   * A procedure ran, or cleaned up; `automatic` when the screen ran it again on its own once its wait was over, with
   * the keys of the session of the account named.
   */
  procedure_run: { readonly procedureId: string; readonly phase: "run" | "clean-up"; readonly automatic?: true };
  procedure_blocked: { readonly procedureId: string; readonly step: string; readonly reason: string };
  procedure_finished: { readonly procedureId: string; readonly kind: ProcedureKind };
  procedure_cleaned_up: { readonly procedureId: string; readonly kind: ProcedureKind };
  /** In manual mode, a secret of an instruction was shown to the person, never written here. */
  procedure_secret_shown: { readonly procedureId: string; readonly step: string };
  procedure_step_reported: { readonly procedureId: string; readonly step: string };
  /**
   * An agent was matched with its server under the reference the platform gives it, or under the name it now shows
   * (docs/adr/0027): `automatic` when its name pointed at one server, else the person said which server it is.
   */
  agent_server_matched: { readonly agentId: string; readonly automatic?: true };
  /** The platform now shows an agent's server under another name: the agent follows it. */
  agent_server_renamed: { readonly agentId: string };
  /** An administrator renamed a protected database on the platform, its two names given as at that time (docs/adr/0056). */
  database_renamed: { readonly databaseId: string; readonly from: string; readonly to: string };
  /**
   * The installation went to manual mode without the names of the servers read again: the platform did not answer, or
   * refused the key. The agents keep the names the last procedure with a key left them.
   */
  agent_server_names_unread: { readonly reason: string };
  /** The signing keys of agents were sealed to the master key, so that the rescue file gives them back. */
  rescue_copies_added: { readonly agents: number };
  /** The signing key of an agent was handed over for a while, in memory. */
  signing_key_handed_over: { readonly agentId: string; readonly expiresAt: string };
  main_password_handed_over: { readonly databaseId: string };
  /** The keys of the chains a restore reads, opened in the browser, were handed over for a while, in memory. */
  chain_keys_handed_over: { readonly procedureId: string; readonly chains: number; readonly expiresAt: string };
  /** The date until which Pitrus proposes to keep a restored copy was moved; nothing is deleted by it. */
  restored_database_kept: { readonly procedureId: string; readonly keepUntil: string };
  /** An administrator had the platform run a newer version of Pitrus in the place of this one (docs/adr/0058). */
  update_started: { readonly from: string; readonly to: string };
  /** The version asked for did not take the place of this one, which still runs. */
  update_failed: { readonly to: string };
}

/** The procedures the audit log names. */
export type ProcedureKind =
  | "install-agent"
  | "update-agent"
  | "activate"
  | "deactivate"
  | "restore"
  | "discard"
  | "copy-back-check"
  | "copy-back"
  | "repoint";

export type AuditAction = keyof AuditDetailsByAction;
export type AuditDetails = AuditDetailsByAction[AuditAction];

export const AUDIT_ACTIONS = [
  "account_created",
  "setup_refused",
  "signed_in",
  "sign_in_failed",
  "signed_out",
  "invitation_created",
  "passkey_added",
  "recovery_codes_created",
  "recovery_codes_replaced",
  "passkey_removed",
  "account_key_created",
  "unlock_method_added",
  "unlock_method_removed",
  "account_key_reset",
  "passphrase_changed",
  "password_set",
  "password_changed",
  "password_removed",
  "totp_turned_on",
  "totp_turned_off",
  "keys_unlocked",
  "master_key_created",
  "master_key_kept",
  "keys_shared",
  "account_removed",
  "platform_access_changed",
  "platform_key_sealed",
  "platform_key_handed_over",
  "platform_key_released",
  "storage_changed",
  "database_retention_changed",
  "alert_channel_changed",
  "key_opening_changed",
  "tool_backup_certified",
  "tool_backup_rekeyed",
  "tool_restored",
  "heartbeat_address_changed",
  "agent_storage_key_changed",
  "procedure_planned",
  "procedure_confirmed",
  "procedure_run",
  "procedure_blocked",
  "procedure_finished",
  "procedure_cleaned_up",
  "procedure_secret_shown",
  "procedure_step_reported",
  "agent_server_matched",
  "agent_server_renamed",
  "database_renamed",
  "agent_server_names_unread",
  "rescue_copies_added",
  "signing_key_handed_over",
  "main_password_handed_over",
  "chain_keys_handed_over",
  "restored_database_kept",
  "update_started",
  "update_failed",
] as const satisfies readonly AuditAction[];

/** The kinds of action the audit log is filtered by: sign-ins, accounts, keys, procedures, settings. */
export const AUDIT_KINDS = ["sign-ins", "accounts", "keys", "procedures", "settings"] as const;
export type AuditKind = (typeof AUDIT_KINDS)[number];

/** The kind of each action, which the filter of the audit log reads; a new action takes one here. */
export const AUDIT_KIND_OF = {
  signed_in: "sign-ins",
  sign_in_failed: "sign-ins",
  signed_out: "sign-ins",
  account_created: "accounts",
  setup_refused: "accounts",
  invitation_created: "accounts",
  passkey_added: "accounts",
  recovery_codes_created: "accounts",
  recovery_codes_replaced: "accounts",
  passkey_removed: "accounts",
  account_removed: "accounts",
  account_key_created: "keys",
  unlock_method_added: "keys",
  unlock_method_removed: "keys",
  account_key_reset: "keys",
  account_recovered: "keys",
  passphrase_changed: "keys",
  password_set: "accounts",
  password_changed: "accounts",
  password_removed: "accounts",
  totp_turned_on: "accounts",
  totp_turned_off: "accounts",
  keys_unlocked: "keys",
  master_key_created: "keys",
  master_key_kept: "keys",
  keys_shared: "keys",
  platform_key_sealed: "keys",
  platform_key_handed_over: "keys",
  platform_key_released: "keys",
  tool_backup_certified: "keys",
  tool_backup_rekeyed: "keys",
  rescue_copies_added: "keys",
  signing_key_handed_over: "keys",
  main_password_handed_over: "keys",
  chain_keys_handed_over: "keys",
  procedure_planned: "procedures",
  procedure_confirmed: "procedures",
  procedure_run: "procedures",
  procedure_blocked: "procedures",
  procedure_finished: "procedures",
  procedure_cleaned_up: "procedures",
  procedure_secret_shown: "procedures",
  procedure_step_reported: "procedures",
  restored_database_kept: "procedures",
  agent_server_matched: "procedures",
  agent_server_renamed: "procedures",
  database_renamed: "procedures",
  platform_access_changed: "settings",
  storage_changed: "settings",
  database_retention_changed: "settings",
  alert_channel_changed: "settings",
  key_opening_changed: "settings",
  tool_restored: "settings",
  heartbeat_address_changed: "settings",
  agent_storage_key_changed: "settings",
  agent_server_names_unread: "settings",
  update_started: "settings",
  update_failed: "settings",
} as const satisfies Record<AuditAction, AuditKind>;

/** The actions of a kind. */
export function actionsOf(kind: AuditKind): AuditAction[] {
  return (Object.keys(AUDIT_KIND_OF) as AuditAction[]).filter((action) => AUDIT_KIND_OF[action] === kind);
}
