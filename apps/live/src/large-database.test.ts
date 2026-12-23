import { describe, expect, it } from "vitest";

import { generatorCompose, largeDatabaseTarget, parseGeneratorReport } from "./large-database.js";
import { LARGE_DATABASE_SQL } from "./large-database-sql.js";

const GIB = 2 ** 30;

describe("largeDatabaseTarget", () => {
  it("takes a quarter of what is free past 20 GB, at most 10 GiB", () => {
    expect(largeDatabaseTarget(200e9)).toBe(10 * GIB);
    expect(largeDatabaseTarget(20e9 + 4 * 6 * GIB)).toBe(6 * GIB);
    // Rounded down to a mebibyte.
    expect(largeDatabaseTarget(20e9 + 4 * 6 * GIB + 3) % 2 ** 20).toBe(0);
  });

  it("refuses a server that cannot hold 5 GiB under the rule, naming what it needs", () => {
    expect(largeDatabaseTarget(20e9 + 4 * 5 * GIB)).toBe(5 * GIB);
    expect(() => largeDatabaseTarget(20e9 + 4 * 5 * GIB - 4 * 2 ** 20)).toThrow(/needs 41\.5 GB/u);
  });
});

describe("generatorCompose", () => {
  const job = { image: "postgres:18", host: "db-abc", account: "app", database: "app", targetBytes: 5, seed: 7 };

  it("carries the SQL in the file, escaped for compose, and the password in the environment only", () => {
    const file = generatorCompose(job);
    const content = /^ {4}content: (.*)$/mu.exec(file)?.[1] ?? "";
    expect(JSON.parse(content.replaceAll("$$", "$"))).toBe(LARGE_DATABASE_SQL);
    expect(file).toContain('PGPASSWORD: "${PGPASSWORD}"');
    expect(file).toContain("-v target=5 -v seed=7");
    expect(file).toContain("until pg_isready");
    expect(file).toContain("networks: [dokploy-network]");
  });

  it("refuses a target, a seed or a database name it would misread", () => {
    expect(() => generatorCompose({ ...job, targetBytes: 1.5 })).toThrow(/target/u);
    expect(() => generatorCompose({ ...job, seed: -1 })).toThrow(/seed/u);
    expect(() => generatorCompose({ ...job, database: "app host=evil" })).toThrow(/database name/u);
  });
});

describe("parseGeneratorReport", () => {
  it("reads the last report among the lines of the job", () => {
    expect(
      parseGeneratorReport([
        "psql:/pitrus/generate.sql:280: WARNING:  pitrus-large-progress 30 days, 236893887 bytes",
        "pitrus-large bytes=1 target=2 days=3 seed=4 relations=5",
        "pitrus-large bytes=10 target=20 days=30 seed=40 relations=50",
      ]),
    ).toEqual({ bytes: 10, targetBytes: 20, days: 30, seed: 40, relations: 50 });
    expect(parseGeneratorReport(["nothing"])).toBeUndefined();
  });
});

describe("LARGE_DATABASE_SQL", () => {
  it("never draws a value from random(): the same seed gives the same rows", () => {
    expect(LARGE_DATABASE_SQL).not.toMatch(/\brandom\s*\(/u);
    expect(LARGE_DATABASE_SQL).toContain("hashint8extended");
  });
});
