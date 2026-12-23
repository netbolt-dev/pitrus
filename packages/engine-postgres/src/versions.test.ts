import { describe, expect, it } from "vitest";

import { PostgresEngine } from "./engine.js";
import { latestRelease, releaseOf } from "./versions.js";

describe("the family of a version", () => {
  const engine = new PostgresEngine();

  it("is the major version, so that a minor upgrade goes on with the chain", () => {
    expect(engine.versionFamily("17.2")).toBe("17");
    expect(engine.versionFamily("17.4")).toBe("17");
    expect(engine.versionFamily("170004")).toBe("17");
    expect(engine.versionFamily("18")).not.toBe(engine.versionFamily("17"));
  });

  it("is the pre-release alone for a beta, a release candidate or a development version", () => {
    // Its catalog may change from one pre-release to the next, and up to the release.
    expect(engine.versionFamily("18beta1")).toBe("18beta1");
    expect(engine.versionFamily("18beta1")).not.toBe(engine.versionFamily("18beta2"));
    expect(engine.versionFamily("18rc1")).not.toBe(engine.versionFamily("18.0"));
    expect(engine.versionFamily("19devel")).not.toBe(engine.versionFamily("19"));
    expect(engine.versionFamily("18.1")).toBe(engine.versionFamily("18.0"));
  });

  it("reads a pre-release from server_version, whose server_version_num is the release's", () => {
    // 18beta1 reports 180000, as 18.0 does.
    expect(releaseOf("180000", "18beta1")).toBe("18beta1");
    expect(releaseOf("190000", "19devel")).toBe("19devel");
    expect(releaseOf("180000", "18.0")).toBe("18.0");
    expect(releaseOf("170004", "17.4 (Debian 17.4-1.pgdg120+2)")).toBe("17.4");
    expect(releaseOf("170004")).toBe("17.4");
    // A server_version that names another major is not trusted over the number.
    expect(releaseOf("170004", "18beta1")).toBe("17.4");
  });

  it("is refused for a version Pitrus does not support", () => {
    expect(() => engine.versionFamily("14.9")).toThrow(/does not support/u);
  });
});

describe("the latest release that wrote the chains", () => {
  it("is the highest minor release of the family, the release named as it was read", () => {
    expect(latestRelease(["17.2", " 17.10 ", "17.4"])).toEqual({ family: "17", minor: 10, version: "17.10" });
    expect(latestRelease(["17"])).toEqual({ family: "17", minor: 0, version: "17" });
  });

  it("is a pre-release alone, whose family is its own", () => {
    expect(latestRelease(["18beta1"])).toEqual({ family: "18beta1", minor: 0, version: "18beta1" });
  });

  it("is refused for no version, an unsupported one, or two families", () => {
    expect(() => latestRelease([])).toThrow();
    expect(() => latestRelease(["14.9"])).toThrow();
    expect(() => latestRelease(["17.4", "18.1"])).toThrow("two families");
    expect(() => latestRelease(["18.0", "18beta1"])).toThrow("two families");
  });
});
