import { agentId, resourceName } from "@pitrus/core";
import { describe, expect, it } from "vitest";

import { newAgentId } from "./agent-id.js";

describe("a new agent identifier", () => {
  it("is ten letters and digits, made at random, which the repository reads as an agent's", () => {
    const made = Array.from({ length: 64 }, () => newAgentId());
    expect(new Set(made).size).toBe(made.length);
    for (const id of made) {
      expect(id).toMatch(/^[a-z2-7]{10}$/u);
      expect(agentId(id)).toBe(id);
    }
  });

  it("names the agent's service without saying `agent` twice", () => {
    const id = newAgentId();
    expect(resourceName({ purpose: "agent", owner: id })).toBe(`pitrus-agent-${id}`);
  });
});
