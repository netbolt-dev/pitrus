import { describe, expect, it } from "vitest";

import { changes } from "./dokploy.js";

describe("the changes of the inventory", () => {
  it("names the lines gone, then the new ones, and nothing when it is the same", () => {
    const before = ["pitrus-v1/production: s27a-receiver, shared-agent-image", "walback-prototype/production: agent"];
    const after = ["pitrus-v1/production: s27b-db-17, shared-agent-image", "walback-prototype/production: agent"];
    expect(changes(before, after)).toEqual([
      "- pitrus-v1/production: s27a-receiver, shared-agent-image",
      "+ pitrus-v1/production: s27b-db-17, shared-agent-image",
    ]);
    expect(changes(before, before)).toEqual([]);
  });
});
