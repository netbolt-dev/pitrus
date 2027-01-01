import { randomBytes } from "node:crypto";

import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import {
  activatePlan,
  type AgentCondition,
  agentConditionReached,
  agentId as readAgentId,
  agentResumed,
  type AgentState,
  type AgentDatabaseSettings,
  type AgentDefinition,
  type AgentId,
  agentSettingsVariables,
  type ChainIndex,
  type ChainKey,
  chainId as readChainId,
  cleanUpProcedure,
  COPY_BACK_CHECK_LOG_LINES,
  COPY_BACK_CHECK_TASK,
  type ConnectedSession,
  type CopyBackCheck,
  copyBackCheckJobName,
  copyBackCheckPlan,
  copyBackPlan,
  databaseId as readDatabaseId,
  type DatabaseDetails,
  type DatabaseState,
  type DatabaseSummary,
  findAgentState,
  type FinishedStep,
  type FullBackupPace,
  deactivatePlan,
  databaseRef,
  handleKey,
  discardPlan,
  installAgentPlan,
  type KeptOffFacts,
  type KnownDatabase,
  latestFullBackup,
  type ObjectStorage,
  type OwnImageUpdate,
  type Person,
  type Plan,
  type PlatformAccess as ShellPlatformAccess,
  type PlatformRelease,
  type PlatformSession,
  type PlatformStep,
  parsePublicKey,
  parseVerifyingKey,
  PrivateKey,
  procedureId,
  type ProcedureId,
  type ProcedureProgress,
  ProcedureRefusedError,
  publicKeyOf,
  type ProcedureResult,
  readAgentCertificate,
  readRestoreSummary,
  readVerifiedObject,
  REPOINT_POINT_OF_NO_RETURN,
  repointPlan,
  RepositoryError,
  replicationPassword,
  requireCopyable,
  type ResourceName,
  reservedName,
  resourceName,
  restoreCleanUpPlan,
  restoredName,
  restoreOpenJob,
  restorePlan,
  type RestoreSelection,
  restoreSelection,
  restoreSource,
  type RestoreSummary,
  runProcedure,
  Secret,
  serverAgent,
  type ServerAgent,
  type ServerRef,
  type ServerSummary,
  type ShellContext,
  SigningKey,
  SUMMARY_TASK,
  type TaskVariable,
  UnreadableImageError,
  UnreadableStartupError,
  updateAgentPlan,
} from "@pitrus/core";
import { and, desc, eq, inArray, ne, notInArray } from "drizzle-orm";

import { AuditLogService } from "../audit/audit-log.service.js";
import { CLOCK, type Clock } from "../clock.js";
import { CONFIG } from "../config.module.js";
import type { Config } from "../config.js";
import type { Database } from "../database/database.js";
import { DATABASE } from "../database/database.module.js";
import {
  accountKeys,
  accounts,
  agents,
  masterKey,
  procedures,
  protectedDatabases,
  restoredDatabases,
  sealedSigningKeys,
} from "../database/schema.js";
import { type Actor, KeysService } from "../keys/keys.service.js";
import { PlatformKeyHolder } from "../keys/platform-key-holder.js";
import type { SignedRescueCopy } from "../keys/sealed-forms.js";
import { MonitoringService } from "../monitoring/monitoring.service.js";
import { OutboundAddresses } from "../outbound/outbound-addresses.js";
import { offeredImage } from "../registry/agent-image.js";
import { AGENT_SCHEDULE } from "../registry/agent-schedule.js";
import { ApiError, type ErrorCode } from "../security/api-error.js";
import { SettingsService } from "../settings/settings.service.js";
import { answerKey, type PendingRequest, type Phase } from "./pending-request.js";
import { PROCEDURE_PORTS, platformRateLimited, type ProcedurePorts, repositoryPrefix } from "./ports.js";
import { SessionSecrets } from "./session-secrets.js";
import { configuredArguments, configuredStartup } from "./manual-startup.js";
import { copyBackDatabases, fullBackupSeconds, keptOffFacts, repointDatabases } from "./switchover.js";
import { engineDisplayName } from "../registry/engine-names.js";
import { followLabels } from "../registry/labels.js";
import { ownRetentions, writeOwnRetention } from "../retention/own-retention.js";
import { type OfferedRetention, RetentionService } from "../retention/retention.service.js";

type ProcedureRow = typeof procedures.$inferSelect;
type AgentRow = typeof agents.$inferSelect;
type DatabaseRow = typeof protectedDatabases.$inferSelect;
type RestoredRow = typeof restoredDatabases.$inferSelect;
export type ProcedureState = ProcedureRow["state"];

/** The replication user activation creates in each database (docs/adr/0027). */
export const REPLICATION_USER = "pitrus";

/** What the plan of an installation is computed from, besides the signing key. */
interface InstallInput {
  readonly certificate: string;
}

/** What the plan of an activation or a deactivation is computed from, besides the secrets. */
interface DatabaseInput {
  readonly version: string;
  /** For a deactivation: whether the settings and files go too, which takes a restart. */
  readonly removeSettings?: boolean;
  /** For an activation: whether the person accepted that a restore would not be possible as things stand. */
  readonly restoreRiskAccepted?: boolean;
  /** In manual mode, for an activation: what the person read on the platform, without the main password. */
  readonly details?: ManualDetails;
  /**
   * In manual mode, for an activation once finished: the start-up arguments its `configure` step had the person add,
   * which the database has since, and the details read before it do not show.
   */
  readonly configured?: readonly string[];
}

/** What the plan of a restore is computed from, besides the chain keys and the main password (docs/adr/0033). */
interface RestoreInput {
  /** The minute to restore to, in UTC. */
  readonly target: string;
  /** The image the copy runs, in place of the original's. */
  readonly image: string | null;
  /** What the restore reads, chosen when it was planned: a resumed restore reads the same. */
  readonly selection: RestoreSelection;
  /** Whether the engine fills the copy's storage before its first start, which adds a step. */
  readonly prepares: boolean;
  /**
   * What the copy is made from, read of the original when the restore was planned, without a secret: a resumed restore
   * gives the copy the same image, data path and start-up, even once the original changed or left the network.
   */
  readonly original: FrozenOriginal;
}

/** The facts of the original a restore keeps from its plan: none secret, the values of its environment left out. */
interface FrozenOriginal {
  readonly image: string;
  readonly dataPath: string;
  readonly onPlatformNetwork: boolean | null;
  readonly startup:
    | { readonly channel: "arguments"; readonly command?: readonly string[]; readonly arguments: readonly string[] }
    | { readonly channel: "configuration-file"; readonly lines: readonly string[] };
  /** The names of the variables of its environment, whose values are read again, as secrets, at each run. */
  readonly environment: readonly string[];
}

/** The facts of an original a restore keeps, without a secret. */
function frozenOriginal(details: DatabaseDetails): FrozenOriginal {
  const { startup } = details;
  return {
    image: details.image,
    dataPath: details.dataPath,
    onPlatformNetwork: details.onPlatformNetwork ?? null,
    startup:
      startup.channel === "arguments"
        ? {
            channel: "arguments",
            ...(startup.command === undefined ? {} : { command: [...startup.command] }),
            arguments: [...startup.arguments],
          }
        : { channel: "configuration-file", lines: [...startup.lines] },
    environment: (startup.environment ?? []).map((variable) => variable.name),
  };
}

/**
 * The original as a run of a restore reads it: what the plan kept of it, the values of its environment and its main
 * password read now. A variable it no longer has is refused while the copy is still to be created, which takes the
 * environment; past that, no step reads its value.
 *
 * @throws {ApiError} `original_changed` If the original no longer has a variable the copy is to be created with.
 */
function thawedOriginal(frozen: FrozenOriginal, current: DatabaseDetails, created: boolean): DatabaseDetails {
  const environment = frozen.environment.map((name) => {
    const found = current.startup.environment?.find((variable) => variable.name === name);
    if (found !== undefined) return found;
    if (!created) throw new ApiError("original_changed");
    return { name, value: Secret.of("") };
  });
  const { onPlatformNetwork } = frozen;
  return {
    ...current,
    image: frozen.image,
    dataPath: frozen.dataPath,
    ...(onPlatformNetwork === null ? {} : { onPlatformNetwork }),
    startup: { ...frozen.startup, ...(environment.length === 0 ? {} : { environment }) },
  };
}

/** What the plan of a discard is computed from. */
interface DiscardInput {
  /** The restored copy, by the identifier of the restore that created it. */
  readonly restored: string;
  /** The name the person typed to confirm the discard, which the shell checks before anything. */
  readonly confirmation: string;
  /** Whether the copy is the working database a repoint made of it, which the agent abandons first. */
  readonly working?: boolean;
}

/** What the check of a copy back and the two switchovers are computed from (docs/adr/0037). */
interface SwitchoverInput {
  /** The restored copy, by the identifier of the restore that created it. */
  readonly restored: string;
  /** The version of the original, which the copy runs too. */
  readonly version: string;
}

/** What a copy back is computed from: what its check found, frozen, which the person confirms (docs/adr/0029). */
interface CopyBackProcedureInput extends SwitchoverInput {
  /** The check the copy back was planned from. */
  readonly checkProcedure: string;
  readonly check: CopyBackCheck;
  /** The pace of the original's latest full backup, read from its chains when the copy back was planned. */
  readonly pace: FullBackupPace | null;
  /** Whether it copies again the databases a copy back from this copy already replaced. */
  readonly copyAgain: boolean;
}

/** What a repoint is computed from (docs/adr/0036). */
interface RepointProcedureInput extends SwitchoverInput {
  /** The identifier the copy takes as a protected database, whose replication password derives from it. */
  readonly copyId: string;
  /** Whether the original is stopped once the agent released it. */
  readonly stopOriginal: boolean;
  /** What the restore summary said the copy keeps off for good. */
  readonly keptOff: KeptOffFacts;
  /** How long the copy's first full backup should last, from the original's latest one. */
  readonly fullBackupSeconds: number | null;
  /** In manual mode, the copy as the person would read it on the platform: the procedures on it after start there. */
  readonly copyDetails?: ManualDetails;
}

/** What the update of an agent is computed from (docs/adr/0059), frozen when planned: an interface updated since keeps it. */
interface UpdateInput {
  /** The image the agent ran, which going back puts again, and the one it is to run. */
  readonly from: string;
  readonly to: string;
  /** The databases the agent followed, which it must take up again. */
  readonly followed: readonly { readonly database: string; readonly readsLog: boolean }[];
}

/** The procedures of a restored copy that switch over to it, or check that one can: one at a time per copy. */
const SWITCHOVERS = ["copy-back-check", "copy-back", "repoint"] as const;

/**
 * How much log the agent holds waiting for its uploads, its outbox: 64 segments of 16 MiB, the agent's default
 * (apps/agent, `outboxLimit`), which a copy back's gap in protection counts with the original's bound (docs/adr/0029).
 */
const AGENT_OUTBOX_BYTES = 64 * 16 * 1024 * 1024;

/** How many times the logs of a copy back's check are read before the check finishes without its findings. */
const CHECK_READS = 3;

/** How long Pitrus proposes to keep a restored copy, in case the person regrets the restore: a week. */
export const KEEP_RESTORED_FOR = 7 * 24 * 60 * 60 * 1000;

/**
 * How many lines of the summary task's logs are read: the task prints far fewer, a thousand tables at most and a
 * hundred subscriptions, with a few more lines. No more than a platform gives at once: Dokploy refuses a request for
 * more than 10 000 lines, and the summary would never be read.
 */
const SUMMARY_LINES = 10_000;

/** How many times the logs of the summary task are read before the restore finishes without its summary. */
const SUMMARY_READS = 3;

/** How many tables of a summary are kept: the screen shows them, the count of the others. */
const SUMMARY_TABLES = 1000;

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
  /** Its own start-up command, in place of its image's, if it has one. */
  readonly command: readonly string[] | null;
  readonly arguments: readonly string[];
  readonly onPlatformNetwork: boolean;
}

/**
 * The steps each procedure shows, in the order of its plan (packages/core/src/procedures): the removal of a job
 * is part of the step that ran it, and is not shown apart. The test of the procedures checks them against the plans.
 */
const SHOWN_STEPS = {
  "install-agent": ["certificate", "deploy", "reporting"],
  "update-agent": ["deploy", "resumed"],
  activate: ["check-before", "configure", "restart", "check-after", "account", "agent", "tracking"],
  deactivate: ["agent", "abandoned", "configure", "restart", "check-after"],
  restore: ["write-inputs", "create", "fill", "remove-inputs", "start", "open"],
  discard: ["delete"],
  "copy-back-check": ["check"],
  "copy-back": ["stop-applications", "copy", "restart-applications", "agent"],
  repoint: [
    "prepare",
    "agent-abandon",
    "abandoned",
    "stop-applications",
    "stop-original",
    "configure-copy",
    "restart-copy",
    "account",
    "repoint-applications",
    "agent-track",
    "tracking",
  ],
} as const satisfies Record<ProcedureRow["kind"], readonly string[]>;

/** The steps of the clean-up of an agent's update, which goes back to the former version: shown, as no other clean-up. */
const GOING_BACK = ["deploy-former", "resumed-former"] as const;

/** Whether the update of an agent goes back, or went back, to the former version: not when given up before it ran. */
function goesBack(row: Pick<ProcedureRow, "kind" | "state" | "detail" | "progress">): boolean {
  if (row.kind !== "update-agent") return false;
  if (row.state === "cleaned-up") return row.progress !== null;
  return row.state === "cleaning-up" || (row.detail as { phase?: Phase } | null)?.phase === "clean-up";
}

/**
 * What going back has done: a clean-up keeps no list of its steps, but the wait for the former agent only starts once
 * it is deployed.
 */
function doneGoingBack(row: Pick<ProcedureRow, "state" | "detail" | "progress">): FinishedStep[] {
  const [deploy, resumed] = GOING_BACK;
  if (row.state === "cleaned-up") return [{ id: deploy }, { id: resumed }];
  const marks = (row.progress as ProcedureProgress | null)?.agentMarks ?? [];
  const waits =
    (row.detail as { step?: unknown } | null)?.step === resumed || marks.some((mark) => mark.step === resumed);
  return waits ? [{ id: deploy }] : [];
}

/**
 * The steps a procedure shows: a deactivation that keeps the settings stops once the agent released the database, a
 * restore by an engine that reloads a started copy has no step that fills it, and removes its inputs last, once its
 * one job that reads them is gone; a repoint that keeps the original running does not stop it, and the discard of a
 * working database has the agent abandon it first.
 */
export function stepsOf(row: Pick<ProcedureRow, "kind" | "input">): readonly string[] {
  const steps: readonly string[] = SHOWN_STEPS[row.kind];
  if (row.kind === "deactivate" && (row.input as Partial<DatabaseInput>).removeSettings !== true) {
    return steps.slice(0, 2);
  }
  if (row.kind === "restore" && (row.input as Partial<RestoreInput>).prepares === false) {
    return [...steps.filter((step) => step !== "fill" && step !== "remove-inputs"), "remove-inputs"];
  }
  if (row.kind === "repoint" && (row.input as Partial<RepointProcedureInput>).stopOriginal === false) {
    return steps.filter((step) => step !== "stop-original");
  }
  if (row.kind === "discard" && (row.input as Partial<DiscardInput>).working === true) {
    return ["agent", "abandoned", ...steps];
  }
  return steps;
}

/**
 * Whether a procedure deploys its agent, and so needs the agent's signing key: a restore, the check of a copy back and
 * the discard of a copy do not, but for the discard of a working database.
 */
function deploysAgent(row: Pick<ProcedureRow, "kind" | "input">): boolean {
  if (row.kind === "discard") return (row.input as Partial<DiscardInput>).working === true;
  return row.kind !== "restore" && row.kind !== "copy-back-check";
}

/** What the person is shown of a step to report, in manual mode: a secret is named, and shown on request only. */
export type ShownRequest =
  | Exclude<PendingRequest, { readonly kind: "apply" | "act" }>
  | (Extract<PendingRequest, { readonly kind: "act" }> & {
      /**
       * For the stop of the applications of a copy back: the clients its check found connected to the original, at
       * the time of the check, which the copy back was confirmed with. Not read again.
       */
      readonly connected?: readonly ConnectedSession[];
    })
  | {
      readonly kind: "apply";
      readonly phase: Phase;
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
    };

/**
 * The name of a server as the screens show it: `null` for the platform's own server, which the registry keeps as an
 * empty name (docs/adr/0027), or for an agent no longer known.
 */
function shownServer(name: string | undefined): string | null {
  return name === undefined || name === "" ? null : name;
}

function shownRequest(request: PendingRequest): ShownRequest {
  if (request.kind !== "apply") return plain(request) as unknown as ShownRequest;
  const { instruction } = request;
  return {
    kind: "apply",
    phase: request.phase,
    step: request.step,
    message: instruction.message,
    values: Object.entries(instruction.values).map(([name, value]) =>
      value instanceof Secret ? { name, secret: true } : { name, value },
    ),
    files: instruction.files.map((file, index) =>
      file.content instanceof Secret
        ? { index, name: file.name, secret: true }
        : { index, name: file.name, content: file.content },
    ),
    asks: [...instruction.asks],
    ...(request.check === undefined ? {} : { check: request.check }),
    resumed: request.resumed,
  };
}

/** Thrown by the person of manual mode when a step waits for their report: the run stops there. */
class AwaitingPerson extends Error {
  constructor() {
    super("The procedure waits for the person to report a step.");
    this.name = "AwaitingPerson";
  }
}

/** A copy a restore created, as the screens show it: never a secret. */
export interface RestoredView {
  readonly id: string;
  readonly databaseId: string;
  readonly databaseName: string;
  /** Where the platform shows its original, empty until Pitrus read it, and the original's host name. */
  readonly databasePlace: readonly string[];
  readonly databaseHost: string;
  readonly name: string;
  readonly target: string;
  readonly image: string | null;
  readonly state: RestoredRow["state"];
  readonly summary: RestoreSummaryView | null;
  readonly keepUntil: string | null;
  readonly createdAt: string;
  /**
   * The name of the server it runs on, its original's, as the platform shows it: `null` for the platform's own server,
   * which it shows unnamed.
   */
  readonly server: string | null;
  /** Since when the applications use it, for a working database: when its repoint made it one. */
  readonly workingSince: string | null;
  /** The discard under way, if one is. */
  readonly discard: string | null;
  /** The check of a copy back, the copy back or the repoint under way on it, if one is. */
  readonly switchover: { readonly id: string; readonly kind: ProcedureRow["kind"] } | null;
}

/**
 * The summary of a restore as the screens show it: the tables kept, how many more there are, and whether the logs read
 * lost the start of the summary, which the screen then says.
 */
export type RestoreSummaryView = RestoreSummary;

/** What the screens show of a procedure: never a secret. */
export interface ProcedureView {
  readonly id: string;
  readonly kind: ProcedureRow["kind"];
  readonly agentId: string;
  readonly databaseId: string | null;
  readonly state: ProcedureState;
  readonly detail: Record<string, unknown> | null;
  readonly finished: readonly {
    readonly id: string;
    readonly skipped?: boolean;
    /** Objects a deletion left in the bucket, its key refused it, for a rule of the bucket to expire. */
    readonly left?: boolean;
    readonly notes?: unknown;
  }[];
  /** The steps of the plan, in order, when the session holds what the plan is computed from. */
  readonly steps: readonly string[];
  readonly pending: ShownRequest | null;
  /** For a restore and a discard: the copy. */
  readonly restored: RestoredView | null;
  /** For a restore: the chains whose keys the session must hand over before the run can go on. */
  readonly chainKeys: { readonly needed: boolean; readonly held: boolean } | null;
  /** The account that planned it, by its name now; `null` once the account is removed. */
  readonly createdBy: { readonly id: string; readonly name: string } | null;
  /**
   * What it is about, for its title: the database it acts on (the original, for a restore, a discard, the check of a
   * copy back and a switchover), `null` for an agent's installation or update, or a database since forgotten, with where the
   * platform shows it, empty until Pitrus read it, and its host name; and the name of the server it runs on, `null`
   * for the platform's own server, which the platform shows unnamed.
   */
  readonly subject: {
    readonly database: string | null;
    readonly place: readonly string[];
    readonly host: string | null;
    readonly server: string | null;
  };
  /** For the update of an agent: the version it ran, and the one it is to run, by their images. */
  readonly versions: { readonly from: string; readonly to: string } | null;
  /** Whether the update of an agent goes back, or went back, to the former version. */
  readonly goingBack: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** When it finished, or its clean-up did; `null` while it is unfinished, or if it ended before this was kept. */
  readonly finishedAt: string | null;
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
  /** Where a service can be put next to the database: the agent of its server goes there. */
  readonly placeRef: string | null;
  readonly protection: { readonly id: string; readonly state: DatabaseRow["state"] } | null;
  readonly agent: { readonly id: string; readonly state: AgentRow["state"] } | null;
  /**
   * When no agent is found on the server but agents installed elsewhere may be on it under another name: those
   * agents, for the person to say whether the server is one of theirs, or another one (docs/adr/0027).
   */
  readonly serverQuestion: readonly { readonly id: string; readonly serverName: string }[] | null;
  /** Two agents, or two servers, carry the server's name: no agent goes on it until the names differ. */
  readonly serverAmbiguous: boolean;
}

/**
 * What finding the agent of a server goes by: in the modes with a key, the servers the platform lists; nothing in
 * manual mode.
 */
interface ServerContext {
  readonly listed?: readonly ServerSummary[];
  /**
   * The person whose request prepares a procedure: the registry then follows the platform, an agent installed by hand
   * matched with its server and an agent's server renamed, each written to the audit log. Absent on a read, which
   * shows what it finds and writes nothing.
   */
  readonly actor?: Actor;
}

/** What the protection of a database checks before anything, shown with its remedy. */
export interface DatabaseCheck extends PlatformDatabase {
  /** The version read from the image's tag, to prefill: never a proof, the first job checks it. */
  readonly versionHint: string | null;
  readonly supportedVersion: boolean | null;
  /**
   * Why a restore would not be possible as things stand, if it would not: the database runs an image whose entry point
   * the engine does not know, whatever its start-up; or the engine cannot read or neutralize its start-up.
   */
  readonly restoreRisk: "unreadable-image" | "unreadable-startup" | null;
  readonly detached: boolean;
  readonly mainPasswordKnown: boolean;
  /** What its kept duration is chosen from (docs/adr/0063). */
  readonly retention: OfferedRetention;
}

/** The code of the interface for a refusal of the core, or `procedure_refused` for one it does not name. */
function refusalCode(error: ProcedureRefusedError): ErrorCode {
  const codes: Partial<Record<ProcedureRefusedError["code"], ErrorCode>> = {
    "unsupported-version": "unsupported_version",
    "engine-mismatch": "engine_mismatch",
    "detached-database": "detached_database",
    "unreadable-startup": "unreadable_startup",
    "missing-chain-key": "chain_keys_needed",
    "main-password-missing": "main_password_unknown",
    "databases-differ": "databases_differ",
    "not-enough-space": "not_enough_space",
    "lock-table-too-small": "lock_table_too_small",
    "roles-missing": "roles_missing",
    "tool-outdated": "tool_outdated",
    "add-on-versions-differ": "add_on_versions_differ",
  };
  return codes[error.code] ?? "procedure_refused";
}

function newIdentifier(length: number): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  return [...randomBytes(length)].map((byte) => alphabet[byte % 32]).join("");
}

function plain(value: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

/** A secret of a manual instruction, by its place: shown on request only. */
export type SecretPath = { readonly value: string } | { readonly file: number };

/**
 * The procedures of S16 (docs/adr/0027): installing an agent, protecting a database and deactivating it. Their plans
 * come from the core, computed again for each run from the registry, the settings and the secrets the session handed
 * over, the same each time; the shell carries them out in the background, and its cursor is kept in the tool data.
 */
@Injectable()
export class ProceduresService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger("Procedures");
  /** The runs going on in this process, by procedure. */
  private readonly runs = new Map<string, Promise<void>>();
  /** The checks of the protected databases that follow runs (`checkDatabasesAfter`). */
  private readonly checks = new Set<Promise<void>>();
  /** The platform was asked to replace this process: no run starts meanwhile. */
  private replacing = false;

  constructor(
    @Inject(DATABASE) private readonly database: Database,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(AuditLogService) private readonly audit: AuditLogService,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(PlatformKeyHolder) private readonly platformKeys: PlatformKeyHolder,
    @Inject(SessionSecrets) private readonly secrets: SessionSecrets,
    @Inject(OutboundAddresses) private readonly outbound: OutboundAddresses,
    @Inject(PROCEDURE_PORTS) private readonly ports: ProcedurePorts,
    @Inject(MonitoringService) private readonly monitoring: MonitoringService,
    @Inject(KeysService) private readonly keys: KeysService,
    @Inject(RetentionService) private readonly retention: RetentionService,
  ) {}

  onModuleInit(): void {
    this.interruptLeftOver();
  }

  /**
   * At start, a procedure that was running, cleaning up or waiting for the person when the server stopped is
   * interrupted: no run goes on, and no step waits in memory. The screens offer to resume it or to clean it up.
   */
  interruptLeftOver(): void {
    const left = this.database
      .select()
      .from(procedures)
      .where(inArray(procedures.state, ["running", "cleaning-up", "awaiting-person"]))
      .all();
    for (const row of left) {
      const phase: Phase =
        row.state === "cleaning-up" || (row.detail as { phase?: Phase } | null)?.phase === "clean-up"
          ? "clean-up"
          : "run";
      this.update(row.id, { state: "interrupted", detail: { phase, error: "ServerStopped" } });
    }
    if (left.length > 0) this.logger.log(`${String(left.length)} procedure(s) left unfinished are interrupted.`);
  }

  async onModuleDestroy(): Promise<void> {
    await this.settled();
  }

  /** Resolves once no run goes on: for tests and the server's stop. */
  async settled(): Promise<void> {
    while (this.runs.size > 0 || this.checks.size > 0) {
      await Promise.allSettled([...this.runs.values(), ...this.checks]);
    }
  }

  /**
   * Once a run is over, while the session still holds the platform key, checks that each protected database can still
   * be restored as the platform describes it now (docs/adr/0023-monitoring.md): a start-up changed since the last
   * procedure alerts before any emergency. In manual mode, or once the key is gone, nothing is read. The run does not
   * wait for it, and a failure only goes to the log, by its kind.
   */
  private checkDatabasesAfter(token: string): void {
    let session: PlatformSession;
    try {
      session = this.session(token);
    } catch {
      return;
    }
    const databases = this.database
      .select({ id: protectedDatabases.id, agentId: protectedDatabases.agentId, ref: protectedDatabases.platformRef })
      .from(protectedDatabases)
      .where(eq(protectedDatabases.state, "protected"))
      .all()
      .map((row) => ({
        agent: readAgentId(row.agentId),
        database: readDatabaseId(row.id),
        ref: row.ref as DatabaseDetails["ref"],
      }));
    if (databases.length === 0) return;
    const check: Promise<void> = this.monitoring
      .checkDatabases(session, databases)
      .then(
        (results) => {
          for (const result of results) {
            if (result.status === "failed") {
              this.logger.warn(`The platform could not be read for the database ${result.database}.`);
            }
          }
        },
        (error: unknown) => {
          this.logger.warn(
            `The protected databases could not be checked (${error instanceof Error ? error.name : "Error"}).`,
          );
        },
      )
      .finally(() => {
        this.checks.delete(check);
      });
    this.checks.add(check);
  }

  // --- What the platform key sees -----------------------------------------------------------------------------------

  /** The databases the session's platform key sees, with their protection and the agent of their server. */
  async platformDatabases(
    sessionToken: string,
  ): Promise<{ readonly databases: PlatformDatabase[]; readonly release: PlatformRelease }> {
    const session = this.session(sessionToken);
    // The platform's release, for the person to be warned of one the adapter does not support before acting.
    const [summaries, listed, release] = await this.platformCall(() =>
      Promise.all([session.listDatabases(), session.listServers(), session.release()]),
    );
    followLabels(this.database, summaries);
    const databases = summaries
      .filter((summary) => summary.engine === this.ports.engine.name)
      .map((summary) => this.known(summary, { listed }));
    return { databases, release: { name: release.name, supported: release.supported } };
  }

  /** What protecting a database checks first, read with the session's platform key. */
  async checkDatabase(sessionToken: string, ref: string): Promise<DatabaseCheck> {
    const session = this.session(sessionToken);
    const details = await this.readDetails(session, ref);
    return this.checkOf(details, { listed: await this.platformCall(() => session.listServers()) });
  }

  /**
   * Changes the name the platform shows a protected database by, and follows it (docs/adr/0056): one write, which stops
   * nothing, so no procedure. Its agent takes the name with its next settings. A name of the form Pitrus gives is
   * refused, and so is renaming a database Pitrus created: it finds those by their names.
   */
  async renameDatabase(actor: Actor, sessionToken: string, id: string, name: string): Promise<void> {
    const database = this.databaseRow(id);
    if (database.state === "abandoned") throw new ApiError("database_not_found");
    if (reservedName(name)) throw new ApiError("name_reserved");
    const ref = database.platformRef as DatabaseDetails["ref"];
    const outcome = await this.platformCall(() => this.session(sessionToken).renameDatabase(ref, name));
    if (outcome === "unseen") throw new ApiError("database_not_on_platform");
    if (outcome === "created-by-pitrus") throw new ApiError("restored_not_renamed");
    if (outcome === "not-taken") throw new ApiError("rename_not_taken");
    followLabels(this.database, [{ ref, name, place: [] }]);
    if (database.name === name) return;
    this.audit.record("database_renamed", actor, { databaseId: database.id, from: database.name, to: name });
  }

  /**
   * Has the platform run Pitrus on another image, in the place of this process (docs/adr/0058). Refused while a run goes
   * on, which the change would interrupt; and no run starts from here on, unless this process turns out to stay.
   */
  async replaceServer(sessionToken: string, container: string, image: string): Promise<OwnImageUpdate> {
    if (this.replacing) throw new ApiError("update_running");
    if (this.runs.size > 0) throw new ApiError("update_procedure_running");
    const session = this.session(sessionToken);
    const stays = (): void => {
      this.replacing = false;
    };
    this.replacing = true;
    try {
      const update = await this.platformCall(() => session.updateOwnImage(container, image));
      if (update.state === "asked") void update.ended.then(stays, stays);
      else stays();
      return update;
    } catch (error) {
      stays();
      throw error;
    }
  }

  /** In manual mode, what protecting a database checks first, from what the person read on the platform. */
  checkManual(details: ManualDetails): DatabaseCheck {
    if (this.settings.platformAccess()?.mode !== "manual") throw new ApiError("manual_mode_only");
    return this.checkOf(this.detailsFrom(details, Secret.of("unknown")), {});
  }

  /**
   * Answers the question a server without an agent asks (docs/adr/0027): it is the server of an agent installed
   * elsewhere, which the platform now shows under another name. The agent follows it, under the platform's reference
   * in the modes with a key, under the new name by hand; no agent is installed on it.
   */
  async matchServer(
    actor: Actor,
    sessionToken: string,
    agentId: string,
    input: { readonly server: string | null; readonly serverName: string },
  ): Promise<void> {
    const platform = this.ports.platform(null, this.outbound.rule);
    const serverName = input.serverName;
    let server: ServerRef;
    let context: ServerContext;
    if (this.settings.platformAccess()?.mode === "manual") {
      server = platform.serverRefShown(serverName);
      context = {};
    } else {
      const session = this.session(sessionToken);
      const [summaries, listed] = await this.platformCall(() =>
        Promise.all([session.listDatabases(), session.listServers()]),
      );
      // The server of a database the key sees, as it shows it: a question is only ever asked of one.
      const seen = summaries.find((item) => item.server === input.server && (item.serverName ?? "") === serverName);
      if (seen === undefined) throw new ApiError("database_not_found");
      server = seen.server;
      // A read: an agent the name matches is not one the person is asked about.
      context = { listed };
    }
    const found = this.agentOfServer(server, serverName, context);
    if (found.kind !== "question" || !found.agents.includes(agentId)) throw new ApiError("server_not_asked");
    const agent = this.agentRow(agentId);
    // By hand, an agent the platform gave a reference keeps it: its server only shows another name now.
    const byName = platform.serverNameIn(agent.serverRef as ServerRef) !== undefined;
    const kept = context.listed === undefined && !byName ? (agent.serverRef as ServerRef) : server;
    this.matchAgent(actor, agentId, kept, serverName, false);
  }

  private checkOf(details: DatabaseDetails, context: ServerContext): DatabaseCheck {
    const { engine } = this.ports;
    const hint = /:(\d+(?:\.\d+)?)(?:[-@]|$)/u.exec(details.image)?.[1];
    const versionHint = hint !== undefined && engine.supports(hint) ? hint : null;
    let restoreRisk: DatabaseCheck["restoreRisk"] = null;
    try {
      engine.restoredStartup(details.startup, { image: details.image, dataPath: details.dataPath });
    } catch (error) {
      if (!(error instanceof UnreadableStartupError)) throw error;
      restoreRisk = error instanceof UnreadableImageError ? "unreadable-image" : "unreadable-startup";
    }
    return {
      ...this.known(details, context),
      versionHint,
      supportedVersion: versionHint === null ? null : true,
      restoreRisk,
      detached: details.onPlatformNetwork === false,
      mainPasswordKnown: details.mainPassword !== undefined,
      retention: this.retention.offered(details.ref, engine.name, versionHint),
    };
  }

  /** The details of a database the person entered in manual mode, with its main password when the session holds it. */
  private detailsFrom(manual: ManualDetails, mainPassword: Secret | undefined): DatabaseDetails {
    const platform = this.ports.platform(null, this.outbound.rule);
    const channel = platform.capabilities.settingsChannel;
    // The reference a session would list the database under: both modes protect it once.
    const ref = platform.databaseRefShown(manual.ref);
    if (ref === undefined) throw new ApiError("database_ref_invalid");
    // The server by the name the platform shows it, empty for the platform's own (docs/adr/0027).
    const serverName = manual.server.trim();
    return {
      ref,
      name: manual.name,
      engine: this.ports.engine.name,
      image: manual.image,
      server: platform.serverRefShown(serverName),
      ...(serverName === "" ? {} : { serverName }),
      place: [],
      ...(manual.placeRef === null ? {} : { placeRef: manual.placeRef as DatabaseDetails["placeRef"] & string }),
      host: manual.host,
      port: manual.port,
      mainUser: manual.mainUser,
      ...(mainPassword === undefined ? {} : { mainPassword }),
      startup:
        channel === "arguments"
          ? {
              channel: "arguments",
              ...(manual.command === null ? {} : { command: manual.command }),
              arguments: manual.arguments,
            }
          : { channel: "configuration-file", lines: manual.arguments },
      files: [],
      dataVolumes: manual.dataVolumes,
      dataPath: manual.dataPath,
      status: "running",
      onPlatformNetwork: manual.onPlatformNetwork,
    };
  }

  // --- Planning -----------------------------------------------------------------------------------------------------

  /**
   * Plans the installation of an agent on a server: the agent is registered as installing, with its signing key
   * sealed for each administrator given, and its certificate checked against the certification key.
   */
  async planInstall(
    actor: Actor,
    sessionToken: string,
    input: {
      readonly agentId: string;
      readonly server: string;
      readonly serverName: string;
      readonly placeRef: string | null;
      readonly verifyingKey: string;
      readonly certificate: Uint8Array;
      readonly sealedCopies: Readonly<Record<string, string>>;
      /** The key sealed to the master key too, for whoever has only the rescue file left (docs/adr/0057). */
      readonly rescueCopy: SignedRescueCopy;
      readonly heartbeatUrl: string | null;
      /** The person said the server is none of those the question named: a new agent may go on it. */
      readonly otherServer: boolean;
    },
  ): Promise<string> {
    const image = this.config.agentImage;
    if (image === undefined) throw new ApiError("agent_image_missing");
    const serverName = input.serverName.trim();
    const context = await this.installTarget(sessionToken, input.server, serverName);
    // The agent calls its heartbeat address: it follows the rule of outbound addresses as any address saved does.
    if (input.heartbeatUrl !== null) await this.outbound.check(input.heartbeatUrl);
    let agent: AgentId;
    try {
      agent = readAgentId(input.agentId);
      parseVerifyingKey(input.verifyingKey);
    } catch {
      throw new ApiError("invalid_request");
    }
    const master = this.database.select().from(masterKey).get();
    if (master === undefined) throw new ApiError("master_key_missing");
    try {
      const certificate = readAgentCertificate(input.certificate, parseVerifyingKey(master.certificationKey), agent);
      if (certificate.signingKey !== input.verifyingKey) throw new Error("Another key.");
    } catch {
      throw new ApiError("invalid_certificate");
    }
    const now = this.clock.now().toISOString();
    const id = procedureId(`i${newIdentifier(15)}`);
    this.database.transaction((tx) => {
      // The agent of the server, found in the transaction that adds one: an agent matched or installed meanwhile
      // counts, and nothing in between can add a second agent on the server.
      const found = this.agentOfServer(input.server as ServerRef, serverName, context);
      if (found.kind === "agent" || found.kind === "match") throw new ApiError("agent_exists");
      if (found.kind === "ambiguous") throw new ApiError("server_ambiguous");
      if (found.kind === "question" && !input.otherServer) throw new ApiError("server_question");
      if (tx.select().from(agents).where(eq(agents.id, agent)).get() !== undefined) {
        throw new ApiError("agent_exists");
      }
      // The key is sealed for the person who made it, and only for administrators with an account key.
      if (input.sealedCopies[actor.account.id] === undefined) throw new ApiError("own_copy_missing");
      const holders = new Set(
        tx
          .select({ accountId: accountKeys.accountId })
          .from(accountKeys)
          .all()
          .map((row) => row.accountId),
      );
      if (Object.keys(input.sealedCopies).some((accountId) => !holders.has(accountId))) {
        throw new ApiError("unknown_recipient");
      }
      tx.insert(agents)
        .values({
          id: agent,
          resourceName: resourceName({ purpose: "agent", owner: agent }),
          serverRef: input.server,
          serverName,
          placeRef: input.placeRef,
          verifyingKey: input.verifyingKey,
          image,
          heartbeatUrl: input.heartbeatUrl,
          state: "installing",
          createdAt: now,
          updatedAt: now,
        })
        .run();
      for (const [accountId, sealed] of Object.entries(input.sealedCopies)) {
        tx.insert(sealedSigningKeys).values({ agentId: agent, accountId, sealed, createdAt: now }).run();
      }
      this.keys.addRescueCopy(tx, agent, input.verifyingKey, input.rescueCopy);
      tx.insert(procedures)
        .values({
          id,
          kind: "install-agent",
          agentId: agent,
          databaseId: null,
          input: { certificate: Buffer.from(input.certificate).toString("base64") } satisfies InstallInput,
          state: "ready",
          answers: {},
          createdBy: actor.account.id,
          createdAt: now,
          updatedAt: now,
        })
        .run();
      this.audit.record("procedure_planned", actor, { procedureId: id, kind: "install-agent", agentId: agent });
    });
    return id;
  }

  /**
   * Plans the update of an agent to the version this interface installs (docs/adr/0059). The databases it must take up
   * again are those its state lists now, kept with the procedure: the new agent's own states say nothing of those it
   * would have lost.
   */
  async planUpdate(actor: Actor, sessionToken: string, agentId: string): Promise<string> {
    const agent = this.agentRow(agentId);
    if (agent.state !== "installed") throw new ApiError("agent_not_installed");
    if (this.config.agentImage === undefined) throw new ApiError("agent_image_missing");
    const to = offeredImage(agent.image, this.config.agentImage);
    if (to === undefined) throw new ApiError("agent_up_to_date");
    // An agent the platform cannot place is refused now, rather than by a procedure that could only be given up.
    await this.agentServer(agent, sessionToken, actor);
    const followed = await this.followedBy(agent);
    const id = procedureId(`u${newIdentifier(15)}`);
    this.database.transaction((tx) => {
      this.insertProcedure(tx, actor, id, "update-agent", agent.id, null, { from: agent.image, to, followed });
      this.audit.record("procedure_planned", actor, {
        procedureId: id,
        kind: "update-agent",
        agentId: agent.id,
        from: agent.image,
        to,
      });
    });
    return id;
  }

  /**
   * The databases an agent follows now, of those the registry protects: the only ones its next settings hold. Without
   * a state to tell, or with one that does not verify, every protected database, asked for without its log.
   */
  private async followedBy(agent: AgentRow): Promise<UpdateInput["followed"]> {
    let state: AgentState | undefined;
    try {
      state = await this.stateOf(agent);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (!(error instanceof RepositoryError)) throw new ApiError("storage_unreachable");
    }
    const rows = this.database
      .select({ id: protectedDatabases.id })
      .from(protectedDatabases)
      .where(and(eq(protectedDatabases.agentId, agent.id), eq(protectedDatabases.state, "protected")))
      .all();
    if (state === undefined) return rows.map((row) => ({ database: row.id, readsLog: false }));
    const listed = new Map<string, DatabaseState>(state.databases.map((one) => [one.database, one]));
    return rows.flatMap((row) => {
      const one = listed.get(row.id);
      return one === undefined ? [] : [{ database: row.id, readsLog: one.retainedLogBytes !== undefined }];
    });
  }

  /**
   * Plans the protection of a database the session's platform key sees, by the agent of its server, which must be
   * installed. A database whose restore would not be possible as things stand is protected only once the person
   * accepted it.
   */
  async planActivation(
    actor: Actor,
    sessionToken: string,
    input: {
      readonly ref: string;
      readonly version: string;
      readonly restoreRiskAccepted: boolean;
      /** Its own kept duration, in days; `null` for the general one (docs/adr/0063). */
      readonly keepDays: number | null;
      /** In manual mode, what the person read on the platform, and the main password, held for the session. */
      readonly manual?: { readonly details: ManualDetails; readonly mainPassword: string };
    },
  ): Promise<{ readonly procedureId: string; readonly databaseId: string }> {
    const manual = this.settings.platformAccess()?.mode === "manual";
    if (manual !== (input.manual !== undefined))
      throw new ApiError(manual ? "manual_details_needed" : "manual_mode_only");
    let check: DatabaseCheck;
    let details: DatabaseDetails;
    if (input.manual === undefined) {
      const session = this.session(sessionToken);
      details = await this.readDetails(session, input.ref);
      check = this.checkOf(details, { listed: await this.platformCall(() => session.listServers()), actor });
    } else {
      details = this.detailsFrom(input.manual.details, Secret.of(input.manual.mainPassword));
      check = this.checkOf(details, {});
    }
    if (!this.ports.engine.supports(input.version)) throw new ApiError("unsupported_version");
    if (check.serverAmbiguous) throw new ApiError("server_ambiguous");
    if (check.detached) throw new ApiError("detached_database");
    if (check.restoreRisk !== null && !input.restoreRiskAccepted) throw new ApiError("restore_risk_not_accepted");
    if (check.agent?.state !== "installed") throw new ApiError("agent_not_installed");
    if (check.protection !== null) throw new ApiError("database_protected");
    // The one it had is taken as it was: it gives way to a shorter general one, and waits while nothing is deleted.
    if (input.keepDays !== null && input.keepDays !== check.retention.ownKeepDays) {
      this.retention.checkOwn(input.keepDays);
    }
    const now = this.clock.now().toISOString();
    const id = procedureId(`a${newIdentifier(15)}`);
    const database = readDatabaseId(`db-${newIdentifier(12)}`);
    const agent = check.agent.id;
    this.database.transaction((tx) => {
      tx.insert(protectedDatabases)
        .values({
          id: database,
          agentId: agent,
          platformRef: details.ref,
          name: details.name,
          place: details.place.length === 0 ? null : [...details.place],
          engine: this.ports.engine.name,
          version: input.version,
          host: details.host,
          port: details.port,
          replicationUser: REPLICATION_USER,
          passwordGeneration: 1,
          state: "activating",
          createdAt: now,
          updatedAt: now,
        })
        .run();
      // Kept too when it is given up while an earlier protection had one, so that the next starts from the last choice.
      if (input.keepDays !== null || check.retention.ownKeepDays !== null) {
        const { ref: platformRef, name } = details;
        this.ownRetention(tx, actor, { agentId: agent, id: database, platformRef, name }, input.keepDays);
      }
      this.insertProcedure(tx, actor, id, "activate", agent, database, {
        version: input.version,
        restoreRiskAccepted: input.restoreRiskAccepted,
        ...(input.manual === undefined ? {} : { details: input.manual.details }),
      });
      this.audit.record("procedure_planned", actor, {
        procedureId: id,
        kind: "activate",
        agentId: agent,
        databaseId: database,
        ...(check.restoreRisk === null ? {} : { restoreRiskAccepted: true }),
      });
    });
    if (input.manual !== undefined) {
      this.secrets.hold(
        sessionToken,
        actor.account.id,
        `main-password:${database}`,
        Secret.of(input.manual.mainPassword),
      );
    }
    return { procedureId: id, databaseId: database };
  }

  /** Gives a database about to be protected the kept duration of its own it takes, or none (docs/adr/0063). */
  private ownRetention(
    tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
    actor: Actor,
    row: { readonly agentId: string; readonly id: string; readonly platformRef: string; readonly name: string },
    keepDays: number | null,
  ): void {
    const { agentId, id, platformRef, name } = row;
    writeOwnRetention(tx, { agentId, databaseId: id, platformRef, keepDays }, this.clock.now());
    this.audit.record("database_retention_changed", actor, { databaseId: id, name, keepDays });
  }

  /** In manual mode, holds a database's main password for the session again, for the procedures that need it. */
  holdMainPassword(sessionToken: string, actor: Actor, databaseId: string, password: string): Date {
    if (this.settings.platformAccess()?.mode !== "manual") throw new ApiError("manual_mode_only");
    const row = this.database.select().from(protectedDatabases).where(eq(protectedDatabases.id, databaseId)).get();
    if (row === undefined) throw new ApiError("database_not_found");
    const expiresAt = this.secrets.hold(sessionToken, actor.account.id, `main-password:${row.id}`, Secret.of(password));
    this.audit.record("main_password_handed_over", actor, { databaseId: row.id });
    return expiresAt;
  }

  /** Plans the deactivation of a protected database, its settings and files removed too when the person wants. */
  async planDeactivation(
    actor: Actor,
    sessionToken: string,
    databaseId: string,
    removeSettings: boolean,
  ): Promise<string> {
    const found = this.database.select().from(protectedDatabases).where(eq(protectedDatabases.id, databaseId)).get();
    if (found?.state !== "protected") throw new ApiError("database_not_found");
    // Its agent's server is found before anything is planned: an agent the platform cannot place is refused here.
    await this.agentServer(this.agentRow(found.agentId), sessionToken, actor);
    // Read again after the platform answered: another request may have planned it meanwhile.
    const row = this.database.select().from(protectedDatabases).where(eq(protectedDatabases.id, databaseId)).get();
    if (row?.state !== "protected") throw new ApiError("database_not_found");
    const now = this.clock.now().toISOString();
    const id = procedureId(`d${newIdentifier(15)}`);
    this.database.transaction((tx) => {
      this.insertProcedure(tx, actor, id, "deactivate", row.agentId, row.id, { version: row.version, removeSettings });
      tx.update(protectedDatabases)
        .set({ state: "deactivating", updatedAt: now })
        .where(eq(protectedDatabases.id, row.id))
        .run();
      this.audit.record("procedure_planned", actor, {
        procedureId: id,
        kind: "deactivate",
        agentId: row.agentId,
        databaseId: row.id,
      });
    });
    return id;
  }

  /**
   * Plans the restore of a protected database to a minute, next to it (docs/adr/0033): what it reads is chosen now,
   * from the chains the monitoring verified, and kept with the procedure, so that each run reads the same. The original
   * is read now too, with the session's key or from what the person entered, and a restore the core would refuse is
   * refused before any key is opened. Gives the chains whose keys the browser opens next.
   */
  async planRestore(
    actor: Actor,
    sessionToken: string,
    input: { readonly databaseId: string; readonly target: string; readonly image: string | null },
  ): Promise<{ readonly procedureId: string; readonly chains: readonly string[] }> {
    const database = this.databaseRow(input.databaseId);
    if (database.state === "activating") throw new ApiError("database_not_found");
    const target = new Date(input.target);
    if (Number.isNaN(target.getTime()) || target.getTime() % 60_000 !== 0) throw new ApiError("invalid_request");
    const agent = this.agentRow(database.agentId);
    // A restore goes next to the original, with its image and settings: an original the platform no longer has is
    // refused, its backups kept (architecture, section 9.2).
    const details = await this.detailsOf(database, sessionToken, true).catch((error: unknown) => {
      if (error instanceof ApiError && error.code === "database_not_on_platform") {
        throw new ApiError("original_not_on_platform");
      }
      throw error;
    });
    const { engine } = this.ports;
    // The window as the last verification of the repository reads it, a round taken now.
    await this.monitoring.check();
    const { chains, unusable } = this.monitoring.chainsOf(readAgentId(agent.id), readDatabaseId(database.id));
    const source = restoreSource(chains, target, { engine, now: this.clock.now(), unusable });
    if (source === undefined) throw new ApiError("outside_window");
    const selection = restoreSelection(source);
    const id = procedureId(`r${newIdentifier(15)}`);
    const restoreInput: RestoreInput = {
      target: target.toISOString(),
      image: input.image,
      selection,
      prepares: engine.capabilities(selection.chain.engine.version).restoreMode === "prepare-storage",
      original: frozenOriginal(details),
    };
    // The plan the runs will compute, with keys that stand in for the chains' own: a refusal stops here.
    this.restorePlanOf(id, restoreInput, details, agent, undefined);
    const now = this.clock.now().toISOString();
    this.database.transaction((tx) => {
      tx.insert(procedures)
        .values({
          id,
          kind: "restore",
          agentId: agent.id,
          databaseId: database.id,
          input: { ...restoreInput },
          state: "ready",
          answers: {},
          createdBy: actor.account.id,
          createdAt: now,
          updatedAt: now,
        })
        .run();
      tx.insert(restoredDatabases)
        .values({
          id,
          databaseId: database.id,
          name: restoredName(id),
          platformRef: null,
          target: restoreInput.target,
          image: input.image,
          state: "restoring",
          summary: null,
          keepUntil: null,
          createdAt: now,
          updatedAt: now,
        })
        .run();
      this.audit.record("procedure_planned", actor, {
        procedureId: id,
        kind: "restore",
        agentId: agent.id,
        databaseId: database.id,
        target: restoreInput.target,
      });
    });
    return { procedureId: id, chains: selection.keys.map((key) => key.chain) };
  }

  /**
   * The sealed keys of the chains a restore reads, each checked against the index that lists it, for the browser to
   * open with the master key (docs/adr/0007): base64, by chain.
   */
  async sealedChainKeys(id: string): Promise<Record<string, string>> {
    const row = this.row(id);
    if (row.kind !== "restore") throw new ApiError("procedure_not_found");
    const { selection } = row.input as unknown as RestoreInput;
    const storage = this.storage();
    const sealed: Record<string, string> = {};
    for (const key of selection.keys) {
      try {
        sealed[key.chain] = Buffer.from(await readVerifiedObject(storage, key.sealedKey)).toString("base64");
      } catch (error) {
        this.logger.warn(`A sealed chain key could not be read (${error instanceof Error ? error.name : "Error"}).`);
        throw new ApiError("storage_unreachable");
      }
    }
    return sealed;
  }

  /**
   * Holds, for the session, the keys of the chains a restore reads, opened in the browser: each chain the restore
   * reads, and none other. They are forgotten as the session's other secrets are.
   */
  async holdChainKeys(
    sessionToken: string,
    actor: Actor,
    id: string,
    keys: Readonly<Record<string, string>>,
  ): Promise<Date> {
    const row = this.row(id);
    if (row.kind !== "restore") throw new ApiError("procedure_not_found");
    if (row.state === "finished" || row.state === "cleaned-up") throw new ApiError("procedure_finished");
    // A clean-up reads no chain, and past the step that reads the backups no step does: no key is held for nothing.
    const cleaning =
      row.state === "cleaning-up" ||
      (row.state !== "ready" && (row.detail as { phase?: Phase } | null)?.phase === "clean-up");
    if (cleaning) throw new ApiError("procedure_cleaning_up");
    if (!this.chainKeysNeeded(row)) throw new ApiError("chain_keys_not_needed");
    const { selection } = row.input as unknown as RestoreInput;
    const chains = selection.keys.map((key) => key.chain as string);
    const given = Object.keys(keys);
    if (given.length !== chains.length || chains.some((chain) => keys[chain] === undefined)) {
      throw new ApiError("wrong_chain_key");
    }
    const parsed = chains.map((chain) => {
      try {
        return [chain, PrivateKey.parse(keys[chain] ?? "")] as const;
      } catch {
        throw new ApiError("wrong_chain_key");
      }
    });
    // Each key is the one of its chain, as its signed index named it when the restore was planned: a wrong one is
    // refused now, not by a job, and the check reads neither the repository nor the monitoring's last round.
    for (const [chain, key] of parsed) {
      const expected = selection.keys.find((candidate) => candidate.chain === chain)?.publicKey;
      if ((await publicKeyOf(key)) !== expected) throw new ApiError("wrong_chain_key");
    }
    let expiresAt = new Date(0);
    for (const [chain, key] of parsed) {
      expiresAt = this.secrets.hold(
        sessionToken,
        actor.account.id,
        `chain-key:${row.id}:${chain}`,
        Secret.of(key.reveal()),
      );
    }
    this.audit.record("chain_keys_handed_over", actor, {
      procedureId: row.id,
      chains: chains.length,
      expiresAt: expiresAt.toISOString(),
    });
    return expiresAt;
  }

  /**
   * Plans the discard of a restored copy (docs/adr/0033): destructive, so the person types the copy's name, which the
   * shell checks before anything. Only a copy restored, and not being discarded already, nor switched over to. The
   * working database a repoint made of a copy is discarded too (docs/adr/0037): the agent abandons it first, which takes
   * the agent's turn, and the protected database it became is abandoned with it.
   */
  planDiscard(actor: Actor, restoredId: string, typed: string): string {
    const restored = this.restoredRow(restoredId);
    const working = restored.state === "working";
    if ((restored.state !== "restored" && !working) || this.switchoverOn(restored.id) !== undefined) {
      throw new ApiError("restored_busy");
    }
    if (typed !== restored.name) throw new ApiError("confirmation_mismatch");
    // The discard of a working database follows the database the copy became: the agent abandons it.
    const database = this.databaseRow(working ? this.workingCopyId(restored.id) : restored.databaseId);
    if (working && database.state !== "protected") throw new ApiError("restored_busy");
    const now = this.clock.now().toISOString();
    const id = procedureId(`x${newIdentifier(15)}`);
    this.database.transaction((tx) => {
      const input: DiscardInput = { restored: restored.id, confirmation: typed, ...(working ? { working } : {}) };
      this.insertProcedure(tx, actor, id, "discard", database.agentId, database.id, input);
      tx.update(restoredDatabases)
        .set({ state: "discarding", updatedAt: now })
        .where(eq(restoredDatabases.id, restored.id))
        .run();
      if (working) {
        tx.update(protectedDatabases)
          .set({ state: "deactivating", updatedAt: now })
          .where(eq(protectedDatabases.id, database.id))
          .run();
      }
      this.audit.record("procedure_planned", actor, {
        procedureId: id,
        kind: "discard",
        agentId: database.agentId,
        databaseId: database.id,
        restoredId: restored.id,
        ...(working ? { working: true as const } : {}),
      });
    });
    return id;
  }

  /**
   * Plans the check of a copy back from a restored copy (docs/adr/0037): a job that reads both databases and changes
   * nothing, which runs beside the agent's other procedures. What it finds is kept with it, to plan the copy back from.
   */
  planCopyBackCheck(actor: Actor, restoredId: string): string {
    const restored = this.restoredRow(restoredId);
    if (restored.state !== "restored" || this.switchoverOn(restored.id) !== undefined) {
      throw new ApiError("restored_busy");
    }
    const database = this.databaseRow(restored.databaseId);
    if (database.state !== "protected") throw new ApiError("original_not_protected");
    if (!this.ports.engine.supports(database.version)) throw new ApiError("unsupported_version");
    const id = procedureId(`k${newIdentifier(15)}`);
    this.database.transaction((tx) => {
      const input: SwitchoverInput = { restored: restored.id, version: database.version };
      this.insertProcedure(tx, actor, id, "copy-back-check", database.agentId, database.id, input);
      this.audit.record("procedure_planned", actor, {
        procedureId: id,
        kind: "copy-back-check",
        agentId: database.agentId,
        databaseId: database.id,
        restoredId: restored.id,
      });
    });
    return id;
  }

  /**
   * Plans the copy back of a restored copy into its original, from a check of it that finished (docs/adr/0029): what
   * the check found is frozen with it, with the pace of the original's latest full backup, and the plan's warnings
   * come from them. A copy back the check found impossible is refused now, before any key is handed over. The person
   * types the original's name once they read the warnings, at its first run (`confirm`).
   */
  async planCopyBack(actor: Actor, checkId: string, copyAgain: boolean): Promise<string> {
    const check = this.row(checkId);
    if (check.kind !== "copy-back-check") throw new ApiError("procedure_not_found");
    const found = this.checkFound(check);
    if (check.state !== "finished" || found === undefined) throw new ApiError("check_not_finished");
    const { restored: restoredId } = check.input as unknown as SwitchoverInput;
    const restored = this.restoredRow(restoredId);
    if (restored.state !== "restored" || this.switchoverOn(restored.id) !== undefined) {
      throw new ApiError("restored_busy");
    }
    const database = this.databaseRow(restored.databaseId);
    if (database.state !== "protected") throw new ApiError("original_not_protected");
    try {
      requireCopyable(found, copyAgain);
    } catch (error) {
      if (error instanceof ProcedureRefusedError) throw new ApiError(refusalCode(error));
      throw error;
    }
    const chains = await this.chainsNow(database);
    const id = procedureId(`c${newIdentifier(15)}`);
    const input: CopyBackProcedureInput = {
      restored: restored.id,
      version: database.version,
      checkProcedure: check.id,
      check: found,
      pace: latestFullBackup(chains) ?? null,
      copyAgain,
    };
    this.database.transaction((tx) => {
      this.insertProcedure(tx, actor, id, "copy-back", database.agentId, database.id, input);
      this.audit.record("procedure_planned", actor, {
        procedureId: id,
        kind: "copy-back",
        agentId: database.agentId,
        databaseId: database.id,
        restoredId: restored.id,
        checkProcedure: check.id,
        ...(copyAgain ? { copyAgain: true as const } : {}),
      });
    });
    return id;
  }

  /**
   * Plans pointing the applications at a restored copy (docs/adr/0036, 0037): the copy gets an identifier of its own and
   * its row of protected database, the original goes deactivating and the copy repointing, so that the registry says at
   * every step what the agent protects. The original is read now, as the restore reads it, and a repoint the core would
   * refuse is refused before anything is registered. The person types the original's name once they read the warnings,
   * at its first run (`confirm`).
   */
  async planRepoint(
    actor: Actor,
    sessionToken: string,
    input: { readonly restored: string; readonly stopOriginal: boolean },
  ): Promise<{ readonly procedureId: string; readonly databaseId: string }> {
    const restored = this.restoredRow(input.restored);
    if (restored.state !== "restored" || this.switchoverOn(restored.id) !== undefined) {
      throw new ApiError("restored_busy");
    }
    const database = this.databaseRow(restored.databaseId);
    if (database.state !== "protected") throw new ApiError("original_not_protected");
    if (restored.platformRef === null) throw new ApiError("restored_not_on_platform");
    if (!this.ports.engine.supports(database.version)) throw new ApiError("unsupported_version");
    const original = await this.detailsOf(database, sessionToken, true).catch((error: unknown) => {
      if (error instanceof ApiError && error.code === "database_not_on_platform") {
        throw new ApiError("original_not_on_platform");
      }
      throw error;
    });
    if (original.onPlatformNetwork === false) throw new ApiError("detached_database");
    try {
      this.ports.engine.workingStartup(original.startup);
    } catch (error) {
      if (error instanceof UnreadableStartupError) throw new ApiError("unreadable_startup");
      throw error;
    }
    const host = await this.copyHost(restored, sessionToken);
    const chains = await this.chainsNow(database);
    const manual = this.settings.platformAccess()?.mode === "manual";
    const id = procedureId(`p${newIdentifier(15)}`);
    const copyId = readDatabaseId(`db-${newIdentifier(12)}`);
    const seconds = fullBackupSeconds(latestFullBackup(chains));
    const repointInput: RepointProcedureInput = {
      restored: restored.id,
      version: database.version,
      copyId,
      stopOriginal: input.stopOriginal,
      keptOff: keptOffFacts(restored.summary as unknown as RestoreSummary | null),
      fullBackupSeconds: seconds ?? null,
      ...(manual ? { copyDetails: this.copyDetails(database.id, restored, host) } : {}),
    };
    const now = this.clock.now().toISOString();
    this.database.transaction((tx) => {
      tx.insert(protectedDatabases)
        .values({
          id: copyId,
          agentId: database.agentId,
          platformRef: restored.platformRef ?? "",
          name: restored.name,
          // Restored next to the original, where the platform shows it too.
          place: original.place.length === 0 ? database.place : [...original.place],
          engine: database.engine,
          version: database.version,
          host,
          port: database.port,
          replicationUser: database.replicationUser,
          passwordGeneration: 1,
          state: "activating",
          createdAt: now,
          updatedAt: now,
        })
        .run();
      // The copy holds the same data, in a folder of its own: the duration set for the original goes with it.
      const own = ownRetentions(tx).get(`${database.agentId}/${database.id}`)?.keepDays;
      if (own !== undefined) {
        const platformRef = restored.platformRef ?? "";
        this.ownRetention(tx, actor, { agentId: database.agentId, id: copyId, platformRef, name: restored.name }, own);
      }
      this.insertProcedure(tx, actor, id, "repoint", database.agentId, database.id, repointInput);
      tx.update(protectedDatabases)
        .set({ state: "deactivating", updatedAt: now })
        .where(eq(protectedDatabases.id, database.id))
        .run();
      tx.update(restoredDatabases)
        .set({ state: "repointing", updatedAt: now })
        .where(eq(restoredDatabases.id, restored.id))
        .run();
      this.audit.record("procedure_planned", actor, {
        procedureId: id,
        kind: "repoint",
        agentId: database.agentId,
        databaseId: database.id,
        restoredId: restored.id,
        copyId,
        stopOriginal: input.stopOriginal,
      });
    });
    return { procedureId: id, databaseId: copyId };
  }

  /**
   * Runs a copy back or a repoint once the person typed the original's name, having read the warnings of its first run
   * (docs/adr/0037): a name that is not the one the plan asks for is refused here, and the shell compares it again.
   */
  async confirm(id: string, sessionToken: string, actor: Actor, typed: string): Promise<void> {
    const row = this.row(id);
    if (row.kind !== "copy-back" && row.kind !== "repoint") throw new ApiError("procedure_not_found");
    const expected = (row.detail as { expected?: unknown } | null)?.expected;
    if (row.state !== "unconfirmed" || typeof expected !== "string") throw new ApiError("procedure_not_unconfirmed");
    if (typed !== expected) throw new ApiError("confirmation_mismatch");
    // A confirmation sent twice at once runs once, and is recorded once.
    if (this.runs.has(id)) throw new ApiError("procedure_running");
    this.audit.record("procedure_confirmed", actor, { procedureId: row.id, kind: row.kind });
    await this.start(id, sessionToken, actor, "run", false, false, typed);
  }

  /** The unfinished check, copy back or repoint of a restored copy, if one is. */
  /** When the repoint of a copy finished, which made it the working database: a discard given up since keeps it. */
  private repointedAt(restoredId: string): string | null {
    return (
      this.database
        .select({ updatedAt: procedures.updatedAt, input: procedures.input })
        .from(procedures)
        .where(and(eq(procedures.kind, "repoint"), eq(procedures.state, "finished")))
        .orderBy(desc(procedures.updatedAt))
        .all()
        .find((row) => (row.input as Partial<SwitchoverInput>).restored === restoredId)?.updatedAt ?? null
    );
  }

  private switchoverOn(restoredId: string): { readonly id: string; readonly kind: ProcedureRow["kind"] } | undefined {
    const found = this.database
      .select({ id: procedures.id, kind: procedures.kind, input: procedures.input })
      .from(procedures)
      .where(and(inArray(procedures.kind, [...SWITCHOVERS]), notInArray(procedures.state, ["finished", "cleaned-up"])))
      .all()
      .find((row) => (row.input as Partial<SwitchoverInput>).restored === restoredId);
    return found === undefined ? undefined : { id: found.id, kind: found.kind };
  }

  /**
   * The chains of a protected database as a verification of the repository reads them now, for the pace of its latest
   * full backup: the last round's when the repository cannot be read, which only leaves a duration out of a warning.
   */
  private async chainsNow(database: DatabaseRow): Promise<readonly ChainIndex[]> {
    try {
      await this.monitoring.check();
    } catch (error) {
      this.logger.warn(`The repository was not read again (${error instanceof Error ? error.name : "Error"}).`);
    }
    return this.monitoring.chainsOf(readAgentId(database.agentId), readDatabaseId(database.id)).chains;
  }

  /** The identifier of the protected database a repoint made of a restored copy. */
  private workingCopyId(restoredId: string): string {
    const repoint = this.database
      .select({ input: procedures.input })
      .from(procedures)
      .where(and(eq(procedures.kind, "repoint"), eq(procedures.state, "finished")))
      .all()
      .map((row) => row.input as Partial<RepointProcedureInput>)
      .find((input) => input.restored === restoredId);
    if (repoint?.copyId === undefined) throw new ApiError("restored_not_found");
    return repoint.copyId;
  }

  /** What the check of a copy back found, once its logs were read: none if they were not. */
  private checkFound(row: ProcedureRow): CopyBackCheck | undefined {
    return (row.detail as { check?: CopyBackCheck } | null)?.check;
  }

  /**
   * The host name of a restored copy in the platform's network: read from the platform with the session's key, or in
   * manual mode from what its restore learnt of it. The server keeps none of its own (docs/adr/0037).
   */
  private async copyHost(restored: RestoredRow, token: string): Promise<string> {
    if (this.settings.platformAccess()?.mode !== "manual" && restored.platformRef !== null) {
      const ref = restored.platformRef;
      const details = await this.platformCall(() => this.session(token).readDatabase({ ref: ref as never }));
      if (details === undefined) throw new ApiError("restored_not_on_platform");
      return details.host;
    }
    const host = this.learntOf(restored)?.host;
    if (host === undefined) throw new ApiError("restored_not_on_platform");
    return host;
  }

  /** What a restore learnt of its copy as it created it: its reference, image, host and data volume. */
  private learntOf(restored: RestoredRow): KnownDatabase | undefined {
    const progress = this.row(restored.id).progress as ProcedureProgress | null;
    return progress?.known[handleKey({ name: restored.name as ResourceName })];
  }

  /** In manual mode, the copy as the person would read it on the platform: the original's, but where it differs. */
  private copyDetails(originalId: string, restored: RestoredRow, host: string): ManualDetails {
    const original = this.manualDetailsOf(originalId);
    const learnt = this.learntOf(restored);
    return {
      ...original,
      ref: restored.platformRef ?? "",
      name: restored.name,
      host,
      ...(learnt?.image === undefined ? {} : { image: learnt.image }),
      ...(learnt?.dataVolumes === undefined ? {} : { dataVolumes: [...learnt.dataVolumes] }),
      ...(learnt?.dataPath === undefined ? {} : { dataPath: learnt.dataPath }),
    };
  }

  /** Moves the date until which Pitrus proposes to keep a restored copy, from now: nothing is deleted by it. */
  keepRestored(actor: Actor, restoredId: string): string {
    const restored = this.restoredRow(restoredId);
    if (restored.state !== "restored") throw new ApiError("restored_busy");
    const keepUntil = new Date(this.clock.now().getTime() + KEEP_RESTORED_FOR).toISOString();
    this.database
      .update(restoredDatabases)
      .set({ keepUntil, updatedAt: this.clock.now().toISOString() })
      .where(eq(restoredDatabases.id, restored.id))
      .run();
    this.audit.record("restored_database_kept", actor, { procedureId: restored.id, keepUntil });
    return keepUntil;
  }

  /** The restored copies, the latest first, those discarded included. */
  restoredCopies(): RestoredView[] {
    return this.database
      .select()
      .from(restoredDatabases)
      .orderBy(desc(restoredDatabases.createdAt))
      .all()
      .map((row) => this.restoredView(row));
  }

  private restoredView(row: RestoredRow): RestoredView {
    // The copy runs next to its original, on the server of the original's agent (docs/adr/0033).
    const database = this.database
      .select({
        name: protectedDatabases.name,
        place: protectedDatabases.place,
        host: protectedDatabases.host,
        serverName: agents.serverName,
      })
      .from(protectedDatabases)
      .innerJoin(agents, eq(agents.id, protectedDatabases.agentId))
      .where(eq(protectedDatabases.id, row.databaseId))
      .get();
    const discard = this.database
      .select({ id: procedures.id, input: procedures.input })
      .from(procedures)
      .where(and(eq(procedures.kind, "discard"), ne(procedures.state, "cleaned-up")))
      .all()
      .find((candidate) => (candidate.input as Partial<DiscardInput>).restored === row.id);
    return {
      id: row.id,
      databaseId: row.databaseId,
      databaseName: database?.name ?? "",
      databasePlace: database?.place ?? [],
      databaseHost: database?.host ?? "",
      name: row.name,
      target: row.target,
      image: row.image,
      state: row.state,
      summary: (row.summary as RestoreSummaryView | null) ?? null,
      keepUntil: row.keepUntil,
      createdAt: row.createdAt,
      server: shownServer(database?.serverName),
      workingSince: row.state === "working" ? this.repointedAt(row.id) : null,
      discard: discard?.id ?? null,
      switchover: this.switchoverOn(row.id) ?? null,
    };
  }

  private restoredRow(id: string): RestoredRow {
    const row = this.database.select().from(restoredDatabases).where(eq(restoredDatabases.id, id)).get();
    if (row === undefined) throw new ApiError("restored_not_found");
    return row;
  }

  private insertProcedure(
    tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
    actor: Actor,
    id: string,
    kind: ProcedureRow["kind"],
    agent: string,
    database: string | null,
    input:
      DatabaseInput | DiscardInput | SwitchoverInput | CopyBackProcedureInput | RepointProcedureInput | UpdateInput,
  ): void {
    const now = this.clock.now().toISOString();
    try {
      tx.insert(procedures)
        .values({
          id,
          kind,
          agentId: agent,
          databaseId: database,
          input: { ...input },
          state: "ready",
          answers: {},
          createdBy: actor.account.id,
          createdAt: now,
          updatedAt: now,
        })
        .run();
    } catch (error) {
      const busy = this.unfinishedOn(agent, tx);
      if (busy !== undefined) throw new ApiError("agent_busy", { procedureId: busy });
      throw error;
    }
  }

  /**
   * The unfinished procedure that keeps another from starting on an agent: a restore, the check of a copy back and a
   * discard, which run beside the others (docs/adr/0033, 0037), are never it, but for the discard of a working database.
   */
  private unfinishedOn(agent: string, tx: Pick<Database, "select"> = this.database): string | undefined {
    return tx
      .select({ id: procedures.id, kind: procedures.kind, input: procedures.input })
      .from(procedures)
      .where(
        and(
          eq(procedures.agentId, agent),
          ne(procedures.state, "finished"),
          ne(procedures.state, "cleaned-up"),
          notInArray(procedures.kind, ["restore", "copy-back-check"]),
        ),
      )
      .all()
      .find((row) => deploysAgent(row))?.id;
  }

  // --- Secrets of the session ----------------------------------------------------------------------------------------

  /** Holds the signing key of an agent for the session, once it matches the agent's verifying key. */
  holdSigningKey(sessionToken: string, actor: Actor, agentId: string, text: string): Date {
    const agent = this.database.select().from(agents).where(eq(agents.id, agentId)).get();
    if (agent === undefined || agent.state === "retired") throw new ApiError("agent_not_found");
    let key: SigningKey;
    try {
      key = SigningKey.parse(text);
    } catch {
      throw new ApiError("invalid_request");
    }
    if (key.verifyingKey !== agent.verifyingKey) throw new ApiError("wrong_signing_key");
    const expiresAt = this.secrets.hold(sessionToken, actor.account.id, `signing-key:${agent.id}`, key.toText());
    this.audit.record("signing_key_handed_over", actor, { agentId: agent.id, expiresAt: expiresAt.toISOString() });
    return expiresAt;
  }

  // --- Running -------------------------------------------------------------------------------------------------------

  /**
   * Runs a procedure from where it stands, in the background, with what the session holds: the platform key, the
   * agent's signing key. The run stops at a step that waits on the agent (run it again), at one blocked, at notices
   * the person has not accepted, or in manual mode at a step they have to report.
   *
   * An automatic run, which the screen asks for while the procedure waits on its agent, first reads the agent's state,
   * without a key, and writes nothing. It goes on only once the wait is over, with the keys of the session, written to
   * the audit log as automatic under the account that opened it.
   */
  async run(id: string, sessionToken: string, actor: Actor, acknowledged: boolean, automatic = false): Promise<void> {
    if (automatic && !(await this.waitIsOver(id))) return;
    // An agent's update that goes back waits for its agent too, in its clean-up, which an automatic run goes on with.
    const phase = automatic && goesBack(this.row(id)) ? "clean-up" : "run";
    await this.start(id, sessionToken, actor, phase, acknowledged, automatic);
  }

  /** Whether a procedure that waits on its agent may go on, read from the agent's state alone. */
  private async waitIsOver(id: string): Promise<boolean> {
    const row = this.row(id);
    if (row.state !== "waiting" || this.runs.has(id)) return false;
    const until = (row.detail as { until?: unknown } | null)?.until;
    // A wait recorded before its condition was kept: a run reads it again.
    if (until !== "reporting" && until !== "tracking" && until !== "abandoned" && until !== "resumed") return true;
    const state = await this.stateOf(this.agentRow(row.agentId));
    if (until === "resumed") {
      const at = (row.detail as { step?: unknown } | null)?.step;
      const mark = (row.progress as ProcedureProgress | null)?.agentMarks?.find((one) => one.step === at);
      // Nothing to compare with yet: the run keeps the state it finds, as soon as there is one.
      if (mark === undefined) return state !== undefined;
      const followed = this.updateInput(row).followed.map((one) => ({
        database: readDatabaseId(one.database),
        // Going back asks for the databases alone, as its plan does.
        readsLog: one.readsLog && !goesBack(row),
      }));
      return agentResumed(state, mark, followed);
    }
    // A repoint waits for the agent to release the original, then to track the copy.
    const waited = row.kind === "repoint" && until === "tracking" ? this.repointInput(row).copyId : row.databaseId;
    const database = waited === null ? undefined : readDatabaseId(waited);
    return agentConditionReached(state, until, database);
  }

  /**
   * The state an agent wrote last, its signature checked; none while it never wrote one (docs/adr/0061).
   *
   * @throws {RepositoryError} The refusal of its newest state, when none of its states verifies.
   */
  private async stateOf(agent: AgentRow, storage: ObjectStorage = this.storage()): Promise<AgentState | undefined> {
    const reading = await findAgentState(storage, readAgentId(agent.id), parseVerifyingKey(agent.verifyingKey));
    const [refusal] = reading.refusals;
    if (reading.state === undefined && refusal !== undefined) throw refusal;
    return reading.state;
  }

  /** Cleans up a procedure that did not finish, in the background, as `run` does. */
  async cleanUp(id: string, sessionToken: string, actor: Actor): Promise<void> {
    const row = this.row(id);
    if (row.state === "finished") throw new ApiError("procedure_finished");
    // A first run may be reserved while its row still says ready, as it reads the platform: no clean-up meanwhile.
    if (this.runs.has(id)) throw new ApiError("procedure_running");
    if (row.state === "ready") {
      // Closed without awaiting anything: no run can be reserved between the check above and the close.
      this.closeCleanedUp(row, actor);
      return;
    }
    const progress = row.progress as ProcedureProgress | null;
    if (row.kind === "activate" && progress?.finished.some((step) => step.id === "agent") === true) {
      // The agent already tracks the database: a deactivation undoes it.
      throw new ApiError("procedure_past_agent");
    }
    if (row.kind === "deactivate" && progress?.finished.some((step) => step.id === "agent") === true) {
      // The agent has let the database go: nothing brings the protection back but a new one. It can only go on.
      throw new ApiError("deactivation_past_agent");
    }
    if (row.kind === "discard") {
      // The copy may be gone in part: a discard that started can only go on.
      throw new ApiError("discard_started");
    }
    if (row.kind === "repoint" && progress?.finished.some((step) => step.id === REPOINT_POINT_OF_NO_RETURN) === true) {
      // The agent was told to abandon the original: only the end of the repoint gives a protected database again.
      throw new ApiError("procedure_past_agent");
    }
    await this.start(id, sessionToken, actor, "clean-up", true);
  }

  private async start(
    id: string,
    token: string,
    actor: Actor,
    phase: Phase,
    acknowledged: boolean,
    automatic = false,
    confirmation?: string,
  ): Promise<void> {
    const row = this.row(id);
    // An automatic run gives way, quietly, to any run or change that came while it read the agent's state.
    if (automatic && (this.replacing || this.runs.has(id) || row.state !== "waiting")) return;
    if (this.replacing) throw new ApiError("update_running");
    if (this.runs.has(id)) throw new ApiError("procedure_running");
    if (row.state === "finished" || row.state === "cleaned-up") throw new ApiError("procedure_finished");
    const cleaning =
      row.state === "cleaning-up" ||
      (row.state !== "ready" && (row.detail as { phase?: Phase } | null)?.phase === "clean-up");
    // A clean-up that stopped goes on as a clean-up, never as a run.
    if (phase === "run" && cleaning) throw new ApiError("procedure_cleaning_up");
    // The run is reserved before anything is awaited: a second run asked meanwhile is refused.
    let release = (): void => undefined;
    this.runs.set(
      id,
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    let context: ShellContext;
    let plan: Plan;
    // What the step the run stops on waits for, kept so that the wait is checked later without a key.
    let until: AgentCondition | undefined;
    try {
      const shell = this.contextFor(row, token, actor, phase, acknowledged, confirmation);
      context = {
        ...shell,
        onEvent: (event) => {
          if (event.event === "waiting") until = event.detail as AgentCondition | undefined;
          shell.onEvent?.(event);
        },
      };
      plan = await this.planOf(row, token, actor, phase);
    } catch (error) {
      this.runs.delete(id);
      release();
      throw error;
    }
    this.update(id, { state: phase === "run" ? "running" : "cleaning-up", detail: null });
    this.secrets.forgetRequest(id);
    // A clean-up deletes, and reads no chain: the keys of a restore are not needed again.
    if (phase === "clean-up" && row.kind === "restore") this.forgetChainKeys(id);
    // Only a run that goes on is written: the reads of the agent's state that find the wait not over are not.
    this.audit.record("procedure_run", actor, { procedureId: id, phase, ...(automatic ? { automatic: true } : {}) });
    const work = (async () => {
      try {
        const result = phase === "run" ? await runProcedure(plan, context) : await cleanUpProcedure(plan, context);
        this.settle(row, result, phase, actor, until, plan);
      } catch (error) {
        if (error instanceof AwaitingPerson) {
          this.update(id, { state: "awaiting-person", detail: { phase } });
        } else {
          // The error may come from a port: only its kind is kept, never its message, which may hold a value. A key
          // the session no longer holds, or one the platform limits, is named by its code, which the screen explains.
          const kind =
            error instanceof ApiError
              ? error.code
              : platformRateLimited(error)
                ? "platform_rate_limited"
                : error instanceof Error
                  ? error.name
                  : "Error";
          this.logger.warn(`The procedure ${id} stopped on an error (${kind}).`);
          this.update(id, { state: "interrupted", detail: { phase, error: kind } });
        }
      } finally {
        this.runs.delete(id);
        release();
      }
      try {
        this.checkDatabasesAfter(token);
      } catch (error) {
        this.logger.warn(
          `The protected databases were not checked (${error instanceof Error ? error.name : "Error"}).`,
        );
      }
    })();
    this.runs.set(id, work);
  }

  /** Records what a run came to, and what it changes in the registry once the procedure is done. */
  private settle(
    row: ProcedureRow,
    result: ProcedureResult,
    phase: Phase,
    actor: Actor,
    until: AgentCondition | undefined,
    plan: Plan,
  ): void {
    const now = this.clock.now().toISOString();
    if (result.state === "finished") {
      if (phase === "clean-up") {
        this.closeCleanedUp(row, actor);
        return;
      }
      this.database.transaction((tx) => {
        // A check keeps what it found, which the copy back is planned from.
        const found = row.kind === "copy-back-check" ? this.checkFound(this.row(row.id)) : undefined;
        tx.update(procedures)
          .set({
            state: "finished",
            detail: found === undefined ? null : { check: plain(found) },
            updatedAt: now,
            finishedAt: now,
          })
          .where(eq(procedures.id, row.id))
          .run();
        if (row.kind === "install-agent") {
          tx.update(agents).set({ state: "installed", updatedAt: now }).where(eq(agents.id, row.agentId)).run();
        } else if (row.kind === "update-agent") {
          // From here on, every procedure deploys the agent, and runs its jobs, on the new version.
          const { to } = this.updateInput(row);
          tx.update(agents).set({ image: to, updatedAt: now }).where(eq(agents.id, row.agentId)).run();
        } else if (row.kind === "restore") {
          this.forgetChainKeys(row.id);
          const progress = result.progress;
          const copy = progress.known[`name:${restoredName(procedureId(row.id))}`];
          tx.update(restoredDatabases)
            .set({
              state: "restored",
              platformRef: copy?.ref ?? null,
              keepUntil: new Date(this.clock.now().getTime() + KEEP_RESTORED_FOR).toISOString(),
              updatedAt: now,
            })
            .where(eq(restoredDatabases.id, row.id))
            .run();
        } else if (row.kind === "discard") {
          const input = row.input as unknown as DiscardInput;
          tx.update(restoredDatabases)
            .set({ state: "discarded", updatedAt: now })
            .where(eq(restoredDatabases.id, input.restored))
            .run();
          if (input.working === true && row.databaseId !== null) {
            // The working database is gone: the agent released it, and its chains stay until the retention.
            tx.update(protectedDatabases)
              .set({ state: "abandoned", updatedAt: now })
              .where(eq(protectedDatabases.id, row.databaseId))
              .run();
          }
        } else if (row.kind === "repoint" && row.databaseId !== null) {
          // The copy is the working database, protected under its own identifier; the original is abandoned.
          const input = this.repointInput(row);
          tx.update(protectedDatabases)
            .set({ state: "abandoned", updatedAt: now })
            .where(eq(protectedDatabases.id, row.databaseId))
            .run();
          tx.update(protectedDatabases)
            .set({ state: "protected", updatedAt: now })
            .where(eq(protectedDatabases.id, input.copyId))
            .run();
          tx.update(restoredDatabases)
            .set({ state: "working", updatedAt: now })
            .where(eq(restoredDatabases.id, input.restored))
            .run();
        } else if (row.kind === "copy-back-check" || row.kind === "copy-back") {
          // Neither changes the registry: the copy stays restored, which the person discards when they choose.
        } else if (row.databaseId !== null) {
          const input = row.input as unknown as DatabaseInput;
          const configured =
            row.kind === "activate" && input.details !== undefined ? configuredArguments(plan) : undefined;
          if (configured !== undefined) {
            // In manual mode, the start-up the person gave the database, which a restore gives its copy.
            tx.update(procedures)
              .set({ input: { ...input, configured: [...configured] } })
              .where(eq(procedures.id, row.id))
              .run();
          }
          tx.update(protectedDatabases)
            .set({ state: row.kind === "activate" ? "protected" : "abandoned", updatedAt: now })
            .where(eq(protectedDatabases.id, row.databaseId))
            .run();
        }
        this.audit.record("procedure_finished", actor, { procedureId: row.id, kind: row.kind });
      });
      return;
    }
    // A switchover stops before its first step with the warnings, which the person reads before typing the name.
    const confirming =
      result.state === "unconfirmed" && result.step === undefined && plan.confirmation !== undefined
        ? {
            expected: plan.confirmation.expected,
            warnings: plan.confirmation.warnings.map((warning) => plain(warning)),
          }
        : {};
    const detail: Record<string, unknown> =
      result.state === "unconfirmed"
        ? { phase, step: result.step ?? null, notices: result.notices ?? [], ...confirming }
        : result.state === "waiting"
          ? { phase, step: result.step, ...(until === undefined ? {} : { until }) }
          : {
              phase,
              step: result.step,
              reason: result.reason,
              ...(result.resource === undefined ? {} : { resource: result.resource }),
              ...(result.job === undefined ? {} : { tasks: plain(result.job.tasks) }),
            };
    this.update(row.id, { state: result.state, detail });
    if (result.state === "blocked") {
      this.audit.record("procedure_blocked", actor, { procedureId: row.id, step: result.step, reason: result.reason });
    }
  }

  /** Forgets the chain keys of a restore, in every session that holds them. */
  private forgetChainKeys(id: string): void {
    this.secrets.forgetNamed(`chain-key:${id}:`);
  }

  /** A procedure cleaned up, or given up before it ran: what it registered goes. */
  private closeCleanedUp(row: ProcedureRow, actor: Actor): void {
    const now = this.clock.now().toISOString();
    if (row.kind === "restore") this.forgetChainKeys(row.id);
    this.database.transaction((tx) => {
      tx.update(procedures)
        .set({ state: "cleaned-up", detail: null, updatedAt: now, finishedAt: now })
        .where(eq(procedures.id, row.id))
        .run();
      if (row.kind === "install-agent") {
        // The agent leaves; its chains stay until the retention deletes them, every database of it abandoned.
        this.monitoring.retireAgent(readAgentId(row.agentId));
      } else if (row.kind === "restore") {
        // Its clean-up deleted the copy, or the restore never ran.
        tx.update(restoredDatabases)
          .set({ state: "discarded", updatedAt: now })
          .where(eq(restoredDatabases.id, row.id))
          .run();
      } else if (row.kind === "discard") {
        // Given up: the copy stays, restored, or the working database, still protected.
        const input = row.input as unknown as DiscardInput;
        tx.update(restoredDatabases)
          .set({ state: input.working === true ? "working" : "restored", updatedAt: now })
          .where(eq(restoredDatabases.id, input.restored))
          .run();
        if (input.working === true && row.databaseId !== null) {
          tx.update(protectedDatabases)
            .set({ state: "protected", updatedAt: now })
            .where(eq(protectedDatabases.id, row.databaseId))
            .run();
        }
      } else if (row.kind === "repoint" && row.databaseId !== null) {
        // Cleaned up before the agent abandoned the original: it stays protected, and the copy restored.
        const input = this.repointInput(row);
        tx.update(procedures).set({ databaseId: null }).where(eq(procedures.databaseId, input.copyId)).run();
        tx.delete(protectedDatabases).where(eq(protectedDatabases.id, input.copyId)).run();
        tx.update(protectedDatabases)
          .set({ state: "protected", updatedAt: now })
          .where(eq(protectedDatabases.id, row.databaseId))
          .run();
        tx.update(restoredDatabases)
          .set({ state: "restored", updatedAt: now })
          .where(eq(restoredDatabases.id, input.restored))
          .run();
      } else if (row.kind === "copy-back-check" || row.kind === "copy-back" || row.kind === "update-agent") {
        // None changed the registry: an agent whose update went back runs the image it always had there.
      } else if (row.kind === "activate" && row.databaseId !== null) {
        tx.update(procedures).set({ databaseId: null }).where(eq(procedures.databaseId, row.databaseId)).run();
        tx.delete(protectedDatabases).where(eq(protectedDatabases.id, row.databaseId)).run();
      } else if (row.databaseId !== null) {
        tx.update(protectedDatabases)
          .set({ state: "protected", updatedAt: now })
          .where(eq(protectedDatabases.id, row.databaseId))
          .run();
      }
      this.audit.record("procedure_cleaned_up", actor, { procedureId: row.id, kind: row.kind });
    });
  }

  // --- Plans --------------------------------------------------------------------------------------------------------

  /** The plan of a procedure, computed from the registry, the settings and the session's secrets: the same each run. */
  private async planOf(row: ProcedureRow, token: string, actor: Actor, phase: Phase): Promise<Plan> {
    const agent = this.agentRow(row.agentId);
    const id = procedureId(row.id);
    if (row.kind === "restore") {
      const database = this.databaseRow(row.databaseId);
      const input = row.input as unknown as RestoreInput;
      if (phase === "clean-up") {
        // Deletes by names alone: an original detached, deleted or whose main password is no longer held does not keep
        // the restore's jobs, the one that holds the chain keys among them, on the platform.
        // Its jobs and copy ran on the original's server, the agent's, found as every procedure finds it.
        return restoreCleanUpPlan({
          id,
          prepares: input.prepares,
          original: databaseRef(database.platformRef),
          server: await this.agentServer(agent, token, actor),
        });
      }
      const current = await this.detailsOf(database, token, true);
      const created = ((row.progress as ProcedureProgress | null)?.finished ?? []).some((step) => step.id === "create");
      const details = thawedOriginal(input.original, current, created);
      // The copy runs the image the plan read, named on its creation, not the one the original runs now.
      const frozen = { ...input, image: input.image ?? input.original.image };
      return this.restorePlanOf(id, frozen, details, agent, this.chainKeysFor(row, token, phase));
    }
    if (row.kind === "discard") {
      const input = row.input as unknown as DiscardInput;
      const restored = this.restoredRow(input.restored);
      try {
        const copy = { name: restored.name as ResourceName };
        // What the restore learnt of its copy (its image, its data volume): the person is not asked for it again.
        const learnt = this.learntOf(restored);
        const working = input.working === true && row.databaseId !== null;
        // The discard of a working database deploys the agent: its server first, as for any procedure that does.
        const server = working ? await this.agentServer(agent, token, actor) : undefined;
        const plan = discardPlan({
          id,
          database: { ...copy, working },
          // The working database is marked abandoned in the agent's settings: it is deactivating in the registry.
          ...(server !== undefined
            ? {
                agent: {
                  id: readAgentId(agent.id),
                  definition: this.definition(agent, server, this.signingKey(token, agent.id)),
                  databaseId: readDatabaseId(row.databaseId ?? ""),
                },
              }
            : {}),
        });
        return learnt === undefined ? plan : { ...plan, known: { [handleKey(copy)]: learnt } };
      } catch (error) {
        if (error instanceof ProcedureRefusedError) throw new ApiError("procedure_refused");
        throw error;
      }
    }
    if (row.kind === "copy-back-check" || row.kind === "copy-back" || row.kind === "repoint") {
      try {
        return await this.switchoverPlanOf(row, agent, token, actor, phase);
      } catch (error) {
        if (error instanceof ProcedureRefusedError) throw new ApiError(refusalCode(error));
        throw error;
      }
    }
    // The agent's server first: an agent the platform cannot place stops the run before anything else is asked for.
    // A restore and a discard of a copy deploy no agent, and need neither.
    const server = await this.agentServer(agent, token, actor);
    const signingKey = this.signingKey(token, agent.id);
    try {
      if (row.kind === "install-agent") {
        const input = row.input as unknown as InstallInput;
        return installAgentPlan({
          id,
          agent: readAgentId(agent.id),
          certificate: new Uint8Array(Buffer.from(input.certificate, "base64")),
          definition: this.definition(agent, server, signingKey),
        });
      }
      if (row.kind === "update-agent") {
        const { from, to, followed } = this.updateInput(row);
        return updateAgentPlan({
          id,
          agent: readAgentId(agent.id),
          definition: this.definition({ ...agent, image: to }, server, signingKey),
          formerImage: from,
          followed: followed.map(({ database, readsLog }) => ({ database: readDatabaseId(database), readsLog })),
        });
      }
      const database = this.databaseRow(row.databaseId);
      const input = row.input as unknown as DatabaseInput;
      const details = await this.detailsOf(database, token, row.kind === "activate" || input.removeSettings === true);
      const common = {
        id,
        engine: this.ports.engine,
        version: input.version,
        database: details,
        databaseId: readDatabaseId(database.id),
        replication: {
          account: database.replicationUser,
          password: replicationPassword(
            signingKey,
            readAgentId(agent.id),
            readDatabaseId(database.id),
            database.passwordGeneration,
          ),
        },
        channel: this.ports.platform(null, this.outbound.rule).capabilities.settingsChannel,
        agentImage: agent.image,
        agent: { id: readAgentId(agent.id), definition: this.definition(agent, server, signingKey, row) },
      };
      return row.kind === "activate"
        ? activatePlan(common)
        : deactivatePlan({ ...common, removeSettings: input.removeSettings === true });
    } catch (error) {
      if (error instanceof ProcedureRefusedError) throw new ApiError("procedure_refused");
      throw error;
    }
  }

  /**
   * The plan of the check of a copy back, of a copy back or of a repoint (docs/adr/0037), from what it froze when
   * planned, the original and the copy as read now, and the agent's databases in the registry. A clean-up only deletes
   * jobs, but that of a copy back, which clears what it kept to resume by in the original, with its main password:
   * without it, a password that stands in for it builds the plan, as a restore's stands in for its chain keys.
   */
  private async switchoverPlanOf(
    row: ProcedureRow,
    agent: AgentRow,
    token: string,
    actor: Actor,
    phase: Phase,
  ): Promise<Plan> {
    const id = procedureId(row.id);
    const input = row.input as unknown as SwitchoverInput;
    const database = this.databaseRow(row.databaseId);
    const restored = this.restoredRow(input.restored);
    const deletesOnly = phase === "clean-up" && row.kind !== "copy-back";
    const read = await this.detailsOf(database, token, !deletesOnly);
    const original =
      read.mainPassword === undefined && deletesOnly ? { ...read, mainPassword: Secret.of("unused-password") } : read;
    const copy = { name: restored.name as ResourceName, host: await this.copyHost(restored, token) };
    const common = { id, engine: this.ports.engine, version: input.version, original, agentImage: agent.image };
    if (row.kind === "copy-back-check") {
      return copyBackCheckPlan({ ...common, restored: copy });
    }
    // The copy back and the repoint deploy the agent: its server first, as in \`planOf\`.
    const server = await this.agentServer(agent, token, actor);
    const signingKey = this.signingKey(token, agent.id);
    if (row.kind === "copy-back") {
      const frozen = row.input as unknown as CopyBackProcedureInput;
      return copyBackPlan({
        ...common,
        restored: copy,
        target: new Date(restored.target),
        agent: {
          id: readAgentId(agent.id),
          definition: this.definition(agent, server, signingKey, undefined, (databases) =>
            copyBackDatabases(databases, readDatabaseId(database.id), row.id),
          ),
        },
        check: frozen.check,
        ...(frozen.pace === null ? {} : { latestFullBackup: frozen.pace }),
        agentQueueBytes: AGENT_OUTBOX_BYTES,
        copyAgain: frozen.copyAgain,
      });
    }
    const frozen = this.repointInput(row);
    const copyRow = this.databaseRow(frozen.copyId);
    const replication = {
      account: copyRow.replicationUser,
      password: replicationPassword(
        signingKey,
        readAgentId(agent.id),
        readDatabaseId(copyRow.id),
        copyRow.passwordGeneration,
      ),
    };
    const copySettings = { ...this.databaseSettings(copyRow, agent, signingKey), abandoned: false };
    const databases = (adjust: "abandon" | "track") =>
      this.definition(agent, server, signingKey, undefined, (current) => {
        const both = repointDatabases(current, readDatabaseId(database.id), copySettings);
        return adjust === "abandon" ? both.abandonOriginal : both.trackCopy;
      });
    const learnt = this.learntOf(restored);
    return repointPlan({
      ...common,
      restored: copy,
      ...(learnt === undefined ? {} : { restoredKnown: learnt }),
      target: new Date(restored.target),
      replication,
      abandonOriginal: { id: readAgentId(agent.id), definition: databases("abandon") },
      trackCopy: { id: readAgentId(agent.id), definition: databases("track") },
      restoredId: readDatabaseId(copyRow.id),
      originalId: readDatabaseId(database.id),
      stopOriginal: frozen.stopOriginal,
      keptOff: frozen.keptOff,
      ...(frozen.fullBackupSeconds === null ? {} : { fullBackupSeconds: frozen.fullBackupSeconds }),
    });
  }

  private updateInput(row: ProcedureRow): UpdateInput {
    return row.input as unknown as UpdateInput;
  }

  private repointInput(row: ProcedureRow): RepointProcedureInput {
    return row.input as unknown as RepointProcedureInput;
  }

  /**
   * The plan of a restore, from what it chose when planned, the original as read now, and the chain keys the session
   * holds; without them, keys that stand in for them, for a plan whose jobs that read the chains are past or never
   * built (`chainKeysFor`). A refusal of the core is named by its code, which the screen explains.
   */
  private restorePlanOf(
    id: ProcedureId,
    input: RestoreInput,
    original: DatabaseDetails,
    agent: AgentRow,
    chainKeys: readonly ChainKey[] | undefined,
  ): Plan {
    const { selection } = input;
    try {
      return restorePlan({
        id,
        engine: this.ports.engine,
        // The platform does not report the release a database runs: the restore's first task reads the copy image's
        // own, and refuses another family or an older release than the chains' (docs/adr/0021).
        version: selection.chain.engine.version,
        original,
        target: new Date(input.target),
        source: selection,
        chainKeys:
          chainKeys ?? selection.keys.map((key) => ({ chain: key.chain, key: Secret.of("unopened-chain-key") })),
        storage: this.storageVariables(),
        agentImage: agent.image,
        ...(input.image === null ? {} : { image: input.image }),
      });
    } catch (error) {
      if (!(error instanceof ProcedureRefusedError)) throw error;
      throw new ApiError(refusalCode(error));
    }
  }

  /**
   * The chain keys a run of a restore needs, from the session: until the job that reads the chains has run (the one
   * that fills the copy, or that opens it when the engine reloads a started copy). Past it, and for a clean-up, which
   * deletes only, none: the plan is computed with keys that stand in for them, and builds no job that reads them.
   *
   * @throws {ApiError} `chain_keys_needed` if the run needs them and the session does not hold them all.
   */
  private chainKeysFor(row: ProcedureRow, token: string, phase: Phase): ChainKey[] | undefined {
    if (phase === "clean-up" || !this.chainKeysNeeded(row)) return undefined;
    const keys = this.heldChainKeys(row, token);
    if (keys === undefined) throw new ApiError("chain_keys_needed");
    return keys;
  }

  /** Whether a run of a restore still has to build the job that reads the chains. */
  private chainKeysNeeded(row: ProcedureRow): boolean {
    if (row.kind !== "restore" || row.state === "finished" || row.state === "cleaned-up") return false;
    const finished = new Set(((row.progress as ProcedureProgress | null)?.finished ?? []).map((step) => step.id));
    return !finished.has("fill") && !finished.has("open");
  }

  /** The chain keys of a restore the session holds, all of them, or undefined. */
  private heldChainKeys(row: ProcedureRow, token: string): ChainKey[] | undefined {
    const { selection } = row.input as unknown as RestoreInput;
    const keys: ChainKey[] = [];
    for (const needed of selection.keys) {
      const key = this.secrets.use(token, `chain-key:${row.id}:${needed.chain}`);
      if (key === undefined) return undefined;
      keys.push({ chain: readChainId(needed.chain), key });
    }
    return keys;
  }

  /**
   * The variables by which a task on the agent image reaches the repository, as the agent does: the restore's download
   * of the chains. Its keys as secrets.
   */
  private storageVariables(): TaskVariable[] {
    const storage = this.settings.storageAccess();
    if (storage === undefined) throw new ApiError("storage_missing");
    return [
      { name: "PITRUS_S3_ENDPOINT", value: storage.endpoint },
      { name: "PITRUS_S3_REGION", value: storage.region },
      { name: "PITRUS_S3_BUCKET", value: storage.bucket },
      { name: "PITRUS_S3_PREFIX", value: repositoryPrefix(storage.prefix) },
      { name: "PITRUS_S3_ACCESS_KEY", value: Secret.of(storage.accessKeyId) },
      { name: "PITRUS_S3_SECRET_KEY", value: storage.secretAccessKey },
      { name: "PITRUS_S3_PATH_STYLE", value: String(storage.pathStyle) },
    ];
  }

  /**
   * The agent's service: its settings from the registry (every database it has, those deactivated or being
   * deactivated marked abandoned, that it releases them), the settings of the installation, and its signing key. A
   * switchover adjusts the databases for the step that deploys the agent (`adjust`).
   */
  private definition(
    agent: AgentRow,
    server: ServerRef,
    signingKey: SigningKey,
    current?: ProcedureRow,
    adjust: (databases: AgentDatabaseSettings[]) => AgentDatabaseSettings[] = (databases) => databases,
  ): AgentDefinition {
    const storage = this.settings.storageAccess();
    if (storage === undefined) throw new ApiError("storage_missing");
    const master = this.database.select().from(masterKey).get();
    if (master === undefined) throw new ApiError("master_key_missing");
    const alert = this.settings.alertAddress();
    const rows = this.database
      .select()
      .from(protectedDatabases)
      .where(eq(protectedDatabases.agentId, agent.id))
      .all()
      .filter((row) => row.state !== "activating" || row.id === current?.databaseId);
    const databases = adjust(rows.map((row) => this.databaseSettings(row, agent, signingKey)));
    return {
      // The name its installation recorded, never derived again: the service of an agent installed with an identifier
      // of the form `agent-…` keeps `pitrus-agent-agent-…`, which the platform finds it by.
      name: agent.resourceName as ResourceName,
      server,
      ...(agent.placeRef === null ? {} : { placeRef: agent.placeRef as AgentDefinition["placeRef"] & string }),
      image: agent.image,
      settings: agentSettingsVariables({
        agent: readAgentId(agent.id),
        signingKey,
        masterKey: parsePublicKey(master.publicKey),
        storage: {
          endpoint: storage.endpoint,
          region: storage.region,
          bucket: storage.bucket,
          prefix: repositoryPrefix(storage.prefix),
          // The agent's own key, limited to its folder, when it has one (docs/adr/0035).
          ...(agent.storageAccessKeyId === null || agent.storageSecretKey === null
            ? { accessKey: Secret.of(storage.accessKeyId), secretKey: storage.secretAccessKey }
            : { accessKey: Secret.of(agent.storageAccessKeyId), secretKey: Secret.of(agent.storageSecretKey) }),
          pathStyle: storage.pathStyle,
          tagPlaces: storage.retention === "lifecycle_rules",
          deleteStaleUploads: storage.retention === "pitrus_deletes",
        },
        ...(agent.heartbeatUrl === null ? {} : { heartbeatUrl: Secret.of(agent.heartbeatUrl) }),
        ...(alert === undefined ? {} : { alert: { url: alert.url, format: alert.format } }),
        // Written rather than left to the agent's default: the monitoring compares the full backups with it.
        schedule: AGENT_SCHEDULE,
        databases,
      }),
    };
  }

  /** A database as the agent's settings give it: deactivating or deactivated, it is marked abandoned. */
  private databaseSettings(row: DatabaseRow, agent: AgentRow, signingKey: SigningKey): AgentDatabaseSettings {
    return {
      id: readDatabaseId(row.id),
      name: row.name,
      engine: row.engine,
      host: row.host,
      port: row.port,
      account: row.replicationUser,
      password: replicationPassword(signingKey, readAgentId(agent.id), readDatabaseId(row.id), row.passwordGeneration),
      platform: { name: this.ports.platform(null, this.outbound.rule).name, id: row.platformRef },
      abandoned: row.state === "deactivating" || row.state === "abandoned",
    };
  }

  /**
   * The database as the platform reads it now. A deactivation that leaves the settings in place reaches it only
   * through the agent: when the platform no longer sees it, what the registry knows is enough.
   */
  private async detailsOf(database: DatabaseRow, token: string, required: boolean): Promise<DatabaseDetails> {
    const access = this.settings.platformAccess();
    if (access?.mode === "manual") {
      const manual = this.manualDetailsOf(database.id);
      const password = this.secrets.use(token, `main-password:${database.id}`);
      if (password === undefined && required) throw new ApiError("main_password_needed");
      return this.detailsFrom(manual, password);
    }
    const details = await this.platformCall(() =>
      this.session(token).readDatabase({ ref: database.platformRef as never }),
    );
    if (details !== undefined) {
      followLabels(this.database, [details]);
      return details;
    }
    if (required) throw new ApiError("database_not_on_platform");
    const agent = this.agentRow(database.agentId);
    return {
      ref: database.platformRef as DatabaseDetails["ref"],
      name: database.name,
      engine: database.engine,
      image: "",
      server: agent.serverRef as ServerRef,
      place: [],
      host: database.host,
      port: database.port,
      mainUser: "",
      startup: { channel: "arguments", arguments: [] },
      files: [],
      dataVolumes: [],
      dataPath: "",
      status: "running",
    };
  }

  private contextFor(
    row: ProcedureRow,
    token: string,
    actor: Actor,
    phase: Phase,
    acknowledged: boolean,
    confirmation?: string,
  ): ShellContext {
    const agent = this.agentRow(row.agentId);
    const storage = this.storage();
    const stepwise = { ended: true };
    return {
      access: this.access(token, row, stepwise),
      person: this.person(row, phase, token, actor),
      progress: {
        read: () => Promise.resolve((this.row(row.id).progress ?? undefined) as ProcedureProgress | undefined),
        write: (progress) => {
          this.update(row.id, { progress: plain(progress) });
          // Past the job that reads the chains, no step reads their keys again: every session forgets them.
          if (row.kind === "restore" && progress.finished.some((step) => step.id === "fill" || step.id === "open")) {
            this.forgetChainKeys(row.id);
          }
          return Promise.resolve();
        },
      },
      storage,
      agentState: () => this.stateOf(agent, storage),
      acknowledged,
      ...(row.kind === "discard" ? { confirmation: (row.input as unknown as DiscardInput).confirmation } : {}),
      ...(confirmation === undefined ? {} : { confirmation }),
      onEvent: (event) => {
        // Each step ends with an event: the next one reads the keys anew.
        stepwise.ended = true;
        if (event.event === "blocked" || event.event === "applied") {
          this.logger.log(
            `${row.kind} ${row.id}: ${event.step} ${event.event}${event.detail === undefined ? "" : ` (${event.detail})`}`,
          );
        }
      },
    };
  }

  /** How the shell reaches the platform: with the session's key, or through the person. */
  private access(token: string, row: ProcedureRow, stepwise: { ended: boolean }): ShellPlatformAccess {
    const settings = this.settings.platformAccess();
    if (settings === undefined) throw new ApiError("platform_access_missing");
    if (settings.mode === "manual") {
      return { mode: "manual", platform: this.ports.platform(null, this.outbound.rule) };
    }
    const session = this.stepwiseSession(token, deploysAgent(row) ? row.agentId : undefined, stepwise);
    if (row.kind === "restore") return { mode: "key", session: this.summarizing(row, session) };
    if (row.kind === "copy-back-check") return { mode: "key", session: this.checking(row, session) };
    return { mode: "key", session };
  }

  /**
   * A session that reads the summary of a restore before its last job goes: the logs of the summary task, kept with
   * the restored copy (docs/adr/0033). A job already gone leaves the summary as it was. Logs that cannot be read, after
   * a few tries, do not stop the restore: the copy is open, and its summary says it is not known.
   */
  private summarizing(row: ProcedureRow, session: PlatformSession): PlatformSession {
    const open = restoreOpenJob(procedureId(row.id));
    const keep = async (step: PlatformStep): Promise<void> => {
      if (step.kind !== "delete-job" || step.name !== open) return;
      for (let attempt = 1; attempt <= SUMMARY_READS; attempt += 1) {
        try {
          if ((await session.readJob(open)) === undefined) return;
          this.keepSummary(row.id, await session.readJobLogs(open, SUMMARY_TASK, SUMMARY_LINES));
          return;
        } catch (error) {
          this.logger.warn(
            `The summary of the restore ${row.id} could not be read (${error instanceof Error ? error.name : "Error"}, ` +
              `try ${String(attempt)} of ${String(SUMMARY_READS)}).`,
          );
        }
      }
    };
    return new Proxy(session, {
      get: (target, property) => {
        if (property === "apply") {
          return async (...args: Parameters<PlatformSession["apply"]>) => {
            await keep(args[0]);
            return target.apply(...args);
          };
        }
        const value = Reflect.get(target, property, target) as unknown;
        return typeof value === "function" ? (value as (...items: unknown[]) => unknown).bind(target) : value;
      },
    });
  }

  /**
   * A session that reads what the check of a copy back found before its job goes, from its check task's logs, kept with
   * the procedure (docs/adr/0037). Logs that cannot be read, after a few tries, do not stop the check: it finishes
   * without its findings, and a copy back cannot be planned from it.
   */
  private checking(row: ProcedureRow, session: PlatformSession): PlatformSession {
    const job = copyBackCheckJobName(procedureId(row.id));
    const keep = async (step: PlatformStep): Promise<void> => {
      if (step.kind !== "delete-job" || step.name !== job) return;
      for (let attempt = 1; attempt <= CHECK_READS; attempt += 1) {
        try {
          if ((await session.readJob(job)) === undefined) return;
          this.keepCheck(row.id, await session.readJobLogs(job, COPY_BACK_CHECK_TASK, COPY_BACK_CHECK_LOG_LINES));
          return;
        } catch (error) {
          this.logger.warn(
            `The check of the copy back ${row.id} could not be read (${error instanceof Error ? error.name : "Error"}, ` +
              `try ${String(attempt)} of ${String(CHECK_READS)}).`,
          );
        }
      }
    };
    return new Proxy(session, {
      get: (target, property) => {
        if (property === "apply") {
          return async (...args: Parameters<PlatformSession["apply"]>) => {
            await keep(args[0]);
            return target.apply(...args);
          };
        }
        const value = Reflect.get(target, property, target) as unknown;
        return typeof value === "function" ? (value as (...items: unknown[]) => unknown).bind(target) : value;
      },
    });
  }

  /** Keeps what the check of a copy back found, read by the engine from its task's lines: names, sizes and counts. */
  private keepCheck(id: string, lines: readonly string[]): void {
    const check = this.ports.engine.readCopyBackCheck(lines);
    const row = this.row(id);
    this.update(id, { detail: { ...(row.detail ?? {}), check: plain(check) } });
  }

  /** Keeps the summary of a restore, read from its summary task's lines: the first tables, and how many more. */
  private keepSummary(id: string, lines: readonly string[]): void {
    const summary = readRestoreSummary(lines);
    const view: RestoreSummaryView = {
      ...summary,
      tables: summary.tables.slice(0, SUMMARY_TABLES),
      moreTables: summary.moreTables + Math.max(0, summary.tables.length - SUMMARY_TABLES),
    };
    this.database
      .update(restoredDatabases)
      .set({ summary: plain(view), updatedAt: this.clock.now().toISOString() })
      .where(eq(restoredDatabases.id, id))
      .run();
  }

  /**
   * A session of the platform opened anew as each of its steps starts (the first look after the previous step ended,
   * as the shell tells by an event), with the keys the session holds then: a key that
   * expired, or was forgotten as the person signed out, stops the run between two steps (`platform_key_needed`,
   * `signing_key_needed`), never in the middle of one.
   */
  private stepwiseSession(token: string, agent: string | undefined, stepwise: { ended: boolean }): PlatformSession {
    let current = this.session(token);
    const renew = (): void => {
      if (!stepwise.ended) return;
      stepwise.ended = false;
      if (agent !== undefined) this.signingKey(token, agent);
      current = this.session(token);
    };
    return new Proxy(current, {
      get: (_target, property) => {
        if (property === "observe") {
          return (...args: Parameters<PlatformSession["observe"]>) => {
            renew();
            return current.observe(...args);
          };
        }
        const value = Reflect.get(current, property, current) as unknown;
        return typeof value === "function" ? (value as (...items: unknown[]) => unknown).bind(current) : value;
      },
    });
  }

  /**
   * The person of manual mode: reports already given are read back. A step they have not reported yet is held for the
   * session that runs the procedure, with the secrets of its instruction, and the run stops there.
   */
  private person(row: ProcedureRow, phase: Phase, token: string, actor: Actor): Person {
    const answer = (key: string): Record<string, unknown> | undefined =>
      (this.row(row.id).answers[key] as Record<string, unknown> | undefined) ?? undefined;
    const ask = (request: PendingRequest): never => {
      // A step is shown only while the session holds the agent's signing key, which its instruction may carry.
      if (deploysAgent(row)) this.signingKey(token, row.agentId);
      this.secrets.holdRequest(token, actor.account.id, row.id, request);
      throw new AwaitingPerson();
    };
    return {
      act: ({ step, action }) => {
        if (answer(answerKey({ kind: "act", phase, step })) !== undefined) return Promise.resolve();
        return ask({ kind: "act", phase, step, action });
      },
      apply: ({ step, instruction, check, resumed }) => {
        const given = answer(answerKey({ kind: "apply", phase, step }));
        if (given !== undefined) return Promise.resolve(given as never);
        return ask({
          kind: "apply",
          phase,
          step,
          instruction,
          ...(check === undefined
            ? {}
            : { check: { task: check.task, notes: (check.notes ?? []).map((n) => n.task) } }),
          resumed,
        });
      },
      tell: ({ step, facts }) => {
        const given = answer(answerKey({ kind: "tell", phase, step, facts }));
        if (given !== undefined) return Promise.resolve(given as never);
        return ask({ kind: "tell", phase, step, facts });
      },
    };
  }

  // --- Reading ------------------------------------------------------------------------------------------------------

  /**
   * A procedure as the screens show it, the instruction of manual mode without its secrets: only to the session that
   * ran the procedure up to it.
   */
  view(id: string, sessionToken?: string): ProcedureView {
    const row = this.row(id);
    const progress = row.progress as ProcedureProgress | null;
    const pending = sessionToken === undefined ? undefined : this.secrets.request(sessionToken, id);
    const restored = this.restoredOf(row);
    return {
      id: row.id,
      kind: row.kind,
      agentId: row.agentId,
      databaseId: row.databaseId,
      state: this.runs.has(id) ? (row.state === "cleaning-up" ? "cleaning-up" : "running") : row.state,
      detail: row.detail ?? null,
      finished: (goesBack(row) ? doneGoingBack(row) : (progress?.finished ?? [])).map((step) => ({
        id: step.id,
        ...(step.skipped === true ? { skipped: true } : {}),
        ...(step.left === true ? { left: true } : {}),
        ...(step.notes === undefined ? {} : { notes: plain(step.notes) }),
      })),
      steps: goesBack(row) ? GOING_BACK : stepsOf(row),
      pending: pending === undefined ? null : this.shownPending(row, pending),
      restored,
      chainKeys:
        row.kind !== "restore"
          ? null
          : {
              needed: this.chainKeysNeeded(row),
              held: sessionToken !== undefined && this.heldChainKeys(row, sessionToken) !== undefined,
            },
      createdBy: this.authorOf(row),
      subject: this.subjectOf(row, restored),
      versions: row.kind === "update-agent" ? { from: this.updateInput(row).from, to: this.updateInput(row).to } : null,
      goingBack: goesBack(row),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      finishedAt: row.finishedAt,
    };
  }

  /** The request a procedure waits on, as the person is shown it. */
  private shownPending(row: ProcedureRow, pending: PendingRequest): ShownRequest {
    if (pending.kind !== "act") return shownRequest(pending);
    const action = pending.action as { readonly kind?: unknown } | null;
    if (row.kind !== "copy-back" || action?.kind !== "stop-applications") return shownRequest(pending);
    // The clients the check found, frozen in the copy back's input: the person stops the applications they belong to.
    const sessions = (row.input as Partial<CopyBackProcedureInput>).check?.sessions ?? [];
    const connected = sessions.map(({ database, account, application, client }) => ({
      database,
      account,
      application,
      client,
    }));
    return { ...(shownRequest(pending) as Extract<ShownRequest, { readonly kind: "act" }>), connected };
  }

  /** The account that planned a procedure, by its name now. */
  private authorOf(row: ProcedureRow): ProcedureView["createdBy"] {
    if (row.createdBy === null) return null;
    const account = this.database
      .select({ id: accounts.id, name: accounts.name })
      .from(accounts)
      .where(eq(accounts.id, row.createdBy))
      .get();
    return account ?? null;
  }

  /**
   * What a procedure is about: the original of its copy, if it has one, else its database; and its agent's server,
   * where the database and its copy run too.
   */
  private subjectOf(row: ProcedureRow, restored: RestoredView | null): ProcedureView["subject"] {
    const agent = this.database
      .select({ serverName: agents.serverName })
      .from(agents)
      .where(eq(agents.id, row.agentId))
      .get();
    const server = shownServer(agent?.serverName);
    const none = { database: null, place: [], host: null, server };
    if (row.kind === "install-agent") return none;
    if (restored !== null && restored.databaseName !== "") {
      return { database: restored.databaseName, place: restored.databasePlace, host: restored.databaseHost, server };
    }
    if (row.databaseId === null) return none;
    const database = this.database
      .select({ name: protectedDatabases.name, place: protectedDatabases.place, host: protectedDatabases.host })
      .from(protectedDatabases)
      .where(eq(protectedDatabases.id, row.databaseId))
      .get();
    return database === undefined
      ? none
      : { database: database.name, place: database.place ?? [], host: database.host, server };
  }

  /** The copy of a restore or a discard, as the screens show it. */
  private restoredOf(row: ProcedureRow): RestoredView | null {
    const id =
      row.kind === "restore"
        ? row.id
        : row.kind === "discard" || SWITCHOVERS.some((kind) => kind === row.kind)
          ? (row.input as Partial<DiscardInput | SwitchoverInput>).restored
          : null;
    if (id === undefined || id === null) return null;
    const restored = this.database.select().from(restoredDatabases).where(eq(restoredDatabases.id, id)).get();
    return restored === undefined ? null : this.restoredView(restored);
  }

  /** The procedures, the latest first. */
  list(limit = 50): ProcedureView[] {
    return this.database
      .select({ id: procedures.id })
      .from(procedures)
      .orderBy(desc(procedures.createdAt))
      .limit(limit)
      .all()
      .map((row) => this.view(row.id));
  }

  /** The unfinished procedures of agents, for the screens of agents and databases. */
  unfinished(): ProcedureView[] {
    return this.database
      .select({ id: procedures.id })
      .from(procedures)
      .where(
        inArray(procedures.state, [
          "ready",
          "running",
          "waiting",
          "unconfirmed",
          "blocked",
          "awaiting-person",
          "interrupted",
          "cleaning-up",
        ]),
      )
      .all()
      .map((row) => this.view(row.id));
  }

  /** A secret of the instruction the person is shown, on request. */
  secretOf(id: string, sessionToken: string, actor: Actor, path: SecretPath): string {
    const pending = this.secrets.request(sessionToken, id);
    if (pending?.kind !== "apply") throw new ApiError("procedure_not_found");
    const value =
      "value" in path ? pending.instruction.values[path.value] : pending.instruction.files[path.file]?.content;
    if (!(value instanceof Secret)) throw new ApiError("procedure_not_found");
    this.audit.record("procedure_secret_shown", actor, { procedureId: id, step: pending.step });
    return value.reveal();
  }

  /** Records what the person reports of the step the procedure waits for, in manual mode. */
  answer(id: string, sessionToken: string, actor: Actor, step: string, report: Record<string, unknown>): void {
    const pending = this.secrets.request(sessionToken, id);
    const row = this.row(id);
    if (pending?.step !== step || row.state !== "awaiting-person") {
      throw new ApiError("procedure_not_waiting");
    }
    // The summary of a restore, which the person copied from the logs of its last job: kept with the copy, as data.
    const { summary, ...kept } = report;
    if (row.kind === "restore" && pending.phase === "run" && step === "open" && typeof summary === "string") {
      this.keepSummary(row.id, summary.split("\n").slice(-SUMMARY_LINES));
    }
    // The logs of the check of a copy back, which the person copied from its job: what it found, kept as data.
    if (row.kind === "copy-back-check" && pending.phase === "run" && step === "check" && typeof summary === "string") {
      try {
        this.keepCheck(row.id, summary.split("\n").slice(-COPY_BACK_CHECK_LOG_LINES));
      } catch {
        throw new ApiError("check_unreadable");
      }
    }
    this.update(id, { answers: { ...row.answers, [answerKey(pending)]: kept } });
    this.secrets.forgetRequest(id);
    this.audit.record("procedure_step_reported", actor, { procedureId: id, step });
  }

  // --- Helpers ------------------------------------------------------------------------------------------------------

  private known(summary: DatabaseSummary, context: ServerContext): PlatformDatabase {
    const protection = this.database
      .select({ id: protectedDatabases.id, state: protectedDatabases.state })
      .from(protectedDatabases)
      .where(and(eq(protectedDatabases.platformRef, summary.ref), ne(protectedDatabases.state, "abandoned")))
      .get();
    const found = this.agentOfServer(summary.server, summary.serverName ?? "", context);
    // An agent the name matches is shown as the server's: the request that prepares a procedure writes the match.
    const agent =
      found.kind === "agent" || found.kind === "match"
        ? (this.database
            .select({ id: agents.id, state: agents.state })
            .from(agents)
            .where(eq(agents.id, found.agent))
            .get() ?? null)
        : null;
    return {
      ref: summary.ref,
      name: summary.name,
      engine: summary.engine,
      engineName: engineDisplayName(summary.engine),
      image: summary.image,
      server: summary.server,
      serverName: summary.serverName ?? null,
      place: summary.place,
      placeRef: summary.placeRef ?? null,
      protection: protection ?? null,
      agent,
      serverQuestion:
        found.kind === "question" ? found.agents.map((id) => ({ id, serverName: this.agentRow(id).serverName })) : null,
      serverAmbiguous: found.kind === "ambiguous",
    };
  }

  /**
   * The agent of a server, by the core's rule (docs/adr/0027). When a request prepares a procedure, the registry is
   * kept up: an agent installed by hand takes the platform's reference of its server once its name points at one
   * server, and an agent follows the name the platform now shows its server by, each written to the audit log under
   * the person whose request found it. A read writes nothing.
   */
  private agentOfServer(server: ServerRef, serverName: string, context: ServerContext): ServerAgent {
    const platform = this.ports.platform(null, this.outbound.rule);
    const registered = this.database
      .select({ id: agents.id, server: agents.serverRef, serverName: agents.serverName })
      .from(agents)
      .where(ne(agents.state, "retired"))
      .all()
      .map((row) => ({ ...row, server: row.server as ServerRef }));
    const found = serverAgent(
      {
        server,
        serverName,
        ownServer: platform.serverRefShown(""),
        nameIn: (ref) => platform.serverNameIn(ref),
        ...(context.listed === undefined ? {} : { listed: context.listed }),
      },
      registered,
    );
    const actor = context.actor;
    if (actor === undefined) return found;
    if (found.kind === "match") {
      this.matchAgent(actor, found.agent, server, serverName, true);
      return { kind: "agent", agent: found.agent };
    }
    if (found.kind === "agent" && found.renamed !== undefined) {
      this.renameAgent(actor, found.agent, found.renamed);
      return { kind: "agent", agent: found.agent };
    }
    return found;
  }

  /** The platform shows an agent's server under another name: the agent follows it, written to the audit log. */
  private renameAgent(actor: Actor, agent: string, serverName: string): void {
    this.database.transaction(() => {
      this.database
        .update(agents)
        .set({ serverName, updatedAt: this.clock.now().toISOString() })
        .where(eq(agents.id, agent))
        .run();
      this.audit.record("agent_server_renamed", actor, { agentId: agent });
    });
  }

  /**
   * As the installation leaves the modes with a key, while the session still holds the platform key: every agent the
   * platform placed follows the name its server is shown under now, since manual mode finds an agent by that name and
   * sees no renaming (docs/adr/0027). Without the key, nothing is read: the names stay as the last procedure left them.
   * It never stops the change of mode, often made because the key no longer works: a platform that does not answer, or
   * refuses the key, leaves every name as it is, and the audit log says the names were not read.
   */
  async followServerNames(actor: Actor, sessionToken: string): Promise<void> {
    // No key is handed over in manual mode, and a change of mode forgets the keys: a key held means a mode with one.
    if (this.platformKeys.status(sessionToken) === undefined) return;
    let listed: readonly ServerSummary[];
    try {
      const session = this.session(sessionToken);
      listed = await this.platformCall(() => session.listServers());
    } catch (error) {
      // Only the kind of the failure is kept, never its message, which may hold a value.
      const reason = error instanceof ApiError ? error.code : "platform_unreachable";
      this.logger.warn(`The names of the servers were not read before manual mode (${reason}).`);
      this.audit.record("agent_server_names_unread", actor, { reason });
      return;
    }
    const names = new Map<string, string>(listed.map((server) => [server.ref, server.name]));
    const rows = this.database.select().from(agents).where(ne(agents.state, "retired")).all();
    for (const row of rows) {
      const name = names.get(row.serverRef);
      if (name !== undefined && name !== row.serverName) this.renameAgent(actor, row.id, name);
    }
  }

  /**
   * The server of an agent, for a procedure: the one function by which a procedure finds it (docs/adr/0027). By hand,
   * the server as the person names it, whichever mode installed the agent. With a key, an agent installed by hand is
   * first matched with the server its name points at, written to the audit log; if the name points at no server, or
   * at several, the procedure is refused before any step (`agent_server_unmatched`).
   */
  private async agentServer(agent: AgentRow, token: string, actor: Actor): Promise<ServerRef> {
    const platform = this.ports.platform(null, this.outbound.rule);
    if (this.settings.platformAccess()?.mode === "manual") return platform.serverRefShown(agent.serverName);
    const name = platform.serverNameIn(agent.serverRef as ServerRef);
    if (name === undefined) return agent.serverRef as ServerRef;
    const session = this.session(token);
    const listed = await this.platformCall(() => session.listServers());
    const named = listed.filter((item) => item.name === name);
    const [only] = named;
    if (named.length === 1 && only !== undefined) {
      const found = this.agentOfServer(only.ref, name, { listed, actor });
      if (found.kind === "agent" && found.agent === agent.id) return only.ref;
    }
    throw new ApiError("agent_server_unmatched");
  }

  /** Gives an agent its server's reference and name, with the line of the audit log that says so. */
  private matchAgent(actor: Actor, agent: string, server: ServerRef, serverName: string, automatic: boolean): void {
    this.database.transaction(() => {
      this.database
        .update(agents)
        .set({ serverRef: server, serverName, updatedAt: this.clock.now().toISOString() })
        .where(eq(agents.id, agent))
        .run();
      this.audit.record("agent_server_matched", actor, { agentId: agent, ...(automatic ? { automatic: true } : {}) });
    });
  }

  /**
   * What finding the agent of the server an installation names goes by, which must be a server the person can see: in
   * manual mode, the one its name forms; with a key, the platform's own or one a database the key sees is on.
   */
  private async installTarget(sessionToken: string, server: string, serverName: string): Promise<ServerContext> {
    const platform = this.ports.platform(null, this.outbound.rule);
    if (this.settings.platformAccess()?.mode === "manual") {
      if (server !== platform.serverRefShown(serverName)) throw new ApiError("invalid_request");
      return {};
    }
    const session = this.session(sessionToken);
    const [summaries, listed] = await this.platformCall(() =>
      Promise.all([session.listDatabases(), session.listServers()]),
    );
    const own = server === platform.serverRefShown("") && serverName === "";
    if (!own && !summaries.some((item) => item.server === server && (item.serverName ?? "") === serverName)) {
      throw new ApiError("invalid_request");
    }
    return { listed };
  }

  private async readDetails(session: PlatformSession, ref: string): Promise<DatabaseDetails> {
    const details = await this.platformCall(() => session.readDatabase({ ref: ref as never }));
    if (details?.engine !== this.ports.engine.name) throw new ApiError("database_not_found");
    followLabels(this.database, [details]);
    return details;
  }

  /** What the person entered of a database in manual mode, kept with the procedure that activated it. */
  private manualDetailsOf(databaseId: string): ManualDetails {
    const activation = this.database
      .select({ input: procedures.input, createdAt: procedures.createdAt })
      .from(procedures)
      .where(and(eq(procedures.databaseId, databaseId), eq(procedures.kind, "activate")))
      .orderBy(desc(procedures.createdAt))
      .get();
    const input = activation?.input as Partial<DatabaseInput> | undefined;
    const details = input?.details;
    if (activation !== undefined && details !== undefined) {
      // The settings of its activation, unless a deactivation since removed them, as the person did by hand.
      const removed = this.database
        .select({ input: procedures.input, createdAt: procedures.createdAt })
        .from(procedures)
        .where(
          and(
            eq(procedures.databaseId, databaseId),
            eq(procedures.kind, "deactivate"),
            eq(procedures.state, "finished"),
          ),
        )
        .all()
        .some(
          (row) =>
            row.createdAt > activation.createdAt && (row.input as Partial<DatabaseInput>).removeSettings === true,
        );
      const configured = input?.configured;
      if (removed || configured === undefined) return details;
      return { ...details, arguments: [...configuredStartup(details.arguments, configured)] };
    }
    // A working database a repoint made of a copy: what the person would read of it, kept with the repoint.
    const repointed = this.database
      .select({ input: procedures.input })
      .from(procedures)
      .where(eq(procedures.kind, "repoint"))
      .all()
      .map((row) => row.input as Partial<RepointProcedureInput>)
      .find((input) => input.copyId === databaseId)?.copyDetails;
    if (repointed === undefined) throw new ApiError("manual_details_needed");
    return repointed;
  }

  /** A session with the platform, with the key this session handed over. */
  private session(token: string): PlatformSession {
    const access = this.settings.platformAccess();
    if (access === undefined) throw new ApiError("platform_access_missing");
    if (access.mode === "manual") throw new ApiError("manual_mode_not_supported");
    const key = this.platformKeys.use(token);
    if (key === undefined) throw new ApiError("platform_key_needed");
    return this.ports.platform(access.panelUrl, this.outbound.rule).open(key);
  }

  private async platformCall<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (error instanceof Error && error.name === "OutboundAddressRefusedError") {
        throw new ApiError("outbound_address_refused");
      }
      if (platformRateLimited(error)) throw new ApiError("platform_rate_limited");
      throw new ApiError("platform_unreachable");
    }
  }

  private signingKey(token: string, agent: string): SigningKey {
    const text = this.secrets.use(token, `signing-key:${agent}`);
    if (text === undefined) throw new ApiError("signing_key_needed");
    return SigningKey.parse(text);
  }

  private storage(): ObjectStorage {
    const access = this.settings.storageAccess();
    if (access === undefined) throw new ApiError("storage_missing");
    return this.ports.storage(access, this.outbound.rule);
  }

  private row(id: string): ProcedureRow {
    const row = this.database.select().from(procedures).where(eq(procedures.id, id)).get();
    if (row === undefined) throw new ApiError("procedure_not_found");
    return row;
  }

  private agentRow(id: string): AgentRow {
    const row = this.database.select().from(agents).where(eq(agents.id, id)).get();
    if (row === undefined) throw new ApiError("agent_not_found");
    return row;
  }

  private databaseRow(id: string | null): DatabaseRow {
    const row =
      id === null
        ? undefined
        : this.database.select().from(protectedDatabases).where(eq(protectedDatabases.id, id)).get();
    if (row === undefined) throw new ApiError("database_not_found");
    return row;
  }

  /**
   * Updates a procedure. What the check of a copy back found stays in its detail whatever the run comes to after: the
   * copy back is planned from it.
   */
  private update(id: string, values: Partial<Pick<ProcedureRow, "state" | "detail" | "progress" | "answers">>): void {
    let set = values;
    if (values.detail !== undefined) {
      const row = this.row(id);
      const found = row.kind === "copy-back-check" ? this.checkFound(row) : undefined;
      const replaced = (values.detail as { check?: unknown } | null)?.check !== undefined;
      if (found !== undefined && !replaced) set = { ...values, detail: { ...(values.detail ?? {}), check: found } };
    }
    this.database
      .update(procedures)
      .set({ ...set, updatedAt: this.clock.now().toISOString() })
      .where(eq(procedures.id, id))
      .run();
  }
}
