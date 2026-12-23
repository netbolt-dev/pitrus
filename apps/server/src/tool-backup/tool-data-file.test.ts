import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { openDatabase } from "../database/database.js";
import {
  appliedMigrations,
  BEFORE_UPGRADE_FILE,
  keepBeforeUpgrade,
  knownMigrations,
  removeLeftCopies,
} from "./tool-data-file.js";

// The copy of the tool data kept before an upgrade migrates it (docs/adr/0032), on a SQLite file of a temporary folder.

let folder: string;
let path: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "pitrus-tool-data-"));
  path = join(folder, "data", "pitrus.sqlite");
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

/** A tool data of the previous version: every migration but the last. */
function previousVersion(): void {
  const database = openDatabase(path);
  const last = knownMigrations().at(-1);
  database.$client.prepare("DELETE FROM __drizzle_migrations WHERE name = ?").run(last ?? "");
  database.$client.close();
}

const kept = () => join(folder, "data", "tool-backup", BEFORE_UPGRADE_FILE);

describe("the copy kept before an upgrade", () => {
  it("is made when migrations are pending, readable by its owner only, and kept until it is stored", () => {
    previousVersion();
    keepBeforeUpgrade(path);
    expect(existsSync(kept())).toBe(true);
    expect(statSync(kept()).mode & 0o777).toBe(0o600);
    expect(statSync(join(folder, "data", "tool-backup")).mode & 0o777).toBe(0o700);
    const copy = new DatabaseSync(kept(), { readOnly: true });
    expect(appliedMigrations(copy)).toEqual(knownMigrations().slice(0, -1));
    copy.close();

    // A second start before the copy was stored keeps the older copy.
    const first = statSync(kept()).mtimeMs;
    keepBeforeUpgrade(path);
    expect(statSync(kept()).mtimeMs).toBe(first);
  });

  it("is not made for a tool data up to date, or for a new installation", () => {
    keepBeforeUpgrade(path);
    expect(existsSync(kept())).toBe(false);
    openDatabase(path).$client.close();
    keepBeforeUpgrade(path);
    expect(existsSync(kept())).toBe(false);
  });
});

describe("the copies left by a crash", () => {
  it("are deleted, the copy kept before an upgrade and anything else left as they are", () => {
    const tool = join(folder, "tool-backup");
    mkdirSync(tool);
    const left = [
      "snapshot-1234-1766224800000.sqlite",
      "snapshot-1234-1766224800000.sqlite-wal",
      "restore-1766224800000.sqlite",
      "restore-1766224800000.sqlite-journal",
    ];
    const kept = [BEFORE_UPGRADE_FILE, "notes.txt", "snapshot.txt"];
    for (const name of [...left, ...kept]) writeFileSync(join(tool, name), "tool data");
    expect(removeLeftCopies(tool).sort()).toEqual([...left].sort());
    expect(readdirSync(tool).sort()).toEqual([...kept].sort());
  });
});
