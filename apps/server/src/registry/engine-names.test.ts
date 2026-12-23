import { ENGINE_NAME } from "@pitrus/engine-postgres";
import { describe, expect, it } from "vitest";

import { engineDisplayName } from "./engine-names.js";

describe("engineDisplayName", () => {
  it("names PostgreSQL as its adapter does", () => {
    expect(engineDisplayName(ENGINE_NAME)).toBe("PostgreSQL");
  });

  it("keeps the neutral name of an engine no adapter names", () => {
    expect(engineDisplayName("fake")).toBe("fake");
  });
});
