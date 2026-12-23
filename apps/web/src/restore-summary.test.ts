import { describe, expect, it } from "vitest";

import { loadedLibraries, settingsOfEveryCopy } from "./restore-summary.js";

// The summary of a restored database (docs/adr/0033): the settings of every copy, and the libraries said apart.

describe("the summary of a restored database", () => {
  const keptOff = [
    { setting: "archive_mode", value: "off" },
    { setting: "shared_preload_libraries", value: "pg_stat_statements, pg_cron" },
  ];

  it("says the settings of every copy without the libraries, which come from the original", () => {
    expect(settingsOfEveryCopy(keptOff)).toEqual([{ setting: "archive_mode", value: "off" }]);
  });

  it("names the libraries the copy loads", () => {
    expect(loadedLibraries(keptOff)).toEqual(["pg_stat_statements", "pg_cron"]);
  });

  it("says nothing of the libraries when the copy loads none, as for an original without any", () => {
    expect(loadedLibraries([{ setting: "shared_preload_libraries", value: "" }])).toEqual([]);
    expect(loadedLibraries([{ setting: "shared_preload_libraries", value: " , " }])).toEqual([]);
    expect(loadedLibraries([{ setting: "archive_mode", value: "off" }])).toEqual([]);
  });
});
