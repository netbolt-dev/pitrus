import { describe, expect, it } from "vitest";

import { serverRef, type ServerRef } from "../seams/platform.js";
import { type RegisteredAgent, serverAgent, type ServerLookup } from "./server-agent.js";

// The agent of a server across the modes (docs/adr/0027): the platform's references in the modes with a key, the
// references a person's names formed in manual mode, matched by the name and never by a guess.

const OWN = serverRef("own");
/** As an adapter forms a reference from a name the person entered. */
const shown = (name: string): ServerRef => (name === "" ? OWN : serverRef(`by-name/${name}`));
const nameIn = (server: ServerRef): string | undefined =>
  server.startsWith("by-name/") ? server.slice("by-name/".length) : undefined;

/** A lookup in a mode with a key: the platform's reference and name, and the servers it lists. */
function withKey(server: string, name: string, listed: Record<string, string>): ServerLookup {
  return {
    server: serverRef(server),
    serverName: name,
    ownServer: OWN,
    nameIn,
    listed: Object.entries(listed).map(([ref, listedName]) => ({ ref: serverRef(ref), name: listedName })),
  };
}

/** A lookup in manual mode: the name the person entered. */
function byHand(name: string): ServerLookup {
  return { server: shown(name), serverName: name, ownServer: OWN, nameIn };
}

const agent = (id: string, server: ServerRef, serverName: string): RegisteredAgent => ({ id, server, serverName });

describe("the agent of a server", () => {
  it("is the one of the platform's own server in every mode", () => {
    const own = [agent("a-own", OWN, "")];
    expect(serverAgent(withKey("own", "", {}), own)).toEqual({ kind: "agent", agent: "a-own" });
    expect(serverAgent(byHand(""), own)).toEqual({ kind: "agent", agent: "a-own" });
    // An agent the platform placed on another server is not asked about on the platform's own.
    expect(serverAgent(byHand(""), [agent("a-far", serverRef("s-1"), "far")])).toEqual({ kind: "none" });
    expect(serverAgent(withKey("own", "", { "s-1": "far" }), [agent("a-far", serverRef("s-1"), "far")])).toEqual({
      kind: "none",
    });
  });

  it("asks about the platform's own server while an agent installed by hand may be on it", () => {
    // The person typed the label the platform shows for its own server, rather than leaving the name empty.
    const typed = [agent("a-panel", shown("Platform Server"), "Platform Server")];
    expect(serverAgent(withKey("own", "", { "s-1": "north" }), typed)).toEqual({
      kind: "question",
      agents: ["a-panel"],
    });
    expect(serverAgent(byHand(""), typed)).toEqual({ kind: "question", agents: ["a-panel"] });
    // An agent installed by hand whose name the platform lists on one server is that server's.
    expect(serverAgent(withKey("own", "", { "s-1": "north" }), [agent("a-1", shown("north"), "north")])).toEqual({
      kind: "none",
    });
  });

  it("is found by hand under the name of a server installed with a key", () => {
    const keyed = [agent("a-1", serverRef("s-1"), "north")];
    expect(serverAgent(byHand("north"), keyed)).toEqual({ kind: "agent", agent: "a-1" });
    // Installed with a key, on a server another one of the same name is installed on too: no guess.
    expect(serverAgent(byHand("north"), [...keyed, agent("a-2", serverRef("s-2"), "north")])).toEqual({
      kind: "ambiguous",
    });
    // Found by the reference its name formed, even when the name it was recorded under differs (spaces kept).
    expect(serverAgent(byHand("north"), [agent("a-hand", shown("north"), " north ")])).toEqual({
      kind: "agent",
      agent: "a-hand",
    });
    // An agent installed by hand under that name and one installed with a key on a server now named so: either.
    expect(serverAgent(byHand("north"), [agent("a-hand", shown("north"), "north"), ...keyed])).toEqual({
      kind: "ambiguous",
    });
  });

  it("is matched with a key once the platform lists its name on one server only", () => {
    const manual = [agent("a-1", shown("north"), "north")];
    expect(serverAgent(withKey("s-1", "north", { "s-1": "north", "s-2": "south" }), manual)).toEqual({
      kind: "match",
      agent: "a-1",
    });
    // Two servers of that name: the agent could be on either.
    expect(serverAgent(withKey("s-1", "north", { "s-1": "north", "s-2": "north" }), manual)).toEqual({
      kind: "ambiguous",
    });
    // Two agents installed by hand under that name.
    expect(
      serverAgent(withKey("s-1", "north", { "s-1": "north" }), [...manual, agent("a-2", shown("north"), "north")]),
    ).toEqual({ kind: "ambiguous" });
    // A platform that lists no server cannot tell: the person is asked.
    expect(serverAgent(withKey("s-1", "north", {}), manual)).toEqual({ kind: "question", agents: ["a-1"] });
  });

  it("asks the person when the server was renamed since an agent was installed by hand", () => {
    const manual = [agent("a-1", shown("north"), "north")];
    expect(serverAgent(withKey("s-1", "polar", { "s-1": "polar" }), manual)).toEqual({
      kind: "question",
      agents: ["a-1"],
    });
    // An agent the platform already knows is not one to ask about.
    const keyed = [agent("a-2", serverRef("s-2"), "south")];
    expect(serverAgent(withKey("s-1", "polar", { "s-1": "polar", "s-2": "south" }), keyed)).toEqual({ kind: "none" });
    // Nor an agent installed by hand whose name the platform lists on one other server: it is that server's. Unless
    // that server has another agent: the agent may then run on a server now shown under another name.
    const taken = [agent("a-3", shown("south"), "south"), agent("a-4", serverRef("s-2"), "south")];
    expect(serverAgent(withKey("s-1", "polar", { "s-1": "polar", "s-2": "south" }), taken)).toEqual({
      kind: "question",
      agents: ["a-3"],
    });
    // Nor an agent installed by hand whose name the platform lists on one other server: it is that server's.
    const placed = [...manual, agent("a-3", shown("south"), "south")];
    expect(serverAgent(withKey("s-1", "polar", { "s-1": "polar", "s-2": "south" }), placed)).toEqual({
      kind: "question",
      agents: ["a-1"],
    });
  });

  it("asks the person by hand about a name no agent carries while other servers have one", () => {
    const agents = [agent("a-own", OWN, ""), agent("a-1", serverRef("s-1"), "north")];
    expect(serverAgent(byHand("polar"), agents)).toEqual({ kind: "question", agents: ["a-1"] });
    expect(serverAgent(byHand("polar"), [agent("a-own", OWN, "")])).toEqual({ kind: "none" });
  });

  it("follows a server the platform renamed, by its reference", () => {
    const keyed = [agent("a-1", serverRef("s-1"), "north")];
    expect(serverAgent(withKey("s-1", "polar", { "s-1": "polar" }), keyed)).toEqual({
      kind: "agent",
      agent: "a-1",
      renamed: "polar",
    });
    expect(serverAgent(withKey("s-1", "north", { "s-1": "north" }), keyed)).toEqual({ kind: "agent", agent: "a-1" });
  });

  it("goes from a mode to the other and back without a second agent", () => {
    // Installed by hand on north, then seen with a key: matched, under the platform's reference.
    const matched = serverAgent(withKey("s-1", "north", { "s-1": "north" }), [agent("a-1", shown("north"), "north")]);
    expect(matched).toEqual({ kind: "match", agent: "a-1" });
    // By hand again: the matched agent is found by its name.
    expect(serverAgent(byHand("north"), [agent("a-1", serverRef("s-1"), "north")])).toEqual({
      kind: "agent",
      agent: "a-1",
    });
  });
});
