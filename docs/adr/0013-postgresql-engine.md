# 0013. Implement the engine seam for PostgreSQL 15 to 19 with its own tools only

- Status: accepted
- Date: 2026-12-19
- Amended: 2026-12-19, `restoredStartup` required and given by the PostgreSQL engine (ADR 0021), the filter of the
  configuration files and the readiness probe (see "Amendment" below)
- Amended: 2026-12-19, the version family and lost log (see the second amendment below)
- Amended: 2026-12-23, the suite on the PostGIS and pgvector images (see the third amendment below)
- Amended: 2026-12-28, pieces of the current segment as gzip members (see "Amendment of 2026-12-28" below)

## Context

ADR 0006 shapes the engine seam; `packages/engine-postgres` implements it for PostgreSQL 15 to 19 (step S07 of
the plan of v1). The prototype (specification, section 5.5) showed that the client tools of PostgreSQL 19 capture
the log and take the backups of the five versions, and that a database restores to the minute when its data volume
is filled before its first start. Several questions were left to this step:

1. where the times of a segment come from: a decoder of the log for each major version, the time the agent received
   it, or readings of the server;
2. which tool runs where (agent, restore job), on which image, and what the agent's image must therefore contain;
3. which settings of PostgreSQL 15 to 19 run a command or load code, and how a restore neutralizes each of them, so
   that a forged backup runs nothing (specification, section 6);
4. how the current segment, which grows, is given to the core while `pg_receivewal` compresses it;
5. what is left of the restore settings once the database is open (specification, section 7).

What was read or run, on 2026-12-19:

- the source of PostgreSQL at the tag of 19 (`src/bin/pg_basebackup/pg_receivewal.c`, `walmethods.c`,
  `receivelog.c`, `pg_basebackup.c`): how `pg_receivewal` writes a compressed partial segment, flushes it, and
  restarts after an interruption; how `pg_basebackup -D -` writes its tar and puts the manifest into it;
- `postgres --describe-config` in the official images 15 to 19 (308, 315, 330, 348 and 365 settings), for the list
  of question 3;
- the integration tests of the package (`pnpm --filter @pitrus/engine-postgres test:integration`): the engine
  contract of `@pitrus/core/testing` and restores to a minute on each of the five versions, in Docker, with the
  official images pinned by digest (`packages/engine-postgres/test/images.ts`), again on the Alpine image of 17, and
  the filter of question 3 with the awk of a Debian image and of an Alpine one.

## Decision

### Positions, lineages, segments

- A lineage is `<system identifier>/<timeline>`, both decimal: a volume recreated from scratch starts again at
  timeline 1 with lower positions, under a new system identifier. A position is `<lineage>/<LSN>`, the LSN written
  as PostgreSQL 19 writes it (`%X/%08X`). Two segments continue each other when they share a lineage and the end of
  one is the start of the other.
- A segment is a WAL file, named as PostgreSQL names it; its content is gzip.

### Times of a segment: receipt, and changes by the server's clock

The agent holds no decoder of the log: decoding commit records of five major versions in TypeScript would follow a
format PostgreSQL does not publish, and `pg_waldump` decodes only its own major version, so the agent's image would
need the tools of every version. The engine gives `received`, and `changes` from readings of the server, with this
meaning, decided by the orchestration on 2026-12-19 after the review of S05: **every change made before
`changes.end` is in the log up to the end of the segment.** The restore window ends at the last uploaded
`changes.end`, never at a receipt time.

- `received.start` is when the capture first saw the segment; `received.end` is the time of the last write of
  `pg_receivewal` into it (the file's modification time), never earlier than the previous version of the segment.
  Both are on the agent's clock, and bound nothing: a commit stamped T can arrive after a `received.end` already past
  T, behind a slow flush, a busy network or an agent catching up, and on a database that writes nothing
  `received.end` stops although the capture holds everything. Bounding the window by receipt times less a lag
  measured apart can announce minutes the log does not hold (an agent stopped from minute 10 to minute 120 would
  announce them up to 120 while its log ends near minute 20).
- **Readings.** The capture keeps one session of the replication role open to the database `postgres`, from before
  `pg_receivewal` starts, as a walsender in database mode (`replication=database`, the connection logical replication
  uses), which runs SQL as an ordinary session does: a smart shutdown does not wait for it, and it opens at
  `max_connections`, in a place of `max_wal_senders` (application name `pitrus-capture`, read-only, `search_path` of
  `pg_catalog` alone, `statement_timeout` of 5 seconds, which holds in such a walsender as measured on 15 and 19,
  `idle_session_timeout` off, TCP keepalives and a TCP timeout of 30 seconds). Every 5 seconds (`probeIntervalMs`),
  `psql`'s `\watch` sends one query of two statements, in autocommit, so no transaction stays open between readings:
  the server's clock (`clock_timestamp()`, in microseconds), then the position up to which the server has reserved its
  log (`pg_current_wal_insert_lsn()`). A session that gives no reading for three intervals and the statement timeout
  (a server or a network that hangs) is interrupted. A session that ends is opened again after a pause of one second,
  doubled at each failure up to a minute. Only the first one decides of the capture, which fails when it ends without
  a reading; after it, readings that fail never stop the receipt of the log: `changes.end` stays where the last
  reading put it, which is safe, and moves again with the next reading. It never connects to `template1`, whose
  connections make `CREATE DATABASE` fail; without a database `postgres`, the capture fails, saying so, and so does
  the check of activation. On a standby, `pg_current_wal_insert_lsn()` fails during recovery: the capture of a standby
  fails at its first reading, so the engine captures primaries only.
- **Why a reading bounds the changes.** A commit reads the time it records (`RecordTransactionCommit` sets the stop
  time of the transaction), then inserts its commit record (`XLogInsert`), which reserves the record's whole space
  and moves the insert position past its end; `pg_current_wal_insert_lsn()` reads that position. The recorded time is
  the one `recovery_target_time` and `pg_xact_commit_timestamp()` compare. With a reading's time T read before its
  position P, a commit whose time is before T - ε and which reserved its record less than ε after reading its time,
  reserved it before T, so before P was read: its record lies wholly below P. Every change made before T - ε is then
  in the log below P, provided that delay stays under ε (below).
- **Times of a segment.** For a version of a segment that ends at position X, `changes.end` is the latest T - ε of
  the readings whose position is at or before X; `changes.start` is the same at the segment's start: every change
  made before it is in the log before the segment (`ChangeTimes` of the seam, built by `changeTimes`). When no reading
  lies before the segment's start (the segment in which the capture began, as the first one after a restart, whose
  earlier readings are lost), `changes.start` is left out: the segment may hold changes made long before
  `changes.end`. A version with no reading at or before its end, as the segments a capture receives while it catches
  up, has no `changes`. The latest of the readings, not the last one, so that a clock set back moves no time back; a
  segment's `changes.start` is never before the previous segment's `changes.end`, as the engine contract asks.
- **A held receiver.** When `pg_receivewal` is held (a stalled network, an agent stopped or behind), the readings go
  on, their positions pass what was received, and `changes.end` stays at the last reading below it. A capture that
  restarts after a stop reads again: the segments it receives before its first reading's position get no `changes`.
- **A quiet database.** The position stays, the readings' times move on: the current segment is given again with the
  same bytes and a later `changes.end`, at most every minute (`refreshIntervalMs`), so that the window of a quiet
  database reaches the present at the cost of uploading its current segment again once a minute.
- **The margin ε, 10 seconds by default** (`commitMarginMs`). Between reading its time and reserving its record, a
  commit assembles the record and its checksum (microseconds), takes one of the eight locks on the insertion of the log,
  held by other backends while they copy their records into the log's buffers (one that finds no free buffer first
  writes old ones out, a write to the system, not a flush), and may be descheduled. Measured on 2026-12-19 under load
  (`pgbench` with 48 clients and `synchronous_commit = off`, 43,000 to 71,000 commits in 20 seconds, 1,500 readings,
  every commit record read back by `pg_waldump`), on each of the five versions and on the Alpine image of 17: one
  reading in 9,000 had a commit made before its clock yet placed after its position, by 247 microseconds at most; a
  control that reads the position first found such commits for a third of its readings, by up to 10 milliseconds, so the
  measure sees them. Ten seconds is forty thousand times that, and costs ten seconds at the end of the window, nothing
  at the minute a restore is chosen at: it also covers a backend descheduled by an overloaded host, or a lock on the
  insertion held while a slow disk takes old buffers. What it does not cover: a backend stopped for longer between the
  two steps, a virtual machine frozen or a storage stalled for longer than that. A commit stamped just before
  `changes.end` could then lie past the uploaded end, and a restore to that very time would lack it. The integration
  tests measure the delay on each version, and fail if it reaches ε.
- At restore, the exact time matters, and the restore job has the right decoder: the reconstruction runs on the
  database's own image, whose `pg_waldump` reads the segments with `--rmgr=Transaction`, from the first to the last
  (given a start segment alone, it reads that one only). If a transaction ends after the target, the recovery stops
  at the target (`recovery_target_time`). If none does, the target is not set and the recovery replays the whole log,
  because PostgreSQL 13 and later refuse to open a database whose recovery ended before its target ("recovery ended
  before configured recovery target was reached"). Since a restore never aims past `changes.end`, a log with no
  transaction after the target holds every change before it, and replaying it whole restores the target. This holds
  only when `pg_waldump` read the whole log: it must end without an error, or on the end of the log (a record of
  length 0, or a page of zeros after a partial segment). Any other error fails the reconstruction, rather than replay
  a log it could not check, perhaps past the target. Without `pg_waldump` in the image, the target is set and the job
  says so.

### Where each tool runs

| Work                                             | Image          | Tools                                                                                                               |
| ------------------------------------------------ | -------------- | ------------------------------------------------------------------------------------------------------------------- |
| Capture, backups, readiness, release of the slot | agent          | `pg_receivewal`, `pg_basebackup`, `psql`, `pg_isready` of PostgreSQL 19                                             |
| Activation, checks, summary, end of a restore    | agent (job)    | `psql` 19 (`\getenv`, `\gexec`)                                                                                     |
| Reconstruction before the first start            | the database's | `tar`, `gzip`, `pg_combinebackup`, `pg_controldata`, `pg_waldump`, `postgres --version`, `awk`, `truncate`, `chown` |
| Copy-back into the original                      | the database's | `pg_dump` and `psql` of the database's version                                                                      |

The agent's image (S09, S10) must therefore contain Node and the client tools of PostgreSQL 19: `psql`,
`pg_receivewal`, `pg_basebackup`, `pg_isready`. The reconstruction needs nothing installed in the database's image:
the official images, Debian and Alpine, hold all of the tools above. `pg_combinebackup` and `pg_waldump` of the
database's version are used because they read the format of that version; the copy-back uses the database's
`pg_dump` and `psql` so that a dump never holds a command the server does not know (`\restrict` of the 19 tools,
`transaction_timeout` of 17).

The engine runs tools through a `ToolRunner` port: the agent spawns them; the tests run them in a container of the
agent's image. An interruption is SIGTERM, which `pg_receivewal` handles like SIGINT and which a background job of
`sh` does not ignore.

### Activation

- Settings, as start-up arguments: `hba_file=/etc/pitrus/pg_hba.conf`, `max_slot_wal_keep_size=2GB`, and
  `summarize_wal=on` from 17 on. A restart applies them.
- A mounted access rule. First the agent's role: `host replication <role> samenet scram-sha-256` and `host postgres
<role> samenet scram-sha-256`, so that the agent connects from the platform's network without an address, for
  replication and for the readings of the server's clock; then `reject` lines for anything else it asks, by the network
  or the local socket, before the general rules. Then the rules of the official image. Activation therefore replaces
  the database's own `pg_hba.conf` by the official image's rules; a database with rules of its own needs them in this
  file (a setting of the engine, `hbaPath`, points elsewhere). `samenet` is a convenience, not a barrier: it admits
  every network the container has an address in, which under Docker Swarm covers the overlay of the platform, the
  bridge to the host (`docker_gwbridge`), and `ingress` when the port is published. The barrier is the password.
- The activation job creates the replication role or forces its attributes
  (`LOGIN REPLICATION NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS CONNECTION LIMIT -1 VALID UNTIL 'infinity'`),
  resets its settings, per database too, revokes its memberships of other roles (and fails if one remains), and sets
  its password as a SCRAM-SHA-256 verifier computed by the engine: the password never reaches the server. An existing
  role that owns objects or holds privileges of its own (`pg_shdepend`) is refused, with what to do: reassign or drop
  them, or give Pitrus another role. The session first sets `log_statement = 'none'`,
  `log_min_error_statement = panic`, `log_min_duration_statement = -1`, `log_min_duration_sample = -1`,
  `log_transaction_sample_rate = 0`, the `debug_print_*` settings off, `track_activities = off`,
  `pg_stat_statements.track = 'none'`, `pg_stat_statements.track_utility = off`, `auto_explain.log_min_duration = -1`
  and `pgaudit.log = 'none'` (the setting of an extension that is not loaded is kept aside and changes nothing), so
  that the statement that carries the verifier is written to no log, even when it fails or is sampled, nor kept by an
  extension. The password must be printable ASCII, which SASLprep leaves unchanged. The job creates the slot `pitrus`
  with `immediately_reserve`, then checks that the role connects for replication (`IDENTIFY_SYSTEM`), reads the
  server's clock and position in the database `postgres` as the capture does (`replication=database`), and that
  `max_wal_senders` leaves two places beside those of other roles: `pg_receivewal` and the session of the readings
  take one each, and a backup a third while it runs.

### Capture

- `pg_receivewal -S pitrus --synchronous --compress=gzip --no-loop` writes into a spool folder of the agent's volume,
  one per database (`<host>-<port>`), with a `lineage` file. The slot is created if missing
  (`--create-slot --if-not-exists`).
- A complete segment (`.gz`) is given once, and deleted when the consumer asks for the next one: a segment stays on
  disk until the iteration moves past it.
- The current segment (`.gz.partial`) is a gzip stream `pg_receivewal` flushes (`Z_SYNC_FLUSH`) at each write with
  `--synchronous`, without a trailer. The engine inflates it with a sync flush to know how many bytes arrived, and
  gives them again, at most every 10 seconds, as a fresh, complete gzip file. After an interruption, `pg_receivewal`
  truncates a compressed partial file and receives its segment again from the start (it opens it with `O_TRUNC`).
- Nothing received is lost at the end of a lineage or of a capture. When `pg_receivewal` stops (the server restarts,
  the connection drops), the capture gives the current segment as far as it arrived, then asks the server who it is
  (`IDENTIFY_SYSTEM`) for at most a minute (`restartWindowMs`), with pauses from one second up to ten: on the same
  lineage, it starts `pg_receivewal` again within the same capture, which goes on; on another one, it ends with
  `LineageEndedError`; a server that does not answer in time fails the capture with the tool's error. A
  `pg_receivewal` that stops again without receiving anything more (a slot dropped, a segment already removed, a slot
  another process holds) is started again after a pause of one second, doubled up to ten; once the restart window has
  passed with nothing received, the capture fails with the tool's error, so that the agent sees the failure. A capture
  stopped meanwhile starts nothing. A file of a later timeline than the capture's (`0000000N.history.gz`, as
  `pg_receivewal` compresses history files too, or a segment) means the database left the lineage while captured, as a
  database restored in place; the capture first gives what it holds of its own timeline, then fails with the core's
  `LineageEndedError`, which names the lineage that ended: the iteration ends only on a stop or a failure, as the seam
  says, and the agent recognizes this failure by its class, and words it for the screens (S09), to start a new chain.
  A capture asked to continue from a position of another lineage than the database's first gives what its spool still
  holds of that lineage past the position, then fails the same way.
- A capture gives its own lineage only. Files of an earlier timeline come from a slot left behind a switch:
  `pg_receivewal` first streams the old timeline up to the switch. A capture without a position, or from a position of
  the current lineage, removes them without giving them: no reading of the capture lies before them, so they would
  carry no `changes`, which the window needs (ADR 0010), and the chain of the lineage that ended is closed. Only a
  capture from a position of the lineage that ended gives them, past that position, then ends with
  `LineageEndedError`. A spool of another lineage keeps the segments of the same system and of the current timeline,
  received across the switch before the last capture stopped; a spool of another system (a database created again) is
  emptied.
- A capture started from a position gives again, from its start, the segment that holds the position, since
  `pg_receivewal` receives it again whole; it never gives a version of it, nor of any segment, that ends at or before
  the position, which a restarted `pg_receivewal` holds before it catches up. Within a capture, a version of the
  current segment is never shorter than the one before it.

### Backups

- `pg_basebackup -D - -Ft -X none -c fast|spread -l pitrus --no-estimate-size`, and `--incremental=<manifest of the
previous backup>` from 17 on. One tar stream on standard output, into which `pg_basebackup` puts the manifest; the
  engine reads the tar as it passes, keeps the manifest, and compresses the stream with gzip (level 1) in Node.
- The bounds come from the manifest (`WAL-Ranges`: the first start and the last end, and the timeline) and from
  `IDENTIFY_SYSTEM`; the basis of the next incremental backup is the manifest itself.
- `-X none` leaves the log to the capture. A database that archives (`archive_mode=on`) makes the end of a backup wait
  for its archiving, as any `BASE_BACKUP` does. `-D -` takes one tablespace only: a database with other tablespaces
  fails the backup with the tool's message.

### Restore

The restore has two phases (`prepare-storage`).

Before the first start, on the database's image, with the data volume and the work volume (`reconstruct`):

1. refuse a data volume that holds files without a marker of this restore; a run that finds its "done" marker exits
   with "already reconstructed";
2. check that `postgres --version` of the image is the major version restored;
3. extract the full backup, or extract the chain and combine it with `pg_combinebackup`, into `PGDATA` when the image
   places it inside the data volume (18 and later), otherwise at the volume's root. `tar` runs with
   `--no-same-owner --no-same-permissions` (GNU on Debian, BusyBox on Alpine: both write nothing outside the folder,
   and neither writes through a link of the archive). Each extracted folder then holds files and folders only, as
   `pg_basebackup` sends them: a symbolic link, a FIFO or a device is refused before anything reads it, a tablespace
   (an entry of `pg_tblspc`, or a `tablespace_map`) with a message saying Pitrus does not support them; setuid and
   setgid bits are removed. From there on, the reconstruction reads and writes through no link;
4. remove `postmaster.pid`, `postmaster.opts`, `standby.signal`, `recovery.signal` and `recovery.conf` that a backup
   could carry;
5. put the segments into `pg_wal`, a partial one padded with zeros to a whole segment (`truncate -s`), named from the
   timeline and the start the core gives, never from a name in the backup;
6. neutralize the settings that run commands (below), append the restore settings, write `recovery.signal`, give the
   files to `postgres`.

After the first start, on the agent's image (`finish-restore`): connect as described below, wait until the recovery
ends (`pg_is_in_recovery()`
false), then `ALTER SYSTEM RESET` `restore_command`, `recovery_target_time`, `recovery_target_action` and
`recovery_target_timeline`, and reload. These restore settings are gone once the database is open.

A restored database comes from backups Pitrus did not write. Its catalog may hold settings per role or per database that
load code (`ALTER ROLE|DATABASE ... SET session_preload_libraries`, `local_preload_libraries`, `dynamic_library_path`),
a `search_path` that puts functions of its own before those of `pg_catalog` under the names the tasks call, and, from 17
on, login triggers. Every task that connects to a restored database (`finish-restore`, `restore-summary`, the restored
side of `copy-back`, and `check-settings` should it read one) sends `PGOPTIONS` with
`-c search_path=pg_catalog,pg_temp -c session_preload_libraries= -c local_preload_libraries= -c dynamic_library_path=$libdir -c row_security=off -c event_triggers=off`:
what the client sends prevails over the settings of a role or a database, `event_triggers = off` keeps login triggers
from firing, and `row_security = off` makes a read that a policy of row security would filter fail rather than run the
policy's code (a superuser bypasses the policies anyway). Their statements also name the functions of `pg_catalog` in
full. PostgreSQL 15 and 16 refuse `event_triggers`, which they do not have, before running anything: when the server
says it does not know the setting, the task connects again without it, and goes on only if `server_version_num` says
the server is older than 17. Setting these needs the main account to be a superuser, which it is on the official image
(`POSTGRES_USER`); with another account, the tasks fail with the server's message.

What this guards against, exactly: what a role without the rights of a superuser could leave in the catalog of the
original (a `search_path` or a library set on its role or its database, functions named as those of `pg_catalog` in
its schemas). A superuser of the original can still have code run in the restored database's container: replace an
aggregate or a function of `pg_catalog` itself, or a foreign table whose wrapper runs a program. But that role exists,
with its password, in the restored database, where it can open a session of a superuser and run a program with
`COPY ... TO PROGRAM` itself: the tasks give it nothing it does not have. The calls of the tasks to functions of
`pg_catalog` built into the server (`pg_is_in_recovery()`, `pg_reload_conf()`, `current_database()`) go to the
compiled function whatever the catalog says.

The summary first lists one line per setting the restore keeps off for good, `pitrus-kept-off`, setting, value as the
restored database reads it, and what it keeps off: archiving, subscriptions, synchronous standbys, the jobs of pg_cron
and of TimescaleDB, and the libraries taken out of `shared_preload_libraries`. Then one line per table,
`pitrus-summary`, database, schema, table and rows, separated by tabs; in names, a backslash, a tab, a line feed and a
carriage return are written `\\`, `\t`, `\n` and `\r`, so that a name never forges a line. It counts without running
code the database chose: no aggregate, no function, `COPY (SELECT FROM ONLY <table>) TO STDOUT`, which prints one
empty line per row of an ordinary table of the heap access method, partitions one by one and a parent of inheritance
without its children. A foreign table, or a table of another access method, is listed with an empty count, since
reading it runs the code of its wrapper or method. The rows go from `psql` to `awk` through a pipe, never into a file,
so that a large table needs no disk in the task's container. Then one line per subscription, `pitrus-subscription`,
database and name, which says it is kept but stopped, and how to start it on the copy.

The copy-back dumps with `--no-subscriptions`: the original's subscriptions stay as they are, neither dropped nor
copied from the restored database. The copy-back refuses to run with a `pg_dump` older than 15.14, 16.10 or 17.6:
before them, a dump can carry meta-commands of `psql` through names or a superuser of the restored database
(CVE-2025-8714, CVE-2025-8715), which the `psql` that loads it into the original would run. The message asks to update
the database's image first.

The restore settings are `restore_command = 'false'` (the log is already in `pg_wal`, nothing is fetched),
`recovery_target_timeline = 'current'`, `recovery_target_action = 'promote'`, and `recovery_target_time` in UTC when a
transaction ends after the target.

### Settings that run commands or load code, PostgreSQL 15 to 19

In `postgresql.conf` and `postgresql.auto.conf` of the restored data directory, an awk filter turns lines into
comments (`# Disabled by Pitrus at restore: `). It reads a line as PostgreSQL's lexer does (`guc-file.l`): blanks
are spaces, tabs and carriage returns; names are case-insensitive; `=` is optional. What it cannot classify, it
disables: a line that is neither blank, nor a comment, nor a setting whose name is ASCII letters, digits, `_` and
`$` (maybe qualified by an extension's name), and any line with a byte that is not printable ASCII or a blank. It
also disables each line that sets:

| Setting                                                                                                                         | Versions                | Why                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `archive_command`, `archive_cleanup_command`, `recovery_end_command`, `restore_command`                                         | 15 to 19                | run a shell command                                                                                                                                                                   |
| `ssl_passphrase_command`                                                                                                        | 15 to 19                | runs a shell command at start-up and reload                                                                                                                                           |
| `archive_library`, `archive_mode`                                                                                               | 15 to 19                | load an archive module; turn archiving on                                                                                                                                             |
| `dynamic_library_path`, `jit_provider`                                                                                          | 15 to 19                | load code from another path                                                                                                                                                           |
| `extension_destdir`                                                                                                             | 15 to 17 (Debian patch) | loads extensions from another tree                                                                                                                                                    |
| `extension_control_path`                                                                                                        | 18, 19                  | same                                                                                                                                                                                  |
| `shared_preload_libraries`, `session_preload_libraries`, `local_preload_libraries`, `output_plugin_libraries`                   | 15 to 19                | load libraries; kept only when the value lists bare names (`[A-Za-z0-9_., -]`, quoted or not): a path, a quote or an escape PostgreSQL would decode (`'\057tmp\057evil'`) disables it |
| `oauth_validator_libraries`                                                                                                     | 18, 19                  | same                                                                                                                                                                                  |
| `hba_file`, `ident_file`                                                                                                        | 15 to 19                | could open the database to anyone                                                                                                                                                     |
| `hosts_file`                                                                                                                    | 19                      | names the file of the SNI of TLS, whose lines can run a command (below)                                                                                                               |
| `data_directory`, `config_file`, `external_pid_file`                                                                            | 15 to 19                | point the server at other files                                                                                                                                                       |
| `log_directory`, `log_filename`                                                                                                 | 15 to 19                | write the server's log anywhere its account may write, as over a file another program reads                                                                                           |
| `include`, `include_dir`, `include_if_exists`                                                                                   | 15 to 19                | read files the filter does not see                                                                                                                                                    |
| `primary_conninfo`, `primary_slot_name`, `recovery_min_apply_delay`, `recovery_target*`                                         | 15 to 19                | steer the recovery                                                                                                                                                                    |
| `promote_trigger_file`                                                                                                          | 15                      | same                                                                                                                                                                                  |
| `standby_mode`                                                                                                                  | none (refused since 12) | would make the start fail                                                                                                                                                             |
| `plperl.on_init`, `plperl.on_plperl_init`, `plperl.on_plperlu_init`, `pltcl.start_proc`, `pltclu.start_proc`, `plv8.start_proc` | extensions              | run code when a procedural language starts                                                                                                                                            |

Then the engine appends, for good, `archive_mode = 'off'` and empty `archive_command`, `archive_library`,
`archive_cleanup_command` and `recovery_end_command`: a restored database never writes into the original's archive.
From 19 on, it also appends `ssl_sni = 'off'`, and turns every line of `pg_hosts.conf` into a comment: from 19 on,
`hosts_file` is `$PGDATA/pg_hosts.conf` by default, `pg_basebackup` carries it, and one of its columns is a command
that gives a key's passphrase, which the server runs when it starts with `ssl` and `ssl_sni` on.

A restored database also acts on nothing outside, which the files alone do not ensure, since some of it lives in the
catalog:

- **Subscriptions.** A subscription is in the catalog, with the connection and the slot of the original. Started next
  to it, a restored copy would run its apply worker, take the publisher's slot as soon as the original lets it go (a
  restart is enough), and the original would lose the changes the copy consumed. The engine appends
  `max_logical_replication_workers = 0`, as `pg_upgrade` does: the subscriptions stay, stopped. To start one on the
  copy, the person runs `ALTER SUBSCRIPTION ... DISABLE`, then `ALTER SUBSCRIPTION ... SET (slot_name = NONE)`, gives
  it a slot of its own, and sets `max_logical_replication_workers` again; the restore summary says so for each one.
- **Synchronous standbys.** `synchronous_standby_names = ''`: a copy has no standby, and would wait for one at each
  commit.
- **Background workers of extensions**, loaded by `shared_preload_libraries`, which the filter keeps when it lists
  bare names. pg_cron would run the original's scheduled jobs in the copy: the engine appends
  `cron.launch_active_jobs = off`, which pg_cron 1.6 and later read to start no job, and takes `pg_cron` out of the
  list when the image's library does not know that setting (an older pg_cron, or no `pg_config` to find it). pg_net
  would send the HTTP requests queued in the original, pglogical, spock, pgactive and bdr would replicate with their
  peers, and the maintenance daemon of citus would reach the nodes of `pg_dist_node` and resolve prepared transactions
  there, with no setting that stops them: they leave the list, named with or without `.so`, as PostgreSQL loads them
  either way. TimescaleDB's scheduler runs the jobs of the original (policies, and actions that may reach outside):
  `timescaledb.max_background_workers = 0` starts none. A setting of an extension that is not loaded is kept aside and
  changes nothing. This is a list of known libraries, not a list of safe ones: another extension with background
  workers is not covered, and a library that is neither in this list nor turned off by a setting keeps running in the
  copy. The official images hold none of them.
- **Passwords.** Every task that connects with a password sets `PGREQUIREAUTH='!password'` (libpq 16 and later): a
  rule of the restored database's `pg_hba.conf` that asks for the password in clear (`password`, `ldap`, `radius`,
  `pam`, `bsd`) is refused before the password leaves the task. SCRAM, md5, trust and certificates stay, so that a
  database whose main account keeps an md5 verifier (one upgraded from before 14 without a new password) is still
  activated. The tasks on the agent's image have the libpq of 19; the copy-back runs on the database's image, whose
  libpq 15 ignores the variable.

The other files of the data directory the server reads when it starts, checked on each version, run no command and
load no code once these are neutralized: `pg_hba.conf` and `pg_ident.conf` (rules only; their `include` lines, from
16 on, read rules only), the files of TLS keys and certificates (their passphrase command is disabled), `PG_VERSION`,
`global/pg_control`, `backup_label` (positions), the statistics in `pg_stat`, the state of `pg_twophase` and
`pg_logical` (data), and `pg_replslot`, which `pg_basebackup` sends empty. `postmaster.opts` (the command line of a
`pg_ctl restart`), `recovery.conf` (refused since 12) and a `tablespace_map` are removed or refused above.

A setting given as a start-up argument (`-c`) beats both files. The platform copies the original's command to the
restored database (specification, section 4.5), and the engine has no say over it: see Consequences.

### Integration tests

- `pnpm --filter @pitrus/engine-postgres test:integration`, outside `pnpm check`: Docker, Testcontainers, the official
  images pinned by digest, the reaper of Testcontainers off, every container, network and volume removed by the suite
  and swept after a run by the run's label (and, before a run, what a crashed run left more than three hours ago). The
  engine itself never reaches Docker. The CI runs them in a job of their own.
- The filter, on each version and on the Alpine image of 17, with the image's awk: forged `postgresql.conf`,
  `postgresql.auto.conf` and `conf.d` files (carriage returns before names, mixed case, no `=`, octal escapes,
  quotes, `include_dir`) in a real data directory, read by `postgres -C`: every forged value is read before the
  filter, and none after it. On 19, a server started on a data directory whose `pg_hosts.conf` gives a passphrase
  command runs it, and started once neutralized, does not, with `ssl_sni` off. With the image's `tar`, a forged backup
  (names in `..` or absolute, a write through a link it holds, hard links to the system's files, a link for a
  configuration file, a FIFO, a setuid file) writes nothing outside its folder and is refused; a tablespace is
  refused with its own message.
- On each version, and on the Alpine image of 17: the engine contract against the real database; a database written
  ten times a second restored to a minute from complete segments (full and incremental backups from 17 on), from a
  current segment only, and to a time after the last transaction; the restored rows equal the source's rows committed
  by the target (`track_commit_timestamp`); an `archive_command`, a `recovery_end_command` and an
  `archive_cleanup_command` placed in the source's files and by `ALTER SYSTEM` never run in a restored database,
  through segment switches and a restart; a restore to the very end of the uploaded `changes`, to the millisecond,
  while the source is written, gives exactly the rows committed by then; the first segment a restarted capture times
  proves no start; while the receiver is held for 30 seconds and the database written, `changes.end` stays before the
  hold, and moves past it once the receiver resumes; on a quiet database, it moves on with the same bytes; under load
  (`pgbench`, 48 clients), every commit made before a reading's time lies below its position, while a control that
  reads the position first finds commits placed after it; a log `pg_waldump` cannot read fails the reconstruction; a
  role setting, a database setting, a `search_path` that puts trapped functions before `pg_catalog`, and a login
  trigger placed in a restored database run in none of the tasks, nor does a foreign table whose wrapper runs a
  program, listed without a count, while partitions are counted; a restored database keeps the subscription of the
  source stopped, and does not take the publisher's slot when the source lets it go, while the copy-back leaves the
  source's subscription as it is; a capture lets a smart shutdown through and goes on once the database is back; an
  existing replication account loses its memberships, settings, expiry and connection limit, is refused while it owns
  a table, reaches replication and the database `postgres` only, and its verifier stays out of a log that writes every
  statement; a source that changes timeline while captured has its old timeline given up to the switch, the shutdown
  checkpoint included, ends the old lineage with `LineageEndedError`, and is captured on the new one from the same
  slot; no password in any log. The filter keeps `pg_cron` where the image's library knows `cron.launch_active_jobs`,
  and otherwise takes it, pg_net, pglogical, citus, spock, pgactive and bdr out of `shared_preload_libraries`, with or
  without `.so`, as `postgres -C` reads it. From 16 on, with the tasks' `PGREQUIREAUTH`, `psql` connects to a role
  with an md5 or a SCRAM verifier, and refuses a `password` or an `ldap` rule before sending anything.

## Consequences

- The agent stays one image with the tools of 19, and nothing is installed in a database's image.
- The window of restore ends ε plus at most one reading interval behind the last commit received, on the server's own
  clock, and never past what the log holds: about fifteen seconds on a busy database, at most a minute and fifteen
  seconds on a quiet one.
- The readings hold one walsender of each captured database, besides `pg_receivewal`'s, for as long as the capture
  runs: a capture takes two places of `max_wal_senders` (10 by default), three while a backup runs, and none of
  `max_connections`. What closes it: `pg_terminate_backend`, a restart of the server, a network timeout, the watchdog;
  not `idle_session_timeout`, which the session turns off for itself. Each time it opens again after the pause above.
  It blocks `DROP DATABASE postgres` (except `WITH (FORCE)`, which closes it). A smart shutdown (SIGTERM, the stop
  signal of images without `STOPSIGNAL SIGINT`, such as Bitnami's) does not wait for it, as it waits for no walsender.
  It holds no snapshot between readings. With `log_connections` on and a password, it writes three lines at each
  opening (received, authenticated, authorized: "authenticated" exists since 14), and one more at its end with
  `log_disconnections`, rather than as many every 5 seconds; with `log_statement = 'all'`, one line per reading, which
  the replication role, not a superuser, cannot turn off.
- Proposed changes to the engine seam (only the orchestrator changes `@pitrus/core`):
  1. **Settings passed as arguments, still open.** A restored database starts with the original's command; an
     `archive_command` or `shared_preload_libraries` given as `-c` there beats the neutralized files. Decided by the
     orchestration on 2026-12-19: the engine seam will give the start of the copy from the original's (S06), and this
     engine implements it in S11, with the platform's adapter. Until then, this gap stays.
  2. **When a segment's file may go.** Say in the seam that a capture keeps a segment available until the iteration
     asks for the next one, so that the agent uploads before moving on.
  3. **The meaning of `changes`**: settled by S05 (`ChangeTimes`, above).
  4. **The end of a lineage.** A neutral error of the seam (for example `LineageEnded` in `@pitrus/core`) that every
     engine throws, rather than the agent recognizing this engine's `LineageEndedError` by its `code`: taken by S06.
- A restored database keeps off for good what the restore turned off (archiving, subscriptions, synchronous standbys,
  the jobs of pg_cron and TimescaleDB, the outbound libraries), even once pointed to as the production database: the
  step of the procedure that gives it its usual settings back belongs to S18, and the summary lists them meanwhile.
- `allow_alter_system = off` (17 and later) in a restored database makes `finish-restore` fail; the restore settings
  left behind have no effect outside a recovery (specification, section 7).
- Disabling `include`, `include_dir` and `include_if_exists` drops the settings a database keeps in other files
  (`conf.d`) at restore; a restored database starts with those of its two main files and of its command.
- `-X none` makes a backup of an archiving database wait for its archiving; a broken `archive_command` in the
  original stalls backups, which the agent reports as a backup that does not end.

## Amendment of 2026-12-19: the start-up of a restored copy, the filter of the files, the readiness probe

- The settings passed as arguments are no longer a gap: the engine derives the restored database's start-up from the
  original's, as the platform reports it, without the settings that run commands (`restoredStartup`, required by the
  seam, ADR 0021). A start-up that points the server at another data directory or a configuration file of its own
  (`-D`, `data_directory`, `config_file`, `include`) is refused: the restore cannot neutralize those files.
- The filter of the configuration files adds `pgsodium.getkey_script` to the commands it disables, with
  `ssl_passphrase_command`: a backup never makes a command run, even one that only gives a secret. It names those two
  for the restore summary, which gives the remedy: the start-up, which ADR 0021 reads, keeps them. It takes
  `pgautofailover` out of `shared_preload_libraries` with the other libraries that act outside.
- `pg_isready`, in `ready` and in the tasks' wait for a database, names the database `postgres`: without a name, libpq
  asks for the account's own database, which the access rule rejects, and the database logged a FATAL line at each
  probe.

## Amendment of 2026-12-19: the version family and lost log

- The family of a version is its major version: a backup restores only on its major version, and the log changes
  format between two. `17.2` and `17.4` are one family, `16` and `17` two.
- The capture reads the agent's slot each time `pg_receivewal` stops, once the spool's complete segments and the
  current one, as far as it arrived, are given: a `wal_status` of `lost` fails the capture with `LogLostError`.
  PostgreSQL ends the session of a slot whose log it dropped, so a running capture sees it at once, and a capture
  started on a lost slot at its first stop. A reading that fails says nothing, and `pg_receivewal` starts again.
- `retainedLog` reads the distance from the slot's `restart_lsn` to the current position, undefined on a standby or
  without a slot. The reading opens the session the capture reads the clock with, in database replication mode on the
  database `postgres`, hardened the same way, and stops psql past thirty seconds.
- `clearLostLog` drops the slot (`release`) and empties the database's spool folder, whose content the capture gave
  before it failed.

## Amendment of 2026-12-23: the suite on the PostGIS and pgvector images

The website says that Pitrus restores a database on an image built on the official one, such as PostGIS or pgvector:
the tests prove it rather than the reading of the entry point alone.

- The integration suite of 17 runs again on `postgis/postgis` and on `pgvector/pgvector`, pinned by digest like the
  others (`test/images.ts`), each with its whole contract: backups, restores to a minute on each kind of chain, copy
  back.
- Before the first backup, each suite creates its extension, a table that uses it and an index on that table: points
  with a GiST index for PostGIS, vectors with an HNSW index for pgvector. A query that needs the extension and the
  index, with sequential scans off, gives the same answer in every restored database and in the original after a copy
  back. PostGIS's answer reads the table of spatial reference systems.
- PostGIS publishes no arm64 image: its suite runs as amd64, emulated on an arm64 machine (about eight minutes), the
  agent's image staying native. Renovate raises the digests of the three families.

## Amendment of 2026-12-23: the suite on the TimescaleDB image

The website said that Pitrus accepted TimescaleDB's image, but that no test restored it. The suite now runs on it, and
what it found changed the copy back (ADR 0029, amendment of 2026-12-23).

- The integration suite of 17 runs on `timescale/timescaledb` (`latest-pg17`, TimescaleDB 2.32.3 on PostgreSQL 17.12
  when pinned, on Alpine), pinned by digest like the others, with its whole contract. Renovate raises its digest with
  the other families. TimescaleDB publishes no image of 19 yet.
- The image's start writes `timescaledb` into `shared_preload_libraries`, which the start-up settings of the suite's
  source replace: an image of the suite now names the libraries its server preloads, before `pg_stat_statements`, and
  the variables its containers start with (`TIMESCALEDB_TELEMETRY=off`: no report to Timescale from a test).
- Before the first backup, the suite creates a hypertable of ten chunks of a day, compresses five of them into the
  columnstore, creates a continuous aggregate by day and refreshes it, and adds a job of each policy (columnstore,
  retention, refresh of the aggregate), first due the next day. A query with sequential scans off reads the version of
  the extension, the chunks and how many are compressed, the rows of one device over five days, which the chunks'
  bounds and the indexes of the compressed and uncompressed chunks answer, all the rows, the aggregate and the jobs: it
  gives the same answer in every restored database and in the original after a copy back.
- A restored database holds the jobs, and runs none: no scheduler of TimescaleDB starts in it
  (`timescaledb.max_background_workers` 0), while the source runs one. A row written into a compressed chunk and one
  into a new chunk go in (then rolled back). The physical path needed no change: the restore's start-up kept
  `timescaledb` loaded and its jobs off, as planned.
- After a copy back, the original is left in TimescaleDB's restoring mode neither by its settings nor in a new session,
  takes rows, and its scheduler runs the database's jobs again.
- The agent's image needs nothing of the database's: it reads the database as a replica, with the client tools of 19.
  The restore jobs and the copy back run on the database image, Alpine here, which the suite of the Alpine image
  already covered. A restored copy starts from the original's start-up, which `timescale/timescaledb` passes as an
  image Pitrus reads (ADR 0021).

## Alternatives considered

- **A decoder of the log in the agent**, per major version, for exact times of changes: a format PostgreSQL does not
  publish, five versions to follow, and nothing the restore cannot get from `pg_waldump` of the right version.
- **The tools of every version in the agent's image**, to run `pg_waldump` and `pg_combinebackup` of each: an image
  five times larger, for work the database's own image does at restore.
- **`pg_basebackup -X stream`**: the backup would carry its own log, twice what the capture already holds.
- **`pg_basebackup -Ft -z`**: the manifest would no longer be in the stream (`pg_basebackup` injects it only into an
  uncompressed tar), and the bounds would need a second connection.
- **Uncompressed spool**: simpler partial segments, but 16 MiB on disk for each, and the agent's volume holds every
  database's spool.
- **Setting the password with `ALTER ROLE ... PASSWORD 'clear'`**: the password would reach the server's statement
  logs.
- **Keeping `recovery_target_time` always**: a restore to a time after the last transaction would fail to open.
- **Receipt times less a measured lag, or the flush position of `IDENTIFY_SYSTEM` timed by the agent**: the agent's
  clock is not the one that stamps commits, and a lag measured today says nothing of a gap in the past; both can
  announce minutes the log does not hold.
- **An ordinary session for the readings**: it held a place of `max_connections`, failed at that limit, and held back
  a smart shutdown until it ended; reopening it regularly would only make the shutdown wait for the next reopening.
- **A short session per reading**: nothing held open, but three or four lines in the server's log every 5 seconds with
  `log_connections` (up to 69,000 a day), and an authentication every 5 seconds.
- **No margin, by waiting for the transactions in progress at the reading** (a snapshot taken after the clock, then
  the position read once each of them has ended): exact, but a long transaction would hold `changes.end` back for as
  long as it runs.

## Amendment of 2026-12-28: pieces of the current segment as gzip members

The agent uploads the current segment in pieces ([ADR 0062](0062-upload-the-current-segment-in-pieces.md)).
`segmentPiece` decompresses the version the capture gave, takes the bytes after the offset of `from` in the segment,
and compresses them as a gzip member of their own, at the level the capture uses. Members end to end are one gzip
stream (RFC 1952): the reconstruction's `gzip -dc` reads the file a restore joins from them as it read a whole upload,
GNU gzip on the Debian images and BusyBox on TimescaleDB's Alpine image alike. The suite restores from a segment
joined from a whole version and a piece on each version and image.
