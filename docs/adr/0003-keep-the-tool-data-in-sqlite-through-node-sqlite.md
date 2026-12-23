# 0003. Keep the tool data in SQLite, through the SQLite module of Node.js and Drizzle 1.0

- Status: accepted
- Date: 2026-12-19

## Context

The interface keeps its own data (accounts, passkeys, recovery codes, sessions, invitations, audit log, and later
sealed keys and settings) in a single SQLite file, accessed through Drizzle (specification, section 4.6): no service
to add to the template, and the tool backs itself up by copying one encrypted file.

Two drivers run SQLite in Node.js 26:

- **`node:sqlite`**, built into Node.js. Node.js 26.15.1 opens it without a flag or a warning, on SQLite 3.54.1.
- **`better-sqlite3`** 13.2.0, which compiles native code: its install script downloads a prebuilt binary for the
  version of Node.js, or builds one with a C++ toolchain. The repository refuses install scripts unless they are
  allowed one by one (`strictDepBuilds`).

What Drizzle supports, checked on the npm registry on 2026-12-19:

- **Drizzle ORM 0.45.4**, the latest stable version (2026-10-08), has drivers for `better-sqlite3`, `bun:sqlite`,
  `expo-sqlite`, `op-sqlite`, Durable Objects and a proxy, but not `node:sqlite`.
- **Drizzle ORM 1.0.0-rc.6** (2026-11-20), the sixth release candidate of 1.0 since April 2026, adds a
  `drizzle-orm/node-sqlite` driver, synchronous like `better-sqlite3`, with its migrator. drizzle-kit 1.0.0-rc.6
  generates the migrations. Version 1.0 also changes the layout of the migrations folder, which a project on 0.x
  converts with `drizzle-kit up`.

## Decision

The server opens the tool data with `node:sqlite` (`DatabaseSync`), through `drizzle-orm/node-sqlite` of Drizzle ORM
1.0.0-rc.6, pinned exactly with drizzle-kit 1.0.0-rc.6.

- The schema is `apps/server/src/database/schema.ts`. `pnpm --filter @pitrus/server db:generate` writes each change as
  a migration in `apps/server/drizzle/`, which the server applies when it opens the file. A test fails when the
  migrated database lacks a table or a column of the schema.
- The file is created readable by its owner only (0600, in a folder in 0700), with foreign keys on, the WAL journal
  of SQLite and a busy timeout.
- Times are ISO 8601 strings in UTC, which sort in time order.
- The driver is synchronous: a transaction runs without yielding to the event loop, so two requests never interleave
  inside it.

## Consequences

- No native code and no install script: nothing to compile in the image, nothing tied to the ABI of a version of
  Node.js, nothing downloaded at install time.
- Pitrus depends on a release candidate of Drizzle until 1.0 is out. Each new candidate is read before it is taken:
  a change of the query builder or of the migrations format shows in the type checker or in the migration test. The
  version moves to 1.0.0 as soon as it is published.
- Starting on the 1.0 layout of migrations spares a conversion from 0.x later.
- `node:sqlite` follows the version of SQLite that Node.js embeds; a security fix of SQLite arrives with a Node.js
  update.

## Alternatives considered

- **Drizzle 0.45 with `better-sqlite3`**: stable, but native code, an install script to allow, a binary downloaded
  or compiled for each version of Node.js and each image, and a conversion of the migrations folder when moving to
  Drizzle 1.0.
- **Drizzle 0.45 with its SQLite proxy over `node:sqlite`**: stable and without native code, but asynchronous, with
  transactions the proxy does not carry, and a hand-written bridge to maintain.
- **`node:sqlite` without Drizzle**: one dependency less, but hand-written queries and migrations, against the
  decision of section 4.6.
