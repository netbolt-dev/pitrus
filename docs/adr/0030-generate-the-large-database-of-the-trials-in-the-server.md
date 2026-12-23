# 0030. Generate the large database of the trials in the server, from a fixed seed, sized by the free space

- Status: accepted
- Date: 2026-12-20

## Context

Two risks of the specification (section 4.7) need a database of a real size: copying back a large database in one
transaction (duration, locks, log produced and held by the agent's slot, disk), and the duration and disk of a restore.
Step S12 measures both, step S23 runs its whole suite on the same database (the plan of v1). Lock V4 was decided on
2026-12-18: a generated database, without any real data, named `shared-` so that it is kept between steps.

The database must be:

- made through Dokploy only, like everything on the test server: no file, script or container of our own there;
- the same on every run, so that two measures, or the measures of two steps, compare;
- made of what a copy back and a restore meet in a real database, not only of rows: partitions, foreign keys, indexes
  of several kinds, an extension, objects that `pg_dump` writes in their own way, data that compresses and data that
  does not;
- as large as the test server allows, since the measures are made there, and the server is shared with the other
  steps. The test server has 4 cores and 8 GiB (ADR 0019); its free disk is read by the probe below.

What was tried, on 2026-12-20, on an Apple M1 Pro with Docker, PostgreSQL 18:

- 1 GiB generated in 114 seconds from an empty database (142 days of activity, 68 relations), its tables and indexes
  built as the rows come;
- the same seed with a target of 1 GiB and of 100 MiB gave the same rows over the days they share (digests of the
  orders and receipts of the first five days);
- a run that found the database finished, or stopped mid-way, went on from the last day committed;
- the plain dump of the 1 GiB database is 1.0 GB, 459 MB through `gzip -1`: about 2.2 to 1;
- the compose files of the probe and of the generator ran as written under Docker Compose 5.5: the SQL carried by
  `configs`, the password by the environment, the data volume of a running database read-only by the probe.

## Decision

**The database.** `shared-large-pg18`, PostgreSQL 18 on the official `postgres:18` image, in the test project, its
database and main account `app`. It is created with the owner's key, as the person's own database, and given to the
member, whose other access (the prototype's project among it) is kept. The global setup of the tools leaves `shared-`
services, and gives the member back the services it had: a trial that uses the database gives it to the member again
first (`ensureLargeDatabase`). At the end of S12, the database stays, deactivated, its activation arguments removed.

**Its size.** X = min(10 GiB, (free - 20 GB) / 4), rounded down to a mebibyte, and 5 GiB at least; under 5 GiB the
tool refuses and says what the server needs (41.5 GB free). The factor 4 is the peak of a trial: the original, its
restored copy, the copy back (the old files of a table are freed at the commit only), and the log and work volumes.
The measures made on it are extrapolated linearly to other sizes, which the ADR of the measures (0029) says with each
figure.

**How it is generated.** A job on the database's image, on Dokploy's network, runs psql with the generator's SQL
(`apps/live/src/large-database-sql.ts`), carried in the compose file (`configs`), the main password in the service's
environment only:

- the schema of a restaurant software: restaurants and their menus (fixed), customers, orders and their lines
  partitioned by month with foreign keys between the partitioned tables, reservations with an identity column,
  receipts in a second schema `billing` with a sequence; btree, GIN (`jsonb_path_ops`) and trigram indexes, the
  extension `pg_trgm`, a view, a materialized view and a function;
- one day of activity per transaction (6,000 orders, 1 to 6 lines each, 400 new customers, 300 reservations, a receipt
  for 15 % of the orders), until `pg_database_size` reaches the target, or after ten years of days;
- every value from `hashint8extended` of the row's key and the seed (`20261220`), never from `random()`, so that the
  same seed gives the same rows in any order of evaluation, and the rows of a day do not depend on the target;
- text and jsonb that compress well, receipts of 2,560 bytes of digests that do not, stored apart (TOAST): about a
  third of the database;
- a table `pitrus_generator` keeps the version of the generator, the seed, the target, the days done and the end:
  a run goes on from the last day committed, keeps the target and seed the database started with, and refuses a
  database made by another version of the generator;
- once the target is reached: sequences set, the materialized view refreshed, `VACUUM (ANALYZE)`, `CHECKPOINT`, and one
  line `pitrus-large bytes=... target=... days=... seed=... relations=...` for the tool.

**The probe of disk space.** A compose service on the same image, as root, reads with `df` the file system of a
small volume of its own, which is the file system of Docker's volumes, and with `du` the volumes it is given,
mounted read-only: `pitrus-space host <cores> <memory>`, `pitrus-space disk <epoch> <total> <used> <available>`,
`pitrus-space volume <epoch> <label> <bytes>`. Run once, it sizes the database; run with a period, it samples during
a measure until it is deleted.

**The commands.** `pnpm --filter @pitrus/live large-database` reads the free space, prints the size the rule gives,
creates the database if it is not there, and generates it to its target or goes on with an earlier run. A command of
its own read the free space once, `space`; it was dropped for `capacity` (step S27), which reads the disk of the
server with its processors and memory. The probe stays, for the measures that sample the disk.

## Consequences

- The database is the same, row for row, wherever and whenever it is generated with the same seed and the same
  version of the generator; a change of the generator raises its version, and a database of the old one is made anew.
- Its size depends on the server's free space on the day it was created, at most 10 GiB: the measures of S12 say which
  size they were made on, and how they extrapolate.
- On the test server, generating it is expected to take about an hour for 10 GiB; it holds its size on the server's
  disk for as long as it is kept, which the rule's margin of 20 GB leaves room for.
- The shape of the data is a guess at a real database, not a copy of one: what a real database has and this one does
  not (large objects, many schemas, thousands of partitions, unlogged tables) is not measured, and the measures say so.
- Rows are not realistic in their figures (prices, times): nothing is measured on their meaning.
- The probe reads the data folder of a running database as root, read-only: it is a tool of the trials only, never a
  job of the product.

## Alternatives considered

- **A copy of a real staging database.** Real data, but personal data of a business on a test server and in a test
  bucket, and a database that changes between runs. Set aside by the decision of V4.
- **`pgbench -i`.** In every image and fast, but four tables without partitions, TOAST, jsonb or a second schema: a copy
  back of it says little of a real one.
- **Rows from `random()` with `setseed`.** Reproducible only in one order of evaluation, which a plan, a parallel
  worker or a resumed run may change.
- **Generating in the machine and loading a dump.** Several gigabytes would leave the machine for the server, and the
  load would need a job anyway.
- **Indexes built after the rows.** Faster, but a resumed run would rebuild them, and a real database's indexes grow
  with its rows.
- **A fixed size.** The server is shared and its disk is not ours to fill: the size follows what it can hold.
