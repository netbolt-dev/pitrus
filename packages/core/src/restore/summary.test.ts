import { describe, expect, it } from "vitest";

import { readRestoreSummary } from "./summary.js";

describe("the summary of a restore", () => {
  it("reads the tables and their rows, what the restore keeps off, and what the copy left out", () => {
    const summary = readRestoreSummary([
      "pitrus-summary-start\t1",
      "pitrus-summary\tshop\tpublic\torders\t1200",
      "pitrus-summary\tshop\tpublic\tremote\t",
      "pitrus-summary\tshop\tweird\\tschema\ta\\\\b\\nc\t3",
      "pitrus-more-tables\t4200",
      "pitrus-subscription\tshop\tfeed\tkept but stopped",
      "pitrus-kept-off\tarchive_mode\toff\tno archiving",
      "pitrus-secret-command\tssl_passphrase_command\tdisabled",
      "pitrus-left-out-variable\tLD_PRELOAD\tleft out",
      "pitrus-more-subscriptions\t3",
      "pitrus-summary-end\t1",
    ]);
    expect(summary).toEqual({
      moreTables: 4200,
      moreSubscriptions: 3,
      partial: false,
      tables: [
        { database: "shop", schema: "public", table: "orders", rows: 1200 },
        { database: "shop", schema: "public", table: "remote" },
        { database: "shop", schema: "weird\tschema", table: "a\\b\nc", rows: 3 },
      ],
      keptOff: [{ setting: "archive_mode", value: "off" }],
      secretCommands: ["ssl_passphrase_command"],
      leftOutVariables: ["LD_PRELOAD"],
      subscriptions: [{ database: "shop", subscription: "feed" }],
    });
  });

  it("skips the lines of the logs that are not the summary's, a prefix before it, and a line read twice", () => {
    const summary = readRestoreSummary([
      "The database at copy answers.",
      "2026-12-20T10:00:00Z pitrus-summary\tshop\tpublic\torders\t5",
      "pitrus-summary\tshop\tpublic\torders\t5",
      "pitrus-summary\tshop\tpublic\tbroken\tmany",
      "pitrus-summary\tshop\tpublic",
      "",
    ]);
    expect(summary.tables).toEqual([{ database: "shop", schema: "public", table: "orders", rows: 5 }]);
  });

  it("says the summary is partial when the logs read lost its start, and keeps what the task printed last", () => {
    const lines = Array.from({ length: 10_000 }, (_, index) => `pitrus-summary\tshop\tpublic\tt${String(index)}\t1`);
    const summary = readRestoreSummary([
      ...lines.slice(-9_990),
      "pitrus-kept-off\tarchive_mode\toff\tno archiving",
      "pitrus-left-out-variable\tLD_PRELOAD\tleft out",
    ]);
    expect(summary.partial).toBe(true);
    expect(summary.tables).toHaveLength(9_990);
    expect(summary.keptOff).toEqual([{ setting: "archive_mode", value: "off" }]);
    expect(summary.leftOutVariables).toEqual(["LD_PRELOAD"]);
    expect(readRestoreSummary([]).partial).toBe(true);
  });

  it("says the summary is partial when the lines read lost its end, as a paste of its start only", () => {
    const summary = readRestoreSummary(["pitrus-summary-start\t1", "pitrus-summary\tshop\tpublic\torders\t5"]);
    expect(summary.partial).toBe(true);
    expect(summary.tables).toHaveLength(1);
  });

  it("reads a count of tables or subscriptions not listed only when it is a count", () => {
    const counted = (line: string) => readRestoreSummary(["pitrus-summary-start\t1", line, "pitrus-summary-end\t1"]);
    expect(counted("pitrus-more-tables\tmany").moreTables).toBe(0);
    expect(counted("pitrus-more-tables\t12").moreTables).toBe(12);
    expect(counted("pitrus-more-subscriptions\tmany").moreSubscriptions).toBe(0);
    expect(counted("pitrus-more-subscriptions\t7").moreSubscriptions).toBe(7);
    expect(counted("pitrus-more-tables\t12").partial).toBe(false);
  });
});
