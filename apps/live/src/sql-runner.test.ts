import { readObjectBytes } from "@pitrus/core";
import { MemoryObjectStorage } from "@pitrus/core/testing";
import { describe, expect, it } from "vitest";

import { answer, type Program, passwordsOf, runQuery, serve } from "../runner/sql-runner.mjs";
import { parseAnswer, runnerComposeFile } from "./sql-runner.js";

const QUERY = { host: "s27a-db-17", user: "app", password: 0, sql: "SELECT 1" };

describe("the SQL runner", () => {
  it("waits until the database accepts connections, then gives psql's output on one line", async () => {
    const calls: string[] = [];
    let ready = 0;
    const run: Program = (file, args, env) => {
      calls.push(`${file} ${args.join(" ")} ${env.PGPASSWORD ?? ""}`);
      if (file === "pg_isready") return Promise.resolve({ code: ready++ < 2 ? 2 : 0, stdout: "", stderr: "" });
      return Promise.resolve({ code: 0, stdout: "1|t\n2|f\n", stderr: "" });
    };
    await expect(runQuery(QUERY, "main-password", run, () => Promise.resolve())).resolves.toBe("1|t 2|f");
    expect(calls).toHaveLength(4);
    expect(calls.at(-1)).toBe(
      "psql -X -q -At -v ON_ERROR_STOP=1 -h s27a-db-17 -U app -d app -c SELECT 1 main-password",
    );
  });

  it("leaves a failed query's output empty, naming the failure, and refuses a password it was not given", async () => {
    const run: Program = (file) =>
      Promise.resolve(
        file === "psql"
          ? { code: 1, stdout: "", stderr: 'ERROR:  relation "rows" does not exist\n' }
          : { code: 0, stdout: "", stderr: "" },
      );
    await expect(runQuery(QUERY, "p", run)).rejects.toThrow('psql ended 1: ERROR:  relation "rows" does not exist');
    expect(
      await answer({ id: "r0", queries: [QUERY] }, new Map([[0, "p"]]), (query) => runQuery(query, "p", run)),
    ).toEqual({
      id: "r0",
      outputs: [""],
      failures: ['s27a-db-17: psql ended 1: ERROR:  relation "rows" does not exist'],
    });
    const answered = await answer({ id: "r1", queries: [{ ...QUERY, password: 3 }] }, new Map([[0, "p"]]));
    expect(answered).toEqual({ id: "r1", error: "No password 3 was given to the runner." });
  });

  it("answers each request of its folder, then deletes it", async () => {
    const storage = new MemoryObjectStorage();
    const encode = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));
    await storage.put("requests/a.json", encode({ id: "a", queries: [QUERY, { ...QUERY, sql: "SELECT 2" }] }));
    await storage.put("requests/b.json", new TextEncoder().encode("not json"));
    let rounds = 0;
    await serve(storage, new Map([[0, "p"]]), {
      pollMs: 1,
      stop: () => rounds++ > 0,
      query: (query) => Promise.resolve(`out ${query.sql}`),
      log: () => undefined,
    });
    const keys: string[] = [];
    for await (const key of storage.list("")) keys.push(key);
    expect(keys).toEqual(["answers/a.json", "answers/b.json"]);
    const read = async (key: string): Promise<Uint8Array> =>
      (await readObjectBytes(storage, key, 1_000_000)) ?? new Uint8Array();
    expect(parseAnswer(await read("answers/a.json"), 2)).toEqual(["out SELECT 1", "out SELECT 2"]);
    const failures: string[] = [];
    const partial = new TextEncoder().encode(
      JSON.stringify({ id: "c", outputs: ["", "2"], failures: ["db: psql ended 1"] }),
    );
    expect(parseAnswer(partial, 2, (failure) => failures.push(failure))).toEqual(["", "2"]);
    expect(failures).toEqual(["db: psql ended 1"]);
    expect(() => parseAnswer(new Uint8Array(), 0)).toThrow();
    // An answer to fewer or more queries than asked is refused: its outputs would go to the wrong queries.
    const short = new TextEncoder().encode(JSON.stringify({ id: "d", outputs: ["1"] }));
    expect(() => parseAnswer(short, 2)).toThrow("The SQL runner gave an answer it should not.");
    expect(() => parseAnswer(short, 0)).toThrow("The SQL runner gave an answer it should not.");
    await expect(read("answers/b.json").then((bytes) => parseAnswer(bytes, 0))).rejects.toThrow(
      "The SQL runner: The request is not one the runner reads.",
    );
  });

  it("takes its passwords from its environment, by number", () => {
    expect([...passwordsOf({ PITRUS_SQL_PASSWORD_0: "a", PITRUS_SQL_PASSWORD_12: "b", OTHER: "c" })]).toEqual([
      [0, "a"],
      [12, "b"],
    ]);
  });

  it("is deployed with its secrets in its environment only, and the script's dollars kept", () => {
    const file = runnerComposeFile("shared-agent-image-0123456789ab-x1y2z3:latest", 2);
    expect(file).toContain('PITRUS_SQL_PASSWORD_1: "${PITRUS_SQL_PASSWORD_1}"');
    expect(file).toContain('PITRUS_S3_SECRET_KEY: "${PITRUS_S3_SECRET_KEY}"');
    expect(file).not.toContain("PITRUS_SQL_PASSWORD_2");
    expect(file).toContain("target: /app/pitrus-sql-runner.mjs");
    expect(file).toContain("$${String(request.id)}");
  });
});
