// The repoint (architecture, section 3.4; docs/adr/0036): the applications move to the restored database, which
// becomes the working database. Nothing that cannot be undone happens before the copy is ready; the agent abandons the
// original while the applications may still write to it, since what they write there after the restore target is
// lost anyway; and the applications stay stopped only while the copy restarts with the settings the restore kept off.

import type { DatabaseId } from "../repository/layout.js";
import type { DatabaseAccount, Engine, RenderedSettings } from "../seams/engine.js";
import { UnreadableStartupError } from "../seams/engine.js";
import type { DatabaseDetails, KnownDatabase, PlatformStep } from "../seams/platform.js";
import type { ResourceName } from "../seams/values.js";
import type { AgentChange } from "./activation.js";
import {
  after,
  CHECK_TASK,
  jobFor,
  knownBy,
  knownOf,
  mainAccess,
  procedureResourceName,
  readiness,
  requireNetwork,
  requireVersion,
} from "./common.js";
import { type Plan, type PlanStep, type ProcedureId, ProcedureRefusedError, type Warning } from "./plan.js";

/** What the restore summary said the copy keeps off for good, which the confirmation lists with its remedies. */
export interface KeptOffFacts {
  readonly secretCommands: readonly string[];
  readonly leftOutVariables: readonly string[];
  readonly subscriptions: readonly { readonly database: string; readonly subscription: string }[];
}

/** What pointing the applications at the restored database takes. */
export interface RepointInput {
  readonly id: ProcedureId;
  readonly engine: Engine;
  /** The version the original runs, which the copy runs too. */
  readonly version: string;
  /**
   * The original as the platform reads it now, its main password included, which the copy has too: its start-up gives
   * back what the copy's left out, and the jobs read its settings as it runs.
   */
  readonly original: DatabaseDetails;
  /** The restored database, with its host name on the platform's network, as the platform reads it now. */
  readonly restored: { readonly name: ResourceName; readonly host: string };
  /** What the restore learnt of the copy (its reference, image, server), so that manual mode does not ask again. */
  readonly restoredKnown?: KnownDatabase;
  /** The minute the copy was restored to. */
  readonly target: Date;
  readonly agentImage: string;
  /** The account the agent reaches the copy with: the copy's own password, derived for its new identifier. */
  readonly replication: DatabaseAccount;
  /** The agent with the original marked abandoned, the copy not in its settings yet. */
  readonly abandonOriginal: AgentChange;
  /** The agent tracking the copy, the original still marked abandoned until its chains are deleted. */
  readonly trackCopy: AgentChange;
  /** The identifier the copy takes in the repository: a new database, whose first chain starts from a full backup. */
  readonly restoredId: DatabaseId;
  /** The original's identifier. */
  readonly originalId: DatabaseId;
  /** Whether to stop the original once the agent released it. */
  readonly stopOriginal: boolean;
  /** What the restore summary said the copy keeps off for good; empty lists when it was not read. */
  readonly keptOff: KeptOffFacts;
  /** How long the copy's first full backup should last, from the pace of the original's latest one, if known. */
  readonly fullBackupSeconds?: number;
}

/** The warnings of a repoint, which the person accepts by typing the original's name. */
function repointWarnings(input: RepointInput): Warning[] {
  return [
    { kind: "later-writes-lost", target: input.target },
    { kind: "writes-during-check-lost" },
    { kind: "original-abandoned" },
    input.stopOriginal ? { kind: "original-stopped" } : { kind: "original-kept-running" },
    { kind: "settings-given-back" },
    {
      kind: "kept-off-for-good",
      secretCommands: input.keptOff.secretCommands,
      leftOutVariables: input.keptOff.leftOutVariables,
      subscriptions: input.keptOff.subscriptions,
    },
    {
      kind: "first-backup-pending",
      ...(input.fullBackupSeconds === undefined ? {} : { fullBackupSeconds: input.fullBackupSeconds }),
    },
  ];
}

/** The start-up settings the copy takes back from the original's, refused as a restore refuses what it cannot read. */
function workingStartup(engine: Engine, original: RenderedSettings): RenderedSettings {
  try {
    return engine.workingStartup(original);
  } catch (error) {
    if (error instanceof UnreadableStartupError) {
      throw new ProcedureRefusedError("unreadable-startup", error.message);
    }
    throw error;
  }
}

/**
 * Points the applications at the restored database (docs/adr/0036), in seven steps:
 * 1. a job on the copy checks that activation's settings are in effect there, and writes into its own settings those
 *    the restore kept off, from the original as it runs, its subscriptions disabled first; it reloads nothing, and
 *    refuses, writing nothing, what the copy could not start with;
 * 2. the agent abandons the original, and the procedure waits until it released it (its slot dropped, its chains
 *    closed);
 * 3. the person stops the applications;
 * 4. the original is stopped, if the person chose so, its data kept;
 * 5. the copy takes back the original's start-up settings it lacked, restarts, and a job sets the password of its
 *    replication account for its new identifier;
 * 6. the person points the applications at the copy and starts them;
 * 7. the agent tracks the copy, in a new chain, which the procedure waits to see.
 * Only the first job is cleaned up: past it, the procedure goes to its end. The copy becomes the working database,
 * which the plan marks.
 *
 * @throws {@link ProcedureRefusedError} If the engine does not support the version, the original is detached from the
 *   platform's network, its main password is not known, or the engine does not read its start-up.
 */
export function repointPlan(input: RepointInput): Plan {
  const { engine, original, restored } = input;
  requireVersion(engine, input.version);
  requireNetwork(original);
  const copy = { name: restored.name };
  const copyAccess = mainAccess(original, restored.host);
  const originalAccess = mainAccess(original);
  const activation = engine.activation({ version: input.version, main: copyAccess, replication: input.replication });
  const startup = workingStartup(engine, original.startup);
  const prepare = procedureResourceName(input.id, "repoint", "prepare");
  const account = procedureResourceName(input.id, "repoint", "account");
  const deleteJob = (id: string, name: ResourceName): PlanStep => ({
    id,
    kind: "platform",
    // The copy runs on its original's server, which the restore created it next to.
    platform: { kind: "delete-job", name, server: original.server },
  });
  const stop: PlatformStep = { kind: "stop-database", database: { ref: original.ref } };
  const stopOriginal: PlanStep[] = input.stopOriginal
    ? [{ id: "stop-original", kind: "platform", platform: stop }]
    : [];
  const steps: PlanStep[] = [
    {
      id: "prepare",
      kind: "platform",
      platform: {
        kind: "run-job",
        job: {
          name: prepare,
          database: copy,
          agentImage: input.agentImage,
          tasks: after(
            readiness(engine, [
              ["ready-restored", copyAccess],
              ["ready", originalAccess],
            ]),
            [
              { ...engine.checkSettings(copyAccess, activation.settings), name: CHECK_TASK },
              engine.workingSettings(copyAccess, originalAccess),
            ],
          ),
        },
      },
      check: { task: CHECK_TASK, expect: true },
    },
    deleteJob("remove-prepare", prepare),
    {
      id: "agent-abandon",
      kind: "platform",
      platform: { kind: "deploy-agent", agent: input.abandonOriginal.definition },
    },
    {
      id: "abandoned",
      kind: "agent",
      agent: input.abandonOriginal.id,
      database: input.originalId,
      until: "abandoned",
    },
    { id: "stop-applications", kind: "person", action: { kind: "stop-applications", database: original.name } },
    ...stopOriginal,
    {
      id: "configure-copy",
      kind: "platform",
      platform: { kind: "configure-database", database: copy, rendered: startup, files: [], presence: "present" },
    },
    { id: "restart-copy", kind: "platform", platform: { kind: "restart-database", database: copy } },
    {
      id: "account",
      kind: "platform",
      platform: {
        kind: "run-job",
        job: jobFor(account, copy, input.agentImage, engine, copyAccess, activation.tasks),
      },
    },
    deleteJob("remove-account", account),
    {
      id: "repoint-applications",
      kind: "person",
      action: { kind: "repoint-applications", from: original.name, host: restored.host, port: original.port },
    },
    { id: "agent-track", kind: "platform", platform: { kind: "deploy-agent", agent: input.trackCopy.definition } },
    { id: "tracking", kind: "agent", agent: input.trackCopy.id, database: input.restoredId, until: "tracking" },
  ];
  return {
    procedure: "repoint",
    id: input.id,
    notices: [],
    confirmation: { expected: original.name, warnings: repointWarnings(input) },
    known: {
      ...knownBy({ ref: original.ref }, knownOf(original)),
      ...(input.restoredKnown === undefined ? {} : knownBy(copy, input.restoredKnown)),
    },
    steps,
    cleanUp: [deleteJob("remove-prepare", prepare), deleteJob("remove-account", account)],
    marks: { workingDatabase: restored.name },
  };
}

/**
 * The steps of a repoint after which it is no longer cleaned up, only resumed: once the agent was told to abandon the
 * original, the original is no longer protected, and only the end of the repoint gives a protected database again.
 */
export const REPOINT_POINT_OF_NO_RETURN = "agent-abandon";
