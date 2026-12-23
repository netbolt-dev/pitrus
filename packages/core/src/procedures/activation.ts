// Activating and deactivating a database (architecture, sections 3.2 and 4.3): its start-up settings and files, a
// restart after warning the person, the activation job, and the agent that tracks it or abandons it. What is in effect
// is the engine's to check (ADR 0006): a check before tells whether the settings are already in effect, and lets a
// resumed or repeated activation skip the restart, and the warning of it.

import type { AgentId, DatabaseId } from "../repository/layout.js";
import type { DatabaseAccount, Engine, SettingsChannel } from "../seams/engine.js";
import type { AgentDefinition, DatabaseDetails, PlatformStep } from "../seams/platform.js";
import {
  CHECK_TASK,
  VERSION_TASK,
  jobFor,
  knownBy,
  knownOf,
  mainAccess,
  procedureResourceName,
  requireNetwork,
  requireVersion,
} from "./common.js";
import type { Plan, PlanStep, ProcedureId } from "./plan.js";

/**
 * The agent of a procedure, as it should run once the procedure is done. A database the procedure abandons stays in its
 * settings, marked abandoned: the agent releases what the database held for it, closes its chains, and says so in its
 * state (`released`). The interface removes it from the settings only once its chains are deleted.
 */
export interface AgentChange {
  readonly id: AgentId;
  /** Its service, with the settings it takes in this procedure. */
  readonly definition: AgentDefinition;
}

/** What activating a database takes. */
export interface ActivateInput {
  readonly id: ProcedureId;
  readonly engine: Engine;
  /** The version of the engine the database runs. */
  readonly version: string;
  /** The database as the platform reads it, or as the person entered it in manual mode, its main password included. */
  readonly database: DatabaseDetails;
  /** The database's identifier in the repository, given at activation. */
  readonly databaseId: DatabaseId;
  /** The account the agent will connect with. */
  readonly replication: DatabaseAccount;
  /** How the platform carries start-up settings. */
  readonly channel: SettingsChannel;
  readonly agentImage: string;
  /** The agent, with the database added to its settings. */
  readonly agent: AgentChange;
}

/** What activation and deactivation share. */
type Settings = Pick<
  ActivateInput,
  "id" | "engine" | "version" | "database" | "replication" | "channel" | "agentImage"
>;

type Purpose = "activate" | "deactivate";

/**
 * A job that checks whether the activation's settings are in effect, after waiting for the database to answer. Its
 * answer is read by the plan; `expect` says which one the procedure needs to go on.
 */
function checkJob(input: Settings, purpose: Purpose, detail: string, expect?: boolean, first = false): PlanStep {
  const { engine, database } = input;
  const access = mainAccess(database);
  const activation = engine.activation({ version: input.version, main: access, replication: input.replication });
  const name = procedureResourceName(input.id, purpose, detail);
  // Activation's first check also compares the version, and looks for what a restore would lose.
  const notes = first ? engine.activationNotes(access) : [];
  return {
    id: detail,
    kind: "platform",
    platform: {
      kind: "run-job",
      job: jobFor(name, { ref: database.ref }, input.agentImage, engine, access, [
        { ...engine.checkSettings(access, activation.settings), name: CHECK_TASK },
        ...(first ? [{ ...engine.checkVersion(access, input.version), name: VERSION_TASK }] : []),
        ...notes.map((note) => note.task),
      ]),
    },
    check: {
      task: CHECK_TASK,
      ...(expect === undefined ? {} : { expect }),
      ...(notes.length === 0 ? {} : { notes: notes.map(({ task, note }) => ({ task: task.name, note })) }),
    },
  };
}

function configuration(input: Settings, presence: "present" | "absent"): PlatformStep {
  const access = mainAccess(input.database);
  const activation = input.engine.activation({ version: input.version, main: access, replication: input.replication });
  return {
    kind: "configure-database",
    database: { ref: input.database.ref },
    rendered: input.engine.renderSettings(activation.settings, input.channel),
    files: activation.files,
    presence,
  };
}

function deleteJob(input: Settings, purpose: Purpose, detail: string): PlanStep {
  return {
    id: `remove-${detail}`,
    kind: "platform",
    platform: {
      kind: "delete-job",
      name: procedureResourceName(input.id, purpose, detail),
      server: input.database.server,
    },
  };
}

/**
 * Activates a database: a check of the settings in effect; the files and the start-up settings, which observe as done
 * when nothing is missing; when the settings were not in effect, a restart, the person warned of it first; a check that they are in effect; the activation job; the agent redeployed with the database, which
 * the procedure waits to see in the agent's state. Every job first waits for the database to answer.
 *
 * @throws {@link ProcedureRefusedError} If the engine does not support the version, the database is detached from
 *   the platform's network, or its main password is not known.
 */
export function activatePlan(input: ActivateInput): Plan {
  requireVersion(input.engine, input.version);
  requireNetwork(input.database);
  const { engine, database } = input;
  const access = mainAccess(database);
  const activation = engine.activation({ version: input.version, main: access, replication: input.replication });
  const configure = configuration(input, "present");
  const notYet = { check: "check-before", answer: false } as const;
  const account = procedureResourceName(input.id, "activate", "account");
  return {
    procedure: "activate",
    id: input.id,
    notices: activation.notices.filter((notice) => notice !== "restart"),
    known: knownBy({ ref: database.ref }, knownOf(database)),
    steps: [
      checkJob(input, "activate", "check-before", undefined, true),
      deleteJob(input, "activate", "check-before"),
      // Always configured, which observes as done when nothing is missing: settings in effect but no longer in the
      // platform's configuration would be lost at the next restart.
      { id: "configure", kind: "platform", platform: configure },
      {
        id: "restart",
        kind: "platform",
        platform: { kind: "restart-database", database: { ref: database.ref } },
        when: notYet,
        ...(activation.notices.includes("restart") ? { notices: ["restart"] as const } : {}),
      },
      checkJob(input, "activate", "check-after", true),
      deleteJob(input, "activate", "check-after"),
      {
        id: "account",
        kind: "platform",
        platform: {
          kind: "run-job",
          job: jobFor(account, { ref: database.ref }, input.agentImage, engine, access, activation.tasks),
        },
      },
      deleteJob(input, "activate", "account"),
      { id: "agent", kind: "platform", platform: { kind: "deploy-agent", agent: input.agent.definition } },
      { id: "tracking", kind: "agent", agent: input.agent.id, database: input.databaseId, until: "tracking" },
    ],
    cleanUp: ["check-before", "check-after", "account"].map((detail) => deleteJob(input, "activate", detail)),
    marks: {},
  };
}

/** What deactivating a database takes. */
export interface DeactivateInput {
  readonly id: ProcedureId;
  readonly engine: Engine;
  readonly version: string;
  readonly database: DatabaseDetails;
  readonly databaseId: DatabaseId;
  /** The account its activation created, by which its settings and files are written again to be removed. */
  readonly replication: DatabaseAccount;
  readonly channel: SettingsChannel;
  readonly agentImage: string;
  /**
   * The agent, with the database marked abandoned in its settings, not removed: the agent can release only what a
   * database it still has the settings of holds for it. The interface removes the database once its chains are deleted.
   */
  readonly agent: AgentChange;
  /** Whether to remove the start-up settings and files too, which takes a restart. */
  readonly removeSettings: boolean;
}

/**
 * Deactivates a database: the agent redeployed with the database marked abandoned, then, once its state says it
 * released what the database held for it (before the access rule goes), the settings and files removed if the person
 * wants, a restart, and a check that the settings are no longer in effect.
 *
 * @throws {@link ProcedureRefusedError} If the engine does not support the version, or the main password is not known
 *   when the settings are removed.
 */
export function deactivatePlan(input: DeactivateInput): Plan {
  requireVersion(input.engine, input.version);
  const { database } = input;
  const steps: PlanStep[] = [
    { id: "agent", kind: "platform", platform: { kind: "deploy-agent", agent: input.agent.definition } },
    { id: "abandoned", kind: "agent", agent: input.agent.id, database: input.databaseId, until: "abandoned" },
  ];
  if (input.removeSettings) {
    requireNetwork(database);
    const remove = configuration(input, "absent");
    steps.push(
      { id: "configure", kind: "platform", platform: remove },
      { id: "restart", kind: "platform", platform: { kind: "restart-database", database: { ref: database.ref } } },
      checkJob(input, "deactivate", "check-after", false),
      deleteJob(input, "deactivate", "check-after"),
    );
  }
  return {
    procedure: "deactivate",
    id: input.id,
    notices: input.removeSettings ? ["restart"] : [],
    known: knownBy({ ref: database.ref }, knownOf(database)),
    steps,
    cleanUp: input.removeSettings ? [deleteJob(input, "deactivate", "check-after")] : [],
    marks: {},
  };
}
