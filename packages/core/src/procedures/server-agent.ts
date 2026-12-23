// Which agent runs on a server, from the registry of the agents and what the platform says of the server
// (docs/adr/0027). One agent per server. In the modes with a key, the platform gives each server a reference of its
// own; in manual mode, the person names the server as the platform's screens show it, and the platform's adapter forms
// a reference from that name. The two are matched by the name, never by a guess: a name two servers or two agents
// carry matches nothing, and a server no agent is found on asks the person before a second agent goes on it.
import type { ServerRef, ServerSummary } from "../seams/platform.js";

/** An agent of the registry, not retired: the server it was installed on and its name then. */
export interface RegisteredAgent {
  readonly id: string;
  readonly server: ServerRef;
  /** The name the platform showed its server by, empty for the platform's own server. */
  readonly serverName: string;
}

/** What the platform says of a server, and how it reads the references the person's names formed. */
export interface ServerLookup {
  /** The server's reference: the platform's in the modes with a key, the one its name formed in manual mode. */
  readonly server: ServerRef;
  /** The name the server is shown by; empty for the platform's own server. */
  readonly serverName: string;
  /** The reference of the platform's own server, the same in every mode. */
  readonly ownServer: ServerRef;
  /** The name inside a reference a name formed (`Platform.serverNameIn`). */
  readonly nameIn: (server: ServerRef) => string | undefined;
  /**
   * In the modes with a key, the servers the platform lists other than its own; `undefined` in manual mode, where
   * Pitrus reads nothing of the platform.
   */
  readonly listed?: readonly ServerSummary[];
}

/** The agent of a server, as far as the registry and the platform tell. */
export type ServerAgent =
  /** The agent installed on that server; `renamed` when the platform now shows the server by another name. */
  | { readonly kind: "agent"; readonly agent: string; readonly renamed?: string }
  /**
   * An agent installed by hand on a server of that name, the only one, on the only server the platform lists under
   * it: its reference becomes the platform's.
   */
  | { readonly kind: "match"; readonly agent: string }
  /** Two agents, or two servers, carry the name: nothing is matched until the names are told apart. */
  | { readonly kind: "ambiguous" }
  /**
   * No agent is found on the server, but agents are on servers that may be this one under another name: the person
   * says which, or that it is another server, before a new agent goes on it.
   */
  | { readonly kind: "question"; readonly agents: readonly string[] }
  /** No agent: one may be installed. */
  | { readonly kind: "none" };

/** The agent of a server: computed only, the registry changed by the caller. */
export function serverAgent(lookup: ServerLookup, agents: readonly RegisteredAgent[]): ServerAgent {
  const { server, serverName, ownServer, nameIn, listed } = lookup;
  /** The agents installed by hand whose server no reference of the platform names yet. */
  const byHand = agents.filter((agent) => nameIn(agent.server) !== undefined);
  if (listed === undefined) {
    // Manual mode: the agent whose reference the name formed, and any agent whose server last showed that name. Two
    // of them are two servers of one name, as far as Pitrus can tell.
    const found = agents.filter((agent) => agent.server === server || agent.serverName === serverName);
    if (found.length > 1) return { kind: "ambiguous" };
    const [only] = found;
    if (only !== undefined) return { kind: "agent", agent: only.id };
    // The platform's own server: only an agent installed by hand may be on it, under a name the person typed.
    const maybe = server === ownServer ? byHand : agents.filter((agent) => agent.server !== ownServer);
    return question(maybe);
  }
  const exact = agents.find((agent) => agent.server === server);
  if (exact !== undefined) {
    return serverName !== "" && exact.serverName !== serverName
      ? { kind: "agent", agent: exact.id, renamed: serverName }
      : { kind: "agent", agent: exact.id };
  }
  /** How many servers the platform lists under a name. */
  const listedAs = (name: string): number => listed.filter((item) => item.name === name).length;
  // An agent installed by hand whose name the platform lists on one server only, which no other agent is on, is that
  // server's: it is not asked about elsewhere. One whose name points at a server that has another agent may run on a
  // server now shown under another name: it is asked about.
  const placed = (agent: RegisteredAgent): boolean => {
    const servers = listed.filter((item) => item.name === nameIn(agent.server));
    const [only] = servers;
    return servers.length === 1 && only !== undefined && !agents.some((other) => other.server === only.ref);
  };
  const unplaced = byHand.filter((agent) => !placed(agent));
  // The platform's own server is never listed: an agent installed by hand may be on it under any name.
  if (server === ownServer) return question(unplaced);
  // A mode with a key: an agent installed by hand is known by the name the person gave its server.
  const named = byHand.filter((agent) => nameIn(agent.server) === serverName);
  const sameName = listedAs(serverName);
  if (named.length > 1 || (named.length === 1 && sameName > 1)) return { kind: "ambiguous" };
  const [found] = named;
  // The platform lists the name once: that server is the one the person named.
  if (found !== undefined && sameName === 1) return { kind: "match", agent: found.id };
  return question(unplaced);
}

/** The person is asked about these agents, if any. */
function question(agents: readonly RegisteredAgent[]): ServerAgent {
  return agents.length === 0 ? { kind: "none" } : { kind: "question", agents: agents.map((agent) => agent.id) };
}
