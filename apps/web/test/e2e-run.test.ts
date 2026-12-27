import { describe, expect, it } from "vitest";

import { asked, failures } from "../e2e/run.ts";
import { PROJECTS } from "../e2e/settings.ts";

const every = PROJECTS.map(({ name }) => name);

describe("what the end-to-end tests are asked to run", () => {
  it("runs every project without a name", () => {
    expect(asked([])).toEqual({ projects: every, options: [] });
  });

  it("runs the suites and the projects it is given, and gives the options to Playwright", () => {
    expect(asked(["keys", "procedures-fr", "-g", "the settings"])).toEqual({
      projects: ["keys-en", "keys-fr", "procedures-fr"],
      options: ["-g", "the settings"],
    });
    expect(asked(["interface"]).projects).toEqual(["en", "fr"]);
  });

  it("refuses a name it does not know, with the suites it knows", () => {
    expect(() => asked(["keyz"])).toThrow(/named keyz.*keys/u);
  });

  it("shares every project out, each in one part", () => {
    const parts = [1, 2, 3].map((part) => asked([`--part=${String(part)}/3`]).projects);
    expect(parts.flat().sort()).toEqual([...every].sort());
    expect(() => asked(["--part=4/3"])).toThrow(/no part 4 of 3/u);
  });
});

describe("the tests that failed", () => {
  it("are read in the report, without those a failure kept from running", () => {
    const test = (projectName: string, status: string) => ({ projectName, status });
    expect(
      failures({
        suites: [
          {
            specs: [{ title: "signs in", tests: [test("keys-fr", "expected")] }],
            suites: [
              {
                specs: [
                  { title: "shares the keys", tests: [test("keys-fr", "unexpected")] },
                  { title: "takes them back", tests: [test("keys-fr", "skipped")] },
                ],
              },
            ],
          },
        ],
      }),
    ).toEqual([{ project: "keys-fr", test: "shares the keys" }]);
  });
});
