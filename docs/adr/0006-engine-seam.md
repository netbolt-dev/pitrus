# 0006. Shape the engine seam around a log, backups and a restore in phases

- Status: accepted
- Date: 2026-12-19
- See also: [0010](0010-restore-window-schedule-and-retention.md), which replaces the bound of the restore window by the times of receipt with `changes`, set on the database's clock
- Amended: 2026-12-19, the seam groups versions into families and tells of lost log (see "Amendment" below)
- Amended: 2026-12-28, the engine cuts the current segment into pieces (see "Amendment of 2026-12-28" below)

## Context

The engine seam hides from the core the database software a protected database runs (specification, section 4.8):
activation, backups, log capture, reconstruction up to a time, verification, versions and tools. v1 has one
implementation, PostgreSQL 15 to 19. Section 4.8 names three constraints that other engines already put on the seam,
as leads to check before the interface is written:

1. a backup is not always physical, nor taken remotely;
2. a restore may reload a started database instead of preparing its storage;
3. activation may change the nature of the database.

This record checks them on paper against MySQL, MariaDB and MongoDB, on primary sources, and designs the seam so
that each of them fits. Nothing was installed or run for the other engines.

Sources, read on 2026-12-18:

- **PostgreSQL**: what the prototype ran on a test Dokploy (`prototype/compose/*.sh`, `prototype/src/02-prepare-sources.ts`,
  `prototype/src/04-restore.ts`), recorded in sections 4.5 and 5.5 of the specification. "Verified" means run there.
- **MySQL**: the reference manual 8.4 (`https://dev.mysql.com/doc/refman/8.4/en/`, written `M:` below), which
  matches 8.0 and 9.7 on the pages cited.
- **MariaDB**: the server documentation (`https://mariadb.com/docs/server/`, written `D:`), which covers 10.11 to 11.8
  with version notes, and the official image (`https://github.com/MariaDB/mariadb-docker`, `11.8/Dockerfile`).
- **MongoDB Community**: the manual 7.0 (`https://www.mongodb.com/docs/v7.0/`, written `G:`) and the Database Tools
  documentation (`https://www.mongodb.com/docs/database-tools/`, written `T:`); the source of `mongodb/mongo` (branch
  `v8.0` at `bbf6fda5dee0`, and `master` at `5a0938d0202a`; the key file test cited below is on the `v6.0`, `v7.0`
  and `v8.0` branches), `mongodb/mongo-tools` (`master` at `9f32a70b829e`) and `docker-library/mongo`
  (`81c08853947d`).
- **Dokploy v0.31.12** (commit `62552c32d3f7`), for how it runs MongoDB:
  `packages/server/src/utils/databases/mongo.ts`, and its `openapi.json` for the `mysql.*`, `mariadb.*` and `mongo.*`
  routes, which take `args` and file mounts like `postgres.*`.

### What each engine offers

**Log capture.**

- PostgreSQL: `pg_receivewal` over a replication slot, which keeps the log on the server until the agent has
  received it, bounded by `max_slot_wal_keep_size` (verified).
- MySQL: `mysqlbinlog --read-from-remote-server --raw --stop-never --connection-server-id=N` copies the binary log
  files as they are written (`M:mysqlbinlog-backup.html`). It "does not automatically reconnect" after a lost
  connection or a server restart (same page): the agent restarts it from the last file. Files rotate at server start,
  `FLUSH BINARY LOGS`, or `max_binlog_size` (1 GiB by default; `M:binary-log.html`), so the current file plays the
  part of PostgreSQL's partial segment. Nothing holds the log for a reader: files expire by time only
  (`binlog_expire_logs_seconds`, 30 days by default; `M:purge-binary-logs.html`).
- MariaDB: `mariadb-binlog --read-from-remote-server --raw --stop-never`
  (`D:clients-and-utilities/logging-tools/mariadb-binlog/mariadb-binlog-options`), which writes each event to disk as
  it comes since MDEV-14608, fixed in 10.6.8 and in the later series. Its default retention never purges. From 11.4,
  automatic purges, by age or by `max_binlog_total_size`, refuse to delete a file until
  `slave_connections_needed_for_purge` replicas have read it, and that variable is 1 by default
  (`D:server-management/server-monitoring-logs/binary-log/using-and-maintaining-the-binary-log`): without a connected
  replica, nothing is purged automatically. Whether a `mariadb-binlog` connection counts as a replica is not
  documented.
- MongoDB: the oplog exists only on a replica set member, as a capped collection (`G:core/replica-set-oplog/`). No
  official tool archives it continuously: `mongodump --oplog` only captures what is written during the dump
  (`T:mongodump/`). The agent tails `local.oplog.rs` with a tailable cursor, as replication does
  (`G:core/tailable-cursors/`), and writes the raw BSON entries, which `mongorestore --oplogFile` reads
  (`T:mongorestore/`; `mongorestore/oplog.go`). Retention is by size and, optionally, by a minimum age
  (`oplogMinRetentionHours`), never by reader; a cursor that falls behind is invalidated (`G:core/tailable-cursors/`).

**Backup, and its log position.**

- PostgreSQL: `pg_basebackup`, physical and remote, full and, from 17, incremental (verified).
- MySQL: remote and logical with `mysqldump --single-transaction --source-data=2`, which takes `FLUSH TABLES WITH
READ LOCK` briefly to read the binary log position (`M:mysqldump.html`). The only remote physical copy is the clone
  plugin, whose recipient is a running MySQL server of the same series (`M:clone-plugin-remote.html`): the agent
  would have to run a `mysqld` per series. No incremental backup: the binary log is the increment.
- MariaDB: remote and logical with `mariadb-dump --single-transaction --master-data=2 --gtid`
  (`D:clients-and-utilities/backup-restore-and-import-clients/mariadb-dump`). MariaDB Backup is physical but "has to
  read MariaDB's files from the file system" (`D:server-usage/backup-and-restore/mariadb-backup/mariadb-backup-overview`):
  it needs the data volume, and the official image ships it (`mariadb-docker`, `11.8/Dockerfile`).
- MongoDB: remote and logical with `mongodump --oplog`, consistent at its end (`T:mongodump/`). It fails if a client
  renames a collection, runs `$out` or `mapReduce`, or changes users, roles or cluster-wide settings during the dump
  (same page): the agent retries it, and alerts when it keeps failing. Community has no hot physical backup:
  `$backupCursor` is only a hook in `mongodb/mongo`, filled by the Enterprise module, and a snapshot needs the files.
  No incremental backup.

**Restore up to a time.**

- PostgreSQL: the files are reconstructed in the data volume before the first start, with `recovery_target_time`;
  the database replays its own log up to the target and opens (verified).
- MySQL and MariaDB: the server cannot replay its binary log to a time by itself. The documented way is to load the
  backup into a started server, then pipe the binary log through a client: `mysqlbinlog --start-position=P ... |
mysql` (`M:point-in-time-recovery-binlog.html`; `D:server-usage/backup-and-restore/mariadb-backup/point-in-time-recovery-pitr-mariadb-backup`).
  The manual advises stopping by position rather than by time (`M:point-in-time-recovery-positions.html`), and
  `--stop-datetime` reads the client's local time zone.
- MongoDB: `mongorestore --oplogReplay --oplogLimit <seconds>[:<ordinal>]` loads a dump into a started `mongod`, then
  applies the oplog through `applyOps` up to the limit, excluded (`T:mongorestore/`; `mongorestore/oplog.go`). The
  user needs `anyAction` on `anyResource` (`T:mongorestore/mongorestore-behavior-access-usage/`). The manual does not
  present dump and oplog as a supported point-in-time procedure (`https://www.mongodb.com/docs/manual/tutorial/backup-and-restore-tools/`):
  Pitrus would own its correctness.

**Activation.**

- PostgreSQL: an access rule mounted as a file, start-up arguments, a restart, and a replication account made by the
  activation job (verified).
- MySQL: the binary log is on by default from 8.0, in row format, kept 30 days (`M:replication-options-binary-log.html`).
  Activation needs only an account (`REPLICATION SLAVE`, `REPLICATION CLIENT`, `RELOAD` and the dump privileges;
  `M:privileges-provided.html`, `M:mysqldump.html`), and possibly a longer retention, which is dynamic. No restart.
- MariaDB: `log_bin` is off by default and not dynamic
  (`D:ha-and-performance/standard-replication/replication-and-binary-log-system-variables`): activation adds
  `--log-bin --server-id=N --binlog-format=ROW`, a retention, and from 11.4 an explicit
  `slave_connections_needed_for_purge` (0 for a retention by age alone), then restarts. GTIDs are always on.
- MongoDB: a standalone must become a replica set: `--replSet`, a restart, then `rs.initiate()` with a member host
  name every client resolves (`G:reference/replica-configuration/`). With access control, a key file becomes
  mandatory even for one member: the server refuses to start without it (`jstests/auth/repl_require_keyfile.js` in
  `mongodb/mongo`), and the file must belong to the server's user with no group or other permission
  (`G:tutorial/deploy-replica-set-with-keyfile-access-control/`). Whether a file mounted by Dokploy or Coolify gets
  such an owner and mode is unknown: neither `mounts.create` (Dokploy) nor a file storage (Coolify) takes an owner
  or a mode (ADR 0005), and neither documents the ones it gives. Drivers then discover the replica set, so
  applications may need `replicaSet=` or `directConnection=` in their connection strings
  (`https://www.mongodb.com/docs/manual/reference/connection-string-options/`). Dokploy has its own replica set
  mode (`replicaSets` on `mongo.create`), which replaces the image's command with a script that starts `mongod
--replSet rs0 --bind_ip_all` and runs `rs.initiate` with the service's name, without `--auth` nor a key file, and
  ignores `args` (`mongo.ts`, v0.31.12).

**What marks a new branch of history.** PostgreSQL has its timeline. MySQL and MariaDB have none: a restored server
starts its own binary log sequence (`server_uuid` in `auto.cnf`, `M:replication-options.html`). A restored MongoDB
replica set has a new `replicaSetId` (`G:reference/replica-configuration/`). In every engine, positions are only
comparable within one such branch, and a restore starts a new one.

### The three constraints, per target

| Target                                | 1. Backup physical and remote?                                                                                 | 2. Restore before or after the first start?                                                  | 3. Activation changes the nature?                                                                                                                                           |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PostgreSQL (verified)                 | physical and remote (`pg_basebackup`)                                                                          | before: storage prepared, replay by the database itself                                      | no: file, arguments, restart                                                                                                                                                |
| MySQL                                 | logical and remote (`mysqldump`); physical only with a `mysqld` in the agent (clone)                           | after: dump loaded and binary log replayed through a client                                  | no: nothing to restart from 8.0                                                                                                                                             |
| MariaDB                               | logical and remote (`mariadb-dump`); physical only with the data volume (MariaDB Backup)                       | after: same as MySQL (a physical copy is placed before, replay still after)                  | no, but a restart to turn the binary log on                                                                                                                                 |
| MongoDB                               | logical and remote only (`mongodump --oplog`)                                                                  | after: replica set initiated, then `mongorestore` and oplog replay into the started `mongod` | yes: standalone to replica set, key file, client connection strings                                                                                                         |
| Dokploy (verified with PostgreSQL)    | the agent reaches databases on `dokploy-network`; a compose service can also mount a database's volume by name | both: a job fills the volume before `postgres.deploy`, or connects after it                  | file mounts and `args` for every engine; MongoDB key file: unknown (no owner or mode for a mounted file); its own replica set mode has no access control and ignores `args` |
| Coolify (read, v4.7.12, see ADR 0005) | the agent reaches databases on the destination network; a service can mount a database's volume as `external`  | both, the volumes existing only after a first start                                          | one configuration file per engine (`mongo_conf` can name the replica set and the key file); MongoDB key file: unknown, as for Dokploy                                       |

## Decision

### Names

- **Lineage** (French: _lignée_): the branch of history a database follows, inside which log positions compare. A
  restore or a switchover starts a new one, and so does anything else after which positions no longer follow (a
  PostgreSQL timeline change, a new MySQL server identity, a new MongoDB replica set). It is the neutral term for the
  PostgreSQL timeline, and an opaque value of the engine, recorded with each chain. A chain never spans two lineages.
- **Log position** stays opaque to the core: a string the engine writes and compares. The core never parses it; it
  asks the engine to order two positions (`compare`) and whether one segment follows another (`continues`).
- **Segment** keeps its name for every engine: the piece of the log the capture gives and the agent uploads, whatever
  its size (a WAL segment, a binary log file, a slice of the oplog the agent cuts).
- **Backup bounds**: where a backup starts and ends in the log and in time, with its lineage, the engine version and
  its basis, what the next incremental backup builds on.
- **Database access**: the host, port, account and password with which a task or the agent reaches a database.

### Shape of the seam

The engine port, `Engine`, has one implementation per engine. It runs in three places, and its operations are
grouped accordingly: the agent captures and backs up, the interface plans activation and restore, and jobs run the
scripts the engine writes, on the agent image or the database image. Every operation that writes a task that reaches
a database takes that database's access (`DatabaseAccess`), which the task receives as variables, its password as a
secret one: the task has nothing else to reach it by.

Description, without side effects:

| Operation                                                                                                                                                                                                                                                                                                                                                                                                                                                     | PostgreSQL                                                                                                                                                                                                        | MySQL                                                                                                                                                           | MariaDB                                                                                                                 | MongoDB                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`: its neutral name, recorded with each chain; `supports(version)`                                                                                                                                                                                                                                                                                                                                                                                       | 15 to 19, from the image tag and `server_version_num`                                                                                                                                                             | to be decided (8.0, 8.4, 9.x)                                                                                                                                   | to be decided (10.11, 11.4, 11.8)                                                                                       | to be decided (6.0 to 8.0)                                                                                                                                                                                                                                                                                          |
| `capabilities(version)`: backup form (physical or logical), incremental backups, restore mode (`prepare-storage` or `reload-started`), log retention for the agent (`held`, `not-held`, `unknown`), whether activation restarts or changes the nature of the database, whether a copy back is atomic                                                                                                                                                          | physical, incremental from 17, `prepare-storage`, held (slot), restart, atomic copy back                                                                                                                          | logical, none, `reload-started`, not held, no restart, copy back not atomic (DDL commits implicitly)                                                            | logical, none, `reload-started`, not held before 11.4 and unknown from 11.4, restart, not atomic                        | logical, none, `reload-started`, not held, change of nature, not atomic                                                                                                                                                                                                                                             |
| `activation(request)`, for the version, the database through its main account and the replication account to create: the settings and files the database needs, the activation job's tasks (account, check), each first checking what is done, and notices for the person (`restart`, `connection-strings`)                                                                                                                                                   | `-c hba_file`, `max_slot_wal_keep_size`, `summarize_wal` (17+), `pg_hba.conf` with `samenet`, `CREATE ROLE ... LOGIN REPLICATION` (`prototype/src/02-prepare-sources.ts`, `prototype/compose/setup.sh`)           | account with replication and dump privileges; retention checked                                                                                                 | `--log-bin`, `--server-id`, `--binlog-format=ROW`, a retention, `slave_connections_needed_for_purge` from 11.4; account | `--replSet`, a key file, `rs.initiate` with the service's host name, a backup account; notice: applications' connection strings                                                                                                                                                                                     |
| `renderSettings(settings, channel)`: the settings as start-up arguments or as configuration file lines, for the platform's channel (ADR 0005)                                                                                                                                                                                                                                                                                                                 | `-c name=value` or `postgresql.conf` lines                                                                                                                                                                        | `--name=value` or a `[mysqld]` section                                                                                                                          | same as MySQL                                                                                                           | `--name value` or YAML of `mongod.conf`                                                                                                                                                                                                                                                                             |
| `checkSettings(database, settings)`: the task that reads the settings in effect in the running database and exits with 0 only if they match those asked, another code being an answer, after a restart and when a procedure resumes                                                                                                                                                                                                                           | `SELECT current_setting(...)` for each setting                                                                                                                                                                    | `SELECT @@log_bin, @@server_id, @@binlog_format, @@binlog_expire_logs_seconds`                                                                                  | the same, and `@@slave_connections_needed_for_purge` from 11.4                                                          | `getCmdLineOpts` (replica set name, key file) and `rs.status()`                                                                                                                                                                                                                                                     |
| `restore(request)`, for the version, the target, the restored database through its main account, where its container mounts the data volume, the work volume of the job, and the backups and log segments the core's tasks left there: the phases of a restore, as job tasks, each to run before the first start (with the data volume) or after it (through the network), all reading the work volume, with the neutralization of settings that run commands | before: `pg_combinebackup`, log into `pg_wal`, `recovery_target_time`, `recovery.signal`, `archive_command` and `restore_command` neutralized; after: wait, `ALTER SYSTEM RESET` (`prototype/compose/prepare.sh`) | after: load the dump with `mysql --binary-mode`, replay with `mysqlbinlog` from the dump's position to the target, with `TZ=UTC`, through one client connection | same as MySQL, with `mariadb-binlog`                                                                                    | after: `rs.initiate` with the restored database's own host name (it keeps `--replSet` and the key file of the original), then `mongorestore --oplogReplay` of the dump, then of the captured oplog with `--oplogFile` and `--oplogLimit`; on Dokploy's replica set mode, the platform's script initiates it instead |
| `copyBack(restored, original)`: the copy-back job's tasks, from one database into the other                                                                                                                                                                                                                                                                                                                                                                   | `pg_dump --clean --if-exists` into `psql -1`                                                                                                                                                                      | `mysqldump` into `mysql`, not atomic                                                                                                                            | `mariadb-dump` into `mariadb`, not atomic                                                                               | `mongodump --archive` into `mongorestore --archive --drop`, not atomic                                                                                                                                                                                                                                              |
| `restoreSummary(database)`: the task that lists tables and counts rows, for the restore summary                                                                                                                                                                                                                                                                                                                                                               | `psql` on the catalog (`prototype/compose/verify.sh` counts rows)                                                                                                                                                 | `information_schema`                                                                                                                                            | same as MySQL                                                                                                           | `listCollections`, `countDocuments`                                                                                                                                                                                                                                                                                 |
| `waitUntilReady(database)`: the job task that waits until the database answers                                                                                                                                                                                                                                                                                                                                                                                | `pg_isready` (`prototype/compose/setup.sh`)                                                                                                                                                                       | `mysqladmin ping`                                                                                                                                               | `mariadb-admin ping`                                                                                                    | `ping` command                                                                                                                                                                                                                                                                                                      |
| `compare(a, b)`, `continues(end, start)`: the order of two positions of one lineage, and whether a segment that starts at `start` follows with no gap one that ends at `end`. The lineage itself comes with each segment and with the bounds of each backup                                                                                                                                                                                                   | LSN and timeline                                                                                                                                                                                                  | binary log file and offset, or GTID set, within one `server_uuid`                                                                                               | GTID within a domain                                                                                                    | oplog timestamp within one `replicaSetId`                                                                                                                                                                                                                                                                           |

Effects, run by the agent:

| Operation                                                                                                                                                                                                                                                                                                                                                                            | PostgreSQL                                                                       | MySQL                                                                                                                       | MariaDB                                                         | MongoDB                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `capture(database, from?)`: a running capture of the log from a position, or from where the retention allows, giving complete segments then the current one, given again under the same name each time it grows, until `stop()`; each with its lineage, its start and end positions, when the agent received it, and when its first and last change were made if the engine reads it | `pg_receivewal --slot` (`prototype/compose/receive.sh`), segments and `.partial` | `mysqlbinlog --read-from-remote-server --raw --stop-never`, restarted after each server restart; files and the current file | `mariadb-binlog`, same options                                  | a tailable cursor on `local.oplog.rs`, cut into pieces by the agent           |
| `backup(database, kind, previous?)`: a backup as a byte stream with its kind and form, and its bounds once the stream is read: its own start (its checkpoint) and its end, times, lineage, engine version, and the basis the next incremental backup builds on. An incremental backup takes the bounds of the previous one                                                           | `pg_basebackup` (`prototype/compose/backup.sh`)                                  | `mysqldump --single-transaction --source-data=2`                                                                            | `mariadb-dump --single-transaction --master-data=2 --gtid`      | `mongodump --oplog --archive`, retried when a concurrent change makes it fail |
| `ready(database)`: whether the database answers, for the agent                                                                                                                                                                                                                                                                                                                       | a connection, as `pg_isready` does                                               | `mysqladmin ping`                                                                                                           | `mariadb-admin ping`                                            | `ping` command                                                                |
| `release(database)`: stop making the database hold log for the agent, before abandoning it                                                                                                                                                                                                                                                                                           | drop the slot                                                                    | nothing                                                                                                                     | nothing (to revisit if the agent counts as a replica from 11.4) | nothing                                                                       |

Byte streams are web streams (ADR 0002, ADR 0007). The engine's job tasks are scripts with their image and
variables; the core wraps them into the jobs of ADR 0005, adding its own engine-neutral tasks (download, check against
the signed index, decrypt), which run on the agent image.

### Choices the exercise forced

- **A backup is a stream with positions, physical or logical.** The seam never assumes files: it gives the
  core a stream, its kind and form, and its bounds once the stream has been read, since a dump only knows where it
  ended once it has. A logical backup still starts a chain, and its "incremental backups"
  are the log.
- **A restore is a list of phases, placed around the first start.** `prepare-storage` engines put their work before
  the first start; `reload-started` engines start an empty database first, then prepare it (MongoDB's replica set),
  load and replay through the network. The platform seam already offers both (ADR 0005: a job with the data volume,
  or with the network).
- **The tasks of a restore share the job's work volume.** The core's tasks on the agent image download, check
  against the signed index and decrypt; the engine's tasks on the database image reconstruct or load. They share no
  folder, and after the first start no task may mount the data volume: they share the work volume of their job (ADR
  0005), mounted at the same `workPath` in each, which `restore` receives and its tasks read. A single task on the
  agent image carrying every engine's client tools was set aside: the clients must match the database's version
  (`pg_dump` of the same major version or later, `mongorestore` of the series), which the database image has and an
  agent image would have to carry for every version of every engine.
- **The times of the log are what the agent knows.** The agent always knows when it received each segment
  (`received`); it knows when the changes in it were made (`changes`) only if the engine reads that from its log,
  and only for a segment that holds a committed change, which a segment of a quiet database may not. The core
  computes with what is there: S05 bounds the restore window by the change times where it has them, and by the
  receipt times otherwise: a change received at a time was made at or before it, so the window reaches the receipt
  of the last uploaded byte, which overstates it by no more than the capture's lag, while the database, given the
  target, stops its replay at the target by itself. To restore to a target, the core takes the segments received
  before it and the first one received after it. For PostgreSQL, `pg_receivewal` gives no time: S07 establishes
  whether the agent reads commit times from the WAL with a decoder of the same major version (`pg_waldump` reads
  only its own, so the agent image would carry one per supported version) or keeps the receipt times as the bound.
  See also ADR 0013: the PostgreSQL engine fills `changes` from readings of the server's clock and log position, and
  the window ends at `changes.end`, never at a receipt time.
- **An incremental backup builds on what the previous one left.** `pg_basebackup --incremental` takes the backup
  manifest of the previous backup: the bounds of a backup carry it as an opaque `basis`, which S04 stores encrypted
  in the chain next to the backup, and `backup(..., previous)` gives back. An incremental backup starts at its own
  checkpoint, after the previous one's end, not at it. How the agent gets the manifest from a streamed backup is
  for S07 to establish.
- **What is in effect is the engine's to check.** The platform knows what it stores for a database, not what the
  running database uses: `checkSettings` closes activation and every restart, and lets a resumed procedure skip the
  configuration and the restart when they are already in effect (ADR 0005). Its exit code is an answer: 0 when they
  are in effect, another code when they are not, which the platform's observation of the job carries.
- **Activation may change the nature of the database.** The engine says so in `capabilities`, and `activation`
  returns notices that the procedure shows the person before anything is applied, like the restart warning of
  PostgreSQL: for MongoDB, the replica set and the applications' connection strings.
- **The log may not be held for the agent.** The engine says whether the database keeps its log until the agent
  has received it, or that it does not know (MariaDB from 11.4). When it does not, the window between a capture
  outage and a broken chain is the engine's retention, which the interface shows and alerts on (section 3.6), and
  `release` does nothing.
- **Only the remote route in the seam.** Physical copies that need the data volume (MariaDB Backup) or a server in the
  agent (MySQL clone) are left out: logical copies cover the three engines remotely. If a future engine needs the data
  volume in the agent, `capabilities` grows a field and the platform's `deploy-agent` step mounts it; nothing in the
  core changes.

### In code

- `packages/core/src/seams/engine.ts`: `Engine` and its values, `LogPosition`, `Lineage`, `Segment`, `LogCapture`,
  `Backup`, `BackupBounds`, `DatabaseAccess`, `EngineCapabilities`, `Activation`, `RestoreRequest` and
  `RestorePlan`.
- `@pitrus/core/testing`: `FakeEngine`, whose positions read `<lineage>/<index>`. Its capture is live: it gives the
  current segment again as it grows and waits for more until stopped. Its tasks are `pitrus-fake <command>` lines
  that `runTask` carries out against its databases: the check of the settings compares them with those in effect,
  which the fake platform sets at each start when the two are linked.
- `engineContract` holds the checks a real adapter runs in its own tests, against a running, activated database
  (S07), with a way to run a task and to fill a segment:
  - its version supported and its capabilities coherent, settings rendered for both channels;
  - well-formed tasks that carry every password as a secret;
  - restore phases placed by the restore mode, the data volume before the start only, the work volume read;
  - its activation tasks run again without change, the check of the settings exiting with 0 on the settings of
    activation and with another code on a setting not in effect, the database ready and its summary taken;
  - a capture of at least three segments: contiguous across names, one lineage, the current segment given again
    from the same start and longer, times in order, only the last one partial;
  - a full backup whose bounds follow its content, and an incremental one from its basis, starting after the
    previous end;
  - `ready`.
    The fake engine passes them in both restore modes and without change times. A capture with a gap of one position,
    and a check of the settings that always succeeds, fail them. `restore` and `copyBack` are only checked as written,
    not run: running them needs a second database, which S07 and S10 have.

## Consequences

- The v1 adapter, PostgreSQL, implements every operation; the others are recorded here so that the interface is
  not cut to PostgreSQL alone. The interfaces of the core carry no PostgreSQL notion: slot, WAL, LSN, timeline,
  `pg_hba.conf` stay in `engine-postgres`.
- Positions and lineages are opaque strings: S04 stores them in the index as they are, and the core only orders them
  through the engine. Times travel with them, so that the core chooses by time without reading a position.
- Engines without a held log make capture outages costlier: the interface must show the retention left. MySQL and
  MariaDB also need the agent to restart its capture after each server restart. MariaDB from 11.4 needs an explicit
  choice at activation, or its log grows without end while no replica is connected.
- For MySQL, MariaDB and MongoDB, a copy back is not one transaction: the screens of the switchover would warn about
  it. Their restore with a logical backup takes time proportional to the database's size, not to the log to replay.
- MongoDB's restore user is all-powerful (`anyAction`), and Dokploy's replica set mode runs without access control:
  both would be warnings, not choices of Pitrus. Its key file may not be mountable with the mode `mongod` requires:
  to test before MongoDB is taken on.
- Open for later engines, not decided: the versions supported, MySQL's use of GTIDs, the sizing of MongoDB's
  oplog, and whether MongoDB dump and oplog replay restore exactly (to be proven as PostgreSQL was by the prototype).

## Amendment of 2026-12-19: version families, and the log the database holds for the agent

The seam compared versions word for word, so that a minor upgrade of the database cost a full backup and refused a
restore, and it said nothing of the log a database holds for the agent, which the agent read through glue of its own
(ADR 0017). Four additions close both gaps, each in the contract, the fake engine and the PostgreSQL engine:

- `versionFamily(version)`: versions of one family write the same backups and the same log. The schedule starts a new
  chain on a change of engine or of family only, not of version (reason `engine-version`); a restore takes a chain of
  the family of the version the original runs. The restored copy runs the original's image; choosing its image by the
  family, at least the highest version that wrote the chain, is left to the second phase of S11. For PostgreSQL, a
  family is a major version, and a pre-release (beta, release candidate, development version) a family of its own:
  its catalog may change from one pre-release to the next and up to the release. `server_version_num` is the same for
  18beta1 and 18.0, so the engine reads the pre-release from `server_version`.
- `LogLostError`: a capture whose database dropped log it held for the agent, past its limit, gives everything it
  still holds, then fails with it, and so does a capture started again until the loss is cleared.
- `retainedLog(database)`: how many bytes of log the database holds for the agent, or undefined when it does not tell.
- `clearLostLog(database)`: clears what the database held and what the engine kept of it, once the capture stopped, so
  that a capture without a position starts from what the database holds now; called again, it changes nothing more.

The contract checks that two versions of one family share it and two of different families do not, that an engine
with held log tells how much it holds, and that a capture past a loss gives only later log, then fails with
`LogLostError`, until the loss is cleared.

## Alternatives considered

- **Files instead of streams for backups.** Matches `pg_basebackup -Fp` and MariaDB Backup, not dumps, and would make
  the agent hold whole backups on disk before encrypting them.
- **Restore as "prepare the data volume" only.** Exactly PostgreSQL's route, which none of the three other engines
  offers to a point in time.
- **Positions as numbers in the core.** An LSN is a number, but a binary log position is a file and an offset, a
  MariaDB GTID has a domain, and an oplog position is a timestamp with an ordinal.
- **A physical copy for MySQL through the clone plugin.** It needs a `mysqld` of the database's series running in
  the agent, one per series, for a gain in restore time only; left for later if logical copies prove too slow.

## Amendment of 2026-12-28: pieces of the current segment

The agent uploads the current segment in pieces, what it gained since the upload before
([ADR 0060](0060-upload-the-current-segment-in-pieces.md)), and only the engine can cut its own content:

- `segmentPiece(content, start, from)`: from the content of a version of the current segment, which holds the segment
  from `start`, the piece that follows `from`, in the engine's format, such that the content of a version that ends at
  `from`, followed by the piece, is read by a restore as this version. At the version's end, the piece holds no change.

The contract checks that a version, cut at the end of an earlier one, gives a piece that the earlier version's content
followed by it restores as the later one, and that a piece cut at the version's end holds no change.
