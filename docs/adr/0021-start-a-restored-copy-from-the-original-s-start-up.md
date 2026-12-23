# 0021. Start a restored copy from the original's start-up, read and neutralized by the engine

- Status: accepted
- Date: 2026-12-19

## Context

A restored copy takes everything that makes the original run (specification, section 4.5), its start-up included: on
Dokploy, the `command` and the `args` of the database. A setting passed at start-up (`-c archive_command=...`) beats
every configuration file, so the files the restore neutralizes (ADR 0013) do not protect a copy started with the
original's start-up as it is: it would archive into the original's archive, run its subscriptions, or load the
libraries that reach outside. ADR 0016 put `restoredStartup` in the engine seam, optional until an engine gives it,
and left to step S11 the engine's side, the adapter's, and three points of the reviews:

- the review of S07 (`-c shared_preload_libraries=...` loads pg_net or pglogical in the copy; `-c config_file=...`
  points at a file the platform mounts into the copy unchanged, which no filter reads; the settings the restore keeps
  off for good lose against a `-c`);
- the review of S06 (R7): deactivation requires the check after the restart to answer "no", which an engine whose
  activation settings hold their defaults would never give;
- a minute after the last commit: the core must give its source, and the engine set no target and replay the log it
  is given.

What was read or run, on 2026-12-19:

- Dokploy v0.31.12 (`packages/server/src/utils/databases/postgres.ts`): a database's service gets
  `Command: command.split(" ")`, which replaces the image's entry point, and `Args: args`, which replace its command.
  The official image's entry point (`docker-entrypoint.sh`) puts `postgres` before arguments that start with `-`.
- PostgreSQL's `postmaster.c` (`getopt` of the server) and `ParseLongOption`: `-c name=value` in one item or two,
  `--name=value`, a `-` in a name read as `_`, names without case.
- The integration suite of `packages/engine-postgres`, on the five versions and the Alpine image of 17, with a source
  whose own command holds `-c archive_command=...` and `-c shared_preload_libraries=pg_stat_statements`.

## Decision

### The start-up of a copy

`Engine.restoredStartup(original)` is required. `RenderedSettings` of the arguments channel gains `command`, the
words of a command of the database's own in place of the image's entry point; the engine never renders one, and the
adapter reports it with the arguments. The PostgreSQL engine reads the start-up as the platform runs it:

- the program: no command (the image's entry point, with `postgres` or options), or a command whose first word is the
  entry point `docker-entrypoint.sh` (followed by `postgres` or options) or the server `postgres`, whatever its folder;
  anything else, an empty word included, is refused;
- the options, as the server's `getopt` reads them: `-c name=value` in one item or two, `-cname=value`,
  `--name=value`, the options that set a harmless setting with a value (`-B`, `-d`, `-f`, `-h`, `-k`, `-N`, `-p`, `-S`,
  `-W`) or without one (`-e`, `-F`, `-i`, `-l`, `-O`, `-P`, `-s`); `-D`, attached or not, is refused with
  `config_file` (below); anything else (`--single`, `-C`, an argument that is not an option, grouped flags, a name
  that is not a setting's, a control character, in a value too) is refused;
- the lines of a configuration file, for a platform of that channel: `name = 'value'` without escapes, or a plain
  value, blanks and comments; anything else is refused.

Each setting, its name read as PostgreSQL reads it, is then:

- **left out** when it runs a command, loads code from elsewhere or steers a recovery, the list of the filter of the
  files (ADR 0013): `archive_command`, `archive_cleanup_command`, `archive_library`, `archive_mode`,
  `recovery_end_command`, `restore_command`, `dynamic_library_path`, `jit_provider`, `extension_destdir`,
  `extension_control_path`, `primary_conninfo`, `primary_slot_name`, `promote_trigger_file`, `standby_mode`,
  `recovery_min_apply_delay`, `recovery_target*`, and the start-up code of PL/Perl, PL/Tcl and PLV8;
- **left out** when the restore keeps it off for good in the copy's `postgresql.auto.conf`, which it would beat:
  `max_logical_replication_workers`, `synchronous_standby_names`, `cron.launch_active_jobs`,
  `timescaledb.max_background_workers`, `ssl_sni`;
- **left out** when it lists libraries with more than bare names (a path, a quote, an escape);
  `shared_preload_libraries` keeps its list without pg_net, pglogical, citus, spock, pgactive, bdr, pgautofailover
  (pg_auto_failover's monitor probes the other nodes), and pg_cron, which the restore keeps loaded only where its
  library knows `cron.launch_active_jobs`, a fact of the image this function cannot see;
- **refused** when it points the server at a configuration file the restore cannot neutralize: `config_file`, an
  `include` directive, or another data directory (`data_directory`, or the option `-D`), whose `postgresql.conf` the
  server reads in place of the one the restore filtered. The platform mounts those files into the copy unchanged, and
  every line of them would apply: with `-D /etc/pgconf`, the review of S11 saw the mounted file's
  `ssl_passphrase_command` run and its libraries load, only the data directory's `postgresql.auto.conf` winning back
  what it writes;
- **kept** otherwise, the files the server is pointed at included (`hba_file`, which activation sets, `ident_file`,
  `hosts_file`, the log's folder): they are the original's own, not the backup's.

Two settings that run a command are shared between the two sides: `ssl_passphrase_command` and
`pgsodium.getkey_script`, which only give the copy a secret it needs to start or to read its data.

- **Kept in the start-up.** Without the first, a database whose TLS key is encrypted gives a copy that does not
  start, a failure rather than a refusal. The start-up comes from the platform, which only the person sets and the
  agent cannot touch, and its value is the original's own.
- **Disabled in the files of the copy**, which come from a backup (the filter of ADR 0013). A backup never makes a
  command run, even signed: an agent that is compromised can sign, and the neutralization is the second barrier the
  specification promises (section 6). The review of S11 showed it on PostgreSQL 17: a forged `postgresql.conf` with
  an encrypted key and its own `ssl_passphrase_command` ran its command when the copy started. The filter names what
  it disabled, on its output and in the setting `pitrus.disabled_secret_commands` of the copy's
  `postgresql.auto.conf`, written each restore over any value a backup holds; the restore summary reads it and says,
  for each, the remedy: set it in the start-up arguments of the original database.

The settings of the archive and of the recovery, which send or fetch log outside, stay left out of both. `pljava.*` is
not added to the list: nothing of PL/Java runs before a function of the language is called.

The command keeps its words but those left out, so a `-c` and its value may straddle the command and the arguments.
The refusal is an `UnreadableStartupError` whose message names the kind of item, never an item: a start-up may hold a
secret. The engine contract checks, on samples the subject gives (now required), that a copy keeps no setting that
runs a command and that a refusal quotes nothing of the start-up.

### The environment and the image

The start-up carries the database's environment (`RenderedSettings.environment`, each value a `Secret`), and
`restoredStartup(original, copy)` is given the copy's image and the folder its data volume is mounted on
(`CopyContext`): a variable acts on the server as an option does, and an image decides what reads the start-up.

- **The image.** The engine reads the start-up of the official `postgres` image and of those built on its entry point
  (`postgis/postgis`, `pgvector/pgvector`, `timescale/timescaledb`), from Docker Hub, by any tag or digest. Any other
  image (Bitnami, Spilo for Patroni, another registry) is refused: its entry point reads other variables and other
  files, which the engine cannot neutralize. The refusal names the entry point, not the image.
- **The environment.** Every variable is kept but those that make a program run code it would not otherwise run: every
  `LD_*` (`LD_PRELOAD`, `LD_AUDIT`, `LD_LIBRARY_PATH` and the others of the dynamic loader, which load a library into
  every process of the copy, the server's included, before any setting applies), `GCONV_PATH` (glibc's iconv loads from
  it the shared modules a `gconv-modules` file names, and the server calls iconv through gettext to convert its
  translated messages: a `GCONV_PATH` into the restored folder would run code from the backup), and the variables a
  shell reads code from: `BASH_ENV` and `ENV` (a file it runs before its script), `SHELLOPTS` and `BASHOPTS` (with
  `xtrace`, bash prints `PS4` before each command, expanding its command substitutions) and `PS4`, and those of the
  interpreters plpython and plperl embed in the server: `PYTHONPATH`, `PYTHONHOME` and `PYTHONSTARTUP`, `PERL5LIB`,
  `PERLLIB` and `PERL5OPT` (folders of modules, a file to run, options that load a module). A bash function exported by
  the environment (`BASH_FUNC_name%%`) has no variable's name and is refused with the others below. The names left out
  reach the restore summary (below), as the secret commands do. `PATH` is kept: it names folders whose programs the
  image already holds, and a program of the person's own would need a file the image does not have; `LOCPATH` and
  `TZDIR` read data, locales and time zones, not code, and are kept too.
- **`PGDATA`** is kept only when it is the data volume's folder or a plain folder under it: characters among
  `[A-Za-z0-9._/-]`, no `.`, `..` or empty part. The restore fills that folder, which the copy then starts on;
  elsewhere it is refused, as `-D` is. When the field sets it twice, the last line wins, as for the platform.
- **A variable the platform cannot read for Pitrus**, as a reference it cannot resolve (below), comes as a refusal
  from the adapter (`StartupVariable.unread`), which the engine gives as it is. A variable whose name is not one
  (`[A-Za-z_][A-Za-z0-9_]*`) is refused too. A refusal names the variable's kind, never a value.
- **The restore** reconstructs into the folder `PGDATA` names, given to the reconstruction as `PITRUS_PGDATA`, so
  that the copy starts on what it filled (`RestoreRequest.startup`).

On Dokploy, a database's `command` replaces the image's entry point with `command.split(" ")`, and an empty field
gives no command; the adapter reports it so, and `args` as they are. The `env` field is read exactly as Dokploy
v0.31.12 prepares it for the container (`prepareEnvironmentVariables`, `packages/server/src/utils/docker/utils.ts`):

- the text is Dokploy's own lines first, `POSTGRES_DB`, `POSTGRES_USER` and `POSTGRES_PASSWORD`, then the field, so a
  line of the field overrides them;
- it is parsed by dotenv 16.4.5, the version Dokploy depends on, which the adapter depends on at that exact version:
  `\r\n` and a `\r` alone end a line, a value without quotes stops at `#`, a quoted value may span lines, the last
  line of a name wins;
- each value then has its references replaced as Dokploy replaces them, in its order: `${{project.NAME}}` by the
  project's shared variable, `${{environment.NAME}}` by the environment's, `${{NAME}}` by another variable of the
  service's own text. Dokploy refuses to start a service with a reference it cannot resolve; the adapter refuses it
  too, and also refuses what it cannot read for Pitrus: a reference to the vault (`${{vault.`), and an encrypted line
  (`enc:v1:`). The reasons name no variable.

`create-database` gives the copy the start-up it is given in `apply` and checks it in `observe`: the command joined
back with spaces, the arguments, and the original's `env` without the lines that set the variables the start-up
leaves out, every other line as it was, references included. The adapter then reads the text it would write as
Dokploy will, and refuses to write it unless it gives exactly the variables the engine asked for: a quoted value
spanning lines whose inner line sets a variable left out cannot be dropped by lines. The platform contract checks
that a copy starts as the step says and not as the original.

### The data directory the copy runs

A start-up the engine reads wrongly could still point the copy at another folder than the one the restore filled:
the copy would then start on an empty folder, run the image's initialization scripts, and look finished. The
reconstruction reads the system identifier of the folder it rebuilt (`pg_controldata`) and writes it into the copy's
`postgresql.auto.conf` as `pitrus.restored_system_identifier`; `FINISH_RESTORE` compares it with the identifier of
the server it reaches (`pg_control_system()`), and stops the restore, blocked, when they differ or the setting is
missing. The integration suite proves it on each version with a copy started on an empty folder under the volume.

### The restore job

The job that fills the copy before its first start runs three tasks (ADR 0016). The engine's image check comes first
(see "The image of the copy" below). Then `pitrus-agent restore-fetch`, on the agent's image, downloads each object
the source lists into the work volume: it checks the size the storage reports
before it reads, the digest as the object streams, and decrypts it with the key of the chain it was encrypted for. A
file is written under a temporary name and renamed once its object verified to its end, so a file under its name is
whole and checked, and a run started again downloads only what is missing. Its log never shows a key, a password or a
value of its settings. The reconstruction then runs on the database's image.

A list that grows with the database never goes in a variable: the platform writes a job's variables into one
environment, which a kernel caps at 128 KiB a variable and 2 MiB in all, and the core's plan would fail on a large
base. A task is given files instead (`JobTask.files`, a path and a content): the list of objects of the download, the
backups and the segments of the reconstruction, each a file whose path a variable names. On Dokploy they are the
`configs` of the job's compose file, their content inline, mounted read-only at their path. A path is plain
(`[A-Za-z0-9._/-]`, no `.` or `..` part), outside the volumes and the wrapper's folder, and given once. The compose
file then grows with the list: Dokploy takes a body of 10 MiB by default (`OPENAPI_MAX_JSON_BODY_SIZE`). An object
takes about 330 bytes of the body, and the fill job carries the list of segments too, about 55 bytes each, most
objects being segments: about 27,000 objects. A test builds the job of a restore of 10,000 objects and checks that no
variable exceeds 32 KiB.

A job's tasks run as their image's user, the database's as root and the agent's as its own, never as root (ADR 0019).
The wrapper of a task of root's first gives the control volume and the work volume to the agent's user; a task of
another user waits, five minutes at most, until it can write in both, and fails if it never can.

`apps/restore-cli`, a program for development that no image holds, runs a restore without the interface: it verifies
the repository from the master key, reads the database's chains, chooses the source of the minute, opens the chain
keys it needs, and carries out the core's plan with the member's key, keeping each job's logs before it is deleted.
What it prints has every secret it learns masked, the chain keys it opens and the original's main password among
them. At the end, after a success as after a failure, it deletes the restore's jobs, which hold the chain keys and
the storage's keys in their variables, their logs read first, and keeps the copy; `--clean-up` deletes the copy too,
and `--keep-jobs` keeps the jobs, naming each with the secret variables it holds. The family of the copy's image is
compared with the release the image check reads, not with a version the tool is given. `--job-logs` writes the logs
as the platform gave them, unmasked, to a new file only its owner reads, created before anything runs, for a trial
that searches them for secrets the tool does not know. `pnpm --filter @pitrus/live restore` plays the end criterion
of S11 with it on the test Dokploy.

Dokploy's `compose.delete` deletes the job's row, then, on the server of the compose, runs `docker compose down` and
removes the compose's folder, the `.env` it wrote with the job's variables included. It ignores a failure of that
command: a server out of reach keeps the `.env`, with the chain keys, while the job is gone from the API. The
interface (S17) says so when a deletion follows a server that does not answer.

### The image of the copy

The copy runs the original's image by default. The person may give another (`RestoreInput.image`, the `image` of
`create-database`, `--image` of `apps/restore-cli`, a choice of the interface in S17): a later release of the same
family, when the original runs an older one than the release that wrote the chains. The image is the platform's to
pull; the core neither reads nor rewrites its tag.

The first task of the restore's first job is the engine's `RestorePlan.imageCheck`, on the database image, without
volumes or network, before anything is downloaded or written. It reads the release of the image's binaries
(`postgres --version`) and compares it with the latest release that wrote the chains the restore reads, which the
engine finds among `RestoreRequest.writtenBy`:

- another family (another major version, or a pre-release other than the same one) stops the restore;
- an older release of the family stops it too: a minor release may write in the log what an older one cannot replay;
- the same release, or a later one of the family, goes on.

A refusal names both releases, as in `this image runs PostgreSQL 17.2, older than PostgreSQL 17.4, which wrote the
chains to restore`, and the restore stops blocked at its first job, before the copy ever starts. The integration
suite runs the check on the five official images and the Alpine one.

`RestoreSource.writtenBy` lists, without repeats, the version each chain the restore reads recorded in its header
when it started: the chain of the backups, then each later chain whose key encrypts some of the log. The signed index
records no other version: a minor upgrade goes on with the chain (`nextBackup`), so a chain whose database moved
from 17.2 to 17.4 still reads 17.2. The check then compares with a version that may be lower than the latest one that
wrote the log. Decided on 2026-12-20: the check stays so. A replay that needs a later release than the image's fails
loudly, the restore stopped at its job, and the remedy is the same, a later image of the family (`--image` of the
tool, the interface in S17). The version of each part of the index may come later: an optional field of the part
does not break the format.

### The check of settings in effect (R7)

A setting counts as in effect only where something sets it. The PostgreSQL check reads `pg_settings.source` with the
value: a setting whose source is `default` is not in effect, even with the expected value. Deactivation's check after
the restart then answers "no" as soon as the start-up no longer sets the settings, even where one equals its default
(`wal_level = replica`). The engine contract checks it with a setting at its default the subject names. The core does
not change: its "no" stays the right question, and only the engine knows what a default is.

### A minute after the last commit

Nothing changes in the core or in the engine: the core gives the source of an instant the window offers, which on a
quiet database the current segment's later `changes.end` proves; the engine finds no transaction after the target in
that log and replays it whole. The integration suite now computes that source with `restoreSource` from the segments
the capture gave, and restores from what it gives.

## Consequences

- A restore stops before anything is downloaded when the copy's image is older than the latest release that wrote
  the chains, or of another family, naming both: the person then gives a later image of the family.
- The chains record their version at their start only: the check compares with the version that started each chain
  read, which a minor upgrade since may have passed. Such a replay fails loudly, and a later image is the remedy.

- The Dokploy adapter reports `command` (split as Dokploy splits it), `args` and the variables of `env` in a
  database's start-up, and `create-database` gives the copy the start-up it is given, in `apply` and in `observe`.
- A database on an image whose entry point the engine does not read (Bitnami, Patroni) is not restored: the screen
  shows the refusal. Supporting one is a reading of its entry point, in the engine.
- A database started with a configuration file of its own (`-c config_file=...`) or another data directory (`-D`) is
  not restored until its settings move into the arguments or the data directory's files: the screen shows the
  refusal. Dokploy sets neither, and the image's files are the norm there: this is the price of never copying a file
  the restore cannot read.
- A database that sets `ssl_passphrase_command` or `pgsodium.getkey_script` in its `postgresql.conf` rather than in
  its start-up gets a copy without it, which does not start where the key it unlocks is needed at start (an encrypted
  TLS key). The summary, or the restore's output when the copy did not start, names the setting and the remedy.
- A database started with pg_cron in `-c shared_preload_libraries` gets a copy without pg_cron loaded, even with a
  pg_cron that knows `cron.launch_active_jobs`; the summary says so on its `shared_preload_libraries` line.
- A copy pointed to as the working database keeps these settings off, as it keeps those of its files: S18 gives them
  back.
- The program is recognized by its file's name alone (`postgres`, `docker-entrypoint.sh`), in any folder: the copy runs
  on the same image, so a wrapper of the user's own under one of those names is copied with it.
- A database whose `PGDATA` points outside its data volume is not restored: the copy would start on an empty folder.
  One that loads a library through `LD_PRELOAD`, or sets a variable a shell reads code from, gets a copy without it,
  and the summary names it (`pitrus-left-out-variable`).
- A database whose `env` refers to the vault, holds an encrypted line, or refers to a shared variable that no longer
  exists is not restored: the screen shows the refusal.
- The adapter follows Dokploy's reading of `env` at one version: a release that changes its parser or its references
  is supported once `live` runs on it.
- A restore reads at most about 27,000 objects on Dokploy, the size of its body; step S12 measures a large base.
- An activation whose settings hold their defaults now restarts once to set them, where the old check would have
  skipped it: the check reads whether something sets a setting, not only its value.

## Alternatives considered

- **Let the download task read the index itself**, rather than be given the list. Its variables would stay small,
  but the job would then verify the signatures up to the master key and choose the chain keys again, a second copy of
  the source's choice that could disagree with the keys the person unsealed. The list in a file keeps the choice
  where the master key is, and the job an executor of a verified list, each object still checked by size and digest.

- **Drop `config_file` and let the copy read the data directory's file.** The copy would start, but without the
  mounted file's settings, which may be the ones it needs to start at all (`shared_preload_libraries` of a database
  whose data uses an extension): a quiet change of behavior rather than a clear refusal.
- **Keep `config_file` and set every dangerous setting again as an argument.** Arguments beat the mounted file, but
  not for `restore_command` and the recovery targets, which the restore must set in `postgresql.auto.conf`, and no
  argument neutralizes an `include` or a library list the engine cannot read in that file.
- **Set the settings kept off for good as arguments too.** They would beat any file, but the copy's start-up would
  then carry Pitrus's own settings, which the step that gives the copy its settings back (S18) would have to find and
  remove; the restore's `postgresql.auto.conf` already wins over every file once the arguments no longer set them.
- **Keep pg_cron in the arguments with `-c cron.launch_active_jobs=off`.** A pg_cron older than 1.6 does not know the
  setting and runs the original's jobs.
- **Refuse in the core from the original's version, or rewrite the tag of its image.** The version the platform
  reports for the original says nothing sure of an image given by the person, and a rewritten tag may not exist in
  the registry: the binaries the copy will run are read on the image itself, by the job.
- **Fix R7 in the core** by not checking after deactivation, or by accepting either answer: the procedure would no
  longer see a restart that did not apply the removal.

## Amendment of 2026-12-21: the lists go through the restore's inputs

The fill job of a restore to a late minute failed in the trial of S12, and the estimate of the restore job's capacity
above was wrong a hundredfold: about 280 objects, not 27,000. It counted the compose file against the body Dokploy's
API takes, 10 MiB, which the file does pass. But Dokploy then deploys a compose service by shell commands, on the
panel as on a remote server, each of which carries the whole file, or the whole environment, encoded in base64 as one
argument. The kernel bounds one argument at `MAX_ARG_STRLEN`, 131,072 bytes: past it, the deployment fails with
`E2BIG` before its log has a line, and no container runs. Base64 adds a third, so a file of about 95 KB is the
limit: one of 92,347 bytes deployed, one of 97,467 bytes failed. The test of 10,000 objects checked each variable,
never the size of the compose file.

A list that grows with the database now goes in neither the job's variables nor its files: the restore writes its
inputs, the objects to download and the engine's lists (`RestorePlan.workFiles`), to the repository before it creates
anything, and the job carries only their key, size and digest. The fetch task reads them, refuses any other content,
and writes the lists into the work volume beside the objects; the restore deletes them once the jobs that read them
are gone (ADR 0040). The Dokploy adapter refuses a compose service of more than 80,000 bytes, file and environment
together, before it creates or changes it, and the test of 10,000 objects checks that no task carries a file.

## Amendment of 2026-12-23: the refusal of an image is an error of its own

The protection of a database warns, before anything, that a restore would not be possible as things stand, and says
what would make it possible. It gave one remedy for every refusal of `restoredStartup`: pass the start-up command in
the arguments. That remedy does nothing for a database on an image whose entry point the engine does not read, which
it refuses whatever the start-up (see "The environment and the image").

The engine now refuses such an image with an `UnreadableImageError`, a kind of `UnreadableStartupError`, before it
reads the start-up. Whatever catches the refusal of a start-up still catches it (a restore, a repoint, the readiness
the monitoring shows), and the protection tells the two apart, each with its own remedy: an image the engine reads, or
a start-up it reads. The engine contract checks that a sample on `otherImage` is refused with an
`UnreadableImageError`, and that a start-up the engine cannot read, on the image of `copy`, is refused without one.
