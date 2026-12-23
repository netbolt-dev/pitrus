import { describe, expect, it } from "vitest";

import { SigningKey } from "../trust/signing-keys.js";
import { readAgentState, writeAgentState } from "./agent-state.js";
import { agentId, databaseId } from "./layout.js";
import { writeSignedDocument } from "./signed-document.js";

const agent = agentId("agent-1");
const written = new Date("2026-12-19T12:00:00.000Z");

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
    const state = readAgentState(bytes, key.verifyingKey, agent);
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
    expect(() => readAgentState(bytes, key.verifyingKey, agent)).toThrow(/released is written only when true/u);
  });
});
