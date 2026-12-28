// The architecture decision records of docs/adr: each number is one record's alone, and its title gives it. Two pull
// requests written at once can each take the next number: the second to merge takes the next one free, as ADR 0062
// did, so that `docs/adr/<number>` in a comment always names one record.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const FOLDER = fileURLToPath(new URL("../../../docs/adr", import.meta.url));
const RECORDS = readdirSync(FOLDER)
  .filter((name) => /^\d{4}-.+\.md$/u.test(name))
  .sort();
const numberOf = (name: string): string => name.slice(0, 4);

describe("the architecture decision records", () => {
  it("give each number to one record alone", () => {
    const byNumber = Map.groupBy(RECORDS, numberOf);
    expect(RECORDS).toContain("0062-upload-the-current-segment-in-pieces.md");
    expect([...byNumber.values()].filter((names) => names.length > 1)).toEqual([]);
  });

  it("title each record with the number of its file", () => {
    const titled = (name: string): boolean =>
      readFileSync(join(FOLDER, name), "utf8").startsWith(`# ${numberOf(name)}. `);
    expect(RECORDS.filter((name) => !titled(name))).toEqual([]);
  });
});
