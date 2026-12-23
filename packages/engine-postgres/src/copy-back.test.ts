import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { COPY_BACK_CHECK_LOG_LINES, COPY_BACK_CHECK_TASK, Secret, UnreadableCheckError } from "@pitrus/core";
import { describe, expect, it } from "vitest";

import {
  COPY_BACK,
  COPY_BACK_CHECK,
  COPY_BACK_MARKS_CLEARED,
  copyBackCheckTask,
  copyBackMarksClearedTasks,
  copyBackTasks,
  LOCK_MARGIN,
  PRINTED_REMOVED_OBJECTS,
  PRINTED_ROLES,
  PRINTED_SESSIONS,
  readCopyBackCheck,
  SPACE_MARGIN_BYTES,
  TIMESCALEDB_UPDATE_SQL,
} from "./copy-back.js";

const GIB = 1024 ** 3;
const DIGEST = "0123456789abcdef0123456789abcdef";
const restored = { host: "restored", port: 5432, account: "app", password: Secret.of("restored password") };
const original = { host: "original", port: 5432, account: "app", password: Secret.of("original password") };

function report(...lines: string[]): string[] {
  return [
    "noise before",
    'pitrus-copy-back start "pitrus-copy-back"',
    ...lines.map((line) => `pitrus-copy-back ${line}`),
    'pitrus-copy-back end "pitrus-copy-back"',
  ];
}

const COMPLETE = [
  `database {"name":"app","restoredBytes":${String(4 * GIB)},"originalBytes":${String(5 * GIB)},"loadLocks":900,"removalLocks":2000}`,
  `database {"name":"reports","restoredBytes":${String(GIB)},"originalBytes":${String(GIB)},"loadLocks":12000,"removalLocks":30000}`,
  'removed ["app","table","public.later"]',
  'removed ["app","table column","public.later.id"]',
  "removed-count 7",
  `digest "${DIGEST}"`,
  `digest-again "${DIGEST.toUpperCase()}"`,
  "session-count 1",
  'session {"database":"app","account":"app","application":"worker","client":"10.0.1.4"}',
  `settings {"lockTable":7808,"walSize":${String(GIB)},"slotKeep":${String(2 * GIB)}}`,
  `space {"free":${String(80 * GIB)}}`,
];

describe("the report of the check of a copy back", () => {
  it("reads the databases, the objects removed, the sessions, and the rules of space and locks", () => {
    const check = readCopyBackCheck(report(...COMPLETE));
    expect(check.databases).toEqual([
      { name: "app", restoredBytes: 4 * GIB, originalBytes: 5 * GIB },
      { name: "reports", restoredBytes: GIB, originalBytes: GIB },
    ]);
    expect(check.removed).toEqual([
      { database: "app", kind: "table", name: "public.later" },
      { database: "app", kind: "table column", name: "public.later.id" },
    ]);
    expect(check.removedCount).toBe(7);
    expect(check.removedDigest).toBe(DIGEST);
    expect(check.copyAgainDigest).toBe(DIGEST.toUpperCase());
    expect(check.missingRoles).toEqual([]);
    expect(check.sessions).toEqual([{ database: "app", account: "app", application: "worker", client: "10.0.1.4" }]);
    // The largest database, the log the settings keep at most (3 GiB, less than the 8 GiB of log the 5 GiB copied
    // write), and 1 GiB.
    expect(check.space).toEqual({ freeBytes: 80 * GIB, neededBytes: 4 * GIB + 3 * GIB + SPACE_MARGIN_BYTES });
    expect(check.logBoundBytes).toBe(3 * GIB);
    // The database whose copy locks the most, with a fifth more and a slot of 64.
    expect(check.locks).toEqual({ needed: Math.ceil(42000 * LOCK_MARGIN.factor) + 64, available: 7808 });
    expect(check.onlyRestored).toEqual([]);
  });

  it("counts the whole copy as log when nothing bounds what the original keeps, and reads unknown space", () => {
    const lines = COMPLETE.map((line) =>
      line.startsWith("settings")
        ? `settings {"lockTable":7808,"walSize":${String(GIB)},"slotKeep":null}`
        : line.startsWith("space")
          ? 'space {"free":null}'
          : line,
    );
    const check = readCopyBackCheck(report(...lines));
    expect(check.logBoundBytes).toBeUndefined();
    // The log 5 GiB copied write, 1.6 bytes each.
    expect(check.space).toEqual({ neededBytes: 4 * GIB + 8 * GIB + SPACE_MARGIN_BYTES });
  });

  it("counts the log the copy writes, 1.6 bytes per byte, up to what the settings keep", () => {
    // app's 1.5 GiB and reports' 1 GiB, 2.5 GiB copied, write 4 GiB of log, above the 3 GiB the settings keep: the
    // bound, not the copy, counts.
    const lines = COMPLETE.map((line) =>
      line.startsWith('database {"name":"app"')
        ? line.replace(`"restoredBytes":${String(4 * GIB)}`, `"restoredBytes":${String(1.5 * GIB)}`)
        : line,
    );
    const check = readCopyBackCheck(report(...lines));
    expect(check.logBoundBytes).toBe(3 * GIB);
    expect(check.space.neededBytes).toBe(1.5 * GIB + 3 * GIB + SPACE_MARGIN_BYTES);
  });

  it("reads the databases already copied back, which it leaves out of the rules", () => {
    const check = readCopyBackCheck(report(...COMPLETE, 'copied "done"'));
    expect(check.alreadyCopied).toEqual(["done"]);
    expect(check.databases.map((database) => database.name)).toEqual(["app", "reports"]);
    expect(readCopyBackCheck(report(...COMPLETE)).alreadyCopied).toEqual([]);
  });

  it("reads the roles the restored databases name and the original does not have", () => {
    expect(readCopyBackCheck(report(...COMPLETE, 'missing-role "gone"', 'missing-role "a b"')).missingRoles).toEqual([
      "gone",
      "a b",
    ]);
  });

  it("reads the release of pg_dump the copy refuses, and what it takes; nothing when it takes it", () => {
    const check = readCopyBackCheck(report(...COMPLETE, 'dump {"release":"17.2","needed":"17.6"}'));
    expect(check.outdatedTool).toEqual({ name: "pg_dump", release: "17.2", needed: "17.6" });
    expect(readCopyBackCheck(report(...COMPLETE))).not.toHaveProperty("outdatedTool");
    expect(() => readCopyBackCheck(report(...COMPLETE, 'dump {"release":"17.2"}'))).toThrow(UnreadableCheckError);
  });

  it("reads the versions of TimescaleDB the copy refuses, database by database, on each side and in the image", () => {
    const check = readCopyBackCheck(
      report(
        ...COMPLETE,
        'timescaledb {"database":"app","restored":"2.17.2","original":"2.17.2","created":"2.32.3"}',
        'timescaledb {"database":"postgres","restored":"2.17.2","original":"","created":"2.32.3"}',
      ),
    );
    expect(check.addOnVersions).toEqual({
      name: "TimescaleDB",
      created: "2.32.3",
      update: TIMESCALEDB_UPDATE_SQL,
      databases: [
        { name: "app", restored: "2.17.2", original: "2.17.2" },
        { name: "postgres", restored: "2.17.2" },
      ],
    });
    const absent = readCopyBackCheck(
      report(...COMPLETE, 'timescaledb {"database":"app","restored":"2.17.2","original":"","created":""}'),
    );
    expect(absent.addOnVersions).not.toHaveProperty("created");
    expect(readCopyBackCheck(report(...COMPLETE))).not.toHaveProperty("addOnVersions");
    expect(() => readCopyBackCheck(report(...COMPLETE, 'timescaledb {"database":"app"}'))).toThrow(
      UnreadableCheckError,
    );
  });

  it("reads the databases only one side has, names of any characters", () => {
    const check = readCopyBackCheck(report(...COMPLETE, 'only-restored "a \\"b\\""', 'only-original "café"'));
    expect(check.onlyRestored).toEqual(['a "b"']);
    expect(check.onlyOriginal).toEqual(["café"]);
  });

  it("reads the last complete report of an output split in any way", () => {
    const first = report(...COMPLETE.map((line) => line.replace("removed-count 7", "removed-count 9")));
    const output = [...first, report(...COMPLETE).join("\r\n")];
    expect(readCopyBackCheck(output).removedCount).toBe(7);
  });

  it("refuses a report cut short, or one with a part missing or unread", () => {
    expect(() => readCopyBackCheck(report(...COMPLETE).slice(0, -1))).toThrow(UnreadableCheckError);
    expect(() => readCopyBackCheck(report(...COMPLETE.filter((line) => !line.startsWith("digest "))))).toThrow(
      UnreadableCheckError,
    );
    expect(() => readCopyBackCheck(report(...COMPLETE.filter((line) => !line.startsWith("digest-again"))))).toThrow(
      UnreadableCheckError,
    );
    expect(() => readCopyBackCheck(report(...COMPLETE, "removed-count -1"))).toThrow(UnreadableCheckError);
    expect(() => readCopyBackCheck(report(...COMPLETE, 'removed ["app","table"]'))).toThrow(UnreadableCheckError);
    expect(() => readCopyBackCheck(report(...COMPLETE, "settings {nope"))).toThrow(UnreadableCheckError);
  });
});

describe("the bounds of the report of a check", () => {
  it("fit, for a thousand databases, in the lines the core reads of the check task", () => {
    const fixed = 13;
    const perDatabase = 3;
    expect(PRINTED_REMOVED_OBJECTS + PRINTED_SESSIONS + PRINTED_ROLES + fixed + 1000 * perDatabase).toBeLessThan(
      COPY_BACK_CHECK_LOG_LINES,
    );
    expect(copyBackCheckTask(restored, original, "/w").name).toBe(COPY_BACK_CHECK_TASK);
  });
});

describe("the tasks of a copy back", () => {
  it("check on the database's image, with the work volume whose free space it reads", () => {
    const task = copyBackCheckTask(restored, original, "/pitrus/work");
    expect(task).toMatchObject({ image: "database", network: true, workPath: "/pitrus/work", script: COPY_BACK_CHECK });
    expect(task.variables).toContainEqual({ name: "PITRUS_WORK_PATH", value: "/pitrus/work" });
    expect(task.variables).toContainEqual({ name: "PITRUS_ORIGINAL_PASSWORD", value: original.password });
  });

  it("copy with the digest the person confirmed, and refuse one the check does not write", () => {
    const [task] = copyBackTasks(restored, original, { removedDigest: DIGEST });
    expect(task?.variables).toContainEqual({ name: "PITRUS_EXPECTED_DIGEST", value: DIGEST });
    expect(() => copyBackTasks(restored, original, { removedDigest: "x; rm -rf /" })).toThrow(/digest/u);
    expect(task?.variables).toContainEqual({ name: "PITRUS_COPY_AGAIN", value: "0" });
    const [again] = copyBackTasks(restored, original, { removedDigest: DIGEST, copyAgain: true });
    expect(again?.variables).toContainEqual({ name: "PITRUS_COPY_AGAIN", value: "1" });
  });

  it("clear what a copy back kept to resume by with the original's access and the restored database's host only", () => {
    const [task] = copyBackMarksClearedTasks("restored", original);
    expect(task).toMatchObject({ image: "database", network: true, script: COPY_BACK_MARKS_CLEARED });
    expect(task?.variables).toContainEqual({ name: "PITRUS_RESTORED_HOST", value: "restored" });
    expect(
      task?.variables.some(
        (variable) => variable.name.startsWith("PITRUS_RESTORED_") && variable.name !== "PITRUS_RESTORED_HOST",
      ),
    ).toBe(false);
  });
});

/**
 * How the stand-ins answer: `held` is the version of TimescaleDB the restored database holds, `present` the one the
 * original holds, `created` the one the original's image creates; `release` is what pg_dump says of its version; the
 * others, what each command exits with, `failing` the query of TimescaleDB that fails.
 */
interface StandIns {
  readonly failing?: "extversion" | "default_version";
  readonly release?: string;
  readonly load?: number;
  readonly reset?: number;
  readonly end?: number;
  readonly dump?: number;
  readonly restore?: number;
  readonly held?: string;
  readonly present?: string;
  readonly created?: string;
}

/**
 * The copy back, or its check, run with stand-ins of psql, pg_dump, pg_restore and pg_isready for one database, app,
 * with nothing removed and no session: what the job exits with, what it printed, what psql was handed to load, and its
 * options, and in which order the end of TimescaleDB's restore and the removal of the setting ran (calls). Without
 * blocking the process, so that the tests run several at once: a script takes some time to start its commands.
 */
async function runWithStandIns(
  script: string,
  stubs: StandIns,
): Promise<{
  status: number | null;
  output: string;
  load: string;
  loadOptions: string;
  dumpOptions: string;
  calls: string;
}> {
  const folder = mkdtempSync(join(tmpdir(), "pitrus-copy-back-"));
  try {
    const stub = (name: string, lines: readonly string[]) => {
      writeFileSync(join(folder, name), ["#!/bin/sh", ...lines, ""].join("\n"));
      chmodSync(join(folder, name), 0o755);
    };
    stub("pg_isready", ["exit 0"]);
    stub("psql", [
      'sql=""; previous=""',
      'for argument in "$@"; do [ "$previous" = "-c" ] && sql=$argument; previous=$argument; done',
      'case " $* " in',
      '  *" -f "*end-restore.sql*) echo "end-restore $PGHOST" >>"$STUB/calls"; exit "${STUB_END:-0}" ;;',
      '  *" -f "*) exit 0 ;;',
      "esac",
      'if [ -n "$sql" ]; then',
      '  if [ -n "$STUB_FAILING" ]; then case $sql in *"$STUB_FAILING"*) echo "connection lost" >&2; exit 2 ;; esac; fi',
      "  case $sql in",
      "    *datallowconn*) echo app ;;",
      `    *pg_database_size*) echo '1000 10 20 "app"' ;;`,
      `    *lockTable*) echo '{"lockTable":6400,"walSize":1024,"slotKeep":1024}' ;;`,
      "    *server_version_num*) echo 180000 ;;",
      "    *pg_namespace*) echo 1 ;;",
      '    *extversion*) if [ "$PGHOST" = restored ]; then echo "$STUB_HELD"; else echo "$STUB_PRESENT"; fi ;;',
      '    *default_version*) if [ "$PGHOST" = original ]; then echo "$STUB_CREATED"; fi ;;',
      "  esac",
      "  exit 0",
      "fi",
      'cat >"$STUB/input"',
      `if grep -q "getenv name" "$STUB/input"; then printf '"%s"\\n' "$PITRUS_NAME"; exit 0; fi`,
      'if grep -q "RESET pitrus.copied_from" "$STUB/input"; then',
      '  echo "reset $PGHOST" >>"$STUB/calls"; exit "${STUB_RESET:-0}"',
      "fi",
      'cp "$STUB/input" "$STUB/load"; echo "$*" >"$STUB/load-options"',
      'exit "${STUB_LOAD:-0}"',
    ]);
    stub("pg_dump", [
      'if [ "$1" = --version ]; then echo "pg_dump (PostgreSQL) $STUB_RELEASE"; exit 0; fi',
      'echo "$*" >"$STUB/dump-options"; echo ARCHIVE; exit "${STUB_DUMP:-0}"',
    ]);
    stub("pg_restore", [
      'echo "BEGIN;"; cat; [ "${STUB_RESTORE:-0}" = 0 ] && echo "COMMIT;"; exit "${STUB_RESTORE:-0}"',
    ]);
    const digest = createHash("md5").update("restored\napp\noriginal\napp\ndatabase app\n").digest("hex");
    const environment: Record<string, string> = {
      PATH: `${folder}:${process.env.PATH ?? ""}`,
      STUB: folder,
      PITRUS_WAIT_SECONDS: "1",
      PITRUS_EXPECTED_DIGEST: digest,
      PITRUS_WORK_PATH: folder,
      STUB_RELEASE: stubs.release ?? "18.1",
      STUB_FAILING: stubs.failing ?? "",
      STUB_LOAD: String(stubs.load ?? 0),
      STUB_RESET: String(stubs.reset ?? 0),
      STUB_END: String(stubs.end ?? 0),
      STUB_DUMP: String(stubs.dump ?? 0),
      STUB_RESTORE: String(stubs.restore ?? 0),
      STUB_HELD: stubs.held ?? "",
      STUB_PRESENT: stubs.present ?? "",
      STUB_CREATED: stubs.created ?? "",
    };
    for (const side of ["RESTORED", "ORIGINAL"]) {
      environment[`PITRUS_${side}_HOST`] = side.toLowerCase();
      environment[`PITRUS_${side}_PORT`] = "5432";
      environment[`PITRUS_${side}_ACCOUNT`] = "app";
      environment[`PITRUS_${side}_PASSWORD`] = "secret";
    }
    const child = spawn("sh", ["-c", script], {
      env: environment,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 30_000,
    });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
    }
    const [status] = (await once(child, "close")) as [number | null];
    const read = (name: string) => (existsSync(join(folder, name)) ? readFileSync(join(folder, name), "utf8") : "");
    return {
      status,
      output,
      load: read("load"),
      loadOptions: read("load-options"),
      dumpOptions: read("dump-options"),
      calls: read("calls"),
    };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

function runCopy(stubs: StandIns) {
  return runWithStandIns(COPY_BACK, stubs);
}

/** What the check finds with the stand-ins, read from its report. */
async function check(stubs: StandIns) {
  const run = await runWithStandIns(COPY_BACK_CHECK, stubs);
  expect(run.status, run.output).toBe(0);
  expect(run.load, "the check loads nothing").toBe("");
  return readCopyBackCheck(run.output.split("\n"));
}

describe.concurrent("the check of a copy back and the copy, run against the same stand-ins", () => {
  it.each([
    ["15.13", "15.14"],
    ["15.14", undefined],
    ["16.9 (Debian 16.9-1.pgdg120+1)", "16.10"],
    ["16.10 (Debian 16.10-1.pgdg13+1)", undefined],
    ["17.2", "17.6"],
    ["17.6", undefined],
    ["17.12", undefined],
    ["18.0", undefined],
    ["19.1", undefined],
    ["14.20", "15.14, 16.10, 17.6"],
    // A release neither can read: refused, as the copy has always done.
    ["18beta1", "15.14, 16.10, 17.6"],
  ])("agree on pg_dump %s: refused until %s", async (release, needed) => {
    const [shown = ""] = release.split(" ");
    expect((await check({ release })).outdatedTool).toEqual(
      needed === undefined ? undefined : { name: "pg_dump", release: shown, needed },
    );
    const copy = await runCopy({ release });
    expect(copy.status, copy.output).toBe(needed === undefined ? 0 : 1);
    if (needed !== undefined) {
      expect(copy.output).toContain(`Refused: pg_dump (PostgreSQL) ${release} lets a dump run commands of psql`);
      expect(copy.output).toContain("15.14, 16.10, 17.6 or later");
      expect(copy.load).toBe("");
    }
  });

  it.each([
    // None in the restored database: the copy does not touch the original's.
    { stubs: {}, refused: false },
    { stubs: { present: "2.17.2", created: "2.32.3" }, refused: false },
    { stubs: { held: "2.32.3", created: "2.32.3" }, refused: false },
    { stubs: { held: "2.32.3", present: "2.32.3", created: "2.32.3" }, refused: false },
    { stubs: { held: "2.17.2", present: "2.17.2", created: "2.32.3" }, refused: true },
    { stubs: { held: "2.17.2", present: "2.32.3", created: "2.32.3" }, refused: true },
    { stubs: { held: "2.32.3", present: "2.17.2", created: "2.32.3" }, refused: true },
    { stubs: { held: "2.32.3", created: "2.17.2" }, refused: true },
    { stubs: { held: "2.32.3" }, refused: true },
  ])("agree on the versions of TimescaleDB $stubs: refused $refused", async ({ stubs, refused }) => {
    const { held = "", present, created } = stubs as StandIns;
    expect((await check(stubs)).addOnVersions).toEqual(
      refused
        ? {
            name: "TimescaleDB",
            ...(created === undefined ? {} : { created }),
            update: "ALTER EXTENSION timescaledb UPDATE",
            databases: [{ name: "app", restored: held, ...(present === undefined ? {} : { original: present }) }],
          }
        : undefined,
    );
    const copy = await runCopy(stubs);
    expect(copy.status, copy.output).toBe(refused ? 1 : 0);
    if (refused) expect(copy.load).toBe("");
  });

  it("stop when the versions of TimescaleDB cannot be read, rather than take the database for one without it", async () => {
    for (const failing of ["extversion", "default_version"] as const) {
      for (const script of [COPY_BACK_CHECK, COPY_BACK]) {
        const run = await runWithStandIns(script, { held: "2.32.3", created: "2.32.3", failing });
        expect(run.status, run.output).not.toBe(0);
        expect(run.output).toContain("connection lost");
        expect(run.output).not.toContain("pitrus-copy-back end");
        expect(run.load).toBe("");
      }
    }
  });
});

describe.concurrent("the copy of a copy back, run against stand-ins", () => {
  it("loads an archive through pg_restore in one transaction, its setting first, psql writing errors tersely", async () => {
    const run = await runCopy({});
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain("Database app copied back.");
    expect(run.dumpOptions).toContain("--format=custom");
    expect(run.loadOptions).toContain("VERBOSITY=terse");
    expect(run.loadOptions).toContain("ON_ERROR_STOP=1");
    const lines = run.load.split("\n");
    const at = (line: string) => lines.findIndex((candidate) => candidate.startsWith(line));
    expect(at("BEGIN;")).toBeGreaterThan(at("\\getenv pitrus_copied_from"));
    expect(at('ALTER DATABASE :"DBNAME" SET pitrus.copied_from')).toBeGreaterThan(at("BEGIN;"));
    expect(at('ALTER DATABASE :"DBNAME" SET pitrus.copied_from')).toBeLessThan(at("ARCHIVE"));
    expect(lines.filter((line) => line === "COMMIT;")).toHaveLength(1);
    expect(at("COMMIT;")).toBeGreaterThan(at("ARCHIVE"));
    // No TimescaleDB in the restored database: no restoring mode in the load. Its end, which does nothing where the
    // extension is not, comes before the removal of the setting.
    expect(run.load).not.toContain("timescaledb");
    expect(run.calls).toBe("end-restore original\nreset original\n");
  });

  it("loads TimescaleDB in its restoring mode, for the session, after the removal and before the archive", async () => {
    const run = await runCopy({ held: "2.32.3", created: "2.32.3" });
    expect(run.status, run.output).toBe(0);
    const lines = run.load.split("\n");
    const at = (line: string) => lines.findIndex((candidate) => candidate.startsWith(line));
    expect(at("SET timescaledb.restoring = on;")).toBeGreaterThan(at("GRANT USAGE ON SCHEMA public TO PUBLIC;"));
    expect(at("SET timescaledb.restoring = on;")).toBeLessThan(at("ARCHIVE"));
    expect(run.load).not.toContain("timescaledb_pre_restore");
    expect(run.load).not.toMatch(/ALTER DATABASE[^\n]*timescaledb/u);
    expect(run.calls).toBe("end-restore original\nreset original\n");
  });

  it("keeps TimescaleDB's loader out of the load where the original holds it, whose version the session loaded", async () => {
    const run = await runCopy({ held: "2.25.2", present: "2.25.2", created: "2.25.2" });
    expect(run.status, run.output).toBe(0);
    const lines = run.load.split("\n");
    const at = (line: string) => lines.findIndex((candidate) => candidate.startsWith(line));
    // After the removal, which it leaves as it is, and before the archive, which creates the extension again.
    expect(at("SET timescaledb.disable_load = on;")).toBeGreaterThan(at("GRANT USAGE ON SCHEMA public TO PUBLIC;"));
    expect(at("SET timescaledb.disable_load = on;")).toBeLessThan(at("ARCHIVE"));
    expect(at("SET timescaledb.restoring = on;")).toBeLessThan(at("ARCHIVE"));
    // An original without TimescaleDB: no version is loaded, and the loader loads the one the archive creates.
    const absent = await runCopy({ held: "2.25.2", created: "2.25.2" });
    expect(absent.status, absent.output).toBe(0);
    expect(absent.load).toContain("SET timescaledb.restoring = on;");
    expect(absent.load).not.toContain("disable_load");
  });

  it("refuses, before it changes anything, a TimescaleDB the original's image creates at another version or not", async () => {
    const later = await runCopy({ held: "2.32.3", created: "2.33.0" });
    expect(later.status).toBe(1);
    expect(later.output).toContain(
      "holds TimescaleDB 2.32.3 in the restored database, but the copy creates it at 2.33.0, the version the " +
        "original's image creates",
    );
    expect(later.output).toContain("nothing was changed");
    expect(later.output).toContain("ALTER EXTENSION timescaledb UPDATE");
    expect(later.load).toBe("");
    expect(later.calls).toBe("");
    // The original holds an older version than its image creates: the copy's session would load it, and the creation
    // of the other would end the session.
    const older = await runCopy({ held: "2.32.3", present: "2.32.2", created: "2.32.3" });
    expect(older.status).toBe(1);
    expect(older.output).toContain("holds TimescaleDB 2.32.3 in the restored database and 2.32.2 in the original");
    expect(older.load).toBe("");
    expect((await runCopy({ held: "2.32.3", present: "2.32.3", created: "2.32.3" })).status).toBe(0);
    const none = await runCopy({ held: "2.32.3" });
    expect(none.status).toBe(1);
    expect(none.output).toContain("which the original's image does not hold; nothing was changed");
    expect(none.load).toBe("");
  });

  it("keeps the setting that lets a copy back resume when TimescaleDB's restore cannot end, and fails", async () => {
    const run = await runCopy({ held: "2.32.3", created: "2.32.3", end: 3 });
    expect(run.status).toBe(1);
    expect(run.output).toContain("Database app copied back.");
    expect(run.output).toContain("TimescaleDB's restore did not end in database app");
    expect(run.output).toContain("copy back again, which leaves them as they are and removes it");
    expect(run.calls).toBe("end-restore original\n");
  });

  it("says the outcome is unknown when the connection ends after the COMMIT was sent", async () => {
    const run = await runCopy({ load: 2 });
    expect(run.status).toBe(3);
    expect(run.output).toContain("whether it was applied is unknown");
  });

  it("says nothing was changed when psql stops on an error of the SQL, which rolls the transaction back", async () => {
    const run = await runCopy({ load: 3 });
    expect(run.status).toBe(1);
    expect(run.output).toContain("nothing of it was changed");
  });

  it("sends no COMMIT and says nothing was changed when the archive cannot be read whole", async () => {
    const run = await runCopy({ restore: 1 });
    expect(run.status).toBe(1);
    expect(run.load).not.toContain("COMMIT;");
    expect(run.output).toContain("nothing of it was changed");
  });

  it("says the outcome is unknown when pg_dump fails after pg_restore read a whole archive", async () => {
    const run = await runCopy({ dump: 1 });
    expect(run.status).toBe(3);
    expect(run.output).toContain("whether it was applied is unknown");
  });

  it("fails when the setting that lets a copy back resume cannot be removed at its end", async () => {
    const run = await runCopy({ reset: 1 });
    expect(run.status).toBe(1);
    expect(run.output).toContain("Database app copied back.");
    expect(run.output).toContain("copy back again, which leaves them as they are and removes it");
  });
});

describe("the removal of what an abandoned copy back kept, run against stand-ins", () => {
  it("ends TimescaleDB's restore, then removes the setting, in the databases this restored database replaced", () => {
    const folder = mkdtempSync(join(tmpdir(), "pitrus-copy-back-marks-"));
    try {
      writeFileSync(
        join(folder, "psql"),
        [
          "#!/bin/sh",
          'sql=""; previous=""',
          'for argument in "$@"; do [ "$previous" = "-c" ] && sql=$argument; previous=$argument; done',
          'case " $* " in *" -f "*end-restore.sql*) echo "end-restore $PGDATABASE" >>"$STUB/calls"; exit 0 ;; esac',
          'if [ -n "$sql" ]; then',
          "  case $sql in",
          '    *datallowconn*) printf "app\\nother\\n" ;;',
          '    *pg_db_role_setting*) if [ "$PGDATABASE" = app ]; then echo restored; else echo elsewhere; fi ;;',
          "  esac",
          "  exit 0",
          "fi",
          'if grep -q "RESET pitrus.copied_from"; then echo "reset $PGDATABASE" >>"$STUB/calls"; fi',
          "exit 0",
          "",
        ].join("\n"),
      );
      writeFileSync(join(folder, "pg_isready"), "#!/bin/sh\nexit 0\n");
      chmodSync(join(folder, "psql"), 0o755);
      chmodSync(join(folder, "pg_isready"), 0o755);
      const run = spawnSync("sh", ["-c", COPY_BACK_MARKS_CLEARED], {
        env: {
          PATH: `${folder}:${process.env.PATH ?? ""}`,
          STUB: folder,
          PITRUS_WAIT_SECONDS: "1",
          PITRUS_ORIGINAL_HOST: "original",
          PITRUS_ORIGINAL_PORT: "5432",
          PITRUS_ORIGINAL_ACCOUNT: "app",
          PITRUS_ORIGINAL_PASSWORD: "secret",
          PITRUS_RESTORED_HOST: "restored",
        },
        encoding: "utf8",
        timeout: 30_000,
      });
      expect(run.status, `${run.stdout}${run.stderr}`).toBe(0);
      expect(run.stdout).toContain("Database app: the setting of the copy back removed.");
      // The database another restored database replaced keeps its setting, and its restore is left to that one.
      expect(readFileSync(join(folder, "calls"), "utf8")).toBe("end-restore app\nreset app\n");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe("the check of a copy back, run against a psql that fails", () => {
  /**
   * Runs the check with a `psql` that answers nothing and fails on the query `failing` names, and a `pg_isready` that
   * says yes. Returns the exit status and what the check printed.
   */
  function runCheck(failing: "databases" | "restored" | "original"): { status: number | null; output: string } {
    const folder = mkdtempSync(join(tmpdir(), "pitrus-copy-back-check-"));
    try {
      writeFileSync(
        join(folder, "psql"),
        [
          "#!/bin/sh",
          'case "$PGHOST $*" in',
          failing === "databases"
            ? '  *pg_database*datallowconn*) echo "psql: error: connection lost" >&2; exit 2 ;;'
            : `  "${failing} "*objects.sql*) echo "psql: error: connection lost" >&2; exit 2 ;;`,
          "  *datallowconn*) echo app ;;",
          "esac",
          "exit 0",
          "",
        ].join("\n"),
      );
      writeFileSync(join(folder, "pg_isready"), "#!/bin/sh\nexit 0\n");
      chmodSync(join(folder, "psql"), 0o755);
      chmodSync(join(folder, "pg_isready"), 0o755);
      const environment: Record<string, string> = {
        PATH: `${folder}:${process.env.PATH ?? ""}`,
        PITRUS_WORK_PATH: folder,
        PITRUS_WAIT_SECONDS: "1",
      };
      for (const side of ["RESTORED", "ORIGINAL"]) {
        environment[`PITRUS_${side}_HOST`] = side.toLowerCase();
        environment[`PITRUS_${side}_PORT`] = "5432";
        environment[`PITRUS_${side}_ACCOUNT`] = "app";
        environment[`PITRUS_${side}_PASSWORD`] = "secret";
      }
      const run = spawnSync("sh", ["-c", COPY_BACK_CHECK], { env: environment, encoding: "utf8", timeout: 30_000 });
      return { status: run.status, output: `${run.stdout}${run.stderr}` };
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }

  it("stops when a list of databases cannot be read, rather than report an instance without any", () => {
    const run = runCheck("databases");
    expect(run.status).not.toBe(0);
    expect(run.output).not.toContain("pitrus-copy-back end");
    expect(() => readCopyBackCheck(run.output.split("\n"))).toThrow(UnreadableCheckError);
  });

  it("stops when the objects of a database cannot be listed on either side, rather than report none", () => {
    for (const side of ["restored", "original"] as const) {
      const run = runCheck(side);
      expect(run.status, side).not.toBe(0);
      expect(run.output, side).not.toContain("pitrus-copy-back end");
    }
  });
});
