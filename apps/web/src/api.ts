// The API of the server. Errors come back as a code, which the interface translates (i18n, "errors").
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/browser";
import { shallowRef } from "vue";

import type { en } from "./i18n/en.js";
import { withoutPrfOutput } from "./keys/prf.js";
import type { SealedCopy } from "./keys/sealing.js";

export type ErrorCode = keyof (typeof en)["errors"];

export class ApiFailure extends Error {
  constructor(readonly code: ErrorCode) {
    super(code);
  }
}

const SERVER_CODES = new Set<string>([
  "invalid_request",
  "forbidden_origin",
  "not_signed_in",
  "session_ended",
  "setup_done",
  "setup_token_missing",
  "invalid_setup_token",
  "invalid_invitation",
  "ceremony_expired",
  "passkey_refused",
  "unknown_passkey",
  "invalid_recovery_code",
  "passkey_not_found",
  "last_passkey",
  "last_unlock_method",
  "account_key_missing",
  "account_key_exists",
  "master_key_missing",
  "master_key_exists",
  "own_copy_missing",
  "unknown_recipient",
  "possession_refused",
  "confirmation_required",
  "unlock_method_exists",
  "unlock_method_missing",
  "key_changed",
  "key_not_confirmed",
  "panel_address_missing",
  "nothing_to_share",
  "not_a_guarantor",
  "platform_key_not_used",
  "storage_secret_missing",
  "storage_unreachable",
  "certificate_refused",
  "restore_not_prepared",
  "tool_backup_not_found",
  "tool_backup_refused",
  "tool_backup_newer",
  "tool_backup_foreign",
  "outbound_address_refused",
  "outbound_address_in_clear",
  "account_not_found",
  "own_account",
  "name_mismatch",
  "last_administrator",
  "agent_not_found",
  "agent_image_missing",
  "agent_exists",
  "server_ambiguous",
  "server_question",
  "server_not_asked",
  "agent_server_unmatched",
  "database_ref_invalid",
  "agent_busy",
  "agent_not_installed",
  "invalid_certificate",
  "wrong_signing_key",
  "signing_key_needed",
  "platform_key_needed",
  "platform_access_missing",
  "platform_unreachable",
  "platform_rate_limited",
  "storage_missing",
  "manual_mode_not_supported",
  "database_not_found",
  "database_not_on_platform",
  "original_not_on_platform",
  "original_changed",
  "database_protected",
  "detached_database",
  "unsupported_version",
  "restore_risk_not_accepted",
  "procedure_not_found",
  "procedure_refused",
  "procedure_running",
  "procedure_finished",
  "procedure_cleaning_up",
  "procedure_past_agent",
  "deactivation_past_agent",
  "procedure_not_waiting",
  "manual_mode_only",
  "manual_details_needed",
  "main_password_needed",
  "main_password_unknown",
  "outside_window",
  "chain_keys_needed",
  "wrong_chain_key",
  "engine_mismatch",
  "unreadable_startup",
  "restored_not_found",
  "restored_busy",
  "chain_keys_not_needed",
  "confirmation_mismatch",
  "discard_started",
  "original_not_protected",
  "restored_not_on_platform",
  "check_not_finished",
  "check_unreadable",
  "databases_differ",
  "not_enough_space",
  "lock_table_too_small",
  "roles_missing",
  "tool_outdated",
  "add_on_versions_differ",
  "procedure_not_unconfirmed",
] satisfies ErrorCode[]);

function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && SERVER_CODES.has(value);
}

/** The header of a fresh confirmation, which every change of a key or of a setting with a secret carries. */
const CONFIRMATION_HEADER = "pitrus-confirmation";

/**
 * The error of the last change refused after its confirmation was used: the server spends a confirmation before it
 * reads the request, so trying again asks for the passkey again, which the message of that error says. No secret.
 */
export const spentConfirmation = shallowRef<ErrorCode>();
/** The procedure in progress that the last `agent_busy` named, which the message leads to. */
export const busyProcedure = shallowRef<string>();
/** The field of the request that the last `invalid_request` named, by its name in the request, which the form shows. */
export const refusedField = shallowRef<string>();

/** A request to the server; its error comes back as an {@link ApiFailure} with a code. */
export async function request<T>(
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
  confirmation?: string,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: {
        ...(body === undefined ? { accept: "application/json" } : { "content-type": "application/json" }),
        ...(confirmation === undefined ? {} : { [CONFIRMATION_HEADER]: confirmation }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiFailure("network");
  }
  if (response.status === 429) {
    throw new ApiFailure("too_many_attempts");
  }
  if (!response.ok) {
    const payload = (await response.json().catch(() => undefined)) as
      { code?: unknown; procedureId?: unknown; field?: unknown } | undefined;
    const code = isErrorCode(payload?.code) ? payload.code : "unexpected";
    if (code === "agent_busy") {
      busyProcedure.value = typeof payload?.procedureId === "string" ? payload.procedureId : undefined;
    }
    if (code === "invalid_request") {
      refusedField.value = typeof payload?.field === "string" ? payload.field : undefined;
    }
    if (confirmation !== undefined) {
      spentConfirmation.value = code;
    }
    throw new ApiFailure(code);
  }
  if (confirmation !== undefined) {
    spentConfirmation.value = undefined;
  }
  // A response without a body (204, or 202 for work that goes on in the background) gives nothing.
  const text = response.status === 204 ? "" : await response.text();
  return (text === "" ? undefined : JSON.parse(text)) as T;
}

/** An agent, as the screens show it: whether a heartbeat address is set, never the address. */
export interface AgentSummary {
  readonly id: string;
  readonly resourceName: string;
  /** The name of its server, empty for the platform's own server: shown through `useTexts().server`. */
  readonly serverName: string;
  readonly state: "installing" | "installed" | "retired";
  readonly image: string;
  readonly verifyingKey: string;
  readonly heartbeatSet: boolean;
  /** The identifier of the agent's own key of the storage, if it has one; never its secret. */
  readonly storageKey: string | null;
  readonly databases: number;
  readonly createdAt: string;
}

/** A protected database, as the screens show it. */
export interface DatabaseSummary {
  readonly id: string;
  readonly name: string;
  readonly engine: string;
  /** The name the screens show the engine by, before the version: "PostgreSQL". */
  readonly engineName: string;
  readonly version: string;
  readonly agentId: string;
  readonly serverName: string;
  readonly state: "activating" | "protected" | "deactivating" | "abandoned";
  readonly createdAt: string;
  /** The activation or deactivation under way. */
  readonly procedureId: string | null;
}

/** The release of the platform the key reaches, and whether this version of Pitrus was verified against it. */
export interface PlatformRelease {
  readonly name: string;
  readonly supported: boolean;
}

/** A database the platform key sees, with what Pitrus knows of it. */
export interface PlatformDatabase {
  readonly ref: string;
  readonly name: string;
  readonly engine: string;
  /** The name the screens show the engine by, before the version: "PostgreSQL". */
  readonly engineName: string;
  readonly image: string;
  readonly server: string;
  /** The name the platform shows its server by, or `null` for the platform's own server, which it shows unnamed. */
  readonly serverName: string | null;
  readonly place: readonly string[];
  readonly placeRef: string | null;
  readonly protection: { readonly id: string; readonly state: DatabaseSummary["state"] } | null;
  readonly agent: { readonly id: string; readonly state: AgentSummary["state"] } | null;
  /**
   * When no agent is known on the server, the agents installed earlier whose server the platform may now show under
   * another name: the person says whether it is one of theirs (docs/adr/0027).
   */
  readonly serverQuestion: readonly { readonly id: string; readonly serverName: string }[] | null;
  /** Two servers, or two agents, carry the server's name: no agent goes on it until the names differ. */
  readonly serverAmbiguous: boolean;
}

/** What protecting a database checks before anything. */
export interface DatabaseCheck extends PlatformDatabase {
  readonly versionHint: string | null;
  readonly supportedVersion: boolean | null;
  /** Why a restore would not be possible as things stand: the image the database runs, or how it starts. */
  readonly restoreRisk: "unreadable-image" | "unreadable-startup" | null;
  readonly detached: boolean;
  readonly mainPasswordKnown: boolean;
}

export type ProcedureState =
  | "ready"
  | "running"
  | "waiting"
  | "unconfirmed"
  | "blocked"
  | "awaiting-person"
  | "interrupted"
  | "finished"
  | "cleaning-up"
  | "cleaned-up";

/** The kinds of procedure. */
export type ProcedureKind =
  "install-agent" | "activate" | "deactivate" | "restore" | "discard" | "copy-back-check" | "copy-back" | "repoint";

/**
 * A warning of a switchover or of a discard, which the person reads before typing the name (docs/adr/0037): its kind,
 * which the interface translates, with its numbers and names. Times are in UTC, sizes in bytes, durations in seconds.
 */
export type Warning =
  | { readonly kind: "later-writes-lost"; readonly target: string }
  | { readonly kind: "writes-during-check-lost" }
  | { readonly kind: "copy-back-not-atomic" }
  | { readonly kind: "objects-removed"; readonly count: number; readonly shown: readonly RemovedObject[] }
  | { readonly kind: "clients-connected"; readonly sessions: readonly ConnectedSession[] }
  | {
      readonly kind: "copy-back-size";
      readonly databases: readonly CopiedDatabase[];
      readonly bytes: number;
      readonly logBoundBytes?: number;
    }
  | { readonly kind: "copy-back-by-database"; readonly databases: number }
  | { readonly kind: "databases-already-copied"; readonly databases: readonly string[] }
  | {
      readonly kind: "protection-gap";
      readonly databaseBytes: number;
      readonly logBoundBytes: number;
      readonly agentQueueBytes?: number;
      readonly uploadBytesPerSecond?: number;
      readonly fullBackupSeconds?: number;
    }
  | { readonly kind: "instance-kept" }
  | { readonly kind: "original-abandoned" }
  | { readonly kind: "working-database" }
  | { readonly kind: "settings-given-back" }
  | {
      readonly kind: "kept-off-for-good";
      readonly secretCommands: readonly string[];
      readonly leftOutVariables: readonly string[];
      readonly subscriptions: readonly { readonly database: string; readonly subscription: string }[];
    }
  | { readonly kind: "first-backup-pending"; readonly fullBackupSeconds?: number }
  | { readonly kind: "original-stopped" }
  | { readonly kind: "original-kept-running" };

/** A database a copy back replaces, its size in the copy and in the original. */
export interface CopiedDatabase {
  readonly name: string;
  readonly restoredBytes: number;
  readonly originalBytes: number;
}

/** An object of the original the copy does not have, which a copy back removes: in the engine's words. */
export interface RemovedObject {
  readonly database: string;
  readonly kind: string;
  readonly name: string;
}

/** A client connected to the original. */
export interface ConnectedSession {
  readonly database: string;
  readonly account: string;
  readonly application: string;
  readonly client: string;
}

/** What the check of a copy back found (docs/adr/0029): names, sizes and counts. */
export interface CopyBackCheck {
  readonly databases: readonly CopiedDatabase[];
  readonly alreadyCopied: readonly string[];
  readonly missingRoles: readonly string[];
  /** The tool of the original's image that a copy back refuses to run, with the release from which it does. */
  readonly outdatedTool?: { readonly name: string; readonly release: string; readonly needed: string };
  /** The add-on a copy back loads only at the version the original's image creates, where it is of another. */
  readonly addOnVersions?: {
    readonly name: string;
    readonly created?: string;
    readonly update: string;
    readonly databases: readonly { readonly name: string; readonly restored: string; readonly original?: string }[];
  };
  readonly onlyRestored: readonly string[];
  readonly onlyOriginal: readonly string[];
  readonly removed: readonly RemovedObject[];
  readonly removedCount: number;
  readonly sessions: readonly ConnectedSession[];
  readonly space: { readonly freeBytes?: number; readonly neededBytes: number };
  readonly locks: { readonly needed: number; readonly available: number };
  readonly logBoundBytes?: number;
}

/** What a person is asked to do by hand in a switchover, outside the platform: their applications. */
export type PersonAction =
  | { readonly kind: "stop-applications"; readonly database: string }
  | { readonly kind: "restart-applications"; readonly database: string }
  | { readonly kind: "repoint-applications"; readonly from: string; readonly host: string; readonly port: number };

/** A procedure, as the server keeps it: its state, the steps done, and what it waits for. */
export interface ProcedureView {
  readonly id: string;
  readonly kind: ProcedureKind;
  readonly agentId: string;
  readonly databaseId: string | null;
  readonly state: ProcedureState;
  readonly detail: {
    readonly step?: string;
    readonly reason?: string;
    /** For a blocked step: the resource in cause, by the name the platform shows it, when the platform knows it. */
    readonly resource?: string;
    readonly notices?: readonly string[];
    readonly code?: string;
    /** Whether the procedure stopped running or cleaning up. */
    readonly phase?: "run" | "clean-up";
    /** Why an interrupted procedure stopped: the kind of its error, or `ServerStopped`. */
    readonly error?: string;
    /** For a switchover that waits for its confirmation: the name to type, and the warnings to read first. */
    readonly expected?: string;
    readonly warnings?: readonly Warning[];
    /** For the check of a copy back: what it found, once its logs were read. */
    readonly check?: CopyBackCheck;
  } | null;
  readonly finished: readonly {
    readonly id: string;
    readonly skipped?: boolean;
    /** Objects a deletion left in the bucket, its key refused it, for a rule of the bucket to expire. */
    readonly left?: boolean;
    /** What the engine noted of the database at that step, without stopping the procedure. */
    readonly notes?: readonly DatabaseNote[];
  }[];
  readonly steps: readonly string[];
  readonly pending: ShownRequest | null;
  /** For a restore, a discard, and the check of a copy back or a switchover: the copy. */
  readonly restored: RestoredDatabase | null;
  /** For a restore: whether the run needs the chain keys, and whether this session handed them over. */
  readonly chainKeys: { readonly needed: boolean; readonly held: boolean } | null;
  /** The account that planned it, by its name now; `null` once the account is removed. */
  readonly createdBy: { readonly id: string; readonly name: string } | null;
  /**
   * What it is about: the database it acts on (the original, for a copy), `null` for an agent's installation or a
   * database since forgotten; the name of its server, `null` for the platform's own, shown through `useTexts().server`.
   */
  readonly subject: { readonly database: string | null; readonly server: string | null };
  readonly createdAt: string;
  readonly updatedAt: string;
  /** When it finished, or its clean-up did, in UTC; `null` while unfinished, or if it ended before this was kept. */
  readonly finishedAt: string | null;
}

/** A table of a restored copy, with its rows when the engine could count them. */
export interface RestoredTable {
  readonly database: string;
  readonly schema: string;
  readonly table: string;
  readonly rows?: number;
}

/** What a restore found in its copy once open: its tables, and what the copy left out of the original. */
export interface RestoreSummary {
  readonly tables: readonly RestoredTable[];
  /** The tables past those kept, which the summary only counts. */
  readonly moreTables: number;
  /** Whether the logs read lost the start or the end of the summary: what it says may be wrong, or lack something. */
  readonly partial: boolean;
  /** The subscriptions past those listed, which the summary only counts. */
  readonly moreSubscriptions: number;
  /** The settings the copy was started without, and the value the original had. */
  readonly keptOff: readonly { readonly setting: string; readonly value: string }[];
  /** The settings that ran a command holding a secret, left out. */
  readonly secretCommands: readonly string[];
  /** The variables of the original's environment left out of the copy. */
  readonly leftOutVariables: readonly string[];
  /** The subscriptions of the copy, left disabled. */
  readonly subscriptions: readonly { readonly database: string; readonly subscription: string }[];
}

/** A copy of a protected database, restored next to it to a minute (UTC). */
export interface RestoredDatabase {
  readonly id: string;
  readonly databaseId: string;
  readonly databaseName: string;
  readonly name: string;
  readonly target: string;
  readonly image: string | null;
  readonly state: "restoring" | "restored" | "repointing" | "working" | "discarding" | "discarded";
  readonly summary: RestoreSummary | null;
  /** Until when Pitrus proposes to keep it: nothing is deleted at that date. */
  readonly keepUntil: string | null;
  readonly createdAt: string;
  /** The name of the server it runs on, its original's; `null` for the platform's own server. */
  readonly server: string | null;
  /** Since when the applications use it, for a working database. */
  readonly workingSince: string | null;
  /** The discard of the copy, under way or done. */
  readonly discard: string | null;
  /** The check of a copy back, the copy back or the repoint under way on the copy. */
  readonly switchover: { readonly id: string; readonly kind: ProcedureKind } | null;
}

/** What the person reads on the platform's screens in manual mode, of a database to protect: nothing secret. */
export interface ManualDetails {
  readonly ref: string;
  readonly name: string;
  readonly image: string;
  readonly server: string;
  readonly placeRef: string | null;
  readonly host: string;
  readonly port: number;
  readonly mainUser: string;
  readonly dataPath: string;
  readonly dataVolumes: readonly string[];
  readonly command: readonly string[] | null;
  readonly arguments: readonly string[];
  readonly onPlatformNetwork: boolean;
}

/** In manual mode, the step the procedure waits for the person to apply and report: secrets are named only. */
export type ShownRequest =
  | {
      readonly kind: "apply";
      readonly step: string;
      readonly message: string;
      readonly values: readonly { readonly name: string; readonly value?: string; readonly secret?: true }[];
      readonly files: readonly {
        readonly index: number;
        readonly name: string;
        readonly content?: string;
        readonly secret?: true;
      }[];
      readonly asks: readonly string[];
      readonly check?: { readonly task: string; readonly notes: readonly string[] };
      readonly resumed: boolean;
    }
  | {
      readonly kind: "act";
      readonly step: string;
      readonly action: PersonAction;
      /** For the stop of the applications of a copy back: the clients its check found connected to the original. */
      readonly connected?: readonly ConnectedSession[];
    }
  /** Facts of a database that no earlier step gave, which the person reads on the platform's screens. */
  | { readonly kind: "tell"; readonly step: string; readonly facts: readonly string[] };

/** What the person reports of a step applied by hand. */
/** Something noted of a database without stopping a procedure, shown with its remedy. */
export interface DatabaseNote {
  readonly code: "secret-command-in-file";
  readonly setting: string;
}

export interface ManualReport {
  readonly outcome: Record<string, unknown>;
  readonly answer?: boolean;
  readonly failed?: boolean;
  readonly notes?: readonly string[];
  /**
   * For the step that opens a restored copy, the logs of its summary task; for the check of a copy back, those of its
   * check task: the server reads them.
   */
  readonly summary?: string;
}

/** What an agent's installation sends: the key made in the browser, certified, and sealed for the administrators. */
export interface AgentInstallation {
  readonly agentId: string;
  readonly server: string;
  readonly serverName: string;
  readonly placeRef: string | null;
  readonly verifyingKey: string;
  readonly certificate: string;
  readonly sealedCopies: Record<string, string>;
  readonly heartbeatUrl: string | null;
  /** The person said the server is none of those the question named. */
  readonly otherServer?: boolean;
}

/** What a removed administrator could open: what to replace, and what cannot be revoked. */
export interface RemovedAccount {
  readonly heldMasterKey: boolean;
  readonly heldPlatformKey: boolean;
  readonly agents: readonly { readonly id: string; readonly serverName: string }[];
}

export interface AccountRef {
  readonly id: string;
  readonly name: string;
}

export interface Status {
  readonly setupRequired: boolean;
  readonly setupTokenConfigured: boolean;
  /** Set when a setting kept the server from starting: why, and nothing else of the API answers (docs/adr/0038). */
  readonly refused?: Refusal;
}

/** Why the server refused to start: the origin's own problems, or another setting that is not valid. */
export interface Refusal {
  readonly problem: "origin_missing" | "origin_invalid" | "origin_ip" | "origin_http" | "invalid";
  /** The environment variable to change. */
  readonly setting?: string;
  /** The origin the server was given, for the problems of the origin. */
  readonly origin?: string;
}

export interface Session {
  readonly account: AccountRef;
  readonly method: "passkey" | "recovery_code" | "registration";
}

export interface CreatedAccount {
  readonly account: AccountRef;
  readonly recoveryCodes: string[];
}

export interface PasskeyInfo {
  readonly id: string;
  readonly transports: string[];
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
}

export interface AccountDetails extends AccountRef {
  readonly passkeys: PasskeyInfo[];
  readonly recoveryCodesLeft: number;
}

export interface AuditEntry {
  readonly id: number;
  readonly at: string;
  readonly action: string;
  readonly account: AccountRef | null;
  readonly ipAddress: string | null;
  readonly details: Record<string, unknown>;
}

/** Where the first visit stands for the signed-in administrator, and the warnings shown on every page. */
export interface Installation {
  readonly installationId: string;
  readonly accountId: string;
  readonly masterKey: "missing" | "kept" | "not_kept";
  /** The account keys of other administrators that were replaced and not checked since. */
  /** The other administrators whose account key no one has vouched for yet: none, new, or replaced; and since when. */
  readonly unconfirmedKeys: {
    readonly id: string;
    readonly name: string;
    readonly state: "no_key" | "new_key" | "replaced_key";
    readonly since: string;
  }[];
  readonly accountKey: boolean;
  readonly historyUnprotected: boolean;
  /** The hosts this server calls over plain http although public: a development server's (docs/adr/0034). */
  readonly clearOutboundHosts: readonly string[];
  /** The platform Pitrus drives, named on the screens of the platform access only. */
  readonly platform: string;
  readonly rpId: string;
}

export interface KeysOverview {
  readonly masterKey: { readonly publicKey: string; readonly kept: boolean; readonly createdAt: string } | null;
  readonly accountKey: {
    readonly publicKey: string;
    readonly passkeys: string[];
    readonly passphrase: boolean;
  } | null;
  readonly platformKeySealed: boolean;
  readonly masterKeyCopies: number;
  readonly administrators: {
    readonly id: string;
    readonly name: string;
    readonly publicKey: string | null;
    readonly keyCreatedAt: string | null;
    readonly keyConfirmed: boolean;
    readonly replacedAt: string | null;
    readonly masterKey: boolean;
    readonly platformKey: boolean;
  }[];
}

/** A sealed copy of the account key, for a passkey or for the passphrase. */
export type NewCopy =
  | { readonly method: "passkey"; readonly credentialId: string; readonly sealed: SealedCopy }
  | { readonly method: "passphrase"; readonly sealed: SealedCopy };

/** What an unlock gives: sealed forms only, which the browser opens. */
export interface UnlockMaterial {
  readonly credentialId: string;
  readonly publicKey: string;
  readonly passkeyCopy: SealedCopy | null;
  readonly passphraseCopy: SealedCopy | null;
  readonly masterKey: string | null;
  readonly platformKey: string | null;
  /** The signing keys of the agents in service this administrator holds, by agent (docs/adr/0027). */
  readonly signingKeys: Readonly<Record<string, string>>;
  /** A fresh confirmation, for one change after the unlock. */
  readonly confirmation: string;
}

export interface PossessionProof {
  readonly challenge: string;
  readonly signature: string;
}

export type PlatformAccessMode = "sealed" | "disposable" | "manual";
export type RetentionMode = "lifecycle_rules" | "pitrus_deletes" | "keep_everything";
export type AlertFormat = "discord" | "slack" | "json";

export interface StorageSettings {
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly prefix: string;
  readonly pathStyle: boolean;
  readonly accessKeyId: string;
  readonly retention: RetentionMode;
  /** How many days before now a restore to any instant stays possible. */
  readonly keepDays: number;
}

/** What a rule of the bucket does wrong to the installation (docs/adr/0035). */
export type LifecycleProblem =
  | { readonly kind: "takes-chains" | "takes-documents" | "unread"; readonly rule: string }
  | { readonly kind: "kept-for-ever"; readonly places: readonly string[] }
  | { readonly kind: "too-short"; readonly rule: string; readonly days: number; readonly needed: number }
  | { readonly kind: "versions-kept" };

/** What the last check of the storage's key and of the bucket's settings found; null where it could not tell. */
export interface KeyCheck {
  readonly checkedAt: string;
  readonly failed: boolean;
  readonly deletes: boolean | null;
  readonly erases: boolean | null;
  readonly versioning: "enabled" | "suspended" | "off" | null;
  readonly objectLockDays: number | null;
  readonly lifecycleRead: boolean;
  readonly lifecycleRules: number;
}

/** The retention as the screens show it, with the documents to set at the provider. */
export interface Retention {
  readonly mode: RetentionMode | null;
  readonly keepDays: number | null;
  readonly historyUnprotected: boolean;
  /** Why the history is unprotected, when it is. */
  readonly exposure: "pitrus-deletes" | "key-erases" | "key-unchecked" | "overwrites" | "versioning-unread" | null;
  readonly inspection: KeyCheck | null;
  readonly problems: readonly LifecycleProblem[] | null;
  /** Until when Pitrus deletes nothing, after a change of the choice or of the kept duration. */
  readonly deletingFrom: string | null;
  readonly lastRunAt: string | null;
  readonly failure: "refused" | "storage" | null;
  /** The databases an old chain left open stops the deletions of. */
  readonly blocked: readonly { readonly agent: string; readonly database: string; readonly chains: string[] }[];
  readonly guide: {
    readonly lifecycleConfiguration: string;
    readonly interfacePolicy: string;
    readonly agentPolicies: readonly { readonly agent: string; readonly policy: string }[];
  } | null;
}

/** What a change of the retention would delete beyond the established one, and the name to type to confirm it. */
export interface RetentionPreview {
  /** The names to type, each one: the databases that would lose backups, or the path of the installation. */
  readonly confirmation: readonly string[];
  /** Whether the databases listed are all those the change deletes from: false before Pitrus read the bucket. */
  readonly known: boolean;
  readonly databases: readonly {
    readonly agent: string;
    readonly database: string;
    readonly databaseName: string | null;
    readonly chains: number;
    readonly lostWindow: readonly { readonly start: string; readonly end: string }[];
  }[];
}

export interface Settings {
  readonly platform: string;
  /**
   * The panel's address inside the platform's network, proposed when the interface runs on the server of the
   * platform.
   */
  readonly internalPanelAddress: string;
  readonly platformAccess: { readonly mode: PlatformAccessMode; readonly panelUrl: string | null } | null;
  readonly storage: (StorageSettings & { readonly secretAccessKeySet: true }) | null;
  readonly alertChannel: { readonly format: AlertFormat; readonly urlSet: true } | null;
}

/** The failures the interface finds itself; the agents send theirs to the channel, and their state carries none. */
export type AlertKind = "agent-silent" | "repository-damaged" | "restore-refused";

export interface TimeRange {
  readonly start: string;
  readonly end: string;
}

export interface WatchedDatabase {
  readonly database: string;
  readonly databaseName: string | null;
  readonly chains: number;
  /** The moments a restore can reach, in UTC: null before the first full backup. */
  readonly window: TimeRange[] | null;
  readonly latestFullBackup: string | null;
  /** The engine and version of its newest chain, the engine by the name the screens show it ("PostgreSQL"). */
  readonly engine?: { readonly name: string; readonly version: string } | null;
  /** The ends of the full backups of the last 14 days, oldest first. */
  readonly fullBackups?: string[];
  /** When the next full backup is expected, by its schedule, when the interface knows it. */
  readonly fullBackupExpected?: string | null;
  readonly lastUpload: string | null;
  readonly uploadLagSeconds: number | null;
  readonly retainedLogBytes: number | null;
  readonly released: boolean;
  /** What the agent's state shows past the agent's own thresholds. */
  readonly warnings: ("upload-lag" | "log-retained" | "backup-overdue")[];
  /** What the last check of the platform found, when Pitrus held a platform key. */
  readonly restore: { readonly refusal: "unreadable-startup" | "detached" | null; readonly checkedAt: string } | null;
}

export interface WatchedAgent {
  readonly agent: string;
  readonly stateWritten: string | null;
  /** When the interface last saw its state change, by the server's clock. */
  readonly lastChange: string;
  readonly silent: boolean;
  readonly databases: WatchedDatabase[];
}

/** What the monitoring found at its last round. Times in UTC. */
export interface Monitoring {
  readonly status: "not-configured" | "checked" | "storage-unreachable";
  readonly missing: ("storage" | "master-key")[];
  readonly checkedAt: string | null;
  readonly attemptedAt: string | null;
  readonly alertChannelSet: boolean;
  readonly agents: WatchedAgent[];
  readonly issues: { readonly kind: string; readonly key: string }[];
  readonly alerts: {
    readonly kind: AlertKind;
    readonly agent: string | null;
    readonly database: string | null;
    /** Since when the failure lasts, by the server's clock. */
    readonly since?: string | null;
  }[];
}

/** The kinds of action the audit log is filtered by. */
export type AuditKind = "sign-ins" | "accounts" | "keys" | "procedures" | "settings";

/** A page of the audit log, and the people of the whole log, the accounts removed since among them. */
export interface AuditPage {
  readonly entries: AuditEntry[];
  readonly next: number | null;
  readonly people?: { readonly accounts: AccountRef[]; readonly nobody: boolean };
}

/** The filters of the audit log: an account, or `none` for nobody signed in; a kind of action. */
export interface AuditFilters {
  readonly account?: string | undefined;
  readonly kind?: AuditKind | undefined;
}

export const api = {
  status: () => request<Status>("GET", "/api/status"),
  session: () => request<Session>("GET", "/api/session"),

  setupOptions: (setupToken: string, name: string) =>
    request<PublicKeyCredentialCreationOptionsJSON>("POST", "/api/setup/options", { setupToken, name }),
  setupVerify: (credential: RegistrationResponseJSON) =>
    request<CreatedAccount>("POST", "/api/setup/verify", { credential: withoutPrfOutput(credential) }),

  checkInvitation: (token: string) => request<undefined>("POST", "/api/invitations/check", { token }),
  invitationOptions: (token: string, name: string) =>
    request<PublicKeyCredentialCreationOptionsJSON>("POST", "/api/invitations/options", { token, name }),
  invitationVerify: (credential: RegistrationResponseJSON) =>
    request<CreatedAccount>("POST", "/api/invitations/verify", { credential: withoutPrfOutput(credential) }),
  createInvitation: (confirmation: string) =>
    request<{ token: string; expiresAt: string }>("POST", "/api/invitations", {}, confirmation),

  signInOptions: () => request<PublicKeyCredentialRequestOptionsJSON>("POST", "/api/sign-in/options", {}),
  signInVerify: (credential: AuthenticationResponseJSON) =>
    request<{ account: AccountRef }>("POST", "/api/sign-in/verify", { credential: withoutPrfOutput(credential) }),
  signInWithRecoveryCode: (code: string) =>
    request<{ account: AccountRef }>("POST", "/api/sign-in/recovery-code", { code }),
  signOut: () => request<undefined>("POST", "/api/sign-out", {}),

  account: () => request<AccountDetails>("GET", "/api/account"),
  passkeyOptions: () => request<PublicKeyCredentialCreationOptionsJSON>("POST", "/api/account/passkeys/options", {}),
  passkeyVerify: (credential: RegistrationResponseJSON, confirmation: string | undefined) =>
    request<undefined>(
      "POST",
      "/api/account/passkeys/verify",
      { credential: withoutPrfOutput(credential) },
      confirmation,
    ),
  agents: () => request<{ agents: AgentSummary[] }>("GET", "/api/agents"),
  databases: () => request<{ databases: DatabaseSummary[] }>("GET", "/api/databases"),
  setHeartbeat: (agentId: string, url: string | null, confirmation: string) =>
    request<undefined>("PUT", `/api/agents/${encodeURIComponent(agentId)}/heartbeat`, { url }, confirmation),
  setAgentStorageKey: (
    agentId: string,
    key: { accessKeyId: string; secretAccessKey: string } | null,
    confirmation: string,
  ) => request<undefined>("PUT", `/api/agents/${encodeURIComponent(agentId)}/storage-key`, { key }, confirmation),
  platformDatabases: () =>
    request<{ databases: PlatformDatabase[]; release: PlatformRelease }>("GET", "/api/platform/databases"),
  checkDatabase: (ref: string) => request<DatabaseCheck>("GET", `/api/platform/databases/${encodeURIComponent(ref)}`),
  installAgent: (input: AgentInstallation, confirmation: string) =>
    request<{ procedureId: string }>("POST", "/api/agents", input, confirmation),
  /** Answers the question of a server: it is this agent's, under another name (`server` is null by hand). */
  matchServer: (agent: string, input: { server: string | null; serverName: string }, confirmation: string) =>
    request<undefined>("POST", `/api/agents/${encodeURIComponent(agent)}/server`, input, confirmation),
  handOverSigningKey: (agentId: string, key: string) =>
    request<{ expiresAt: string }>("POST", `/api/agents/${encodeURIComponent(agentId)}/signing-key`, { key }),
  checkManual: (details: ManualDetails) => request<DatabaseCheck>("POST", "/api/manual/databases/check", details),
  handOverMainPassword: (databaseId: string, password: string) =>
    request<{ expiresAt: string }>("POST", `/api/protections/${encodeURIComponent(databaseId)}/main-password`, {
      password,
    }),
  procedureSecret: (id: string, path: { value: string } | { file: number }, confirmation: string) =>
    request<{ value: string }>("POST", `/api/procedures/${encodeURIComponent(id)}/secret`, path, confirmation),
  /** A step applied by hand, or the facts of a database the person read on the platform (`tell`). */
  reportStep: (id: string, step: string, report: ManualReport | Readonly<Record<string, string | readonly string[]>>) =>
    request<undefined>("POST", `/api/procedures/${encodeURIComponent(id)}/answers`, { step, report }),
  protect: (
    input: {
      ref: string;
      version: string;
      restoreRiskAccepted: boolean;
      manual?: { details: ManualDetails; mainPassword: string };
    },
    confirmation: string,
  ) => request<{ procedureId: string; databaseId: string }>("POST", "/api/protections", input, confirmation),
  deactivate: (databaseId: string, removeSettings: boolean, confirmation: string) =>
    request<{ procedureId: string }>(
      "POST",
      `/api/protections/${encodeURIComponent(databaseId)}/deactivation`,
      { removeSettings },
      confirmation,
    ),
  restore: (input: { databaseId: string; target: string; image: string | null }, confirmation: string) =>
    request<{ procedureId: string; chains: string[] }>("POST", "/api/restores", input, confirmation),
  sealedChainKeys: (id: string) =>
    request<{ sealed: Record<string, string> }>("GET", `/api/procedures/${encodeURIComponent(id)}/chain-keys`),
  handOverChainKeys: (id: string, keys: Record<string, string>) =>
    request<{ expiresAt: string }>("POST", `/api/procedures/${encodeURIComponent(id)}/chain-keys`, { keys }),
  restored: () => request<{ restored: RestoredDatabase[] }>("GET", "/api/restored"),
  discard: (id: string, typed: string, confirmation: string) =>
    request<{ procedureId: string }>(
      "POST",
      `/api/restored/${encodeURIComponent(id)}/discard`,
      { confirmation: typed },
      confirmation,
    ),
  keepRestored: (id: string) =>
    request<{ keepUntil: string }>("POST", `/api/restored/${encodeURIComponent(id)}/keep`, {}),
  /** Plans the check of a copy back of a restored copy: it reads both databases and changes nothing. */
  checkCopyBack: (id: string) =>
    request<{ procedureId: string }>("POST", `/api/restored/${encodeURIComponent(id)}/copy-back-check`, {}),
  /** Plans the copy back a finished check found possible. */
  copyBack: (checkId: string, copyAgain: boolean, confirmation: string) =>
    request<{ procedureId: string }>(
      "POST",
      `/api/procedures/${encodeURIComponent(checkId)}/copy-back`,
      { copyAgain },
      confirmation,
    ),
  /** Plans pointing the applications at a restored copy. */
  repoint: (id: string, stopOriginal: boolean, confirmation: string) =>
    request<{ procedureId: string; databaseId: string }>(
      "POST",
      `/api/restored/${encodeURIComponent(id)}/repoint`,
      { stopOriginal },
      confirmation,
    ),
  /** Runs a switchover with the original's name, typed once its warnings were read. */
  confirmProcedure: (id: string, typed: string, confirmation: string) =>
    request<undefined>(
      "POST",
      `/api/procedures/${encodeURIComponent(id)}/confirmation`,
      { confirmation: typed },
      confirmation,
    ),
  procedures: () => request<{ procedures: ProcedureView[] }>("GET", "/api/procedures"),
  procedure: (id: string) => request<ProcedureView>("GET", `/api/procedures/${encodeURIComponent(id)}`),
  /** With `automatic`, the server goes on only once the agent's state shows what the procedure waits for. */
  runProcedure: (id: string, acknowledged: boolean, automatic = false) =>
    request<undefined>("POST", `/api/procedures/${encodeURIComponent(id)}/run`, { acknowledged, automatic }),
  cleanUpProcedure: (id: string) =>
    request<undefined>("POST", `/api/procedures/${encodeURIComponent(id)}/clean-up`, {}),
  removeAccount: (id: string, name: string, confirmation: string) =>
    request<RemovedAccount>("DELETE", `/api/accounts/${encodeURIComponent(id)}`, { name }, confirmation),
  removePasskey: (id: string, confirmation: string) =>
    request<undefined>("DELETE", `/api/account/passkeys/${encodeURIComponent(id)}`, undefined, confirmation),
  replaceRecoveryCodes: (confirmation: string) =>
    request<{ recoveryCodes: string[] }>("POST", "/api/account/recovery-codes", {}, confirmation),

  installation: () => request<Installation>("GET", "/api/installation"),
  keys: () => request<KeysOverview>("GET", "/api/keys"),
  createAccountKey: (publicKey: string, copy: NewCopy, confirmation: string) =>
    request<undefined>("POST", "/api/keys/account-key", { publicKey, copy }, confirmation),
  resetAccountKey: (publicKey: string, copy: NewCopy, confirmation: string) =>
    request<undefined>("POST", "/api/keys/account-key/reset", { publicKey, copy }, confirmation),
  addUnlockMethod: (copy: NewCopy, confirmation: string) =>
    request<undefined>("POST", "/api/keys/unlock-methods", { copy }, confirmation),
  changePassphrase: (sealed: SealedCopy, confirmation: string) =>
    request<undefined>("PUT", "/api/keys/unlock-methods/passphrase", { sealed }, confirmation),
  removeUnlockMethod: (protectorId: string, confirmation: string) =>
    request<undefined>(
      "DELETE",
      `/api/keys/unlock-methods/${encodeURIComponent(protectorId)}`,
      undefined,
      confirmation,
    ),
  unlockOptions: () => request<PublicKeyCredentialRequestOptionsJSON>("POST", "/api/keys/unlock/options", {}),
  unlockVerify: (credential: AuthenticationResponseJSON) =>
    request<UnlockMaterial>("POST", "/api/keys/unlock/verify", { credential: withoutPrfOutput(credential) }),
  confirm: (credential: AuthenticationResponseJSON) =>
    request<{ credentialId: string; confirmation: string; expiresAt: string }>("POST", "/api/keys/confirm", {
      credential: withoutPrfOutput(credential),
    }),
  createMasterKey: (
    input: { publicKey: string; certificationKey: string; kept: boolean; copies: Record<string, string> },
    confirmation: string,
  ) => request<undefined>("POST", "/api/keys/master-key", input, confirmation),
  possessionChallenge: (action: "keep" | "stop_keeping") =>
    request<{ challenge: string; installationId: string }>("POST", "/api/keys/master-key/challenge", { action }),
  keepMasterKey: (proof: PossessionProof, copies: Record<string, string>, confirmation: string) =>
    request<undefined>("POST", "/api/keys/master-key/keep", { proof, copies }, confirmation),
  stopKeepingMasterKey: (proof: PossessionProof, confirmation: string) =>
    request<undefined>("POST", "/api/keys/master-key/stop-keeping", { proof }, confirmation),
  sealPlatformKey: (copies: Record<string, string>, confirmation: string) =>
    request<undefined>("POST", "/api/keys/platform-key", { copies }, confirmation),
  share: (
    input: {
      accountId: string;
      publicKey: string;
      confirmKey: boolean;
      masterKey?: string;
      platformKey?: string;
      signingKeys?: Record<string, string>;
    },
    confirmation: string,
  ) => request<undefined>("POST", "/api/keys/share", input, confirmation),

  platformKeyStatus: () =>
    request<{ held: boolean; mode: "sealed" | "disposable" | null; expiresAt: string | null }>(
      "GET",
      "/api/platform-key",
    ),
  handOverPlatformKey: (key: string) => request<{ expiresAt: string }>("POST", "/api/platform-key/handover", { key }),
  releasePlatformKey: () => request<undefined>("DELETE", "/api/platform-key"),

  settings: () => request<Settings>("GET", "/api/settings"),
  setPlatformAccess: (value: { mode: PlatformAccessMode; panelUrl: string | null }, confirmation: string) =>
    request<undefined>("PUT", "/api/settings/platform-access", value, confirmation),
  setStorage: (
    value: StorageSettings & { secretAccessKey?: string; deletionConfirmation?: string[] },
    confirmation: string,
  ) => request<undefined>("PUT", "/api/settings/storage", value, confirmation),
  setRetention: (
    value: { retention: RetentionMode; keepDays: number; deletionConfirmation?: string[] },
    confirmation: string,
  ) => request<undefined>("PUT", "/api/settings/retention", value, confirmation),
  retention: () => request<Retention>("GET", "/api/retention"),
  checkKey: () => request<Retention>("POST", "/api/retention/check", {}),
  previewRetention: (proposed: {
    retention: RetentionMode;
    keepDays: number;
    endpoint?: string;
    region?: string;
    pathStyle?: boolean;
    bucket?: string;
    prefix?: string;
  }) => request<RetentionPreview>("POST", "/api/retention/preview", proposed),
  setAlertChannel: (value: { format: AlertFormat; url?: string }, confirmation: string) =>
    request<undefined>("PUT", "/api/settings/alert-channel", value, confirmation),

  accounts: () => request<{ accounts: (AccountRef & { createdAt: string })[] }>("GET", "/api/accounts"),
  auditLog: (before?: number) =>
    request<{ entries: AuditEntry[]; next: number | null }>(
      "GET",
      before === undefined ? "/api/audit-log" : `/api/audit-log?before=${String(before)}`,
    ),

  auditLogFiltered: (filters: AuditFilters, before?: number) => {
    const query = new URLSearchParams();
    if (before !== undefined) query.set("before", String(before));
    if (filters.account !== undefined) query.set("account", filters.account);
    if (filters.kind !== undefined) query.set("kind", filters.kind);
    const text = query.toString();
    return request<AuditPage>("GET", text === "" ? "/api/audit-log" : `/api/audit-log?${text}`);
  },
  monitoring: () => request<Monitoring>("GET", "/api/monitoring"),
  checkNow: () => request<Monitoring>("POST", "/api/monitoring/check", {}),
};
