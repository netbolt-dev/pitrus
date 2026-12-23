// The procedures that delete (architecture, sections 3.5 and 6): discarding a restored database, and deleting
// backups. Both are destructive and confirmed by typing, but for the deletions of the retention policy the person
// chose, which run without asking (ADR 0010).

import type { DatabaseId } from "../repository/layout.js";
import type { ChainDeletion } from "../retention/retention.js";
import type { ResourceName, TimeRange } from "../seams/values.js";
import type { AgentChange } from "./activation.js";
import { type Plan, type PlanStep, type ProcedureId, ProcedureRefusedError } from "./plan.js";

/** What discarding a restored database takes. */
export interface DiscardInput {
  readonly id: ProcedureId;
  readonly database: {
    readonly name: ResourceName;
    /** Whether a repoint made it the database the applications use (`ProcedureMarks.workingDatabase`). */
    readonly working: boolean;
  };
  /**
   * For a working database: the agent, with the database marked abandoned in its settings, which releases it first,
   * and the database's identifier.
   */
  readonly agent?: AgentChange & { readonly databaseId: DatabaseId };
}

/**
 * Discards a restored database, which the platform deletes with its data. A working database is first abandoned by
 * the agent, which releases what the database held for it, and its confirmation warns that the applications use it.
 *
 * @throws {@link ProcedureRefusedError} If the database is a working one and no agent change is given.
 */
export function discardPlan(input: DiscardInput): Plan {
  const { database } = input;
  const steps: PlanStep[] = [];
  if (database.working) {
    if (input.agent === undefined) {
      throw new ProcedureRefusedError(
        "working-database-tracked",
        "A working database is discarded only once the agent stops tracking it.",
      );
    }
    steps.push(
      { id: "agent", kind: "platform", platform: { kind: "deploy-agent", agent: input.agent.definition } },
      { id: "abandoned", kind: "agent", agent: input.agent.id, database: input.agent.databaseId, until: "abandoned" },
    );
  }
  steps.push({
    id: "delete",
    kind: "platform",
    platform: { kind: "delete-database", database: { name: database.name } },
  });
  return {
    procedure: "discard",
    id: input.id,
    notices: [],
    confirmation: { expected: database.name, warnings: database.working ? [{ kind: "working-database" }] : [] },
    known: {},
    steps,
    cleanUp: [],
    marks: {},
  };
}

/** What deleting backups takes. */
export interface DeleteBackupsInput {
  readonly id: ProcedureId;
  /** The name of the database the backups are of, which the person types to confirm. */
  readonly databaseName: string;
  /** The chains to delete, as the retention computes them, each with its keys in the order to delete them. */
  readonly deletions: readonly ChainDeletion[];
  /**
   * Whether the person confirms them: deletions the person asks for, or that a change of settings adds, are; those of
   * the retention policy the person already chose are not.
   */
  readonly confirm: boolean;
  /** The instants the deletions stop restoring, shown with the confirmation. */
  readonly lostWindow?: readonly TimeRange[];
}

/**
 * Deletes backups, chain by chain, each chain's objects in the order the retention gives: interrupted, it leaves
 * readable indexes whose missing objects the retention explains, and resumes from there.
 */
export function deleteBackupsPlan(input: DeleteBackupsInput): Plan {
  return {
    procedure: "delete-backups",
    id: input.id,
    notices: [],
    ...(input.confirm
      ? {
          confirmation: {
            expected: input.databaseName,
            warnings: [
              { kind: "backups-deleted", chains: input.deletions.length, lostWindow: input.lostWindow ?? [] } as const,
            ],
          },
        }
      : {}),
    known: {},
    steps: input.deletions.map((deletion) => ({
      id: `chain-${deletion.chain}`,
      kind: "storage",
      operation: { kind: "delete-objects", keys: deletion.keys },
    })),
    cleanUp: [],
    marks: {},
  };
}
