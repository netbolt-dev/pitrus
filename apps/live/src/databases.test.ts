import { describe, expect, it } from "vitest";

import { wipeComposeFile } from "./databases.js";

describe("the job that empties a test database's data volume", () => {
  it("declares the volume as its own, so that it runs on a database that never started and has none", () => {
    const file = wipeComposeFile("postgres:18", "s17-copy-data");
    expect(file).toContain('  data:\n    name: "s17-copy-data"\n');
    expect(file).not.toContain("external");
  });
});
