import { describe, expect, it } from "vitest";

import { latestRelease } from "../.vitepress/theme/releases.ts";

// The home page says the latest release, and installs only once there is one: its version and date come from
// CHANGELOG.md, as release-please writes it, the latest first.
describe("the latest release", () => {
  it("is none before the first", () => {
    expect(latestRelease("")).toBeUndefined();
    expect(latestRelease("# Changelog\n")).toBeUndefined();
  });

  it("is the first heading of release-please, with its link to the comparison", () => {
    const changelog = [
      "# Changelog",
      "",
      "## [0.2.0](https://github.com/OWNER/pitrus/compare/v0.1.0...v0.2.0) (2027-02-10)",
      "",
      "### Features",
      "",
      "## [0.1.0](https://github.com/OWNER/pitrus/compare/v0.0.0...v0.1.0) (2027-01-05)",
    ].join("\n");
    expect(latestRelease(changelog)).toEqual({ version: "0.2.0", date: "2027-02-10" });
  });

  it("reads a heading without a link, and a pre-release", () => {
    expect(latestRelease("## 1.0.0-rc.1 (2027-03-01)\n")).toEqual({ version: "1.0.0-rc.1", date: "2027-03-01" });
  });

  it("ignores a heading that is not a release", () => {
    expect(latestRelease("## Notes\n\n## [0.1.0](link) (2027-01-05)")).toEqual({
      version: "0.1.0",
      date: "2027-01-05",
    });
  });
});
