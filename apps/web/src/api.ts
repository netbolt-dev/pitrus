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
import type { Argon2Kdf, SealedCopy } from "./keys/sealing.js";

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
  "password_refused",
  "totp_refused",
  "totp_used",
  "sign_in_held",
  "name_taken",
  "passkey_not_found",
  "last_sign_in_method",
  "password_missing",
  "password_signs_in",
  "totp_needed",
  "totp_missing",
  "last_unlock_method",
  "account_key_missing",
  "account_key_exists",
  "master_key_missing",
  "master_key_exists",
  "own_copy_missing",
  "unknown_recipient",
  "possession_refused",
  "confirmation_required",
  "browser_proof_required",
  "browser_not_remembered",
  "storage_address_refused",
  "storage_region_refused",
  "storage_bucket_refused",
  "storage_key_refused",
  "storage_read_refused",
  "platform_address_refused",
  "platform_key_refused",
  "alert_not_sent",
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
  "agent_up_to_date",
  "invalid_certificate",
  "rescue_copy_refused",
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
  "name_reserved",
  "restored_not_renamed",
  "rename_not_taken",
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
  "update_not_available",
  "update_running",
  "update_procedure_running",
  "update_service_unseen",
  "update_not_editable",
  "update_not_taken",
] satisfies ErrorCode[]);

function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && SERVER_CODES.has(value);
}

/** The header of a fresh confirmation, which every change of a key or of a setting with a secret carries. */
const CONFIRMATION_HEADER = "pitrus-confirmation";

/** The header of the signature of a browser that remembers the keys (docs/adr/0054). */
const BROWSER_PROOF_HEADER = "pitrus-browser-proof";

/** The requests that do without that signature: a passkey or the password answers them, or they only take away. */
const UNSIGNED = /^\/api\/(?:keys\/(?:unlock\/|confirm$)|session\/challenge$|sign-|setup|invitations\/)/u;

interface SignedRequest {
  readonly method: string;
  readonly path: string;
  readonly body: string;
}
type RequestSigner = (
  request: SignedRequest,
  /** Asks the server for the challenge to sign, used once. */
  challenge: () => Promise<string>,
  /** Whether the server has just refused this request for want of a signature. */
  refused: boolean,
) => Promise<string | undefined>;

let signer: RequestSigner | undefined;

/** Has the requests that write signed by this browser, when the session is bound to it (keys/browser-vault.ts). */
export function signRequestsWith(sign: RequestSigner): void {
  signer = sign;
}

/**
 * The error of the last change refused after its confirmation was used: the server spends a confirmation before it
 * reads the request, so trying again asks for the passkey again, which the message of that error says. No secret.
 */
export const spentConfirmation = shallowRef<ErrorCode>();
/** The procedure in progress that the last `agent_busy` named, which the message leads to. */
export const busyProcedure = shallowRef<string>();
/** The field of the request that the last `invalid_request` named, by its name in the request, which the form shows. */
export const refusedField = shallowRef<string>();
/** The seconds before the name of the last `sign_in_held` may try again (docs/adr/0057), which the message says. */
export const heldFor = shallowRef<number>();

/** A request to the server; its error comes back as an {@link ApiFailure} with a code. */
export async function request<T>(
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
  confirmation?: string,
): Promise<T> {
  const text = body === undefined ? undefined : JSON.stringify(body);
  const send = async (refused: boolean): Promise<Response> => {
    const proof =
      method === "GET" || UNSIGNED.test(path)
        ? undefined
        : await signer?.(
            { method, path, body: text ?? "" },
            async () => (await request<{ challenge: string }>("POST", "/api/session/challenge", {})).challenge,
            refused,
          );
    try {
      return await fetch(path, {
        method,
        credentials: "same-origin",
        headers: {
          ...(text === undefined ? { accept: "application/json" } : { "content-type": "application/json" }),
          ...(confirmation === undefined ? {} : { [CONFIRMATION_HEADER]: confirmation }),
          ...(proof === undefined ? {} : { [BROWSER_PROOF_HEADER]: proof }),
        },
        ...(text === undefined ? {} : { body: text }),
      });
    } catch {
      throw new ApiFailure("network");
    }
  };
  const failureOf = async (refusal: Response) =>
    (await refusal.json().catch(() => undefined)) as
      { code?: unknown; procedureId?: unknown; field?: unknown; retryAfter?: unknown } | undefined;
  let response = await send(false);
  let payload = response.ok ? undefined : await failureOf(response);
  if (payload?.code === "browser_proof_required") {
    // Another tab bound the session, or signed in again, since this page last asked: signed again, once.
    response = await send(true);
    payload = response.ok ? undefined : await failureOf(response);
  }
  if (response.status === 429 && payload?.code === "sign_in_held") {
    heldFor.value = typeof payload.retryAfter === "number" ? payload.retryAfter : undefined;
  } else if (response.status === 429) {
    throw new ApiFailure("too_many_attempts");
  }
  if (!response.ok) {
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
  const answer = response.status === 204 ? "" : await response.text();
  return (answer === "" ? undefined : JSON.parse(answer)) as T;
}

/** An agent, as the screens show it: whether a heartbeat address is set, never the address. */
export interface AgentSummary {
  readonly id: string;
  readonly resourceName: string;
  /** The name of its server, empty for the platform's own server: shown through `useTexts().server`. */
  readonly serverName: string;
  readonly state: "installing" | "installed" | "retired";
  readonly image: string;
  /** The image it can be updated to (docs/adr/0059), if this Pitrus installs a later version. */
  readonly updateTo: string | null;
  /** Its update under way, if one is. */
  readonly updating: string | null;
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
  /** Where the platform shows it, from the widest group to the narrowest; empty until Pitrus read it. */
  readonly place: readonly string[];
  /** Its host name in the platform's network, which no other database has. */
  readonly host: string;
  readonly engine: string;
  /** The name the screens show the engine by, before the version: "PostgreSQL". */
  readonly engineName: string;
  readonly version: string;
  readonly agentId: string;
  readonly serverName: string;
  readonly state: "activating" | "protected" | "deactivating" | "abandoned";
  /** Whether Pitrus can rename it: not a database Pitrus restored, which it finds by its name (docs/adr/0056). */
  readonly renamable: boolean;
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
  /** What its kept duration is chosen from (docs/adr/0063). */
  readonly retention: {
    readonly mode: RetentionMode;
    /** The general duration; null before the storage is set. */
    readonly keepDays: number | null;
    /** The duration of its own it had when it was last protected, if it had one. */
    readonly ownKeepDays: number | null;
    readonly margins: ErasureMargins | null;
  };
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
  | "install-agent"
  | "update-agent"
  | "activate"
  | "deactivate"
  | "restore"
  | "discard"
  | "copy-back-check"
  | "copy-back"
  | "repoint";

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
   * What it is about: the database it acts on (the original, for a copy), `null` for an agent's installation or
   * update, or a database since forgotten, with its place, empty until Pitrus read it, and its host name; the name of its server,
   * `null` for the platform's own, shown through `useTexts().server`.
   */
  readonly subject: {
    readonly database: string | null;
    readonly place: readonly string[];
    readonly host: string | null;
    readonly server: string | null;
  };
  /** For the update of an agent: the image it ran, and the one it is to run. */
  readonly versions: { readonly from: string; readonly to: string } | null;
  /** Whether the update of an agent goes back, or went back, to the former version. */
  readonly goingBack: boolean;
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
  /** The place of its original, empty until Pitrus read it, and the original's host name. */
  readonly databasePlace: readonly string[];
  readonly databaseHost: string;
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
  readonly rescueCopy: SignedRescueCopy;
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
  /** The platform Pitrus drives, by its name, which the pages before the sign-in speak of. */
  readonly platform: string;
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
  readonly method: "passkey" | "password" | "recovery_code" | "registration";
}

export interface CreatedAccount {
  readonly account: AccountRef;
  /** The passkey just made confirms the account key made next, without a second gesture. */
  readonly confirmation: string;
  /** For a session bound to this browser: the half of its vault the server keeps. */
  readonly vaultHalf: string | null;
}

/** What the server gives to answer with a password: how to derive the keys, and what to sign (docs/adr/0057). */
export interface PasswordOptions {
  readonly kdf: Argon2Kdf;
  readonly installationId: string;
  readonly challenge: string;
}

/** What the server keeps of a password: never the password, nor anything that opens a copy or signs in with it. */
export interface NewPassword {
  readonly salt: string;
  readonly t: number;
  readonly m: number;
  readonly p: number;
  readonly verifyingKey: string;
}

/** A TOTP secret, shown once: as text, and as the address an application reads in a QR code. */
export interface NewTotp {
  readonly secret: string;
  readonly address: string;
}

/** The ways an account signs in, and confirms (docs/adr/0057): how many passkeys, and a password with its TOTP. */
export interface WaysIn {
  readonly passkeys: number;
  readonly password: boolean;
  readonly totp: boolean;
}

/** What a person confirms with: the answer of a passkey, or that of the password, with its code when it has one. */
export type ConfirmationAnswer =
  | { readonly credential: AuthenticationResponseJSON }
  | { readonly password: { readonly signature: string; readonly code?: string | undefined } };

/** What an account created with a password starts from (docs/adr/0057); the TOTP secret is shown once. */
export interface PasswordSetup {
  readonly accountId: string;
  readonly installationId: string;
  readonly totp: NewTotp | null;
}

/** An account created with a password: with its key, sealed for it, and the code of its TOTP when it has one. */
export interface NewPasswordAccount {
  readonly password: NewPassword;
  readonly accountKey: { readonly publicKey: string; readonly sealed: SealedCopy };
  readonly code?: string | undefined;
  readonly browserKey?: string | undefined;
}

/** A sign-in; bound to this browser, it comes with the sealed forms of the keys (docs/adr/0054). */
export interface SignedIn {
  readonly account: AccountRef;
  readonly vaultHalf: string | null;
  readonly keys: SealedAccount | null;
}

/** How long a browser remembers the keys at the simple level. */
export type KeyOpeningDuration = "one_hour" | "eight_hours" | "one_day" | "until_sign_out";
/** How often Pitrus asks for the keys (docs/adr/0054). */
export type KeyOpening =
  { readonly level: "strict" } | { readonly level: "simple"; readonly duration: KeyOpeningDuration };

/** The kind of device a passkey was made on, which tells one from another (docs/adr/0057). */
export type Device = "iphone" | "ipad" | "android" | "mac" | "windows" | "chromebook" | "linux";

export interface PasskeyInfo {
  readonly id: string;
  readonly transports: string[];
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
  /** Unknown for a passkey made before Pitrus noted it, or on a device it does not know. */
  readonly device: Device | null;
}

export interface AccountDetails extends AccountRef {
  readonly waysIn: WaysIn;
  readonly passkeys: PasskeyInfo[];
  /** When the password was chosen; null without one. */
  readonly passwordSince: string | null;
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
  /** What the first visit has saved (docs/adr/0057), beside the keys; the recovery codes are this account's. */
  readonly inPlace: {
    readonly storage: boolean;
    readonly platformAccess: boolean;
    readonly alertChannel: boolean;
    readonly recoveryCodes: boolean;
  };
  readonly historyUnprotected: boolean;
  /** The hosts this server calls over plain http although public: a development server's (docs/adr/0034). */
  readonly clearOutboundHosts: readonly string[];
  /** How often Pitrus asks for the keys (docs/adr/0054). */
  readonly keyOpening: KeyOpening;
  /** Whether the session is bound to the browser that remembers the keys. */
  readonly remembered: boolean;
  /** What this account may confirm with. */
  readonly waysIn: WaysIn;
  /** The platform Pitrus drives, named on the screens of the platform access only. */
  readonly platform: string;
  readonly rpId: string;
  /** The version of Pitrus this server runs, or null when it was built from sources. */
  readonly version: string | null;
  /** The newer version anyone can install, which every page tells of (docs/adr/0058). */
  readonly updateAvailable: string | null;
}

/** Where the version of Pitrus stands (docs/adr/0058). Times in UTC. */
export interface UpdateStatus {
  readonly current: string | null;
  /** The newest version anyone can install, with its image. */
  readonly latest: { readonly version: string; readonly image: string } | null;
  /** Whether that version comes after the one that runs. */
  readonly available: boolean;
  readonly checkedAt: string | null;
  readonly checkFailed: boolean;
  /** Whether the server looks for new versions by itself. */
  readonly automatic: boolean;
  readonly access: PlatformAccessMode | null;
  /** The update asked of this server, which still runs. */
  readonly run: { readonly version: string; readonly state: "deploying" | "failed" | "stuck" } | null;
}

export interface KeysOverview {
  readonly masterKey: { readonly publicKey: string; readonly kept: boolean; readonly createdAt: string } | null;
  readonly accountKey: {
    readonly publicKey: string;
    readonly passkeys: string[];
    readonly passphrase: boolean;
  } | null;
  /** The agents in service whose signing key the rescue file does not give back yet (docs/adr/0057). */
  readonly agentsWithoutRescueCopy: readonly { readonly id: string; readonly serverName: string }[];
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

/** The secrets sealed to the account key, which the browser opens with it. */
export interface SealedKeys {
  readonly publicKey: string;
  readonly masterKey: string | null;
  readonly platformKey: string | null;
  /** The signing keys of the agents in service this administrator holds, by agent (docs/adr/0027). */
  readonly signingKeys: Readonly<Record<string, string>>;
  /** Those the rescue file does not give back yet: the verifying key of each, and the master key to seal them to. */
  readonly withoutRescueCopy: {
    readonly masterPublicKey: string;
    readonly agents: Readonly<Record<string, string>>;
  } | null;
}

/** The rescue copy of an agent's signing key: sealed to the master key, signed by the key it holds (docs/adr/0057). */
export interface SignedRescueCopy {
  readonly sealed: string;
  readonly signature: string;
}

/** The same with the sealed copies of the account key: for the passkey that answered, and for the passphrase. */
export interface SealedAccount extends SealedKeys {
  /** The passkey that answered; null when a password did. */
  readonly credentialId: string | null;
  readonly passkeyCopy: SealedCopy | null;
  readonly passphraseCopy: SealedCopy | null;
}

/** What an unlock by a passkey gives: sealed forms only, which the browser opens. */
export interface UnlockMaterial extends SealedAccount {
  /** A fresh confirmation, for one change after the unlock. */
  readonly confirmation: string;
  /** Once the unlock bound the session to this browser: the half of its vault the server keeps. */
  readonly vaultHalf: string | null;
}

/** What a browser that remembers the keys gets without a passkey: the sealed keys and the half of its vault. */
export interface ReopenedKeys extends SealedKeys {
  readonly vaultHalf: string;
}

export interface PossessionProof {
  readonly challenge: string;
  readonly signature: string;
}

/** What the master key of a rescue file opens (docs/adr/0057), and the challenge that proves it is held. */
export interface RescueOptions {
  readonly challenge: string;
  readonly installationId: string;
  readonly masterKey: { readonly publicKey: string; readonly kept: boolean };
  /** The rescue copy of each agent's signing key, with the key that checks it. */
  readonly signingKeys: Readonly<Record<string, { readonly sealed: string; readonly verifyingKey: string }>>;
}

/** The same, opened in this browser and sealed to the account key. */
export interface Rescue {
  readonly proof: PossessionProof;
  readonly masterKey?: string | undefined;
  readonly signingKeys: Readonly<Record<string, string>>;
}

/** An account key made in place of one that nothing opens any more. */
export interface AccountKeyReset {
  readonly publicKey: string;
  readonly copy: NewCopy;
  /** The new password that opens the copy, when it signs in; `code`: the first one of its TOTP. */
  readonly password?: NewPassword | undefined;
  readonly code?: string | undefined;
  readonly rescue?: Rescue | undefined;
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

/**
 * What makes the delay before what a database deletes has left its backups, from a kept duration (docs/adr/0063):
 * `keepDays + extraDays`, and never less than `atLeastDays`. The server computes them from the rules it gives.
 */
export interface ErasureMargins {
  readonly extraDays: number;
  readonly atLeastDays: number;
}

/** The folder of a database in the bucket, by which a rule limited to it names it. */
export interface DatabaseFolder {
  readonly agent: string;
  readonly database: string;
}

/**
 * What a rule of the bucket does wrong to the installation (docs/adr/0035), or to the database named, with a kept
 * duration of its own (docs/adr/0063).
 */
export type RetentionProblem =
  | { readonly kind: "takes-chains" | "takes-documents" | "unread"; readonly rule: string }
  | { readonly kind: "kept-for-ever"; readonly places: readonly string[] }
  | {
      readonly kind: "too-short";
      readonly rule: string;
      readonly days: number;
      readonly needed: number;
      readonly folder?: DatabaseFolder;
    }
  | {
      readonly kind: "kept-too-long";
      readonly folder: DatabaseFolder;
      readonly places: readonly string[];
      /** The days they stay; left out when no rule expires them. */
      readonly days?: number;
      readonly needed: number;
    }
  | { readonly kind: "versions-kept"; readonly folder?: DatabaseFolder }
  | { readonly kind: "kept-past"; readonly folder: DatabaseFolder; readonly objects: number };

/** How long a database is kept, and after how long what it deleted has left its backups (docs/adr/0063). */
export interface DatabaseRetention extends DatabaseFolder {
  readonly name: string | null;
  readonly place: readonly string[];
  readonly host: string | null;
  /** Its own kept duration, as set, even once the general one is shorter; null when it follows the general one. */
  readonly ownKeepDays: number | null;
  /** The kept duration that applies to it; null when nothing is deleted. */
  readonly keepDays: number | null;
  /** The delay as the bucket stands; null when some of it never goes. */
  readonly erasedAfterDays: number | null;
  readonly margins: ErasureMargins | null;
}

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
  readonly problems: readonly RetentionProblem[] | null;
  /** What makes the delay of a general duration, for each way to let go of old backups; null when some never goes. */
  readonly margins: Readonly<Record<Exclude<RetentionMode, "keep_everything">, ErasureMargins | null>>;
  /** That delay as the bucket stands; null when some of the backups never go. */
  readonly erasedAfterDays: number | null;
  /** Every database Pitrus protects, or protected. */
  readonly databases: readonly DatabaseRetention[];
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
    /** Its place, empty until Pitrus read it, and its host name, `null` for a database Pitrus does not know. */
    readonly databasePlace: readonly string[];
    readonly databaseHost: string | null;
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
  readonly keyOpening: KeyOpening;
}

/**
 * A platform key sealed for each administrator, and the key itself, which the server tries on the platform before it
 * saves the copies, and never keeps (docs/adr/0057).
 */
export interface SealedPlatformKey {
  readonly key: string;
  readonly copies: Record<string, string>;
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

/** An answer as it leaves: a passkey's never carries its PRF output. */
function withoutPrf(answer: ConfirmationAnswer): ConfirmationAnswer {
  return "credential" in answer ? { credential: withoutPrfOutput(answer.credential) } : answer;
}

export const api = {
  status: () => request<Status>("GET", "/api/status"),
  session: () => request<Session>("GET", "/api/session"),

  setupOptions: (setupToken: string, name: string) =>
    request<PublicKeyCredentialCreationOptionsJSON>("POST", "/api/setup/options", { setupToken, name }),
  /** With `browserKey`, at the simple level, the session opens bound to this browser. */
  setupVerify: (credential: RegistrationResponseJSON, browserKey?: string) =>
    request<CreatedAccount>("POST", "/api/setup/verify", { credential: withoutPrfOutput(credential), browserKey }),
  setupPasswordOptions: (setupToken: string, name: string, totp: boolean) =>
    request<PasswordSetup>("POST", "/api/setup/password/options", { setupToken, name, totp }),
  setupPasswordVerify: (account: NewPasswordAccount) =>
    request<CreatedAccount>("POST", "/api/setup/password/verify", account),

  checkInvitation: (token: string) => request<undefined>("POST", "/api/invitations/check", { token }),
  invitationOptions: (token: string, name: string) =>
    request<PublicKeyCredentialCreationOptionsJSON>("POST", "/api/invitations/options", { token, name }),
  /** With `browserKey`, at the simple level, the session opens bound to this browser. */
  invitationVerify: (credential: RegistrationResponseJSON, browserKey?: string) =>
    request<CreatedAccount>("POST", "/api/invitations/verify", {
      credential: withoutPrfOutput(credential),
      browserKey,
    }),
  invitationPasswordOptions: (token: string, name: string, totp: boolean) =>
    request<PasswordSetup>("POST", "/api/invitations/password/options", { token, name, totp }),
  invitationPasswordVerify: (account: NewPasswordAccount) =>
    request<CreatedAccount>("POST", "/api/invitations/password/verify", account),
  createInvitation: (confirmation: string) =>
    request<{ token: string; expiresAt: string }>("POST", "/api/invitations", {}, confirmation),

  signInOptions: () => request<PublicKeyCredentialRequestOptionsJSON>("POST", "/api/sign-in/options", {}),
  signInVerify: (credential: AuthenticationResponseJSON, browserKey?: string) =>
    request<SignedIn>("POST", "/api/sign-in/verify", { credential: withoutPrfOutput(credential), browserKey }),
  passwordSignInOptions: (name: string) => request<PasswordOptions>("POST", "/api/sign-in/password/options", { name }),
  /** Signs in, or says that the TOTP code of the account is still to give. */
  passwordSignInVerify: (signature: string, browserKey?: string) =>
    request<SignedIn | { readonly codeAwaited: true }>("POST", "/api/sign-in/password/verify", {
      signature,
      browserKey,
    }),
  passwordSignInCode: (code: string, browserKey?: string) =>
    request<SignedIn>("POST", "/api/sign-in/password/code", { code, browserKey }),
  /** Signs in with the first of these codes still valid, which alone is used up. */
  signInWithRecoveryCodes: (codes: readonly string[]) =>
    request<{ account: AccountRef }>("POST", "/api/sign-in/recovery-code", { codes }),
  signOut: () => request<undefined>("POST", "/api/sign-out", {}),

  account: () => request<AccountDetails>("GET", "/api/account"),
  passkeyOptions: () => request<PublicKeyCredentialCreationOptionsJSON>("POST", "/api/account/passkeys/options", {}),
  /** With `sealed`, the new passkey opens the account key too. */
  passkeyVerify: (credential: RegistrationResponseJSON, confirmation: string | undefined, sealed?: SealedCopy) =>
    request<undefined>(
      "POST",
      "/api/account/passkeys/verify",
      { credential: withoutPrfOutput(credential), sealed },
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
  installAgent: (input: AgentInstallation, confirmation: string | undefined) =>
    request<{ procedureId: string }>("POST", "/api/agents", input, confirmation),
  /** Plans the update of an agent to the version this Pitrus installs. */
  updateAgent: (agent: string, confirmation: string | undefined) =>
    request<{ procedureId: string }>("POST", `/api/agents/${encodeURIComponent(agent)}/update`, {}, confirmation),
  /** Answers the question of a server: it is this agent's, under another name (`server` is null by hand). */
  matchServer: (
    agent: string,
    input: { server: string | null; serverName: string },
    confirmation: string | undefined,
  ) => request<undefined>("POST", `/api/agents/${encodeURIComponent(agent)}/server`, input, confirmation),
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
      keepDays: number | null;
      manual?: { details: ManualDetails; mainPassword: string };
    },
    confirmation: string | undefined,
  ) => request<{ procedureId: string; databaseId: string }>("POST", "/api/protections", input, confirmation),
  renameDatabase: (id: string, name: string, confirmation: string | undefined) =>
    request<undefined>("PUT", `/api/databases/${encodeURIComponent(id)}/name`, { name }, confirmation),
  deactivate: (databaseId: string, removeSettings: boolean, confirmation: string) =>
    request<{ procedureId: string }>(
      "POST",
      `/api/protections/${encodeURIComponent(databaseId)}/deactivation`,
      { removeSettings },
      confirmation,
    ),
  restore: (input: { databaseId: string; target: string; image: string | null }, confirmation: string | undefined) =>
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
  copyBack: (checkId: string, copyAgain: boolean, confirmation: string | undefined) =>
    request<{ procedureId: string }>(
      "POST",
      `/api/procedures/${encodeURIComponent(checkId)}/copy-back`,
      { copyAgain },
      confirmation,
    ),
  /** Plans pointing the applications at a restored copy. */
  repoint: (id: string, stopOriginal: boolean, confirmation: string | undefined) =>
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
  /** A TOTP secret for the password being chosen (docs/adr/0057): kept with it, once a code proves it. */
  passwordTotp: () => request<NewTotp>("POST", "/api/account/password/totp", {}),
  /** Sets the password of the account, or changes it, with the copy of the account key it opens. */
  setPassword: (
    input: { readonly password: NewPassword; readonly sealed: SealedCopy; readonly code?: string | undefined },
    confirmation: string | undefined,
  ) => request<undefined>("PUT", "/api/account/password", input, confirmation),
  removePassword: (confirmation: string) =>
    request<undefined>("DELETE", "/api/account/password", undefined, confirmation),
  totpOptions: (confirmation: string | undefined) =>
    request<NewTotp>("POST", "/api/account/totp/options", {}, confirmation),
  totpVerify: (code: string) => request<undefined>("POST", "/api/account/totp", { code }),
  removeTotp: (confirmation: string) => request<undefined>("DELETE", "/api/account/totp", undefined, confirmation),
  /** New recovery codes, in place of those the account has: only then do they ask for a confirmation. */
  makeRecoveryCodes: (confirmation: string | undefined) =>
    request<{ recoveryCodes: string[] }>("POST", "/api/account/recovery-codes", {}, confirmation),

  installation: () => request<Installation>("GET", "/api/installation"),
  keys: () => request<KeysOverview>("GET", "/api/keys"),
  createAccountKey: (publicKey: string, copy: NewCopy, confirmation: string) =>
    request<undefined>("POST", "/api/keys/account-key", { publicKey, copy }, confirmation),
  /** Without a confirmation, only for whoever has just signed in with a recovery code. */
  resetAccountKey: (reset: AccountKeyReset, confirmation: string | undefined) =>
    request<undefined>("POST", "/api/keys/account-key/reset", reset, confirmation),
  rescueOptions: () => request<RescueOptions>("POST", "/api/keys/rescue/options", {}),
  rescue: (rescue: Rescue, confirmation: string) =>
    request<undefined>("POST", "/api/keys/rescue", rescue, confirmation),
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
  /** The same for the password of the account; `totp`: its code goes with the answer. */
  unlockPasswordOptions: () =>
    request<PasswordOptions & { readonly totp: boolean }>("POST", "/api/keys/unlock/password/options", {}),
  unlockVerify: (answer: ConfirmationAnswer, browserKey?: string) =>
    request<UnlockMaterial>("POST", "/api/keys/unlock/verify", { ...withoutPrf(answer), browserKey }),
  /** The sealed keys without a passkey, for the browser that remembers them (docs/adr/0054). */
  reopenKeys: () => request<ReopenedKeys>("POST", "/api/keys/reopen", {}),
  confirm: (answer: ConfirmationAnswer) =>
    request<{ credentialId: string | null; confirmation: string; expiresAt: string }>(
      "POST",
      "/api/keys/confirm",
      withoutPrf(answer),
    ),
  createMasterKey: (
    input: { publicKey: string; certificationKey: string; kept: boolean; copies: Record<string, string> },
    confirmation: string | undefined,
  ) => request<undefined>("POST", "/api/keys/master-key", input, confirmation),
  addRescueCopies: (copies: Record<string, SignedRescueCopy>) =>
    request<undefined>("POST", "/api/keys/rescue-copies", { copies }),
  possessionChallenge: (action: "keep" | "stop_keeping") =>
    request<{ challenge: string; installationId: string }>("POST", "/api/keys/master-key/challenge", { action }),
  keepMasterKey: (proof: PossessionProof, copies: Record<string, string>, confirmation: string) =>
    request<undefined>("POST", "/api/keys/master-key/keep", { proof, copies }, confirmation),
  stopKeepingMasterKey: (proof: PossessionProof, confirmation: string) =>
    request<undefined>("POST", "/api/keys/master-key/stop-keeping", { proof }, confirmation),
  sealPlatformKey: (sealed: SealedPlatformKey, confirmation: string) =>
    request<undefined>("POST", "/api/keys/platform-key", sealed, confirmation),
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

  update: () => request<UpdateStatus>("GET", "/api/update"),
  checkUpdate: () => request<UpdateStatus>("POST", "/api/update/check", {}),
  /** Has the platform run a newer version of Pitrus in place of this server, which answers first. */
  startUpdate: (version: string, confirmation: string | undefined) =>
    request<UpdateStatus>("POST", "/api/update", { version }, confirmation),

  settings: () => request<Settings>("GET", "/api/settings"),
  /** With `sealed`, the key goes with the access; without, a new address erases the key sealed for the former one. */
  setPlatformAccess: (
    value: { mode: PlatformAccessMode; panelUrl: string | null; sealed?: SealedPlatformKey },
    confirmation: string | undefined,
  ) => request<undefined>("PUT", "/api/settings/platform-access", value, confirmation),
  setKeyOpening: (value: { keyOpening: KeyOpening; browserKey?: string | undefined }, confirmation: string) =>
    request<{ vaultHalf: string | null }>("PUT", "/api/settings/key-opening", value, confirmation),
  setStorage: (
    value: StorageSettings & { secretAccessKey?: string; deletionConfirmation?: string[] },
    confirmation: string | undefined,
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
  previewDatabaseRetention: (id: string, keepDays: number | null) =>
    request<RetentionPreview>("POST", `/api/retention/databases/${encodeURIComponent(id)}/preview`, { keepDays }),
  setDatabaseRetention: (
    id: string,
    value: { keepDays: number | null; deletionConfirmation?: string[] },
    confirmation: string,
  ) => request<undefined>("PUT", `/api/retention/databases/${encodeURIComponent(id)}`, value, confirmation),
  setAlertChannel: (value: { format: AlertFormat; url?: string }, confirmation: string | undefined) =>
    request<undefined>("PUT", "/api/settings/alert-channel", value, confirmation),
  /** Sends a trial message, to the address typed or to the one saved. */
  tryAlertChannel: (value: { format: AlertFormat; url?: string }, confirmation: string | undefined) =>
    request<undefined>("POST", "/api/settings/alert-channel/trial", value, confirmation),

  accounts: () => request<{ accounts: (AccountRef & { createdAt: string; waysIn: WaysIn })[] }>("GET", "/api/accounts"),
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
