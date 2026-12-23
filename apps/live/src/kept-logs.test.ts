import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { keepLogs, keptLogsFolder } from "./kept-logs.js";

describe("the logs a trial keeps", () => {
  const made: string[] = [];
  afterEach(() => {
    for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  it("keeps each run in a folder of its own", () => {
    expect(keptLogsFolder("s23a-sealed-0a1b2c", "/tools/kept-logs")).toBe("/tools/kept-logs/s23a-sealed-0a1b2c");
  });

  it("writes each text with every masked value replaced", () => {
    const root = mkdtempSync(join(tmpdir(), "kept-logs-"));
    made.push(root);
    const files = keepLogs(
      join(root, "run"),
      { "pitrus.log": "member key abcd-1234 and again abcd-1234", "audit.json": '{"token":"tok-5678"}' },
      [
        { value: "abcd-1234", label: "[member-key]" },
        { value: "tok-5678", label: "[alert-token]" },
      ],
    );
    expect(files.map((file) => file.slice(root.length))).toEqual(["/run/pitrus.log", "/run/audit.json"]);
    expect(readFileSync(join(root, "run", "pitrus.log"), "utf8")).toBe(
      "member key [member-key] and again [member-key]",
    );
    expect(readFileSync(join(root, "run", "audit.json"), "utf8")).toBe('{"token":"[alert-token]"}');
  });
});
