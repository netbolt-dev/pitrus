// The procedures of an agent (architecture, section 4.3): install it, then set its settings. Its signing key is
// certified beforehand, where the master key opens (ADR 0007): the plan writes the certificate it is given.

import { type AgentId, agentKey, agentPrefix } from "../repository/layout.js";
import type { AgentDefinition } from "../seams/platform.js";
import type { Plan, ProcedureId } from "./plan.js";

/** What installing an agent takes. */
export interface InstallAgentInput {
  readonly id: ProcedureId;
  readonly agent: AgentId;
  /** The agent's certificate, signed with the certification key, written once to the repository. */
  readonly certificate: Uint8Array;
  /** The agent's service, its settings holding its signing key as a secret. */
  readonly definition: AgentDefinition;
}

/**
 * Installs an agent: writes its certificate to the repository, deploys its service, then waits until the agent writes
 * its state. Cleaned up before its end, it deletes the service, then takes its certificate back unless the agent wrote
 * anything next to it, so that another installation under the same agent identifier can write its own.
 */
export function installAgentPlan(input: InstallAgentInput): Plan {
  return {
    procedure: "install-agent",
    id: input.id,
    notices: [],
    known: {},
    steps: [
      {
        id: "certificate",
        kind: "storage",
        operation: { kind: "put-object", key: agentKey(input.agent), content: input.certificate },
      },
      { id: "deploy", kind: "platform", platform: { kind: "deploy-agent", agent: input.definition } },
      { id: "reporting", kind: "agent", agent: input.agent, until: "reporting" },
    ],
    cleanUp: [
      {
        id: "delete-agent",
        kind: "platform",
        platform: { kind: "delete-agent", name: input.definition.name, server: input.definition.server },
      },
      {
        id: "take-back-certificate",
        kind: "storage",
        operation: {
          kind: "take-back-object",
          key: agentKey(input.agent),
          content: input.certificate,
          prefix: agentPrefix(input.agent),
        },
      },
    ],
    marks: {},
  };
}

/** What setting an agent's settings takes. */
export interface ConfigureAgentInput {
  readonly id: ProcedureId;
  /** The agent's service with its new settings. */
  readonly definition: AgentDefinition;
}

/** Sets an agent's settings and redeploys it, when they differ from those it runs with. */
export function configureAgentPlan(input: ConfigureAgentInput): Plan {
  return {
    procedure: "configure-agent",
    id: input.id,
    notices: [],
    known: {},
    steps: [{ id: "deploy", kind: "platform", platform: { kind: "deploy-agent", agent: input.definition } }],
    cleanUp: [],
    marks: {},
  };
}
