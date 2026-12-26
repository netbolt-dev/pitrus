import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { drizzle } from "drizzle-orm/node-sqlite";
import { migrate } from "drizzle-orm/node-sqlite/migrator";
import { getTableConfig, type SQLiteTable } from "drizzle-orm/sqlite-core";
import { describe, expect, it, onTestFinished } from "vitest";

import { MIGRATIONS_FOLDER, openDatabase } from "./database.js";
import * as schema from "./schema.js";

describe("the database", () => {
  it("has, once migrated, every table and column of the schema: a schema change without a migration fails", () => {
    const database = openDatabase(":memory:");
    const tables = Object.values(schema) as SQLiteTable[];
    for (const table of tables) {
      const { name, columns } = getTableConfig(table);
      const actual = database.$client
        .prepare(`SELECT name FROM pragma_table_info(?) ORDER BY name`)
        .all(name)
        .map((row) => row.name);
      expect(actual, name).toEqual(columns.map((column) => column.name).sort());
    }
    const actualTables = database.$client
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '%migrations%'`,
      )
      .all()
      .map((row) => row.name);
    expect(actualTables.sort()).toEqual(tables.map((table) => getTableConfig(table).name).sort());
    database.$client.close();
  });

  it("leaves an account made before the passwords as it was, with its passkey and its session", () => {
    // The tool data of the version before (docs/adr/0057): the migrations that came before the passwords, alone.
    const folder = mkdtempSync(join(tmpdir(), "pitrus-database-"));
    onTestFinished(() => {
      rmSync(folder, { recursive: true });
    });
    const earlier = readdirSync(MIGRATIONS_FOLDER).filter((name) => name < "20261226121534_passwords");
    for (const name of earlier)
      cpSync(join(MIGRATIONS_FOLDER, name), join(folder, "drizzle", name), { recursive: true });
    const file = join(folder, "tool.db");
    const before = new DatabaseSync(file);
    migrate(drizzle({ client: before }), { migrationsFolder: join(folder, "drizzle") });
    before.exec(`
      INSERT INTO accounts (id, name, role, user_handle, created_at) VALUES ('ada', 'Ada', 'administrator', 'h', 'then');
      INSERT INTO accounts (id, name, role, user_handle, created_at) VALUES ('ada-2', 'ADA', 'administrator', 'i', 'then');
      INSERT INTO passkeys (id, account_id, public_key, counter, transports, created_at) VALUES ('p', 'ada', x'00', 0, '[]', 'then');
      INSERT INTO sessions (token_hash, account_id, method, created_at, last_seen_at, expires_at) VALUES ('s', 'ada', 'passkey', 'then', 'then', 'later');
      INSERT INTO installation (id, installation_id, created_at) VALUES (1, 'installation-one', 'then');
    `);
    const all = (client: DatabaseSync) =>
      ["accounts", "passkeys", "sessions"].map((table) => client.prepare(`SELECT * FROM ${table}`).all());
    const kept = all(before);
    before.close();

    const after = openDatabase(file);
    // Where a passkey was made is noted since the lost access (docs/adr/0057): unknown for those made before.
    const [accounts, passkeys = [], sessions] = kept;
    expect(all(after.$client)).toEqual([accounts, passkeys.map((row) => ({ ...row, device: null })), sessions]);
    // Two accounts of the same name stay: only a password asks for a name of its own.
    expect(after.$client.prepare("SELECT count(*) AS count FROM passwords").get()).toEqual({ count: 0 });
    expect(after.$client.prepare("SELECT installation_id, name_secret FROM installation").get()).toEqual({
      installation_id: "installation-one",
      name_secret: null,
    });
    after.$client.close();
  });

  it("enforces foreign keys", () => {
    const database = openDatabase(":memory:");
    expect(() => {
      database.$client.exec(
        "INSERT INTO sessions (token_hash, account_id, method, created_at, last_seen_at, expires_at) VALUES ('hash', 'no-such-account', 'passkey', 'now', 'now', 'later')",
      );
    }).toThrow(/FOREIGN KEY/u);
    database.$client.close();
  });

  it("keeps one agent per server, and one protection per database, among those still in use", () => {
    const database = openDatabase(":memory:");
    const agent = (id: string, state: string) => {
      database.$client.exec(
        `INSERT INTO agents (id, resource_name, server_ref, server_name, place_ref, verifying_key, image, heartbeat_url, state, created_at, updated_at) VALUES ('${id}', 'pitrus-agent', 'server-1', 'server', NULL, 'key', 'image', NULL, '${state}', 'now', 'now')`,
      );
    };
    agent("agent-1", "installed");
    expect(() => {
      agent("agent-2", "installing");
    }).toThrow(/UNIQUE/u);
    database.$client.exec("UPDATE agents SET state = 'retired' WHERE id = 'agent-1'");
    agent("agent-2", "installing");

    const protection = (id: string, state: string) => {
      database.$client.exec(
        `INSERT INTO protected_databases (id, agent_id, platform_ref, name, engine, version, host, port, replication_user, password_generation, state, created_at, updated_at) VALUES ('${id}', 'agent-2', 'database-ref', 'orders', 'postgresql', '17', 'orders', 5432, 'pitrus', 1, '${state}', 'now', 'now')`,
      );
    };
    protection("orders-1", "protected");
    expect(() => {
      protection("orders-2", "activating");
    }).toThrow(/UNIQUE/u);
    database.$client.exec("UPDATE protected_databases SET state = 'abandoned' WHERE id = 'orders-1'");
    protection("orders-2", "activating");
    // An agent with protected databases is never deleted with them.
    expect(() => {
      database.$client.exec("DELETE FROM agents WHERE id = 'agent-2'");
    }).toThrow(/FOREIGN KEY/u);
    database.$client.close();
  });
});
