// The copy back against PostgreSQL itself (docs/adr/0029): a restored database and an original that went on after
// the target, with what an application adds (a view, a function, an extension, a partition, a sequence moved on, a
// column, a large object, a publication, an event trigger, a foreign server), on its own pair of databases. The check
// lists what the copy removes and changes nothing, and reports a pg_dump the copy refuses; the copy refuses a client
// still connected and objects changed since the check; it leaves the original intact when it fails, its dump cut short
// included; it counts the locks the copy takes; then it makes the original the restored database's equal, and keeps
// what lives outside it. On a second pair, a copy back that stops part way resumes: it leaves the databases already
// copied back, unless asked to copy them again. On a third, large objects: a load that fails after them leaves the
// original intact.

import { type DatabaseAccess, type JobTask, ProcedureRefusedError, requireCopyable } from "@pitrus/core";
import type { StartedTestContainer } from "testcontainers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readCopyBackCheck } from "../src/copy-back.js";
import { Bench } from "./harness.js";

/** What both databases hold at the target: what the copy back brings back. */
const AT_TARGET = `
CREATE EXTENSION pg_trgm;
CREATE SCHEMA billing;
CREATE TABLE public.items (id integer PRIMARY KEY, label text NOT NULL);
CREATE INDEX items_label ON public.items USING gin (label gin_trgm_ops);
INSERT INTO public.items SELECT n, 'item ' || n FROM generate_series(1, 500) AS n;
CREATE SEQUENCE public.tickets;
SELECT setval('public.tickets', 40);
CREATE TABLE public.orders (id bigint, at date NOT NULL) PARTITION BY RANGE (at);
CREATE TABLE public.orders_2024 PARTITION OF public.orders FOR VALUES FROM ('2024-01-01') TO ('2025-01-01');
INSERT INTO public.orders SELECT n, DATE '2024-01-01' + (n % 300) FROM generate_series(1, 300) AS n;
CREATE TABLE billing.receipts (id integer PRIMARY KEY, total numeric NOT NULL);
INSERT INTO billing.receipts SELECT n, n * 1.5 FROM generate_series(1, 50) AS n;
CREATE VIEW public.labels AS SELECT label FROM public.items;
CREATE FUNCTION public.total(integer) RETURNS numeric LANGUAGE sql AS 'SELECT total FROM billing.receipts WHERE id = $1';
CREATE PUBLICATION everything FOR ALL TABLES;
SELECT lo_from_bytea(5000, 'kept');
`;

/** What the original gains after the target, which the copy back removes or undoes. */
const AFTER_TARGET = `
CREATE EXTENSION hstore;
CREATE SCHEMA later;
CREATE TABLE later.notes (id integer);
CREATE TABLE public.later_table (id integer);
CREATE TABLE public.orders_2025 PARTITION OF public.orders FOR VALUES FROM ('2025-01-01') TO ('2026-01-01');
INSERT INTO public.orders VALUES (1000, '2025-03-01');
ALTER TABLE public.items ADD COLUMN added integer;
DELETE FROM public.items WHERE id <= 100;
UPDATE billing.receipts SET total = 0;
SELECT nextval('public.tickets') FROM generate_series(1, 25);
CREATE VIEW public.later_view AS SELECT id FROM public.later_table;
CREATE FUNCTION public.later_function() RETURNS integer LANGUAGE sql AS 'SELECT 1';
CREATE TYPE public.mood AS ENUM ('calm', 'busy');
CREATE PUBLICATION later_publication FOR TABLE public.later_table;
CREATE FUNCTION public.on_ddl() RETURNS event_trigger LANGUAGE plpgsql AS 'BEGIN END';
CREATE EVENT TRIGGER later_trigger ON ddl_command_end EXECUTE FUNCTION public.on_ddl();
CREATE FOREIGN DATA WRAPPER later_wrapper;
CREATE SERVER later_server FOREIGN DATA WRAPPER later_wrapper;
SELECT lo_from_bytea(6000, 'later');
`;

/** What the copy back must make equal: the content, the objects, the sequence, the large objects, the publications. */
const FINGERPRINT = `SELECT md5(string_agg(line, E'\\n' ORDER BY line)) FROM (
  SELECT 'items ' || md5(string_agg(id || ':' || label, ',' ORDER BY id)) AS line FROM public.items
  UNION ALL SELECT 'orders ' || count(*) || ' ' || sum(id) FROM public.orders
  UNION ALL SELECT 'receipts ' || sum(total) FROM billing.receipts
  UNION ALL SELECT 'tickets ' || last_value FROM public.tickets
  UNION ALL SELECT 'class ' || n.nspname || '.' || c.relname || ' ' || c.relkind::text FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND n.nspname NOT LIKE 'pg_toast%'
  UNION ALL SELECT 'column ' || attrelid::regclass || '.' || attname FROM pg_attribute
    WHERE attrelid = 'public.items'::regclass AND attnum > 0 AND NOT attisdropped
  UNION ALL SELECT 'extension ' || extname FROM pg_extension
  UNION ALL SELECT 'schema ' || nspname FROM pg_namespace
  UNION ALL SELECT 'function ' || p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND NOT EXISTS (SELECT FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  UNION ALL SELECT 'publication ' || pubname FROM pg_publication
  UNION ALL SELECT 'event trigger ' || evtname FROM pg_event_trigger
  UNION ALL SELECT 'server ' || srvname FROM pg_foreign_server
  UNION ALL SELECT 'large object ' || oid FROM pg_largeobject_metadata
  UNION ALL SELECT 'public acl ' || coalesce(nspacl::text, '') || ' ' || pg_get_userbyid(nspowner)
    FROM pg_namespace WHERE nspname = 'public'
) AS lines`;

/** A release of pg_dump the copy back refuses, by major version, and the one from which it takes it. */
const REFUSED_DUMPS: Readonly<Record<number, { readonly release: string; readonly needed: string }>> = {
  15: { release: "15.13", needed: "15.14" },
  16: { release: "16.9", needed: "16.10" },
  17: { release: "17.5", needed: "17.6" },
};

/**
 * The task, on a database image whose pg_dump is of the release given: a stand-in that says so, found before the
 * image's own. The images of the tests are pinned at later releases, and no older one is pulled for this alone.
 */
function withDump(task: JobTask, release: string): JobTask {
  const standIn = `mkdir /tmp/older-dump
printf '#!/bin/sh\\necho "pg_dump (PostgreSQL) ${release}"\\n' >/tmp/older-dump/pg_dump
chmod 755 /tmp/older-dump/pg_dump
PATH=/tmp/older-dump:$PATH
export PATH
`;
  return { ...task, script: standIn + task.script };
}

/** Defines the copy-back suite of one major version. */
export function defineCopyBackSuite(major: number): void {
  describe(`the copy back on PostgreSQL ${String(major)}`, () => {
    let bench: Bench;
    let original: StartedTestContainer;
    let restored: StartedTestContainer;
    let originalAccess: DatabaseAccess;
    let restoredAccess: DatabaseAccess;

    async function check() {
      const task = bench.engine.copyBackCheck(restoredAccess, originalAccess, await bench.newWorkFolder("check"));
      const output = await bench.runTaskOrFail(task);
      return readCopyBackCheck([output]);
    }

    beforeAll(async () => {
      bench = await Bench.start(major);
      original = await bench.startDatabase("original");
      restored = await bench.startDatabase("restored");
      originalAccess = { host: "original", port: 5432, account: "app", password: bench.mainPassword };
      restoredAccess = { ...originalAccess, host: "restored" };
      for (const container of [original, restored]) {
        await bench.sql(container, AT_TARGET);
        await bench.sql(container, "CREATE DATABASE reports");
        await bench.sql(container, "CREATE TABLE totals (day date PRIMARY KEY, total numeric)", undefined, "reports");
        await bench.sql(container, "INSERT INTO totals VALUES ('2024-05-01', 10)", undefined, "reports");
      }
      await bench.sql(original, AFTER_TARGET);
      await bench.sql(original, "INSERT INTO totals VALUES ('2025-05-01', 20)", undefined, "reports");
    }, 600_000);

    afterAll(async () => {
      await bench.stop();
    }, 600_000);

    it("lists what it removes from each database, and the instance's settings and space, changing nothing", async () => {
      const before = await bench.sql(original, FINGERPRINT);
      const found = await check();
      expect(await bench.sql(original, FINGERPRINT)).toBe(before);
      expect(found.onlyRestored).toEqual([]);
      expect(found.onlyOriginal).toEqual([]);
      expect(found.databases.map((database) => database.name)).toEqual(["app", "postgres", "reports"]);
      for (const database of found.databases) {
        expect(database.restoredBytes).toBeGreaterThan(0);
        expect(database.originalBytes).toBeGreaterThan(0);
      }
      const names = found.removed.map((object) => `${object.kind} ${object.name}`);
      for (const expected of [
        "extension hstore",
        "schema later",
        "table later.notes",
        "table public.later_table",
        "table public.orders_2025",
        "table column public.items.added",
        "view public.later_view",
        "function public.later_function()",
        "type public.mood",
        "publication later_publication",
        "event trigger later_trigger",
        "foreign-data wrapper later_wrapper",
        "server later_server",
        "large object 6000",
      ]) {
        expect(names).toContain(expected);
      }
      // Nothing the restored database has: the copy replaces it, it does not remove it.
      expect(names).not.toContain("table public.items");
      expect(names).not.toContain("extension pg_trgm");
      expect(found.removed.every((object) => object.database === "app")).toBe(true);
      expect(found.removedCount).toBe(found.removed.length);
      expect(found.removedDigest).toMatch(/^[0-9a-f]{32}$/u);
      expect(found.sessions).toEqual([]);
      expect(found.space.freeBytes).toBeGreaterThan(0);
      expect(found.locks.available).toBeGreaterThanOrEqual(64 * 100);
      expect(found.locks.needed).toBeGreaterThan(0);
      // Activation bounds the log the agent's slot keeps: the check reads that bound and max_wal_size.
      expect(found.logBoundBytes).toBeGreaterThan(0);
      expect(found.space.neededBytes).toBeGreaterThan(Math.max(...found.databases.map((d) => d.restoredBytes)));
      // The same state, the same digest.
      expect((await check()).removedDigest).toBe(found.removedDigest);
    });

    it("names the databases that only one of the two instances has", async () => {
      await bench.sql(restored, "CREATE DATABASE only_restored");
      await bench.sql(original, "CREATE DATABASE only_original");
      try {
        const found = await check();
        expect(found.onlyRestored).toEqual(["only_restored"]);
        expect(found.onlyOriginal).toEqual(["only_original"]);
      } finally {
        await bench.sql(restored, "DROP DATABASE only_restored");
        await bench.sql(original, "DROP DATABASE only_original");
      }
    });

    const refusedDump = REFUSED_DUMPS[major];
    it.runIf(refusedDump !== undefined)(
      "blocks at the check an image whose pg_dump the copy refuses, before the person confirms anything",
      async () => {
        if (refusedDump === undefined) return;
        const task = bench.engine.copyBackCheck(restoredAccess, originalAccess, await bench.newWorkFolder("dump"));
        const found = readCopyBackCheck([await bench.runTaskOrFail(withDump(task, refusedDump.release))]);
        expect(found.outdatedTool).toEqual({ name: "pg_dump", ...refusedDump });
        expect(() => {
          requireCopyable(found);
        }).toThrow(ProcedureRefusedError);
        // The copy still refuses it, should the image change between the check and the copy.
        const before = await bench.sql(original, FINGERPRINT);
        for (const copy of bench.engine.copyBack(restoredAccess, originalAccess, {
          removedDigest: found.removedDigest,
        })) {
          const result = await bench.runTask(withDump(copy, refusedDump.release));
          expect(result.code).toBe(1);
          expect(result.output).toContain(`Refused: pg_dump (PostgreSQL) ${refusedDump.release} lets a dump run`);
        }
        expect(await bench.sql(original, FINGERPRINT)).toBe(before);
        // The image's own is not refused.
        const own = await check();
        expect(own.outdatedTool).toBeUndefined();
        requireCopyable(own);
      },
    );

    it("refuses a client still connected to the original, and objects changed since the check", async () => {
      const found = await check();
      const before = await bench.sql(original, FINGERPRINT);
      const tasks = bench.engine.copyBack(restoredAccess, originalAccess, { removedDigest: found.removedDigest });
      const client = original.exec(["psql", "-X", "-q", "-U", "app", "-d", "app", "-c", "SELECT pg_sleep(60)"], {
        env: { PGAPPNAME: "an-application" },
      });
      try {
        for (let attempt = 0; attempt < 50; attempt++) {
          if ((await check()).sessions.length > 0) break;
        }
        const seen = await check();
        expect(seen.sessions).toContainEqual(
          expect.objectContaining({ database: "app", account: "app", application: "an-application" }),
        );
        for (const task of tasks) {
          const result = await bench.runTask(task);
          expect(result.code).not.toBe(0);
          expect(result.output).toMatch(/client sessions are connected to the original/u);
        }
      } finally {
        await bench.sql(
          original,
          "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'an-application'",
        );
        await client.catch(() => undefined);
      }
      await bench.sql(original, "CREATE TABLE public.since_the_check (id integer)");
      try {
        for (const task of tasks) {
          const result = await bench.runTask(task);
          expect(result.code).not.toBe(0);
          expect(result.output).toMatch(/changed since the check/u);
        }
      } finally {
        await bench.sql(original, "DROP TABLE public.since_the_check");
      }
      expect(await bench.sql(original, FINGERPRINT)).toBe(before);
    });

    it("leaves the original intact when the copy of a database fails", async () => {
      // The restored database gains an object whose definition the original cannot load: the load fails late.
      await bench.sql(restored, "CREATE TABLE public.too_late (id integer CHECK (id > 0))");
      await bench.sql(restored, "ALTER TABLE public.too_late DROP CONSTRAINT too_late_id_check");
      await bench.sql(restored, "INSERT INTO public.too_late VALUES (-1)");
      await bench.sql(restored, "ALTER TABLE public.too_late ADD CONSTRAINT positive CHECK (id > 0) NOT VALID");
      await bench.sql(restored, "UPDATE pg_constraint SET convalidated = true WHERE conname = 'positive'");
      try {
        const found = await check();
        const before = await bench.sql(original, FINGERPRINT);
        const beforeReports = await bench.sql(original, "SELECT count(*) FROM totals", undefined, "reports");
        for (const task of bench.engine.copyBack(restoredAccess, originalAccess, {
          removedDigest: found.removedDigest,
        })) {
          const result = await bench.runTask(task);
          expect(result.code).not.toBe(0);
          expect(result.output).toMatch(/The copy back of database app failed: nothing of it was changed/u);
        }
        expect(await bench.sql(original, FINGERPRINT)).toBe(before);
        expect(await bench.sql(original, "SELECT count(*) FROM totals", undefined, "reports")).toBe(beforeReports);
      } finally {
        await bench.sql(restored, "DROP TABLE public.too_late");
      }
    });

    it("counts the locks of a copy back, and leaves the original intact when its lock table is too small", async () => {
      // An original with the least lock table PostgreSQL takes, and more tables than it holds in one transaction.
      const small = await bench.startDatabase("small-original", undefined, ["-c", "max_locks_per_transaction=10"]);
      const smallAccess = { ...originalAccess, host: "small-original" };
      const tables =
        "DO $$ BEGIN FOR i IN 1..1500 LOOP " +
        "EXECUTE format('CREATE TABLE public.t%s (id integer PRIMARY KEY, label text)', i); COMMIT; END LOOP; END $$";
      await bench.sql(small, tables);
      const found = readCopyBackCheck([
        await bench.runTaskOrFail(
          bench.engine.copyBackCheck(restoredAccess, smallAccess, await bench.newWorkFolder("small")),
        ),
      ]);
      expect(found.locks.needed).toBeGreaterThan(found.locks.available);
      const before = await bench.sql(small, "SELECT count(*) FROM pg_class WHERE relname ~ '^t[0-9]+$'");
      for (const task of bench.engine.copyBack(restoredAccess, smallAccess, { removedDigest: found.removedDigest })) {
        const result = await bench.runTask(task);
        expect(result.code).not.toBe(0);
        expect(result.output).toMatch(/raise max_locks_per_transaction in its start-up settings/u);
      }
      expect(await bench.sql(small, "SELECT count(*) FROM pg_class WHERE relname ~ '^t[0-9]+$'")).toBe(before);
    });

    /**
     * Gives a restored database and an original the same schema, the original the least lock table the check accepts
     * for it, and copies back: what the check counts covers what the copy locks. Few connections keep the lock table
     * small, so that the least the check accepts stays above the least PostgreSQL takes.
     */
    async function takesTheLeastLockTable(name: string, schema: string): Promise<StartedTestContainer> {
      const prepared = async (host: string, settings: string[] = []) => {
        const container = await bench.startDatabase(host, undefined, ["-c", "max_connections=20", ...settings]);
        await bench.sql(container, schema);
        return { container, access: { ...originalAccess, host } };
      };
      const checked = async (from: DatabaseAccess, into: DatabaseAccess, folder: string) =>
        readCopyBackCheck([
          await bench.runTaskOrFail(bench.engine.copyBackCheck(from, into, await bench.newWorkFolder(folder))),
        ]);
      const restored = (await prepared(`${name}-restored`)).access;
      const probe = await prepared(`${name}-probe`);
      const probed = await checked(restored, probe.access, `${name}-probe`);
      // The lock table has max_locks_per_transaction entries (64, or 128 from PostgreSQL 19) for each of its slots.
      const slots = probed.locks.available / Number(await bench.sql(probe.container, "SHOW max_locks_per_transaction"));
      const least = Math.ceil(probed.locks.needed / slots);
      const tight = await prepared(`${name}-tight`, ["-c", `max_locks_per_transaction=${String(least)}`]);
      const found = await checked(restored, tight.access, `${name}-tight`);
      expect(found.locks.needed).toBeLessThanOrEqual(found.locks.available);
      for (const task of bench.engine.copyBack(restored, tight.access, { removedDigest: found.removedDigest })) {
        await bench.runTaskOrFail(task);
      }
      return tight.container;
    }

    it("accepts a copy back only when the lock table holds it, for wide tables rich in constraints", async () => {
      // Removing a table locks its types, its constraints (NOT NULL among them from PostgreSQL 18) and its defaults,
      // one entry each: 300 tables of 20 columns lock some 15 000 entries for 600 relations, beyond the default lock
      // table.
      const tight = await takesTheLeastLockTable(
        "wide",
        "DO $$ BEGIN FOR i IN 1..300 LOOP EXECUTE format('CREATE TABLE public.w%s (id integer PRIMARY KEY, %s)', i, " +
          "(SELECT string_agg(format('c%s integer NOT NULL DEFAULT 0 CHECK (c%s >= 0)', j, j), ', ') " +
          "FROM generate_series(1, 20) AS j)); END LOOP; END $$",
      );
      expect(await bench.sql(tight, "SELECT count(*) FROM pg_class WHERE relname ~ '^w[0-9]+$'")).toBe("300");
    }, 600_000);

    it("accepts a copy back only when the lock table holds it, for a database of functions", async () => {
      // Loading locks each function it creates, by the ALTER FUNCTION ... OWNER TO of the dump: 9 000 functions take
      // 9 000 entries on each side, which the default lock table of PostgreSQL 19 does not hold.
      const tight = await takesTheLeastLockTable(
        "functions",
        "DO $$ BEGIN FOR i IN 1..9000 LOOP EXECUTE format('CREATE FUNCTION public.f%s(integer) RETURNS integer " +
          "LANGUAGE sql AS ''SELECT $1 + 1''', i); END LOOP; END $$",
      );
      expect(await bench.sql(tight, "SELECT count(*) FROM pg_proc WHERE proname ~ '^f[0-9]+$'")).toBe("9000");
    }, 600_000);

    it("accepts a copy back only when the lock table holds it, for constraints with comments", async () => {
      // Loading locks each object without an owner that it comments: 300 tables of 20 columns, each CHECK with a
      // comment, take 6 000 entries more than the same tables without. A transaction per table creates them.
      const tight = await takesTheLeastLockTable(
        "commented",
        "DO $$ BEGIN FOR i IN 1..300 LOOP EXECUTE format('CREATE TABLE public.w%s (id integer PRIMARY KEY, %s)', i, " +
          "(SELECT string_agg(format('c%s integer NOT NULL DEFAULT 0 CONSTRAINT w%s_c%s CHECK (c%s >= 0)', j, i, j, j), " +
          "', ') FROM generate_series(1, 20) AS j)); FOR j IN 1..20 LOOP " +
          "EXECUTE format('COMMENT ON CONSTRAINT w%s_c%s ON public.w%s IS %L', i, j, i, 'documented'); " +
          "END LOOP; COMMIT; END LOOP; END $$",
      );
      expect(await bench.sql(tight, "SELECT count(*) FROM pg_description WHERE description = 'documented'")).toBe(
        "6000",
      );
    }, 600_000);

    it("counts a lock entry for each large object it removes", async () => {
      const before = (await check()).locks.needed;
      await bench.sql(original, "SELECT lo_create(0) FROM generate_series(1, 300)");
      try {
        expect((await check()).locks.needed).toBeGreaterThanOrEqual(before + 300);
      } finally {
        await bench.sql(original, "SELECT lo_unlink(oid) FROM pg_largeobject_metadata WHERE oid NOT IN (5000, 6000)");
      }
    });

    it("makes each database of the original the restored one's equal, and keeps what lives outside them", async () => {
      await bench.sql(original, "CREATE ROLE later_role LOGIN");
      await bench.sql(original, "ALTER DATABASE app SET work_mem = '7MB'");
      const found = await check();
      expect(found.removedCount).toBeGreaterThan(0);
      for (const task of bench.engine.copyBack(restoredAccess, originalAccess, {
        removedDigest: found.removedDigest,
      })) {
        await bench.runTaskOrFail(task);
      }
      expect(await bench.sql(original, FINGERPRINT)).toBe(await bench.sql(restored, FINGERPRINT));
      expect(
        await bench.sql(original, "SELECT string_agg(day::text, ',' ORDER BY day) FROM totals", undefined, "reports"),
      ).toBe("2024-05-01");
      expect(await bench.sql(original, "SELECT count(*) FROM pg_roles WHERE rolname = 'later_role'")).toBe("1");
      expect(await bench.sql(original, "SHOW work_mem")).toBe("7MB");
      // The original stays usable: the sequence goes on from the restored value, the trigram index answers.
      expect(await bench.sql(original, "SELECT nextval('public.tickets')")).toBe("41");
      expect(await bench.sql(original, "SELECT count(*) FROM public.items WHERE label % 'item 42'")).not.toBe("0");
      // Nothing left to remove, and no setting left that marks a database copied back.
      expect((await check()).removedCount).toBe(0);
      expect(await bench.sql(original, COPIED_FROM_LEFT)).toBe("0");
    });
  });

  describe(`a copy back that stops part way, on PostgreSQL ${String(major)}`, () => {
    let bench: Bench;
    let original: StartedTestContainer;
    let restored: StartedTestContainer;
    let originalAccess: DatabaseAccess;
    let restoredAccess: DatabaseAccess;

    async function check() {
      const task = bench.engine.copyBackCheck(restoredAccess, originalAccess, await bench.newWorkFolder("check"));
      return readCopyBackCheck([await bench.runTaskOrFail(task)]);
    }

    /** What the database zeta of a side holds: its rows, its index. */
    const ZETA = `SELECT (SELECT count(*) FROM public.a) || ' ' || (SELECT count(*) FROM public.z) || ' ' ||
      (SELECT count(*) FROM pg_indexes WHERE indexname = 'a_label')`;

    beforeAll(async () => {
      bench = await Bench.start(major);
      original = await bench.startDatabase("parted-original");
      restored = await bench.startDatabase("parted-restored");
      originalAccess = { host: "parted-original", port: 5432, account: "app", password: bench.mainPassword };
      restoredAccess = { ...originalAccess, host: "parted-restored" };
      for (const [container, rows] of [
        [original, 5],
        [restored, 3_000_000],
      ] as const) {
        await bench.sql(container, "CREATE TABLE public.mark (side text)");
        await bench.sql(container, "CREATE DATABASE zeta");
        await bench.sql(container, "CREATE TABLE public.a (id integer, label text)", undefined, "zeta");
        await bench.sql(
          container,
          `INSERT INTO public.a SELECT n, 'label ' || n FROM generate_series(1, ${String(rows)}) AS n`,
          undefined,
          "zeta",
        );
        await bench.sql(container, "CREATE INDEX a_label ON public.a (label)", undefined, "zeta");
        await bench.sql(container, "CREATE TABLE public.z AS SELECT generate_series(1, 7) AS id", undefined, "zeta");
      }
      await bench.sql(restored, "INSERT INTO public.mark VALUES ('restored')");
      await bench.sql(original, "INSERT INTO public.mark VALUES ('original')");
    }, 600_000);

    afterAll(async () => {
      await bench.stop();
    }, 600_000);

    it("commits nothing of a database whose dump stops part way, and says so", async () => {
      const found = await check();
      expect(found.databases.map((database) => database.name)).toEqual(["app", "postgres", "zeta"]);
      expect(found.alreadyCopied).toEqual([]);
      const before = await bench.sql(original, ZETA, undefined, "zeta");
      // Inside the restored container, the dump's session is ended as soon as it copies the large table.
      const cutter = restored.exec([
        "sh",
        "-c",
        "for i in $(seq 1 1200); do " +
          'psql -X -q -At -U app -d zeta -c "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity ' +
          "WHERE query LIKE 'COPY public.a %'\" | grep -qx '[1-9][0-9]*' && exit 0; sleep 0.05; done; exit 1",
      ]);
      const results = [];
      for (const task of bench.engine.copyBack(restoredAccess, originalAccess, {
        removedDigest: found.removedDigest,
      })) {
        results.push(await bench.runTask(task));
      }
      expect((await cutter).exitCode, "the dump's session was ended").toBe(0);
      for (const result of results) {
        expect(result.code).toBe(1);
        expect(result.output).toMatch(/Database app copied back\./u);
        expect(result.output).toMatch(/The copy back of database zeta failed: nothing of it was changed/u);
      }
      expect(await bench.sql(original, ZETA, undefined, "zeta")).toBe(before);
      expect(before).toBe("5 7 1");
      // The databases before it hold their copy.
      expect(await bench.sql(original, "SELECT string_agg(side, ',') FROM public.mark")).toBe("restored");
    });

    it("resumes with a new check: the databases already copied back are left, the others copied", async () => {
      // A row written in a database already copied back stays: its objects are compared, never its rows.
      await bench.sql(original, "INSERT INTO public.mark VALUES ('since')");
      const found = await check();
      expect(found.alreadyCopied).toEqual(["app", "postgres"]);
      expect(found.databases.map((database) => database.name)).toEqual(["app", "postgres", "zeta"]);
      expect(found.missingRoles).toEqual([]);
      // The digest of a copy back that skips them is not the one of a copy back that copies them again.
      expect(found.copyAgainDigest).not.toBe(found.removedDigest);
      for (const task of bench.engine.copyBack(restoredAccess, originalAccess, {
        removedDigest: found.removedDigest,
        copyAgain: true,
      })) {
        const result = await bench.runTask(task);
        expect(result.code).toBe(1);
        expect(result.output).toMatch(/changed since the check/u);
      }
      for (const task of bench.engine.copyBack(restoredAccess, originalAccess, {
        removedDigest: found.removedDigest,
      })) {
        const output = await bench.runTaskOrFail(task);
        expect(output).toMatch(/Database app was already copied back from this restored database: left as it is\./u);
        expect(output).toMatch(/Database zeta copied back\./u);
      }
      expect(await bench.sql(original, ZETA, undefined, "zeta")).toBe("3000000 7 1");
      expect(await bench.sql(original, "SELECT string_agg(side, ',' ORDER BY side) FROM public.mark")).toBe(
        "restored,since",
      );
      expect(await bench.sql(original, COPIED_FROM_LEFT)).toBe("0");
      // Once every database holds its copy, none is marked any more: a later copy back copies them all again.
      expect((await check()).alreadyCopied).toEqual([]);
    });

    it("copies a database already copied back again when asked, what was written since replaced", async () => {
      await bench.sql(original, "ALTER DATABASE app SET pitrus.copied_from = 'parted-restored'");
      const found = await check();
      expect(found.alreadyCopied).toEqual(["app"]);
      for (const task of bench.engine.copyBack(restoredAccess, originalAccess, {
        removedDigest: found.copyAgainDigest,
        copyAgain: true,
      })) {
        const output = await bench.runTaskOrFail(task);
        expect(output).toMatch(/Database app copied back\./u);
        expect(output).not.toMatch(/left as it is/u);
      }
      expect(await bench.sql(original, "SELECT string_agg(side, ',') FROM public.mark")).toBe("restored");
      expect(await bench.sql(original, COPIED_FROM_LEFT)).toBe("0");
    });

    it("removes, when a copy back is abandoned, what it kept to resume by, and only its own", async () => {
      await bench.sql(original, "ALTER DATABASE app SET pitrus.copied_from = 'parted-restored'");
      await bench.sql(original, "ALTER DATABASE zeta SET pitrus.copied_from = 'another-restored'");
      try {
        for (const task of bench.engine.copyBackMarksCleared("parted-restored", originalAccess)) {
          expect(await bench.runTaskOrFail(task)).toMatch(/Database app: the setting of the copy back removed\./u);
        }
        expect(await bench.sql(original, COPIED_FROM_LEFT)).toBe("1");
        expect((await check()).alreadyCopied).toEqual([]);
        // Run again, it finds nothing left to do.
        for (const task of bench.engine.copyBackMarksCleared("parted-restored", originalAccess)) {
          expect(await bench.runTaskOrFail(task)).not.toMatch(/removed/u);
        }
      } finally {
        await bench.sql(original, "ALTER DATABASE zeta RESET pitrus.copied_from");
      }
    });
  });

  describe(`a copy back with large objects, on PostgreSQL ${String(major)}`, () => {
    let bench: Bench;
    let original: StartedTestContainer;
    let restored: StartedTestContainer;
    let originalAccess: DatabaseAccess;
    let restoredAccess: DatabaseAccess;

    async function check() {
      const task = bench.engine.copyBackCheck(restoredAccess, originalAccess, await bench.newWorkFolder("check"));
      return readCopyBackCheck([await bench.runTaskOrFail(task)]);
    }

    /** The rows of public.t, those the original wrote, its indexes, its large objects and their content. */
    const STATE = `SELECT (SELECT count(*) FROM public.t) || ' ' ||
      (SELECT count(*) FROM public.t WHERE side = 'original') || ' ' ||
      (SELECT count(*) FROM pg_indexes WHERE tablename = 't') || ' ' ||
      (SELECT string_agg(oid || '=' || convert_from(lo_get(oid), 'UTF8'), ',' ORDER BY oid)
         FROM pg_largeobject_metadata)`;

    beforeAll(async () => {
      bench = await Bench.start(major);
      original = await bench.startDatabase("lo-original");
      restored = await bench.startDatabase("lo-restored");
      originalAccess = { host: "lo-original", port: 5432, account: "app", password: bench.mainPassword };
      restoredAccess = { ...originalAccess, host: "lo-restored" };
      for (const [container, side, rows] of [
        [original, "original", 100],
        [restored, "restored", 2_000_000],
      ] as const) {
        await bench.sql(container, "CREATE TABLE public.t (id integer PRIMARY KEY, side text NOT NULL)");
        await bench.sql(container, "CREATE INDEX t_side ON public.t (side, id)");
        await bench.sql(
          container,
          `INSERT INTO public.t SELECT n, '${side}' FROM generate_series(1, ${String(rows)}) AS n`,
        );
        await bench.sql(container, `SELECT lo_from_bytea(7000, '${side}')`);
      }
    }, 600_000);

    afterAll(async () => {
      await bench.stop();
    }, 600_000);

    it("refuses at the check, and leaves the original intact at the copy, a role the original does not have", async () => {
      // A role dropped after the target: the restored database still grants to it, and the original no longer has it.
      await bench.sql(restored, "CREATE ROLE gone");
      await bench.sql(restored, "GRANT SELECT ON public.t TO gone");
      try {
        const found = await check();
        expect(found.missingRoles).toEqual(["gone"]);
        const before = await bench.sql(original, STATE);
        expect(before).toBe("100 100 2 7000=original");
        for (const task of bench.engine.copyBack(restoredAccess, originalAccess, {
          removedDigest: found.removedDigest,
        })) {
          const result = await bench.runTask(task);
          expect(result.code).toBe(1);
          expect(result.output).toMatch(/The copy back of database app failed: nothing of it was changed/u);
        }
        expect(await bench.sql(original, STATE)).toBe(before);
        expect(await bench.sql(original, COPIED_FROM_LEFT)).toBe("0");
      } finally {
        await bench.sql(restored, "REVOKE SELECT ON public.t FROM gone");
        await bench.sql(restored, "DROP ROLE gone");
      }
    });

    it("leaves the original intact when its load is cut after the large objects, and says what it knows", async () => {
      // The load's session is ended as it builds an index, after the data and the large objects: a plain dump would have
      // committed them with its own COMMIT. The index calls a function that ends the session it runs in, if the large
      // object of the restored database is loaded there. No session watches the load from the original: the copy
      // refuses any client connected to it, the test's included. The function gets that body once the index is built on
      // the restored database, whose own sessions it must not end.
      const cut = (body: string) =>
        bench.sql(
          restored,
          "CREATE OR REPLACE FUNCTION public.cut(id integer) RETURNS integer IMMUTABLE LANGUAGE plpgsql " +
            `AS $$ BEGIN ${body} RETURN id; END $$`,
        );
      await cut("");
      await bench.sql(restored, "CREATE INDEX t_cut ON public.t (public.cut(id)) WHERE id = 1");
      await cut(
        "IF convert_from(lo_get(7000), 'UTF8') = 'restored' THEN " +
          "PERFORM pg_terminate_backend(pg_backend_pid()); END IF;",
      );
      try {
        const found = await check();
        expect(found.missingRoles).toEqual([]);
        const before = await bench.sql(original, STATE);
        const results = [];
        for (const task of bench.engine.copyBack(restoredAccess, originalAccess, {
          removedDigest: found.removedDigest,
        })) {
          results.push(await bench.runTask(task));
        }
        for (const result of results) {
          expect(result.output, "the load's session was ended").toMatch(
            /terminating connection due to administrator command/u,
          );
          expect([1, 3]).toContain(result.code);
          expect(result.output).toMatch(
            result.code === 1 ? /nothing of it was changed/u : /whether it was applied is unknown/u,
          );
        }
        expect(await bench.sql(original, STATE)).toBe(before);
        // The new check says the copy back never committed: nothing is marked copied back.
        expect((await check()).alreadyCopied).toEqual([]);
      } finally {
        await bench.sql(restored, "DROP INDEX public.t_cut");
        await bench.sql(restored, "DROP FUNCTION public.cut(integer)");
      }
    });

    it("copies the large objects back with the rest, in the same transaction", async () => {
      const found = await check();
      for (const task of bench.engine.copyBack(restoredAccess, originalAccess, {
        removedDigest: found.removedDigest,
      })) {
        await bench.runTaskOrFail(task);
      }
      expect(await bench.sql(original, STATE)).toBe("2000000 0 2 7000=restored");
      expect(await bench.sql(original, COPIED_FROM_LEFT)).toBe("0");
    });
  });
}

/** How many databases keep the setting a copy back sets while it runs. */
const COPIED_FROM_LEFT =
  "SELECT count(*) FROM pg_db_role_setting, unnest(setconfig) AS c WHERE c LIKE 'pitrus.copied_from=%'";
