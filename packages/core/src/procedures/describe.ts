// A plan rendered for the person, without side effects: the same steps as the shell carries out, each as what the
// person sees in manual mode (ADR 0005, `describe`). A secret stays a `Secret` in an instruction, which the interface
// shows only on request.

import type { AgentId, DatabaseId } from "../repository/layout.js";
import type { ActivationNotice } from "../seams/engine.js";
import { handleKey, type KnownDatabases, type ManualInstruction, type Platform } from "../seams/platform.js";
import type {
  AgentCondition,
  Check,
  Condition,
  Need,
  PersonAction,
  Plan,
  PlanStep,
  StepId,
  StorageOperation,
} from "./plan.js";

interface RenderedBase {
  readonly id: StepId;
  readonly when?: Condition;
  /** What the person accepts before the step, when it is carried out. */
  readonly notices?: readonly ActivationNotice[];
}

/** One step of a plan, as the person is shown it. */
export type RenderedStep =
  | (RenderedBase & {
      /** A step the person applies on the platform; without its instruction while it lacks facts. */
      readonly kind: "platform";
      readonly instruction?: ManualInstruction;
      /** The facts the step is written with, that no earlier step gave yet. */
      readonly missing: readonly Need[];
      /** For a check, the task whose exit code the person reports. */
      readonly check?: Check;
    })
  | (RenderedBase & { readonly kind: "person"; readonly action: PersonAction })
  /** A step Pitrus carries out itself on the repository, in every access mode. */
  | (RenderedBase & {
      readonly kind: "automatic";
      readonly operation: StorageOperation["kind"];
      readonly objects: number;
    })
  /** A step Pitrus follows through the agent's state in the repository. */
  | (RenderedBase & {
      readonly kind: "follow";
      readonly agent: AgentId;
      readonly database?: DatabaseId;
      readonly until: AgentCondition;
    });

function render(step: PlanStep, platform: Platform, known: KnownDatabases): RenderedStep {
  const base = {
    id: step.id,
    ...(step.when === undefined ? {} : { when: step.when }),
    ...(step.notices === undefined ? {} : { notices: step.notices }),
  };
  switch (step.kind) {
    case "platform": {
      const check = step.check === undefined ? {} : { check: step.check };
      const source = step.platform;
      if ("build" in source) {
        const missing = source.needs
          .map((need) => ({
            database: need.database,
            facts: need.facts.filter((fact) => known[handleKey(need.database)]?.[fact] === undefined),
          }))
          .filter((need) => need.facts.length > 0);
        if (missing.length > 0) {
          return { ...base, kind: "platform", missing, ...check };
        }
        return {
          ...base,
          kind: "platform",
          instruction: platform.describe(source.build(known), known),
          missing: [],
          ...check,
        };
      }
      return { ...base, kind: "platform", instruction: platform.describe(source, known), missing: [], ...check };
    }
    case "person":
      return { ...base, kind: "person", action: step.action };
    case "storage":
      return {
        ...base,
        kind: "automatic",
        operation: step.operation.kind,
        objects: step.operation.kind === "delete-objects" ? step.operation.keys.length : 1,
      };
    case "agent":
      return {
        ...base,
        kind: "follow",
        agent: step.agent,
        ...(step.until === "resumed" || step.database === undefined ? {} : { database: step.database }),
        until: step.until,
      };
  }
}

/**
 * The steps of a plan as the person is shown them in manual mode, with what the shell knows: the plan's own facts,
 * and those that earlier steps gave or the person entered (`ProcedureProgress.known`). A step written from facts not
 * known yet says which it lacks.
 */
export function describeProcedure(plan: Plan, platform: Platform, known: KnownDatabases = plan.known): RenderedStep[] {
  const facts = { ...plan.known, ...known };
  return plan.steps.map((step) => render(step, platform, facts));
}

/** The clean-up steps of a plan, as the person is shown them. */
export function describeCleanUp(plan: Plan, platform: Platform, known: KnownDatabases = plan.known): RenderedStep[] {
  const facts = { ...plan.known, ...known };
  return plan.cleanUp.map((step) => render(step, platform, facts));
}
