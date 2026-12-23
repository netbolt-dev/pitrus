// The tool data as a file, for its backups (docs/adr/0032): a consistent copy taken by `VACUUM INTO`, into a private
// folder next to the tool data, readable by its owner only; the copy kept before an upgrade; and the migrations a copy
// holds, which say which version of Pitrus can read it.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { MIGRATIONS_FOLDER } from "../database/database.js";

/** The copy of the tool data kept as it was before an upgrade migrates it, until it is stored. */
export const BEFORE_UPGRADE_FILE = "before-upgrade.sqlite";

let memoryFolder: string | undefined;

/**
 * The private folder of the backups: `tool-backup/` next to the tool data, mode 0700, or a folder of the system's
 * temporary files for a tool data in memory (the tests).
 */
export function privateFolder(databasePath: string): string {
  if (databasePath === ":memory:") {
    memoryFolder ??= mkdtempSync(join(tmpdir(), "pitrus-tool-backup-"));
    return memoryFolder;
  }
  const folder = join(dirname(databasePath), "tool-backup");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  chmodSync(folder, 0o700);
  return folder;
}

/** The copies in clear that a backup or a restore makes for its own time, and deletes when it ends. */
const LEFT_COPY = /^(?:snapshot|restore)-[\w.-]*\.sqlite(?:-wal|-shm|-journal)?$/u;

/**
 * Deletes the copies in clear that a backup or a restore cut short by a crash left in the private folder: each holds
 * the whole tool data, secrets included. The copy kept before an upgrade stays, until it is stored.
 *
 * @returns The names of the files deleted.
 */
export function removeLeftCopies(folder: string): string[] {
  const left = readdirSync(folder).filter((name) => LEFT_COPY.test(name));
  for (const name of left) rmSync(join(folder, name), { force: true });
  return left;
}

/** The names of the migrations this version of Pitrus knows, in order. */
export function knownMigrations(): string[] {
  return readdirSync(MIGRATIONS_FOLDER, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(MIGRATIONS_FOLDER, entry.name, "migration.sql")))
    .map((entry) => entry.name)
    .sort();
}

/** The names of the migrations a tool data holds, in order; none for a file never migrated. */
export function appliedMigrations(client: DatabaseSync, schema = "main"): string[] {
  const table = client
    .prepare(`SELECT name FROM ${schema}.sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'`)
    .get();
  if (table === undefined) return [];
  return client
    .prepare(`SELECT name FROM ${schema}.__drizzle_migrations ORDER BY id`)
    .all()
    .map((row) => String(row.name));
}

/** The name of the latest migration of a tool data: the version of its layout a backup records. */
export function latestMigration(client: DatabaseSync): string {
  return appliedMigrations(client).at(-1) ?? "none";
}

/**
 * Copies the tool data, as it is at one moment, into a new file of the folder, readable by its owner only.
 *
 * @returns The path of the copy, which the caller deletes.
 */
export function snapshot(client: DatabaseSync, folder: string, name = `snapshot-${String(process.pid)}`): string {
  const path = join(folder, `${name}-${String(Date.now())}.sqlite`);
  rmSync(path, { force: true });
  client.prepare("VACUUM INTO ?").run(path);
  chmodSync(path, 0o600);
  return path;
}

/**
 * Before the server migrates a tool data that holds migrations already, keeps a copy of it as it is, for the backup
 * made before an upgrade (docs/adr/0032). A copy kept before, not stored yet, stays: it is the older one.
 */
export function keepBeforeUpgrade(databasePath: string): void {
  if (databasePath === ":memory:" || !existsSync(databasePath)) return;
  const client = new DatabaseSync(databasePath);
  try {
    const applied = appliedMigrations(client);
    if (applied.length === 0) return;
    const known = new Set(applied);
    if (knownMigrations().every((name) => known.has(name))) return;
    const folder = privateFolder(databasePath);
    const target = join(folder, BEFORE_UPGRADE_FILE);
    if (existsSync(target)) return;
    const path = snapshot(client, folder, "before-upgrade");
    rmSync(target, { force: true });
    // Renamed in place once whole, within one folder: a copy cut short never passes for one.
    renameSync(path, target);
  } finally {
    client.close();
  }
}
