import { describe, expect, it } from "vitest";

import { laneOf, ofTheStep, overlapping, stepOf, stepPrefix, stepWord } from "./step.js";

describe("the step of a run", () => {
  it("comes from PITRUS_LIVE_PREFIX, s10- by default, and refuses anything else", () => {
    expect(stepPrefix({})).toBe("s10-");
    expect(stepPrefix({ PITRUS_LIVE_PREFIX: "s11-" })).toBe("s11-");
    expect(stepPrefix({ PITRUS_LIVE_PREFIX: "s27b-" })).toBe("s27b-");
    for (const wrong of ["pitrus-", "s27ab-", "s2-", "s27-a-", "S27-"]) {
      expect(() => stepPrefix({ PITRUS_LIVE_PREFIX: wrong })).toThrow("PITRUS_LIVE_PREFIX");
    }
    expect(stepWord("s11-")).toBe("s11");
    expect(stepWord("s27a-")).toBe("s27a");
    expect(stepOf("s27a")).toBe("s27");
    expect(laneOf("s27a")).toBe("a");
    expect(laneOf("s27")).toBeUndefined();
  });

  it("owns the services named with its prefix and the names the core derives for its owners", () => {
    for (const name of ["s11-receiver", "pitrus-agent-s11-agent", "pitrus-activate-s11activate15-account"]) {
      expect(ofTheStep(name, "s11-")).toBe(true);
    }
    for (const name of ["s10-receiver", "pitrus-agent-s10-agent", "shared-agent-image", "walback-prototype-agent"]) {
      expect(ofTheStep(name, "s11-")).toBe(false);
    }
  });

  it("gives each lane its own names, and the step's own prefix its lanes' too", () => {
    for (const name of ["s27a-receiver", "pitrus-agent-s27a-agent", "pitrus-restore-s27ar15ab120"]) {
      expect(ofTheStep(name, "s27a-")).toBe(true);
      expect(ofTheStep(name, "s27-")).toBe(true);
      expect(ofTheStep(name, "s27b-")).toBe(false);
    }
    for (const name of ["s27-receiver", "s27b-db-17", "pitrus-agent-s27b-agent", "s28a-receiver"]) {
      expect(ofTheStep(name, "s27a-")).toBe(false);
    }
  });

  it("keeps a step's own run from going beside one of its lanes, and lanes apart", () => {
    expect(overlapping("s27", "s27")).toBe(true);
    expect(overlapping("s27", "s27a")).toBe(true);
    expect(overlapping("s27a", "s27")).toBe(true);
    expect(overlapping("s27a", "s27a")).toBe(true);
    expect(overlapping("s27a", "s27b")).toBe(false);
    expect(overlapping("s27", "s12")).toBe(false);
    expect(overlapping("s27a", "s12a")).toBe(false);
  });
});
