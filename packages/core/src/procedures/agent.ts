// The procedures of an agent (architecture, section 4.3): install it, set its settings, replace its version. Its signing
// key is certified beforehand, where the master key opens (ADR 0007): the plan writes the certificate it is given.

import { type AgentId, agentKey, agentPrefix } from "../repository/layout.js";
import type { AgentDefinition } from "../seams/platform.js";
import type { FollowedDatabase, Plan, ProcedureId } from "./plan.js";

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

/** What replacing an agent's version takes. */
export interface UpdateAgentInput {
  readonly id: ProcedureId;
  readonly agent: AgentId;
  /** The agent's service with its current settings and the image to run. */
  readonly definition: AgentDefinition;
  /** The image it runs now, which the clean-up puts back. */
  readonly formerImage: string;
  /** The databases it follows now, as its last state tells. */
  readonly followed: readonly FollowedDatabase[];
}

/**
 * Replaces the version of an agent (docs/adr/0059): deploys its service again with another image and its current
 * settings, then waits until the new agent took up every database the former one followed. The databases never stop:
 * they hold their log for the agent meanwhile. Cleaned up before its end, it goes back: the former image, deployed the
 * same way, then the wait for the former agent.
 *
 * Going back asks less of the databases, whose log it does not wait for: a database that stopped answering during the
 * update must not keep the procedure from ending, since no other one could deploy the agent until then.
 */
export function updateAgentPlan(input: UpdateAgentInput): Plan {
  const { agent, definition, formerImage, followed } = input;
  return {
    procedure: "update-agent",
    id: input.id,
    notices: [],
    known: {},
    steps: [
      { id: "deploy", kind: "platform", platform: { kind: "deploy-agent", agent: definition, replaces: true } },
      { id: "resumed", kind: "agent", agent, until: "resumed", followed },
    ],
    cleanUp: [
      {
        id: "deploy-former",
        kind: "platform",
        platform: { kind: "deploy-agent", agent: { ...definition, image: formerImage }, replaces: true },
      },
      {
        id: "resumed-former",
        kind: "agent",
        agent,
        until: "resumed",
        followed: followed.map(({ database }) => ({ database, readsLog: false })),
      },
    ],
    marks: {},
  };
}
