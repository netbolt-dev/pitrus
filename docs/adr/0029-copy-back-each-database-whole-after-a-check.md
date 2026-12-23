# 0029. Copy back each database of the instance whole, in one transaction each, after a check the person confirms

- Status: accepted
- Date: 2026-12-20

## Context

The copy back is the default switchover (specification, section 3.4): the person stops the applications, Pitrus
replaces the content of the original with that of the restored database, the person restarts the applications, and the
agent takes a full backup. Until now the copy-back job ran, for each database of the restored instance,
`pg_dump --clean --if-exists` into `psql -1` in the original, and created a database the original lacked.

`--clean` drops only what the dump holds. What the original gained after the restore target stayed: a table, a view, a
function, a partition, an extension, a column, a publication, an event trigger, a large object created after the
minute the person chose. The copy then left a mix of two moments, which neither the person nor the applications chose.
And nothing told the person, before the typed confirmation, what the copy would remove, whether the original had room
for it, or whether its lock table could hold it in one transaction.

The orchestrator decided on 2026-12-20: the copy back replaces the whole content of each
database of the instance; a check before lists what it removes, by kind and by name, and the confirmation covers it;
the check refuses a client still connected, too little space and too small a lock table; two instances with different
databases are refused in v1; what lives outside the databases stays.

What was tried, on 2026-12-20, with Docker on an Apple M1 Pro, PostgreSQL 15 to 19 (the official images):

- removing everything a database holds, then loading the dump, in one `psql -1`: the original became the restored
  database's equal, by its relations, extensions, schemas, publications, large objects, event triggers, foreign
  servers, rows, sequences and the privileges of `public`, on each version;
- a dump with `--clean` does not create `public`: once removed, the load failed on the first object of `public`, and the
  transaction left the original as it was. `public` is now created again as PostgreSQL 15 and later create it, when
  the restored database has one;
- the list of objects of a database, by `pg_identify_object`, gave the same lines on both sides when they were equal
  (30 objects on 15 to 17, 32 on 18 and 19), and exactly what the original gained after the target otherwise;
- the lock table, with the default settings (`max_locks_per_transaction` 64): a copy back of a database of 1,000
  tables (4,000 relations with their indexes and TOAST tables, on each side) passed on 18; 1,100 tables failed with
  `out of shared memory` on 15 and 18. PostgreSQL sizes the table at `max_locks_per_transaction` × (the backends it may
  run + `max_prepared_transactions`): 7,808 entries on 15, 8,640 on 18, with their defaults.

## Decision

### The check

A check job runs on the original's server before the person confirms the copy back (`copyBackCheckPlan`), once both
databases answer, and changes nothing. Its task (`Engine.copyBackCheck`), on the database image, reads:

- the databases that take connections on each side; those only one side has are named;
- for each database both have, the objects of the original the restored database does not have: every object of every
  schema but the system ones (relations, the columns of the relations that have some, functions, types, constraints,
  collations, operators, text search objects, statistics), triggers, policies, rules, extensions, event triggers,
  publications, foreign-data wrappers and servers, large objects; members of an extension stand behind their extension.
  Each by its kind and its identity, as `pg_identify_object` writes them. The first 200 are printed, all are counted,
  and a digest of the whole list, with the lists of databases, is printed;
- the client sessions connected to the original, but its own and those of a role that replicates without being a
  superuser, the agent's;
- the size of each database on each side, the lock entries removing the original's content takes, and those loading
  the restored database's takes;
- for each database both have, whether a copy back from this restored database already replaced it (the setting
  `pitrus.copied_from` of the database names the restored database's host) and it still has exactly the restored
  database's objects: such a database is reported copied, and the copy leaves it unless the person asks to copy it
  again. Its rows are not compared: PostgreSQL keeps no reliable measure, per database, of what was written since;
- the roles the objects of each restored database name (owners, rights, policies, default rights, as
  `pg_shdepend` records them) that the original does not have: a role dropped after the restore target, which the
  restore kept and the copy back, which leaves the accounts, cannot grant to;
- the settings that size the lock table, `max_wal_size` and `max_slot_wal_keep_size`;
- the space free in the work volume of the job, which lies on the disk of the original's volume.

The engine reads the report (`Engine.readCopyBackCheck`) into neutral values (`CopyBackCheck`), and applies two rules:

- **Locks.** The copy of a database holds, in one transaction, an entry of the lock table for each object of the
  original it removes, relations, types, constraints (`NOT NULL` among them from PostgreSQL 18), defaults, functions,
  triggers, rules, policies and large objects alike; and, for what it loads from the restored database, three for each
  relation (`LOCKS_PER_CREATED_RELATION`), one for each other object it creates and gives an owner, functions, schemas,
  standalone types, operators, statistics, publications, languages and large objects alike, one for each member of an
  extension, and one for each object without an owner it gives a comment or a security label, constraints, policies,
  rules, triggers, access methods, casts and transforms. The check counts the first as every row of the database's
  own catalogs that PostgreSQL did not create with it (oid 16384 and above), the second from `pg_class`,
  `pg_largeobject_metadata`, the catalogs of those objects, `pg_depend`, `pg_description` and `pg_seclabel`. The
  database whose copy locks the most needs that count, a fifth more and 64 entries (`LOCK_MARGIN`), against the size of
  the lock table.
- **Space.** The copy needs the size of the largest database of the restored instance (the old content is freed only
  when its transaction ends), the log the original produces meanwhile, 1.6 bytes per byte copied
  (`COPY_BACK_LOG_PER_BYTE`, the factor the plan's announcement of a gap in protection takes) bounded by
  `max_slot_wal_keep_size` + `max_wal_size` when the slot's retention is bounded, and a margin: a tenth of the copy, at
  least 1 GiB.

### The plan

`copyBackPlan` takes the check. It refuses (`ProcedureRefusedError`):

- `databases-differ`: the instances do not have the same databases. The remedy says to create or drop them by hand
  first, or to point the applications at the restored database;
- `not-enough-space`: the space free is less than the copy needs; a space the check could not read refuses nothing;
- `lock-table-too-small`: the lock table cannot hold the copy of the largest database. The remedy: raise
  `max_locks_per_transaction` in the database's start-up settings, then restart it;
- `roles-missing`: the restored databases' objects name roles the original does not have, which it names. The remedy:
  create them in the original. The copy would fail on them, and leave the original as it was.

Its confirmation carries, after the warnings of every switchover, new warnings, each with its numbers:
`objects-removed` (the count, and at most 50 objects, the columns of a relation removed with it left out),
`clients-connected` (the sessions the check saw), `copy-back-size` (the size of each database it loads, the whole
copy, the bound of the log), `copy-back-by-database` (when it loads several databases: each is replaced in its own
transaction, so a failure part way leaves those before it replaced), `databases-already-copied` (below),
`protection-gap` (below) and `instance-kept`. Each is made of numbers and names only, so that the audit log
keeps the warnings a person confirmed as they were shown.

The client sessions are a warning at the check, not a refusal: the person stops the applications after the
confirmation. The copy itself refuses them.

### The copy

The copy-back task (`Engine.copyBack(restored, original, expected)`) first checks again, before it changes anything:

- that the digest of the databases, of the objects removed and of the databases already copied back is the one the
  person confirmed (`expected`), or, when the person asked to copy every database again (`expected.copyAgain`), the
  digest that counts none as copied back (`CopyBackCheck.copyAgainDigest`). An object created or dropped since the
  check, or a database, stops the copy: the person checks again;
- that no client session is connected to the original.

Then, for each database both instances have but those already copied back, one transaction that `psql` reads from
its input: `BEGIN`; the setting `pitrus.copied_from`, the restored database's host; the removal of everything the
database holds (event triggers, publications, large objects, extensions, foreign servers and wrappers, then every
schema but the system ones, in cascade), with a `lock_timeout` of 30 seconds; `public` created again when the restored
database has one; then the archive of the restored database, `pg_dump --format=custom --compress=0
--no-subscriptions`, which `pg_restore --clean --if-exists --single-transaction --file=-` turns into SQL. Its `BEGIN`
is only a warning in the transaction already open, and its `COMMIT`, the only one of the stream, comes once it has
read the whole archive: an archive cut short (the restored database lost, its container restarted, the process
killed) makes `pg_restore` fail before it, and `psql` reaches the end of its input without `COMMIT`; the server rolls
the transaction back as `psql` disconnects.

Two loads were given up. `psql -1` commits at the end of its input, whatever ended it: a `COPY` cut at the end of a
line raises no error, and a dump cut short was committed. The plain dump with a `COMMIT` sent only once `pg_dump`
ended well was not enough either: a plain dump writes the data of the large objects between a `BEGIN` and a `COMMIT`
of its own, and that `COMMIT` committed the removal and everything loaded so far, the rest of the dump then running
outside any transaction. A grant to a role the original no longer has, after the large objects, left the original half
replaced while the job said nothing had changed (found on 2026-12-20 by the review of the step, then tested on
PostgreSQL 15 to 19: a database with a large object, a grant that fails after it, and a load ended while it builds the
indexes, after the large objects, each leave the original as it was). The session sets `statement_timeout`,
`idle_in_transaction_session_timeout` and, from 17, `transaction_timeout` to 0: no timeout of the original's settings
stops a long copy. `psql` writes its errors tersely (`VERBOSITY=terse`): never the line of data a `COPY` failed on.

A database whose copy fails is left as it was, and the copy stops there, exit 1; an error of the lock table adds the
remedy to the job's output. `psql` exits with 3 on an error of the SQL, which rolls the transaction back: nothing
changed. When the `COMMIT` was sent and `psql` ended otherwise (the connection to the original lost), or `pg_dump`
failed after `pg_restore` read a whole archive, the job cannot tell whether it was applied: it says so, exit 3, and a
new check tells apart. Once every database holds its copy, the job removes the settings `pitrus.copied_from`, and
exits 1 if one stays: a new copy back then leaves every database as it is, and removes them.

### Resuming a copy back that stopped part way

Each database is replaced in its own transaction, one after the other: a copy back that stops part way leaves the
databases before it replaced, and the others as they were, which the confirmation says (`copy-back-by-database`). The
procedure's copy step is then blocked; the person checks the copy back again. The new check reports the databases
already copied back from this restored database, whose objects still equal its: the setting `pitrus.copied_from`,
written in the transaction that replaced the database, names this restored database, and the database has exactly the
restored database's objects. Their rows are not compared: what was written in them since (applications started again
on the instance meanwhile) stays. The confirmation names them (`databases-already-copied`) and says so; the copy back
leaves them as they are, then copies the others, or, when the person asks (`CopyBackInput.copyAgain`), copies every
database again, the confirmation then without that warning. A database whose objects changed since it was copied back
is copied again, with what the copy removes listed.

The setting is the only thing a copy back writes outside the content it loads. It goes when every database holds its
copy; a copy back that fails to remove it fails, and the next one removes it. When the person abandons a copy back that
stopped part way, its clean-up runs a job on the original that removes the settings naming this restored database
(`Engine.copyBackMarksCleared`), and leaves those naming another: a later copy back from it copies every database
again.

The copy no longer creates a database: the check refused instances with different databases.

### A copy back larger than the log the original keeps

A copy back writes 1.6 times as much log as the databases it loads, indexes included (measured below). The original
keeps for the agent at most `max_slot_wal_keep_size` + `max_wal_size` of it (2 GiB + 1 GiB by default); the agent
uploads it at the pace of its link to the bucket. A copy back larger than that bound and than what the agent holds
waiting for its uploads (its outbox, 64 segments of 16 MiB) may outrun the agent: the database then drops the log past
the bound, the agent sees it lost, and starts a new chain with a full backup, which the copy back asks for anyway.

What is lost is the copy back's own log, which no restore needs: a minute during the copy is not one to restore to.
The agent has caught up before the copy starts (the applications are stopped, and the check ran), so the restore window
before the copy back stays whole. What the copy back leaves is a gap in the protection, from its end to the end of the
next full backup: the original, with its applications started again, cannot be restored to a minute in between.

The plan announces it as a risk when the log the databases loaded write (their size times `COPY_BACK_LOG_PER_BYTE`, 1.6
as the trial measured it, below) outgrows the bound and the agent's outbox (`CopyBackInput.agentQueueBytes`, when the
caller gives it) (`protection-gap`): the size of the databases after the copy back, the bound, and, when the caller
gives the pace of the original's latest full backup (`CopyBackInput.latestFullBackup`, which `latestFullBackup` reads
from the chains' indexes: what it uploaded and how long it ran), the agent's upload rate and the expected duration of
the next full backup, scaled by the size of the databases. Without an unbounded retention, which would fill the
database's disk, no setting of Pitrus avoids it.

### What stays

What lives outside the databases stays as it is: the accounts and their passwords, the instance's settings, the
databases' own settings (`ALTER DATABASE ... SET`) and owners, replication slots (the agent's among them), and the
original's subscriptions, which the dump leaves out (`--no-subscriptions`). The default privileges a database holds
outside any schema stay too: the dump sets those of the restored database over them.

## Consequences

- The person sees, before typing the confirmation, what the copy removes, how much it writes, and that the accounts and
  the settings stay. The confirmation covers exactly that list: the copy stops if it changed.
- Two instances with different databases cannot be copied back in v1; the person creates or drops the databases by
  hand, or points the applications at the restored database.
- The lock rule counts what the copy locks. The trial of the large database measured 4 726 entries held for the 1 240
  relations a first rule counted: removing a relation also locks its types, constraints and defaults. A second rule,
  five entries per relation, still accepted a copy back the lock table refused: 300 tables of 20 columns with a
  `DEFAULT` and a `CHECK` each lock 15 310 entries on PostgreSQL 17, for 6 000 counted. The orchestrator decided on
  2026-12-20 that the check counts the objects the copy locks, from the catalogs, with a margin. A third rule counted
  for the load only relations and large objects, and accepted on PostgreSQL 19 a copy back of 9 000 functions that ran
  out of shared memory: the dump locks each object it creates by its `ALTER … OWNER TO`. The measures, from `pg_locks`
  before the commit, fast-path locks left out, in rows (one per mode) and in the distinct entries the table spends.
  Removing, with the same schema on both sides:

  | Schema, on both sides                         | Removal counted | Held, 17 (rows) | Held, 18 (rows) |
  | --------------------------------------------- | --------------: | --------------: | --------------: |
  | 300 tables, 20 columns, `DEFAULT` and `CHECK` |  13 500, 13 800 |          15 310 |          15 605 |
  | 300 tables, 20 columns `NOT NULL`             |    1 500, 7 800 |           3 310 |           9 605 |
  | 101 tables, foreign keys, checks, 2 indexes   |    1 905, 2 006 |           3 925 |           4 021 |
  | 100 tables, views, functions, enums, triggers |    2 000, 2 100 |           3 712 |           3 807 |
  | 1 000 large objects                           |           1 000 |           2 011 |           2 004 |

  The removal counted on 17, then on 18; the rows held are the removal's and the load's together. Removing alone held
  the count plus 9 rows at most. A fourth rule left out the objects without an owner that the dump comments, which
  `COMMENT ON` locks: on PostgreSQL 19, 300 tables of 20 columns with each `CHECK` commented held 27 005 entries for
  25 984 asked. With the rule of now, the same schema on both sides, on PostgreSQL 19, which has no reserve, in
  distinct entries, the margin in what is asked:

  | Schema, on both sides                             | Removal |  Load |  Asked |   Held |
  | ------------------------------------------------- | ------: | ----: | -----: | -----: |
  | 300 tables, 20 columns, each `CHECK` commented    |  19 800 | 7 800 | 33 184 | 27 005 |
  | 300 tables, 20 columns, `DEFAULT` and `CHECK`     |  13 800 | 1 800 | 18 784 | 15 004 |
  | 9 000 functions                                   |   9 000 | 9 000 | 21 664 | 18 003 |
  | 300 tables with a commented policy, trigger, rule |   1 801 | 1 801 |  4 387 |  3 307 |
  | 11 extensions of contrib                          |   2 714 | 1 508 |  5 131 |  3 973 |
  | 200 partitions with statistics, a view, a schema  |   1 018 | 1 419 |  2 989 |  1 834 |

  The count without the margin fell short of the entries held by 3 at most on these schemas; it counts some objects
  twice, a relation three times for its two entries. PostgreSQL 15 to 18 hold 1.5 to 1.8 times the nominal size of their
  lock table in their reserve of shared memory; PostgreSQL 19 allocates the table whole at its start and holds no more.
  Three tests give the original and the restored database a schema, and the original the least lock table the check
  accepts (20 connections keep it small): 300 tables of 20 columns, each `NOT NULL` with a `DEFAULT` and a `CHECK`,
  which ran out of shared memory with the second rule; 9 000 functions, which ran out of it on 19 with the third; and
  the same tables with each `CHECK` commented, which ran out of it on 19 with the fourth. The copies back pass on 15 to
  19; on 15 to 18, the reserve hides an undercount, and only the pass on 19 proves the load's count and the margin. The
  check holds for the objects it counts. It leaves out the rights granted on objects of the system and the roles the
  load names, which take a few entries the margin covers; an object a copy locks beyond the count and the margin would
  make the copy fail in its transaction, the original as it was, with the remedy. The rule refuses some copies back the
  lock table holds, up to about twice as large for databases of tables (1 000 tables with a sequence and a TOAST table
  need 30 064 entries, for 17 009 spent), more on 15 to 18 with their reserve: the remedy, a larger
  `max_locks_per_transaction` and a restart, costs little memory per entry.

- The roles check is an estimate too: `pg_shdepend` records owners, rights, policies and default rights, not the
  bootstrap superuser, which both instances share. A role the dump names otherwise fails the copy, which leaves the
  original as it was.
- A subscription of the original loses the tables the copy dropped and created again: it needs
  `ALTER SUBSCRIPTION ... REFRESH PUBLICATION` after the copy, which the screen of the copy back says.
- The check and the copy run on the database image, with its `pg_dump`, `pg_restore` and `psql`, and the tools of its
  system (`sort`, `comm`, `md5sum`, `df`), present on the Debian and Alpine images.
- The measures on the large database of the trials (ADR 0030) are added here by step S12: duration, locks, log
  produced and retained, the agent's queue and upload rate, disk, twice each, then a restore to a later minute. The
  trial (`pnpm --filter @pitrus/live copy-back`) runs the core's plans directly, with the member's key: the copy back
  redeploys the agent, whose definition the trial holds. `apps/restore-cli` has no `copy-back` command, which step
  S12 had planned; the orchestrator accepted this on 2026-12-20. The trial runs in one slot of the test Dokploy, or
  in two (`PITRUS_COPY_BACK_PART=1`, then `2`), each part activating the database and putting everything away.

- The first attempt of the trial, on 2026-12-20 from 09:55 (UTC+1), stopped before the copy back on a measure the
  trial read wrongly (fixed since). It gave the duration of the activation of the large database (10.8 GB) with its
  first full backup: 2 093 s, the full backup's own duration not read apart. If the full backup took most of it, the
  agent sent about 5 MB of the database per second. On an Apple M1 Pro, what the agent does to each byte of a full
  backup (gzip at level 1, age, the SHA-256 of the object, the SHA-256 and MD5 of each part) runs at 108 MB/s of
  database, gzip setting the pace and keeping 36 % of the bytes; on the test server, three times slower for the
  encryption (ADR 0019), about 35 MB/s. From the same machine, the test bucket takes 32 MB/s on one connection and
  63 MB/s on two, the agent's setting. Neither the agent's work nor the bucket explains 5 MB/s: what remains is the
  server's own link to the bucket, or its disk, read by `pg_basebackup`. The trial now reads the pace of each full
  backup from its index (`times` and the object's size), apart from the activation, to tell them apart.
- The first part of the trial, on 2026-12-20 from 13:34 (UTC+1), with the copy-back script of the time (`psql -1`;
  the large database has no large object), on PostgreSQL 18 and the 10.8 GB database: the restore to the minute,
  666 s; the check, 14 s; the copy back, 1 896 s in all, of which 1 124 s for the copy job, 9.6 MB of database per
  second; 17.1 GB of log written for 10.77 GB of databases, 1.59 per byte, which `COPY_BACK_LOG_PER_BYTE` takes as
  1.6; the slot retained at most 2.5 GB, the agent held at most 1.7 GB and lagged at most 91 s; the disk used grew from
  37.6 GB to 48.7 GB. The gap in protection came as announced: the agent saw its log lost and started a new chain
  during the copy, its outbox filled seven times, and the full backup after it took 600 s for 5.0 GB. The lock table
  held at most 4 726 entries during the copy, where the rule counted 1 240: the rule undercounts here by almost four,
  more than the measures of 1 000 tables above. The lock table (8 640) held it; a database twice as rich in relations
  would have passed the check of the time and failed the copy, which leaves the original as it was, with the remedy.
  The rule now counts what the copy locks (above). The times the agent took to catch up and its upload rate were not
  read: the trial's wait downloaded the whole repository at each poll, which it no longer does.
- The second part of the trial, twice on 2026-12-20, from 18:22 (UTC+1) with the rule of locks of the time, then from
  21:41 with the rule of now (commit 81259b2), on PostgreSQL 18 and the 10.8 GB database, the second run's figures
  first: the activation with its first full backup, 733 s and 828 s, the full backup itself 5.0 GB in 566 s (8.8 MB/s)
  and 652 s (7.7 MB/s); the restore to the minute, 694 s and 700 s, the disk used growing from 28.8 GB to 44.1 GB; the
  check, 11 s and 10 s, two objects removed (a table created after the minute, and its column), 62.0 GB free for 14.5 GB
  needed, 5 448 lock entries needed of 8 640 with the rule of now, 6 205 with the one before, no session; the copy back,
  827 s and 1 456 s in all, of which 818 s and 1 439 s for the copy job; 17.1 GB of log written both times; the slot
  retained at most 2.5 GB and 2.4 GB; the lock table held at most 4 730 entries; the agent held at most 2.3 GB and 2.1
  GB and lagged at most 58 s and 107 s, caught up 997 s and 916 s after the copy, and uploaded 13.6 GB at 7.5 MB/s and
  5.8 MB/s; the disk used grew from 39.1 GB to 50.9 GB; the full backup after it sent 5.0 GB in 819 s and 756 s. The
  confirmation warned of the gap in protection, as planned. The repository verified whole, with no issue, in 2 860 s and
  2 881 s. The copy job's duration varies by almost two between the runs, on a test server shared with other trials.
- Open defect: the restore to a later minute, after the copy back, failed both times, the original and the repository
  sound. What is known: the restore tool stopped after 239 s and 246 s, when Dokploy marked a deployment of the job that
  fills the copy, or of the helper that creates its data volume, as failed ("The deployment of a compose service ended
  with error"); none of the job's tasks wrote a line, so its containers most likely never ran. The restore read a chain
  the agent opened during the copy back, with one full backup and 476 segments; the restore to the minute before the
  copy back, from a chain with far fewer segments, passed each time. A compose file with a list of 476 segments in a
  `configs` entry starts with `docker compose up` on a workstation: its size alone is not the cause. What is missing:
  the log of the failed deployment, which the Dokploy adapter does not read (Dokploy serves it at
  `deployment.readLogs`). A smaller trial looks for the cause, and its fix follows in a step of its own.
- Proposed for a later step of the agent, which the orchestrator decides: a planned break of the capture. The copy-back
  plan would tell the agent, before the copy, to close its chain at the current position and leave the slot's log
  alone until the full backup that follows; the agent would neither alert on a loss it was told of, nor upload log no
  restore needs, nor fill its outbox. The gap stays the same, from the end of the copy back to the end of the full
  backup, but it is planned and quiet instead of an incident.

## Alternatives considered

- **Keep `pg_dump --clean` alone.** It leaves what the original gained after the target, without saying it.
- **Drop and create each database again** (`pg_dump --create`, or `DROP DATABASE`). It needs no client and no
  replication connection on the database, changes its identifier, loses its own settings and owner, and cannot run in
  one transaction with the load: a failure would leave no database at all.
- **List the objects removed in the SQL of one side.** Comparing needs both lists in one place; a temporary table in the
  original would change it during the check. The two lists are compared by the task, as sorted lines.
- **Refuse the sessions at the check.** The applications are stopped after the confirmation, so the check would always
  refuse; it warns, and the copy refuses.
- **Pace the copy to the agent's upload.** Feeding `psql` only as fast as the slot's retention falls would keep the
  log whole, but the copy back would last as long as the upload of its whole log, applications stopped meanwhile:
  downtime traded for a gap in the protection, which most people would not choose.
- **Widen the slot's retention for the copy back.** It would keep the log whole at the risk of filling the
  database's disk, the risk `max_slot_wal_keep_size` exists for (ADR 0013).
- **Copy the databases the original lacks.** Creating a database runs outside a transaction, and the agent would not
  follow it; left to the person in v1.

## Amendment of 2026-12-23: a database that holds TimescaleDB

The suite of the engine on TimescaleDB's image (ADR 0013, amendment of 2026-12-23) found that the copy back failed on
it, twice, the original left as it was each time:

- the removal dropped every event trigger, and PostgreSQL refuses to drop one an extension owns:
  `cannot drop event trigger timescaledb_ddl_command_end because extension timescaledb requires it`. The removal now
  leaves the event triggers of an extension, which go with it;
- the load then failed on the rows of the first chunk (`could not find hypertable with id 1`): TimescaleDB routes each
  row through its catalog, which the same archive loads. TimescaleDB loads a dump in its restoring mode,
  `timescaledb.restoring` on, which its documentation sets with `timescaledb_pre_restore()` and takes off with
  `timescaledb_post_restore()`.

The copy now:

- checks, before it changes anything, each database to copy whose restored copy holds TimescaleDB: the archive creates
  the extension without naming a version, so at the version the original's image creates, and TimescaleDB loads a dump
  only into the version that wrote it. The session that loads it must not have loaded another version either: where
  the original holds TimescaleDB at an older version than its image creates (an image updated without
  `ALTER EXTENSION timescaledb UPDATE`), the session's first statement loads that version, and the creation of the
  other ends the session (`"timescaledb" already loaded with a different version`, tried by hand on 2.32.2 and 2.32.3).
  A database of another version on either side is refused, nothing changed, with the versions named and the remedy:
  update TimescaleDB where it is older, or give the original an image that creates the restored database's, then check
  again;
- loads such a database with `SET timescaledb.restoring = on`, for the session of its transaction, after the removal
  and before the archive, rather than with `timescaledb_pre_restore()`. That function also writes the setting into the
  database's own settings, which the copy's transaction would commit: until the end of the restore, every session would
  start in that mode, and a row it wrote into a hypertable would go outside its chunks, where no query reads it once the
  mode is off. And it belongs to the extension the removal drops, which the original may not hold;
- ends TimescaleDB's restore once every database holds its copy, before it removes the setting `pitrus.copied_from` of
  each: `timescaledb_post_restore()`, where the database holds the extension, checks that the catalog loaded is of the
  extension's version, takes off a restoring mode the database's settings would keep, starts the database's jobs again,
  and from PostgreSQL 19 gives the foreign keys TimescaleDB's own checks back. A database where it fails keeps the
  setting, and the job fails: a new copy back leaves the databases as they are, ends their restore and removes it. The
  clean-up of an abandoned copy back ends it too, in the databases whose setting names this restored database.

The copy does not stop the scheduler of the original's jobs before the removal, as `timescaledb_pre_restore()` does: a
copy that then failed would leave the jobs stopped while it says that nothing changed. A job that holds a lock longer
than the removal's `lock_timeout` makes the copy fail instead, the original as it was.

What a copy back of TimescaleDB leaves, which the guides say:

- its dump keeps the jobs, not their history (`_timescaledb_internal.bgw_job_stat`): once the copy is committed, the
  original's scheduler runs each job of the database at once, then on its schedule. The suite counts the three jobs it
  created run after the copy back;
- the jobs TimescaleDB creates itself (its telemetry, the retention of the jobs' history) come back as it creates them:
  a change made to them is lost. The setting `timescaledb.telemetry_level`, the instance's, stays.

Proposed for a later step, which the orchestrator decides: the check reads the versions of TimescaleDB on both sides,
and the plan refuses a copy back the copy would refuse, before the confirmation. Today the refusal comes at the copy,
after the typed confirmation: the interface says that a job of the procedure failed, and the job's log, on the
platform, says why.

## Amendment of 2026-12-23: TimescaleDB before 2.26

The copy back of the amendment above was tried on TimescaleDB 2.32.3 alone. On 2.17.2 and 2.25.2 it failed, the
original left as it was, although both sides held the version the original's image creates:
`extension "timescaledb" has already been loaded with another version`. The session loads TimescaleDB's library at its
first statement, where the original holds the extension; the removal then drops the extension, and the archive creates
it again. Up to 2.25.2, TimescaleDB's loader refuses to create the extension in a session that loaded it, whatever the
version. From 2.26.0 it lets the same version through, without loading it again.

- The copy now does the same on every version: where the original holds TimescaleDB, it sets
  `timescaledb.disable_load` on for its session, after the removal and before the archive. The loader then leaves the
  creation alone: the library is loaded, its hooks in place, and only the SQL objects are created. The check that the
  three versions are the same comes before, as it did.
- Where the original does not hold TimescaleDB, its session loaded nothing, and the loader must load the library as
  the archive creates the extension: the setting stays off.
- Tried by hand on 2.17.2 (its client tools replaced by those of 17.12, since the copy refuses its own), 2.25.2 and
  2.32.3, the original holding TimescaleDB or not: compressed chunks, continuous aggregate and jobs come back, rows go
  in, the scheduler runs the jobs again, and no setting of TimescaleDB is left in the original. The unit tests of the
  copy hold where the setting goes.
- An integration test of about ten seconds copies back on 2.25.2, the last release with the old rule, into a database
  that holds TimescaleDB and into one that does not (`test/copy-back-17-timescaledb`). It first checks that the loader
  of its image still refuses, without which it would prove nothing: the tag of that image stays at 2.25.2.

Whatever its TimescaleDB, an image whose `pg_dump` is older than 15.14, 16.10 or 17.6 is still refused (ADR 0013). On
17, the images of TimescaleDB carry a later one from 2.21.4: a database on an older image is restored, and is copied
back only once the image and the extension, in each database that holds it on both sides, are updated.

## Amendment of 2026-12-23: the check reports what the copy would refuse

The copy refused two things its check did not report: a `pg_dump` older than 15.14, 16.10 or 17.6 (ADR 0013), and a
TimescaleDB of another version than the original's image creates, on either side (first amendment above). The person
learnt it from the log of a job, after they had typed the confirmation and stopped their applications. Seen on
2026-12-23 on `timescale/timescaledb:2.17.2-pg17`, whose `pg_dump` is 17.2: the check passed, the copy was refused. The
step proposed by the first amendment is done, and covers `pg_dump` too.

- **One rule, two scripts.** The check and the copy read the release of `pg_dump` (`pitrus_read_dump`) and the versions
  of TimescaleDB (`pitrus_timescaledb`) with the same functions of their common prelude, on the same image, the
  original's. The copy keeps both refusals, before it changes anything: an image or an extension may change between the
  check and the copy, and the digest the person confirms does not hold versions.
- **The seam.** `CopyBackCheck` gains two optional findings, absent when the copy refuses nothing: `outdatedTool`, a
  tool of the original's image with its release and the one needed; and `addOnVersions`, an add-on with the version the
  original's image creates, none when the image does not hold it, the databases where the versions differ, with the
  version on each side, and the statement that updates it. The names (`pg_dump`, `TimescaleDB`) and the statement
  (`ALTER EXTENSION timescaledb UPDATE`) are data in the engine's words, as the kinds of the objects removed are; the
  core and the interface say _tool_, _add-on_ and _image_. Optional, since a check kept before this change, from which
  a copy back can still be planned, does not have them: the copy then refuses, as it did.
- **The plan.** `requireCopyable` refuses `tool-outdated` and `add-on-versions-differ`, after the four refusals it had.
  A database already copied back from this restored database is left as it is, so its versions refuse nothing, unless
  the person asks to copy every database again.
- **The screen** of the check lists each with its remedy, as the others: a later image for the original; or the same
  image on both sides, then the statement, first in a new session, in each database named where the add-on is older.
  `postgres` is among them: `timescale/timescaledb` creates the extension in `postgres` and `template1` as well as in
  the database it creates, so every database created since holds it too.

A `pg_dump` whose release cannot be read, such as a pre-release's, is reported as it writes it, and refused as before.

What was tried: the unit tests run both scripts against the same stand-ins, for eleven releases of `pg_dump` and nine
sets of versions, and hold that the check reports exactly what the copy refuses. The integration suites run the check
on the images of 15, 16 and 17 with a stand-in of `pg_dump` that says a refused release, no older image being pinned
for it; and, on the image of TimescaleDB, which still holds the versions before its own, with the extension at the
version before in `app` and `postgres`: blocked, then updated by the statement the check gives, then copied back. By
hand, once, from the real `timescale/timescaledb:2.17.2-pg17` to the image pinned by the suite: blocked for its
`pg_dump` 17.2, then, both sides on the later image, for the versions, then updated on both sides and copied back.

The images of TimescaleDB hold a `pg_dump` the copy back takes from 2.21.4 on 16 and 17. On 15 it comes later: that of
2.26.0 is still 15.13, that of 2.28.3 is 15.18; the images between the two were not looked at.

Rejected: refusing at the restore, or at the protection, an image whose `pg_dump` the copy back refuses. The restore
does not run it, the repoint does not either, and the remedy is quick once a copy back is wanted.
