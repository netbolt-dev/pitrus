import { describe, expect, it } from "vitest";

import { MemoryObjectStorage } from "../testing/memory-object-storage.js";
import { SigningKey } from "../trust/signing-keys.js";
import { type AgentState, findAgentState, readAgentState, writeAgentState } from "./agent-state.js";
import { RepositoryError } from "./errors.js";
import {
  agentId,
  databaseId,
  firstLayoutStateKey,
  isStateKey,
  stateKey,
  STATES_PER_KEY,
  statesPrefix,
} from "./layout.js";
import { writeSignedDocument } from "./signed-document.js";

const agent = agentId("agent-1");
const written = new Date("2026-12-19T12:00:00.000Z");

const stateOf = (sequence: number): AgentState => ({ agent, sequence, written, databases: [] });

describe("the agent's state", () => {
  it("says that the agent released an abandoned database, and only when it did", () => {
    const key = SigningKey.generate();
    const bytes = writeAgentState(
      {
        agent,
        sequence: 3,
        written,
        databases: [
          { database: databaseId("db-1"), chains: [], released: true },
          { database: databaseId("db-2"), chains: [] },
        ],
      },
      key,
    );
    const text = new TextDecoder().decode(bytes);
    expect(text.match(/"released"/gu)).toHaveLength(1);
    const state = readAgentState(bytes, key.verifyingKey, agent, stateKey(agent, 3));
    expect(state.databases.map((database) => database.released)).toEqual([true, undefined]);
  });

  it("refuses a state that writes released as false", () => {
    const key = SigningKey.generate();
    const bytes = writeSignedDocument(
      "agent-state",
      {
        agent,
        sequence: 1,
        written: written.toISOString(),
        databases: [{ database: "db-1", chains: [], released: false }],
      },
      key,
    );
    expect(() => readAgentState(bytes, key.verifyingKey, agent, stateKey(agent, 1))).toThrow(
      /released is written only when true/u,
    );
  });
});

describe("the keys of the states (docs/adr/0061)", () => {
  it("hold sixty states each, listed in their order", () => {
    expect(STATES_PER_KEY).toBe(60);
    expect(stateKey(agent, 0)).toBe("agent-1/states/0000000000");
    expect(stateKey(agent, 59)).toBe("agent-1/states/0000000000");
    expect(stateKey(agent, 60)).toBe("agent-1/states/0000000001");
    expect(stateKey(agent, 5_039)).toBe("agent-1/states/0000000083");
    const keys = [0, 59, 60, 600, 6_000, 60_000_000].map((sequence) => stateKey(agent, sequence));
    expect([...keys].sort()).toEqual(keys);
    expect(statesPrefix(agent)).toBe("agent-1/states/");
    expect(firstLayoutStateKey(agent)).toBe("agent-1/state");
  });

  it("take a sequence that is a non-negative integer", () => {
    expect(() => stateKey(agent, -1)).toThrow();
    expect(() => stateKey(agent, 1.5)).toThrow();
    expect(() => stateKey(agent, 60 * 10 ** 10)).toThrow();
  });

  it("are told apart from the other objects of the agent's folder", () => {
    expect(isStateKey(agent, "agent-1/state")).toBe(true);
    expect(isStateKey(agent, "agent-1/states/0000000004")).toBe(true);
    expect(isStateKey(agent, "agent-1/states/4")).toBe(false);
    expect(isStateKey(agent, "agent-1/states/0000000004.tmp")).toBe(false);
    expect(isStateKey(agent, "agent-1/agent")).toBe(false);
    expect(isStateKey(agent, "agent-2/states/0000000004")).toBe(false);
    expect(isStateKey(agent, "agent-1/db-1/chains/c1/index/0000000000")).toBe(false);
  });

  it("leave no database the name of their folder", () => {
    expect(() => databaseId("states")).toThrow(/agent or state or states/u);
    expect(() => databaseId("state")).toThrow();
  });

  it("bind a state to its key: one stored under another sequence's key is refused", () => {
    const key = SigningKey.generate();
    const bytes = writeAgentState(stateOf(130), key);
    expect(readAgentState(bytes, key.verifyingKey, agent, stateKey(agent, 120)).sequence).toBe(130);
    const refusal = (() => {
      try {
        readAgentState(bytes, key.verifyingKey, agent, stateKey(agent, 180));
      } catch (error) {
        return error;
      }
      return undefined;
    })();
    expect(refusal).toBeInstanceOf(RepositoryError);
    expect((refusal as RepositoryError).kind).toBe("invalid-document");
    expect((refusal as RepositoryError).message).toMatch(/not one of the states its key holds/u);
  });

  it("read a state of the first layout under its single key, whatever its sequence", () => {
    const key = SigningKey.generate();
    const bytes = writeAgentState(stateOf(5_000), key);
    expect(readAgentState(bytes, key.verifyingKey, agent, firstLayoutStateKey(agent)).sequence).toBe(5_000);
  });
});

describe("the newest state of an agent", () => {
  const key = SigningKey.generate();
  const put = (storage: MemoryObjectStorage, sequence: number, at = stateKey(agent, sequence)) =>
    storage.put(at, writeAgentState(stateOf(sequence), key));

  it("is none while the agent never wrote one", async () => {
    const reading = await findAgentState(new MemoryObjectStorage(), agent, key.verifyingKey);
    expect(reading).toEqual({ refusals: [], keys: [] });
  });

  it("is the last written under the highest key, the older keys left unread", async () => {
    const storage = new MemoryObjectStorage();
    for (const sequence of [0, 59, 60, 119, 120, 121]) await put(storage, sequence);
    await storage.put("agent-1/agent", new Uint8Array([1]));
    await storage.put("agent-1/statesman/x", new Uint8Array([1]));
    const reading = await findAgentState(storage, agent, key.verifyingKey);
    expect(reading.state?.sequence).toBe(121);
    expect(reading.key).toBe("agent-1/states/0000000002");
    expect(reading.keys).toEqual([
      "agent-1/states/0000000000",
      "agent-1/states/0000000001",
      "agent-1/states/0000000002",
    ]);
    expect(reading.refusals).toEqual([]);
    expect(storage.reads.get("agent-1/states/0000000000")).toBeUndefined();
    expect(storage.reads.get("agent-1/states/0000000001")).toBeUndefined();
  });

  it("is the state of the first layout while the agent of an earlier version writes it, the higher sequence winning", async () => {
    const storage = new MemoryObjectStorage();
    await put(storage, 4_000, firstLayoutStateKey(agent));
    let reading = await findAgentState(storage, agent, key.verifyingKey);
    expect(reading.state?.sequence).toBe(4_000);
    expect(reading.key).toBe("agent-1/state");

    // Updated: the agent continues the numbers under the new keys.
    await put(storage, 4_001);
    reading = await findAgentState(storage, agent, key.verifyingKey);
    expect(reading.state?.sequence).toBe(4_001);
    expect(reading.keys).toEqual(["agent-1/state", stateKey(agent, 4_001)]);

    // Taken back to the earlier version: it continues them in the first layout, and is seen at once.
    await put(storage, 4_002, firstLayoutStateKey(agent));
    reading = await findAgentState(storage, agent, key.verifyingKey);
    expect(reading.state?.sequence).toBe(4_002);
    expect(reading.key).toBe("agent-1/state");
  });

  it("goes down past a key that does not verify, and reports it", async () => {
    const storage = new MemoryObjectStorage();
    await put(storage, 100);
    // Someone who writes in the bucket hides the newest state behind a later key: garbage, then a copy of a real one.
    await storage.put(stateKey(agent, 900), new Uint8Array([1, 2, 3]));
    await storage.put(stateKey(agent, 600), writeAgentState(stateOf(100), key));
    const reading = await findAgentState(storage, agent, key.verifyingKey);
    expect(reading.state?.sequence).toBe(100);
    expect(reading.key).toBe(stateKey(agent, 100));
    expect(reading.refusals.map((refusal) => [refusal.kind, refusal.key])).toEqual([
      ["invalid-document", stateKey(agent, 900)],
      ["invalid-document", stateKey(agent, 600)],
    ]);
  });

  it("gives up after three keys refused", async () => {
    const storage = new MemoryObjectStorage();
    await put(storage, 0);
    for (const sequence of [60, 120, 180, 240]) await storage.put(stateKey(agent, sequence), new Uint8Array([1]));
    const reading = await findAgentState(storage, agent, key.verifyingKey);
    expect(reading.state).toBeUndefined();
    expect(reading.refusals.map((refusal) => refusal.key)).toEqual([
      stateKey(agent, 240),
      stateKey(agent, 180),
      stateKey(agent, 120),
    ]);
    expect(storage.reads.get(stateKey(agent, 60))).toBeUndefined();
  });

  it("refuses a state signed by another key", async () => {
    const storage = new MemoryObjectStorage();
    await storage.put(stateKey(agent, 3), writeAgentState(stateOf(3), SigningKey.generate()));
    const reading = await findAgentState(storage, agent, key.verifyingKey);
    expect(reading.state).toBeUndefined();
    expect(reading.refusals.map((refusal) => refusal.kind)).toEqual(["invalid-signature"]);
  });

  it("reads only the keys given, from a listing already made, and skips one deleted since", async () => {
    const storage = new MemoryObjectStorage();
    await put(storage, 10);
    await put(storage, 70);
    const listing = [...storage.keys(), stateKey(agent, 130)];
    await storage.put(stateKey(agent, 190), writeAgentState(stateOf(190), key));
    const reading = await findAgentState(storage, agent, key.verifyingKey, { keys: listing });
    expect(reading.state?.sequence).toBe(70);
    expect(reading.refusals).toEqual([]);
  });

  it("lets the errors of the storage itself through", async () => {
    const storage = new MemoryObjectStorage();
    await put(storage, 1);
    storage.get = () => Promise.reject(new Error("The storage could not be reached."));
    await expect(findAgentState(storage, agent, key.verifyingKey)).rejects.toThrow(/could not be reached/u);
  });
});
