import { type Plan, type PlanStep, procedureId } from "@pitrus/core";
import { describe, expect, it } from "vitest";

import { configuredArguments, configuredStartup } from "./manual-startup.js";

function planOf(steps: PlanStep[]): Plan {
  return {
    procedure: "activate",
    id: procedureId("pactivation"),
    notices: [],
    known: {},
    steps,
    cleanUp: [],
    marks: {},
  };
}

const configure = (presence: "present" | "absent"): PlanStep => ({
  id: "configure",
  kind: "platform",
  platform: {
    kind: "configure-database",
    database: { ref: "database-1" as never },
    rendered: { channel: "arguments", arguments: ["--wal=logical", "--slots=10"] },
    files: [],
    presence,
  },
});

describe("the start-up of a database in manual mode", () => {
  it("takes the arguments an activation adds, and none from another step", () => {
    expect(configuredArguments(planOf([configure("present")]))).toEqual(["--wal=logical", "--slots=10"]);
    // A deactivation's configure step removes them.
    expect(configuredArguments(planOf([configure("absent")]))).toBeUndefined();
    expect(
      configuredArguments(
        planOf([
          { id: "restart", kind: "platform", platform: { kind: "restart-database", database: { ref: "x" as never } } },
        ]),
      ),
    ).toBeUndefined();
  });

  it("adds them after those read before, once", () => {
    const configured = ["--wal=logical", "--slots=10"];
    expect(configuredStartup(["--port=5433"], configured)).toEqual(["--port=5433", "--wal=logical", "--slots=10"]);
    // Already there, as the configure step observes them done: nothing added.
    expect(configuredStartup(["--wal=logical", "--slots=10", "--port=5433"], configured)).toEqual([
      "--wal=logical",
      "--slots=10",
      "--port=5433",
    ]);
    expect(configuredStartup(["--port=5433"], [])).toEqual(["--port=5433"]);
  });
});
