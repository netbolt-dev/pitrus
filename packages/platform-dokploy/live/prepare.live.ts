// `live:prepare`: the global setup prepares the test project and the member's access; this checks the member sees it.
import { describe, expect, inject, it } from "vitest";

import { DokployClient } from "../src/client.js";
import { records, text } from "../src/json.js";
import { readTestAccess, TEST_PROJECT } from "./test-dokploy.js";

describe("the test Dokploy", () => {
  it(`opens the project ${TEST_PROJECT} to the member`, async () => {
    const access = readTestAccess();
    const member = new DokployClient({ url: access.url, apiKey: access.member });
    const environments = records(await member.get("project.all", {}))
      .filter((project) => project.name === TEST_PROJECT)
      .flatMap((project) => records(project.environments).map((environment) => text(environment, "environmentId")));
    expect(environments).toContain(inject("testEnvironment"));
  });
});
