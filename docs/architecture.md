# Pitrus: architecture

_Pitrus, point-in-time recovery for Postgres, built for Dokploy._

This document describes what Pitrus does and how it is built: the need, the product, the user journeys, the
architecture, what Dokploy provides, security, the known traps and the decisions. It is kept current: when a decision
changes, this document changes in the same commit, and the decision gets an architecture decision record in
[`docs/adr`](adr/). It holds no infrastructure detail on purpose (addresses, servers, buckets, domain names).

## 1. The need

### What Dokploy does today

- The **Backups** tab of a database: a scheduled `pg_dump` (cron), sent to an S3 destination, with retention, and a
  **Restore** button that reloads a backup chosen from the list. Simple, but it only goes back to the time of a backup:
  everything written since is lost.
- No restore to a precise minute (PITR). An open request on Dokploy's side: issue
  [#5466](https://github.com/Dokploy/dokploy/issues/5466) (see section 8).

### What is done today to get the minute (and why it falls short)

The first user in view: a company whose production runs on Dokploy, with two PostgreSQL databases. Restoring to the
minute goes through **Databasus** there (physical backups, continuous WAL). It works, and restoring to the minute has
been rehearsed, but:

Setup, for each database, by hand:

- a role `databasus` `LOGIN REPLICATION`, with `pg_read_all_settings` and `EXECUTE` on `pg_switch_wal()` in each
  database in PostgreSQL's sense the tool connects to (`postgres`, the application's, `template1`);
- a rule `host replication <role> <Docker subnet> scram-sha-256`: a `pg_hba.conf` file mounted by Dokploy and the
  argument `-c hba_file=...`;
- the arguments `-c max_slot_wal_keep_size=2GB` (a required limit) and `-c summarize_wal=on` (incremental backups);
- the database's name copied into the tool's compose file, and the alert channel wired to the database.

Restore, by hand:

1. Databasus › the database › Restore › choose the instant › note, in the command shown, the **token** and the **UTC
   time**.
2. Dokploy › a "restore" service created for the purpose › paste the token and the time into two variables › Deploy.
3. Wait for "archive recovery complete" in the container logs.
4. Check the restored database with `psql`.
5. Stop the API, copy the restored database back into the real one (`pg_dump --clean --if-exists | psql -1`), restart
   the API.
6. Start a full backup, tidy the restore service away.

The need, in the words of the person who restores: "I choose the day, the time, I click restore, and it's
restored", while keeping the possibility to **check before switching over**.

## 2. The product

- A **separate open source project**, "Built for Dokploy": it runs next to Dokploy and does not modify it.
- **Its own web interface.**
- Installed in one click from **Dokploy's template catalog**.
- It sets up and drives everything **through Dokploy's API**: nothing is placed on the server by hand, everything stays
  visible in Dokploy.
- **v1: PostgreSQL 15 to 19 only**, for the databases created as "Database" services of Dokploy. 15 was Dokploy's
  default image until 2026-01-03 (section 5.3); incremental backups exist only from 17 (section 4.1).
- **Beyond v1**: other self-hosted platforms (Coolify...) and other engines (MySQL, MariaDB, MongoDB). v1 ships none of
  them, but its code and its S3 repository are ready to take them (section 4.8).

## 3. User journeys

### 3.1 Installation

1. Dokploy › new service from the template › Deploy. The template installs the interface alone, on a single image, and
   generates its domain and its setup token, which the Environment tab of the service shows
   ([ADR 0038](adr/0038-install-pitrus-from-a-catalog-template-of-one-image.md)). The domain Dokploy generates is
   served over plain HTTP: until a domain over HTTPS is attached, Pitrus shows its start-up refusal, a page that says
   what to do: attach a domain over HTTPS, set `PITRUS_ORIGIN` to it and deploy again (section 9.1).
2. First visit, over HTTPS (section 9.1), in five steps
   ([ADR 0057](adr/0057-let-each-person-choose-how-they-sign-in.md)). Each is saved when it ends, says whether it is
   mandatory, what it is for, when it serves and what happens without it, and draws the plan of the installation with the
   part it adds. A visit cut short goes on from the first mandatory step that is missing: until none is, every page leads
   there.
   1. **The account**, created with the setup token: a name, and the way to sign in the person chooses (section 6), which
      also opens their keys. A passkey that does not support PRF asks for a password of the backups, or for another
      passkey.
   2. **The storage**: the S3 destination (endpoint, bucket, keys). The server writes a small object there and reads it
      back before it saves anything, and a refusal names the field to correct. Pitrus does not take Dokploy's
      destinations: a member cannot read them (section 5.5), and manual mode has no key.
   3. **The platform**: the access mode (section 6), a sealed key, advised, a disposable key, or by hand. With a key, the
      address of the panel; a sealed key is tried on the platform before it is saved. It is the API key of a **dedicated
      member** with limited rights, and the step says, in the platform's words, how to create it: on Dokploy, without a
      limit of requests, since a key limited in requests stops a procedure midway (section 5.5,
      [ADR 0027](adr/0027-install-each-agent-from-the-interface-and-seal-its-signing-key.md)).
   4. **The rescue file**, which holds the recovery codes and the master key, made in the browser at this step: it must be
      kept off the server, or no backup can be decrypted once the server is lost. Pitrus then keeps the master key
      sealed. The same step certifies the interface signing key with the master key, for the tool backups; if that fails,
      the overview offers it again
      ([ADR 0032](adr/0032-back-up-the-tool-data-signed-by-a-certified-interface-key.md)).
   5. **The alerts**, the only optional step: a Discord or Slack webhook, or JSON to any address, with a trial message;
      email will wait for a need ([ADR 0012](adr/0012-keep-the-storage-and-alert-secrets-write-only-in-the-tool-data.md)).
3. The rest waits in the settings, with the advised choice until then: how often Pitrus asks for the keys (section 6), at
   the **simple** level on a new installation; how old backups are deleted, by lifecycle rules of the bucket, by Pitrus,
   or not at all ([ADR 0035](adr/0035-protect-the-history-with-keys-checked-and-rules-guided.md)); and whether Pitrus
   keeps the master key.
4. The template installs only the interface: the agent of a server is installed and certified by the interface, at the
   first database protected on that server (section 3.2,
   [ADR 0027](adr/0027-install-each-agent-from-the-interface-and-seal-its-signing-key.md)).

An invited administrator has two steps: the account, with the way to sign in they choose, then their recovery codes alone.
The master key is not theirs to download: another administrator opens the backups for them once they compared the
fingerprint of their account key by voice (section 6).

Pitrus then looks for its own new versions, and installs one at a click, from the page of its version, by changing the
image of its own service on the platform. The dedicated member must have been given that service once
([ADR 0058](adr/0058-update-pitrus-from-its-interface.md)). The agents keep their version: the overview says how many are
behind, and each is updated at a click from the **Agents** page
([ADR 0059](adr/0059-update-each-agent-from-the-interface.md)).

The address of the panel, the storage endpoint and the address of the alert channel are checked when they are saved
and at each connection the server opens to them
([ADR 0028](adr/0028-check-every-outbound-address-of-the-server.md)).

### 3.2 Protecting a database

1. The tool lists the PostgreSQL databases its key can see (project, environment, server). A database the dedicated
   member cannot see must first be given to it in Dokploy (section 4.3). In manual mode, Pitrus does not read the
   platform: the person enters what it shows of the database. On a server that has no agent yet, the interface
   installs one first, by the same procedure on the platform's server and on a remote one: it creates the agent's
   signing key in the browser, certifies it with the master key and seals it for each administrator
   ([ADR 0027](adr/0027-install-each-agent-from-the-interface-and-seal-its-signing-key.md)), and once to the master
   key.
2. **Activate**: the tool itself applies, through Dokploy's API, the whole setup of section 1 (role, access rule
   mounted as a file, arguments; the role through a job, section 4.3), warning that **the database must restart**.
   Before that, the screen checks the database: on the platform's network, where the agent reaches it; its main
   password given by the platform, which the activation job needs; and an image and a start-up the engine can read,
   without which no restore is possible. A database on an image whose entry point the engine does not read is protected
   only once the person agrees that it cannot be restored until it runs an image the engine reads, whatever its
   start-up; one whose start-up the engine cannot read, that it cannot be restored as things stand, until its start-up
   command is passed in its arguments ([ADR 0021](adr/0021-start-a-restored-copy-from-the-original-s-start-up.md)).
3. A first full backup, then continuous log capture. The screen shows the restore window available (from when to
   when).

Two databases of two projects may have the same name: the screens tell them apart by their place, the project and the
environment on Dokploy, wherever a database is chosen or confirmed, and by their internal host name until Pitrus read
the place ([ADR 0055](adr/0055-tell-databases-of-the-same-name-apart-by-their-place.md)). The menu of a protected
database also renames it, in Dokploy itself: one write, after which the database neither restarts nor changes its host
name. Not a restored database, which Pitrus finds by its name, nor in manual mode
([ADR 0056](adr/0056-rename-a-database-on-the-platform.md)).

### 3.3 Restoring

1. Choose the database, the **day** and the **time** (local time shown, UTC inside), within the window available. The
   screen shows the window and its gaps, read from the repository at that moment; each start of a range is rounded up
   to the next minute, and a minute in a gap is refused. An hour that a change of clock repeats offers both of its
   offsets, and an hour it skips is refused. The confirmation shows the minute in local time and in UTC.
   No minute is chosen in advance: the latest one is often after the mistake. The screen asks for a minute before the
   problem, with shortcuts (five or fifteen minutes ago, an hour ago, yesterday). While no minute can be restored yet, it
   says which copy is under way, or the time at which the first minute should be ready.
2. **Restore**: once confirmed, the procedure starts by itself. The tool creates, through the API, a **new Dokploy database next to the original** (same server, same
   environment, same image), whose data volume a job fills before its first start (section 4.2). The image is the
   original's by default; the person may give another of the same family, with its tag, in the advanced options, when
   the restore's check of the image refuses the original's
   ([ADR 0021](adr/0021-start-a-restored-copy-from-the-original-s-start-up.md)). The original is not touched. The
   source (backups, log, chain keys to open and their public keys) and what the copy takes from the original without
   a secret (image, start-up, network) are frozen when the restore is planned: a resumed restore reads the same
   objects. The browser opens the chain keys with the master key and hands them to the server, which holds them in
   memory for 15 minutes at most (section 6) and forgets them, in every session, as soon as the step that reads the
   backups is done, or the restore is cleaned up
   ([ADR 0033](adr/0033-restore-and-discard-from-the-interface.md)). A database the platform no longer has is not
   restored (section 9.2).
3. Visible progress (download, log replay, start).
4. Database ready: a summary to check it (tables, row counts, settings it was started without) and a reminder that it
   is open in Dokploy (terminal, container logs). In manual mode, the person pastes the logs of the summary task. The
   summary lists at most a thousand tables, the largest first, and a hundred subscriptions, and counts the others; if
   it lost its start or its end, the screen says the summary is incomplete
   ([ADR 0033](adr/0033-restore-and-discard-from-the-interface.md)).

### 3.4 Switching over (a deliberate act, never automatic)

Two choices, with a typed confirmation:

- **Copy back into the original database** (the default, the safest): a check first says what the copy back removes
  from the original (what it gained after the chosen time, by kind and by name), its size, and the applications still
  connected; the typed confirmation covers that list. The user stops the applications that write to the database, the
  tool replaces the whole content of each database of the instance (in PostgreSQL's sense) with that of the restored
  database, one transaction per database of the instance, the user restarts the applications, and the tool starts a
  full backup. The name, the volume and the tracking of backups do not change, nor what lives outside the databases
  (accounts, settings of the instance, subscriptions). Two instances that do not have the same databases are refused
  in v1, as are too little disk space and too small a lock table
  ([ADR 0029](adr/0029-copy-back-each-database-whole-after-a-check.md)). A copy back larger than the log the original
  keeps for the agent and than its outbox can make the agent lose that log, which no restore needs: the confirmation
  then announces a possible protection gap, from the end of the copy back to the end of the full backup that follows,
  with the size of the databases and the rate of the last full backup when the agent measured it. Before the copy
  back, the restore window stays whole. The databases are replaced one by one, and the confirmation says so: an
  interrupted copy back leaves the first ones replaced. A new check shows them, and the next copy back leaves them as
  they are to copy only the others; what was written to them since stays there, and the confirmation says so. The
  person may ask to copy everything again. Abandoning an interrupted copy back erases what it kept to resume. A role
  that the objects of the restored database name and that the original no longer has makes the copy back refuse, with
  the remedy: create it in the original. So do a dump tool of the original's image too old to be safe, and an add-on
  whose version differs between the restored database, the original and what the original's image creates. The check
  reports every one of these refusals, each with its remedy, before the typed confirmation and before the user stops
  anything.
- **Point the application at the restored database** (repoint): the tool gives the new connection address, the user
  changes the variable of their application in Dokploy and redeploys it, then the tool starts tracking the new
  database (a new chain).
- In both cases, the tool never touches applications: its Dokploy key needs no rights on them (section 6).
- In the interface ([ADR 0037](adr/0037-switch-over-from-the-interface.md)), both switchovers start from the row of
  the restored database, menu "Switch over". "Copy back" first runs the copy-back check, without a passkey since it
  changes nothing and does not take the agent's lock; its screen shows what the check found, or why the copy back
  would be refused, then prepares the copy back. "Repoint" first asks whether to stop the original (ticked by
  default). Each switchover then shows its warnings, before any action, then asks for the original's name, typed,
  behind a passkey. The steps on the applications (stopping them, restarting them, pointing them elsewhere) are asked
  of the person in every access mode, one at a time. After "Repoint", the restored database becomes the working
  database, protected under its own name, and the original is abandoned, its backups kept.

Warnings shown before confirming:

- everything written after the chosen time is lost;
- so is what was written during the check, unless the applications are stopped first;
- which applications to stop, and for about how long.

### 3.5 Discarding

Delete the restored database when the user decides; offer to keep it a few days in case of regret. The list of
restored databases shows for each the date until which Pitrus proposes to keep it (a week after its restore), flags a
date that has passed, and "Keep 7 more days" moves it to a week from now; nothing is deleted at that date. Discarding
asks to type the name of the restored database, then a passkey; a discard that started is not cleaned up, it is
resumed to the end ([ADR 0033](adr/0033-restore-and-discard-from-the-interface.md)).

### 3.6 Monitoring

**Failure alerts only, never a daily success message.** What to watch:

- a full backup failed, or missing for too long;
- the log interrupted, a gap in the chain, upload lag;
- retained log on the disk nearing its limit;
- a database unreachable;
- a silent agent: the agent sends a regular heartbeat to an external address (such as Healthchecks), which alerts when
  it stops, even if the whole server went down with the interface;
- the backup of the tool itself failing, or the interface's key still not certified: the interface sends the alert
  itself after fifteen minutes of failure (`tool-backup-failing`,
  [ADR 0032](adr/0032-back-up-the-tool-data-signed-by-a-certified-interface-key.md)), and the overview shows it.

Each alerts on what it sees ([ADR 0023](adr/0023-monitoring.md)). The agent alerts on the database, its log, its backups
and its uploads, among them an overdue full backup (due for longer than the shorter of a day and half the schedule) and
log that waits for its upload more than fifteen minutes. The interface checks the repository every minute, reading again
only what changed, and alerts on an agent whose state has not changed for fifteen minutes by the interface's own clock,
on a repository where an object is missing, refused or rolled back (its log names each, once when it is found and once
when it no longer is), and, when it holds a platform key, on a database whose start-up the platform changed so far that
its restore would be refused: each procedure thus checks the protected databases at the end of its run, while the
session holds the key (nothing in manual mode). The overview shows the restore window of each database, in local time,
what the agent's state publishes (upload lag, retained log, warned of past the agent's thresholds), the latest full
backup, warned of as overdue past the schedule the procedures write into the agent's settings, the full backups of the
last 14 days, and the failures the interface finds, each with the time it was first found; those the agent finds go from
the agent to the channel, and its state does not carry them. The interface's alerts say where the database is on the
platform; an agent's give its name and identifier only ([ADR
0055](adr/0055-tell-databases-of-the-same-name-apart-by-their-place.md)). An alert goes once, then at most every six
hours while the failure lasts, in the channel's format (Discord, Slack or JSON); it counts as sent only once received,
and the agent keeps on its volume what it knows of its alerts, so that a restart neither sends them again nor loses
them.

These delays (the agent's state and heartbeat, the failure alert, the grace at start-up, the upload lag, the same for
the agent and the interface, the interface's monitoring rounds, the silent agent), with the pace of the uploads of the
current segment and of the index parts that the end of the restore window follows, are settings, at these default
values and within bounds that turn no alert off
([ADR 0031](adr/0031-make-the-monitoring-s-delays-settings.md)): the trials take them short.

### 3.7 On a phone

A phone reads everything and restores, but changes the platform only from a computer
([ADR 0053](adr/0053-keep-the-gestures-that-change-the-platform-to-a-computer.md)):

- On a narrow screen (760 CSS pixels or less), the databases, their restore windows and gaps, the restored databases
  and the procedures under way are shown as lists and sheets.
- A restore to a minute is done there, with a passkey at the strict level (section 6), when Pitrus holds the access to the platform and keeps the
  master key. In manual mode, or without the kept master key, the phone says the restore is done on a computer.
- Protecting a database, copying back, repointing and discarding a restored database are not offered on a phone: a line
  says they are done on a computer. Neither is renaming a database, which no line mentions. A phone tells of a new
  version of Pitrus, and says that the update is made on a computer.
- The rule is the interface's: the server knows no width and refuses nothing by it.

## 4. Architecture

Settled after the prototype (section 5.5). What remains to be proven during v1 is in section 4.7; the openness to
other platforms and other engines, and the code style that allows it, in section 4.8.

### 4.1 Engine: listen to the database as a replica

- PostgreSQL's native tools: `pg_basebackup` for full backups (and incremental backups from PostgreSQL 17, with
  `summarize_wal=on`), `pg_receivewal` on a replication slot for continuous log capture.
- On 15 and 16, without incremental backups: restoring to the minute stays possible (full backup + log), but full
  backups must be more frequent to bound the duration of a restore (section 7).
- **Nothing is installed in the database image**: it works with the official Postgres image, PostGIS, pgvector,
  TimescaleDB, Alpine; the engine's integration tests restore all five, and copy each back (ADR 0013, amendments of
  2026-12-23).
- Rejected: installing WAL-G or pgBackRest in the database's container (`archive_command`), which puts constraints on
  the image (WAL-G needs glibc, pgBackRest must be in the image) and brings nothing to an outside tool.
- No engine of our own: our code orchestrates PostgreSQL's tools (scheduling, upload, encryption, retention, checking
  the chain, restore).

### 4.2 Components

- **Interface** (the tool's interface and API): accounts, settings, the user journeys of section 3, audit log, which the
  server filters by person (nobody signed in included) and by kind of action (sign-ins, accounts, keys, procedures,
  settings: one kind for each action, in the server's table of actions). It keeps
  its tool data in SQLite (section 4.6), reads the agents' state and the chains from S3, and runs the procedures
  (section 4.3). It never talks to an agent directly.
- **Agent**, one per Dokploy server that holds protected databases (not one per database): `dokploy-network` belongs
  to each server, and publishing a database's port is ruled out. It is a single compose service, visible in Dokploy,
  that joins `dokploy-network` to reach the databases by their name. A Node program in it watches one `pg_receivewal`
  per database (on a slot `pitrus`), schedules the full and incremental backups, encrypts and uploads everything to
  S3, keeps the signed index of each chain, writes its state, and sends its heartbeat and its failure alerts. A volume
  of the service keeps the log and the backups until they are uploaded. It holds no Dokploy API key and no main
  password of a database, only the password of the replication user. A database that fails does not stop the others:
  each has its own worker and its own folder, and each complete segment stays on the volume until the indexes that
  list it are stored ([ADR 0017](adr/0017-run-the-agent-as-one-worker-per-database.md)). The catalog template installs
  the interface alone: the interface creates the agent of each server, its own server's as a remote one's
  (`serverId`), through the procedure "Install an agent", at the first protected database on that server
  ([ADR 0027](adr/0027-install-each-agent-from-the-interface-and-seal-its-signing-key.md)).
  An agent installed by the template would have neither its settings (the master key and the storage exist only after
  the first visit) nor the Pitrus marks of the services.
- **Jobs**: compose services that the interface deploys for the time of a procedure, then deletes with their variables
  (`compose.delete`). Their scripts are in their own compose file (`configs`), and they run on the agent image or on
  the image of the database concerned: nothing is installed at start, nothing is put on the server. There are three:
  - **activation**: with the main user of the database, creates the replication user and checks that it can connect;
  - **restore**: fills the data volume of the restored database (below);
  - **copy back**, for the "Copy back" switchover (section 3.4): first a copy-back check that changes nothing (the
    databases of each side, the objects the copy back removes and their digest, the client sessions connected, the
    free space, the lock table, the roles the restored database names that the original does not have, and the versions
    the copy would refuse, of `pg_dump` and of TimescaleDB); then, on the database image, for each database of the
    instance, in one transaction committed only once the archive was read whole: everything it holds removed, then the
    archive of the restored database (`pg_dump --format=custom`) loaded into the original by
    `pg_restore --single-transaction`, after checking again the digest the person confirmed and that no session is
    connected. A database that a copy back from the same restored database already replaced, and whose objects are still
    its, is left as it is, unless the person asks to copy every database again; its rows are not compared
    ([ADR 0029](adr/0029-copy-back-each-database-whole-after-a-check.md)). A database that holds TimescaleDB is loaded
    in TimescaleDB's restoring mode, for its session alone, and its restore ended once every database holds its copy;
    one whose TimescaleDB, in the restored database or in the original, is not of the version the original's image
    creates is refused, at the check, then again by the copy before any change (ADR 0029, amendments of 2026-12-23).
  - Rejected: having the agent create the replication user. It would keep the main password of each database at all
    times, and a compromised agent would have every right on them instead of reading alone.
- **Exchanges between the interface and the agents**: no direct network link; the agent opens no port.
  - From the interface to the agent, a single channel, through Dokploy: settings and directives (protected databases,
    schedule, accesses, a full backup after a switchover) are the agent's environment variables, written before it is
    redeployed, through the API or by hand depending on the access mode (section 6). The slot retains the log during
    the restart (section 5.5). An agent refuses a setting it does not know: a new one goes only to the versions that
    read it ([ADR 0059](adr/0059-update-each-agent-from-the-interface.md)).
  - From the agent to the interface, through S3: the chain (backups, log, signed index) and a regular state (last
    upload, upload lag, retained log). The interface reads it to show the restore window and to detect a silent agent.
    The agent writes it each minute under a new key every sixty states, never over one object without end: a bucket
    that keeps versions, with object lock or without a right to delete them, then never holds more than sixty
    versions of one key, where a provider may refuse an object past a number of versions
    ([ADR 0061](adr/0061-write-the-agent-s-state-under-a-new-key-every-sixty-states.md)).
  - The S3 repository is self-sufficient, as with pgBackRest or WAL-G: a new installation finds and verifies
    everything there with the master key alone (section 4.4). Backups go on while the interface is stopped, and the
    agent sends its failure alerts itself.
  - Rejected: the agent calling the interface over HTTPS, which would require the interface to be reachable from every
    server; an order file put on S3, a second channel that anyone who writes to the bucket could use.
- **Restore, without an image of our own** (verified by the prototype):
  1. The interface creates the restored database with `postgres.create`, with the image (or a more recent minor
     version the person chooses), the user and the password of the original, copies to it the running settings
     (section 4.5) with the start-up the engine derives from them, without deploying it. `postgres.one` gives the name
     of its data volume.
  2. The restore job fills that volume. Its first task, on the database image, reads the version of its binaries and
     stops, naming both, if it is of another version family or older than the highest version that wrote the chains
     replayed; a more recent minor version is accepted. On the agent image, the job downloads the chain and the log
     that the restore inputs in the repository list
     ([ADR 0040](adr/0040-give-a-restore-s-lists-through-the-repository.md)), checks each object against the signed
     index, and decrypts them with the keys of the needed chains only, which the browser opens with the master key and
     the interface passes to the job through its variables (section 6,
     [ADR 0033](adr/0033-restore-and-discard-from-the-interface.md)). On the database image, it reconstructs the
     database (`pg_combinebackup` of the same major version), puts the log in `pg_wal`, sets the target
     (`recovery_target_time`, `recovery.signal`) and neutralizes the command settings (section 6).
  3. The interface deploys the database: its own image replays the log up to the minute, then becomes a primary.
  4. A last service of the job waits until the database answers, checks that the server it reaches runs the
     reconstructed files (their system identifier,
     [ADR 0021](adr/0021-start-a-restored-copy-from-the-original-s-start-up.md)), removes the restore settings
     (`ALTER SYSTEM RESET`, section 7) and counts the rows for the restore summary (section 3.3). The job is deleted.
  - Rejected: a restore image (official Postgres + a script) used as the database's `dockerImage`, which needed a
    registry and an image per version and per variant (PostGIS, pgvector...), passed the keys through the database's
    variables, and cost one more restart to go back to the original image; public images where age is installed at
    start (as the prototype did), which would make a restore depend on package repositories, and whose version of age
    (1.2.1 in Debian 13) does not read hybrid keys.
- **Storage**: S3-compatible, one prefix per agent, encrypted by the agent with public keys and signed (sections 4.4
  and 6). The destination is entered in Pitrus (section 3.1).

### 4.3 Procedures

Each procedure is a list of steps. With a key (sealed or disposable, section 6), Pitrus runs each through the API; in
manual mode, it shows each to the person (compose file, settings to copy, SQL to paste) and follows the progress
through S3. Procedures never touch applications.

| Procedure              | Steps                                                                                                                                                                                                                                                                                                                                                     | Dokploy routes                                                                                                      |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Install an agent       | open the master key to certify the agent's signing key (section 4.4); create and deploy its service                                                                                                                                                                                                                                                       | `compose.create`, `compose.update`, `compose.deploy`                                                                |
| Update an agent        | deploy its service again with another image and its current settings; wait until the new version follows every database the former one followed. Its clean-up goes back to the former image                                                                                                                                                               | `compose.update`, `compose.deploy`                                                                                  |
| Activate a database    | mount the access rule; set the start-up settings; restart the database, after warning the user; activation job; add the database to the agent's variables and redeploy the agent                                                                                                                                                                          | `postgres.one`, `mounts.create`, `postgres.update`, `postgres.deploy`, jobs                                         |
| Restore                | section 4.2                                                                                                                                                                                                                                                                                                                                               | `postgres.create`, `postgres.update`, `mounts.create`, `postgres.one`, `postgres.deploy`, `postgres.readLogs`, jobs |
| Copy back (switchover) | copy-back check, confirmed by the person; the user stops their applications; copy-back job; the user restarts them; full backup directive to the agent                                                                                                                                                                                                    | jobs, `compose.update`, `compose.deploy`                                                                            |
| Repoint (switchover)   | job that checks the restored database and gives it back its working settings; the agent abandons the original; the user stops their applications; stop the original (checked by default); restart the restored database with its working settings and set its replication user; the user points their applications at it; the agent tracks it (new chain) | jobs, `compose.update`, `compose.deploy`, `postgres.stop`, `postgres.update`, `postgres.deploy`                     |
| Deactivate a database  | the agent abandons the database; remove the start-up settings and the access rule if the user wants it (restart)                                                                                                                                                                                                                                          | `compose.update`, `compose.deploy`, `postgres.update`, `mounts.remove`, `postgres.deploy`                           |
| Discard                | stop the restored database, empty its volume with a job, delete it (`postgres.remove` keeps the volume, empty, section 5.5)                                                                                                                                                                                                                               | `postgres.stop`, jobs, `postgres.remove`                                                                            |

Jobs go through `compose.create`, `compose.update`, `compose.deploy`, `deployment.allByCompose`,
`docker.getContainersByAppNameMatch`, `compose.readLogs` and `compose.delete` (with their volumes). The order of their
tasks is kept by a task wrapper around each task, not by compose's `depends_on`, and the data volume a job fills is
created before it by a volume helper, so that deleting the job never reaches it
([ADR 0014](adr/0014-dokploy-adapter.md)).

- **Update of an agent** ([ADR 0059](adr/0059-update-each-agent-from-the-interface.md)): one agent at a time, with the
  image the interface installs, frozen when the procedure is planned. The state the new version writes is the proof: its
  number is past the one seen at the deployment, and it lists every database followed before, with the log each holds.
  Going back is the clean-up, at the person's click, put forward after five minutes; its wait does not ask for the log, so
  that a database that died meanwhile does not keep it from ending. The agent's volume stays through both.
- **Databases given to the member**: a member's key cannot grant itself rights. A database created after the
  installation must first be given to the dedicated member in Dokploy, which the screen explains; restored databases,
  created by the member, are given to it at once (section 5.5).
- **Restored database protected after "Repoint"**: it already has the access rule and the start-up settings (copied
  from the original) and the replication user (in its data), whose password the switchover sets for its new
  identifier ([ADR 0027](adr/0027-install-each-agent-from-the-interface-and-seal-its-signing-key.md)). What the
  restore turned off for good, the switchover gives back from the original as it runs and from its start-up read on
  the platform (its working settings,
  [ADR 0036](adr/0036-give-a-repointed-copy-its-working-settings.md)): archiving, logical replication, the jobs of
  pg_cron and of TimescaleDB, libraries loaded at start. Never coming back, which the confirmation says with the
  remedy of each: synchronous standbys, the SNI file of PostgreSQL 19, the commands that give a secret neutralized in
  the files of the backup, the variables left out of the copy's environment, and subscriptions, which the switchover
  disables (their slots are the original's). A library given by a path or missing from the copy's image, or a copy
  whose settings are locked, makes the switchover refuse before any change.
- **Abandoned database**: it stays in the agent's settings, marked abandoned, until its chains are deleted; the agent
  drops its slot, closes its chains, then its state says it is released (`released`), which the procedures that
  abandon it wait for (section 7; [ADR 0008](adr/0008-repository-format.md), 0016 and 0017).
- **Model of the procedures** ([ADR 0016](adr/0016-procedures-as-plans.md)):
  - The core computes without side effects the plan of each procedure, from what the interface read or what the
    person entered. The steps of a plan are of four kinds:
    - a platform step ([ADR 0005](adr/0005-platform-seam.md)), written when needed with what the earlier steps
      learnt, such as the host name of the restored database;
    - a person step, for their applications;
    - an operation of Pitrus on the repository, with its own S3 keys whatever the access mode: writing the
      certificate once, deleting backups;
    - a wait on the agent's state in S3 (it writes its state, it tracks the database, it abandoned it).
  - A check is a job whose task's exit code answers yes or no. Activation first checks whether the settings are
    already in effect, and then skips the restart and its notice; the configuration step always runs, and observes
    itself done when nothing is missing. Every job first waits until its database answers: a start recorded as done
    that failed stops the procedure there.
  - The shell keeps a durable cursor of the finished steps, with no secret, and observes only the current step. An
    interruption resumes where it stopped. What a step creates, the platform reports at once by its reference, and the
    shell keeps it with the cursor: a resumed step first reads back what it created, and does not create a second
    resource beside one that the key no longer sees (ADR 0016, amendment "the shell keeps what a step created"). This
    holds for a procedure whose progress is kept, as the server keeps it; the development tool `apps/restore-cli`
    keeps it in memory, and a run again with the same identifier is a new procedure. A wait on the agent returns
    ("waiting") and the procedure resumes later: the screen has the agent's state read again, without a key and
    without a line in the audit log, and the procedure starts again, with its keys, only once the wait is over; that
    passage is written to the audit log, marked automatic, in the name of the account whose session holds the keys. A
    procedure interrupted before its end can also be cleaned up: its clean-up steps delete its jobs, the restored
    database of an unfinished restore, the service of an agent not installed yet and its certificate if the agent
    wrote nothing beside it, and remind the person to restart the applications a copy back stopped. What only another
    procedure undoes (a restart, a copy back) has none: the procedure resumes to its end, then a deactivation or a
    clean-up undoes it.
  - A procedure whose clean-up started never resumes: it can only be cleaned up again. A procedure whose steps are all
    finished is finished, even if the writing of its final state was cut short, and is never cleaned up.
  - In manual mode, the shell shows the manual instruction of each step, first asks for the facts it lacks, then
    records what the person reports (the values asked, the answer of a check, a job that failed, which stops the
    procedure). It flags the step that may have started before an interruption, and the instruction of a job says how
    to see whether it already ran.
  - Nothing starts before the person has typed the confirmation of a destructive procedure and accepted the
    procedure's notices; the notice of a restart is asked only when the restart is about to happen.
  - The identifier of a procedure has only lower-case letters and digits, without a hyphen: a name derived from it is
    never mistaken for one of another procedure's.
  - Deactivate waits until the agent has abandoned the database, and so dropped its slot, before removing the access
    rule. A procedure refuses a database detached from the platform's network: neither a job nor an agent reaches
    it, nor its copy.
  - After "Repoint", the restored database becomes the working database: discarding it first makes the agent abandon
    the database, and its confirmation warns that the applications use it.
  - "Repoint" (ADR 0036): nothing that touches the original or the agent comes before the copy is prepared, and the
    applications stay stopped only for the time of a restart of the copy. Its clean-up deletes only its jobs, and is
    offered only before the original is abandoned; after that, the procedure goes to its end. Its confirmation also
    says that the copy has no restore window until its first full backup ends.

### 4.4 S3 repository and trust

- **Layout**, under the installation prefix ([ADR 0008](adr/0008-repository-format.md)):
  - `<agent>/agent`: the agent's verifying key and its certificate;
  - `<agent>/states/<n>`: the agent's regular state, signed, states 60n to 60n + 59 under one key, each over the one
    before (`<n>` the sequence divided by 60, with ten digits); the newest state is the one of the highest key that
    verifies, a state is refused under a key that is not its sequence's, and readers still read `<agent>/state`, where
    the agents before ADR 0061 wrote over one key, the higher sequence winning
    ([ADR 0061](adr/0061-write-the-agent-s-state-under-a-new-key-every-sixty-states.md));
  - `<agent>/<database>/chains/<chain>/`: `key`, the chain's private key sealed to the master key; `backup-<n>`, the
    encrypted backups (0 the full one, the next ones incremental), and `backup-<n>.basis`, the basis of the next
    incremental backup, encrypted like the rest; `index/`, the parts of the signed index, one a minute at most (the
    part that closes the index excepted), so that an index reads again from its first part in about ten seconds at
    the end of a week; an object that no part lists yet is not safe, and the last restorable minute recedes by as
    much when uploads come closer together (ADR 0008);
  - `<agent>/<database>/log/<lineage>/`: the encrypted log segments, named with the chain whose key encrypts them
    (`<segment>.<chain>`), and each upload of the current segment under a name of its own
    (`<segment>.<chain>.current-<n>`), whole or a piece of what the segment gained since the upload before
    ([ADR 0062](adr/0062-upload-the-current-segment-in-pieces.md)); the folder is `log/`, not `wal/`: the format names
    no engine;
  - `interface/<interface>/`: the tool backups
    ([ADR 0032](adr/0032-back-up-the-tool-data-signed-by-a-certified-interface-key.md)). `certificate`, the interface
    certificate of the interface signing key, signed by the certification key; for each tool backup,
    `<backup>/key`, its private key sealed to the master key, `<backup>/data`, the SQLite file of the tool data
    encrypted to it, and `<backup>/manifest`, written last and signed by the interface's key, which gives the size and
    digest of the other two. `<backup>` is the UTC time of its start, to the millisecond. `retired`, if it exists, the
    interface retirement signed by the certification key: none of its tool backups made after the time it carries is
    trusted any more.
  - `restores/<restore>/inputs`: the restore inputs
    ([ADR 0040](adr/0040-give-a-restore-s-lists-through-the-repository.md)), written before the restore creates
    anything and deleted at its end when its key may: the objects its job downloads and the engine's lists, in JSON.
    Neither encrypted nor signed, they hold no secret; the job carries their size and digest, and refuses any other
    content. An interrupted restore whose inputs the bucket's expiry rule removed writes them again on resuming,
    identical, before it deploys the job that reads them. Like `interface/`, this folder is outside the format of the
    chains.
  - `<agent>`, `<database>` and `<chain>` are Pitrus's own identifiers (lower-case letters, digits, hyphens); an agent
    can be named neither `interface` nor `restores`, a database neither `agent`, `state` nor `states`. `<database>` is given at
    activation. The database's identifier in its platform (`postgresId` for Dokploy) and its name are recorded in the
    index of each chain, as opaque texts: a database can change platform (section 4.8). The engine's texts (lineage,
    segment name) are escaped in object keys.
  - An object is written once: a key that an index lists never receives other bytes. The state alone is written over,
    sixty times per key at most.
- **Format version**: each signed document (index, state, certificate) carries a format version, each chain its
  engine and the engine's version. A version of Pitrus refuses a format it does not read, and any field the format
  does not define. Log positions are opaque to the core (LSN for PostgreSQL).
- **Signed index**: for each object, its digest (SHA-256 of the bytes stored, so encrypted), its size, the chain key
  that encrypts it and its place in the chain (full or incremental backup, basis of a backup, segment, current
  segment, with the position a piece of it starts at). The agent extends it at each upload with a new index part,
  signed, that carries the digest of the previous one: it never rewrites the index, which would reach 145 MB in a week
  on a busy database (ADR 0008). A current segment uploaded in pieces is its last whole upload and the pieces after it,
  which a restore joins end to end (ADR 0062). The index of a chain also lists the log that extends it, whichever key
  encrypts it. The interface and the restore job refuse any object absent from the index or that does not match it:
  the size is checked before decrypting, the digest during the stream (section 6).
- **Root of trust: the master key**. A certification key (Ed25519) is derived from the master private key. When an
  agent is installed, the interface creates its signing key pair in the browser, seals it for each administrator
  (ADR 0027), passes the private key to the agent through its variables, certifies the verifying key and stores the
  certificate in S3. A new installation that has only the master key derives the certification key from it, checks
  the agents' certificates, then their indexes. Installing an agent therefore needs the master key opened, as a
  restore does (section 6).
  - The tool backups are signed by an interface signing key, which the server creates and keeps in the tool data to
    sign alone, at night, and which the browser certifies with the certification key at the first visit or from the
    overview; no tool backup before that certificate. Encrypting to the master key, which is public, says nothing of
    the author: without a signature, anyone who writes to the bucket could store forged tool data. A restore creates
    a new key, with a new identifier, and retires the old one: the browser signs with the certification key the
    retirement of the interface that made the restored tool backup, at the time of that backup, since the key of a
    lost server may have gone with it. The retirement holds only once the S3 key has been changed, since the old one
    can erase it (ADR 0032). A server still in service that a restore retires (a rehearsal against the real bucket, a
    move without stopping the old server) sees it before its next tool backup: it makes itself a new key, not
    certified, its tool backups fail and alert, and the overview offers to certify it with the master key. Never
    restore against the bucket of a server still in service.
  - Derivation ([ADR 0009](adr/0009-certify-agents-with-a-key-derived-from-the-master-key.md)): HKDF-SHA-256 of the
    32 bytes of the master private key, without a salt, with the versioned label `pitrus certification key v1`, gives
    the Ed25519 secret key. Signatures through `@noble/curves`, so that Node and browsers accept and refuse the same
    ones.
  - An agent keeps a single signing key: a new key goes with a new agent identifier.
  - Each signed document is signed over its exact bytes, as stored, and the reader checks the signature before
    reading the JSON.
  - Rollback of an index (an older version, also signed) and deleted objects: detected against the agent's state, which
    gives the number of parts of each index, and against what the previous verification saw, which the interface keeps,
    pruned of the deleted chains and the retired agents; it also keeps the verified indexes and then reads only their
    new parts. A part the state counts and the listing lacks is read by its key before anything is reported: the agent
    may have stored it since (ADR 0023, amendment of 2026-12-29). The agent makes the `sequence` of its state survive a
    restart, writes the state after the parts it counts, and keeps the closed chains in it until they are deleted.
    Without that memory (repository takeover), a state and indexes rolled back together, or everything an agent wrote
    deleted, are not seen: nothing false gets in, but the restore window shrinks, and only the age of the state gives it
    away (silent agent). Only the bucket protects against deletion (section 6).
  - Rejected: trusting the first agent key found in S3, which a third party who writes to the bucket could replace
    before a repository takeover.

### 4.5 What the prototype settled

- Filling the data folder of a restored database before its first start: **settled** without a custom image
  (sections 4.2 and 5.5). Databases 15 to 19 restore to the minute, open for writes, shown normally by Dokploy, with
  exactly the rows of the source written up to the target minute.
- Settings of the restored database: **settled**. It takes everything that makes the original run: command,
  arguments, variables, resources, Swarm settings, networks, mounted configuration files, server. A setting passed at
  start-up (`-c archive_command=...`) overrides the files the restore neutralizes (ADR 0016 and 0021): the engine
  derives the restored start-up from the original's (own command, arguments and variables), without the command
  settings nor those the restore turns off for good, without any `LD_*` variable, nor `GCONV_PATH` (glibc loads shared
  modules from it), nor those a shell reads code from (`BASH_ENV`, `ENV`, `SHELLOPTS`, `BASHOPTS`, `PS4`), nor those
  that make plpython and plperl load code (`PYTHONPATH`, `PYTHONHOME`, `PYTHONSTARTUP`, `PERL5LIB`, `PERLLIB`,
  `PERL5OPT`), which the restore summary names. It refuses a start-up it cannot read, such as a custom command or an
  image whose entry point it does not read (Bitnami, Patroni), or that it cannot neutralize, such as a mounted
  configuration file (`config_file`, an `include` directive) or another data folder (`-D`, `data_directory`, a
  `PGDATA` outside the data volume), instead of copying it as it is. The commands that give a secret
  (`ssl_passphrase_command`, `pgsodium.getkey_script`) stay in the start-up, which only the person sets, but are
  neutralized in the copy's files, which come from a backup (section 6): the restore summary says so, with the
  remedy. Never what would conflict with the original: exposed port, published ports, Swarm labels (they may carry a
  Traefik route), host folders and other volumes (two databases would share the same files), nor Dokploy's scheduled
  backups. The shared memory (`shmSize`) and the log driver of the container are copied too: a smaller shared memory
  makes parallel queries fail. `openapi.json` does not describe them as inputs of `postgres.update`, which the route
  accepts anyway (section 5.5); Pitrus reads the restored database back and reports a setting Dokploy did not keep
  ([ADR 0014](adr/0014-dokploy-adapter.md); ADR 0016, amendment "the adapter copies the shared memory and the log
  driver").
- User and password: the restored database keeps the original's; Dokploy shows the right ones (the service is created
  with the same: `postgres.one` returns them, section 5.5).
- Data folder: **not applicable** with the restore without an image. The restored database is created with the
  original's image, so Dokploy gives it the same path (section 5.3; Dokploy issues
  [#6292](https://github.com/Dokploy/dokploy/issues/6292) and [#4717](https://github.com/Dokploy/dokploy/issues/4717)).
- Reusing Dokploy's S3 destinations: **rejected**. `destination.one` returns the keys to the owner, but refuses a
  member (section 5.5): the user enters the destination in Pitrus.
- A single set of client tools, those of 19: **verified from 15 to 19**. `pg_receivewal` 19 receives the log of all
  five through a slot, `pg_basebackup` 19 takes their full backup and, from 17 to 19, the incremental one (100 to
  160 KB against 4 MB for the full one, on a test database). At restore time, `pg_combinebackup` of the database's
  version combines these backups (17, 18 and 19).
- What the key of a limited member sees and can do: **verified** (section 5.5, "Dedicated member").
- Activating a database: **settled** (section 5.5); the replication user is created by the activation job
  (section 4.2).
- Encrypting the chain, and giving the restore job what it needs to decrypt it without the master key: **settled**
  (by the prototype, sections 5.5 and 6). The job downloads and decrypts on the agent image (section 4.2), and
  receives the chain keys through its variables.
  - In reserve, if this passage through Dokploy became unacceptable: the job creates a disposable key pair and
    publishes its public key in its container logs, which the interface reads through the API, then the interface
    stores in S3 the chain keys encrypted to it. No secret would then go through Dokploy.

### 4.6 Stack

- TypeScript everywhere, in a single repository: pnpm workspaces, orchestrated by Turborepo. Turborepo runs the tasks
  of each package (build, types, lint, tests) in the order of their dependencies and caches what has not changed:
  `pnpm check` stays fast for the sessions that run it again and again, and leaves room to the machine they share
  ([ADR 0060](adr/0060-run-the-long-tests-a-change-needs.md)). Local cache only, telemetry off
  (`TURBO_TELEMETRY_DISABLED=1`): nothing goes to Vercel.
- **Interface and API**: NestJS, with a Vue 3 interface (a Vite application served by Nest). Security is assembled
  from recognized libraries: rate limiting (`@nestjs/throttler`), headers (helmet), sessions, passkeys (WebAuthn,
  section 9.1). Screens are composed from an interface kit of Pitrus's own, built on Reka UI
  ([ADR 0025](adr/0025-build-the-interface-kit-on-reka-ui.md), section 9.1).
- **Agent**: a standalone Node program, without a framework, in an image that holds the client tools of
  PostgreSQL 19. It encrypts with the `age-encryption` library, as the interface does (chosen after measurement,
  [ADR 0002](adr/0002-encrypt-streams-with-the-age-library.md)): as a stream, in bounded memory, at about 300 MB/s on
  an Apple M1 Pro, using a little more than one core (110 %), more than a 1 Gbit/s link sends to S3. The age binary,
  twice as fast, is not in the image; the tests check that it and the library read each other's files, so that a
  person who has the master key opens the backups with age alone. On the test server (amd64, four EPYC cores), one
  stream encrypts at about 100 MB/s and five streams together at 160 MB/s: the encryption sets the pace there. The
  agent's Node heap is capped at 256 MiB, at no measured cost ([ADR 0019](adr/0019-agent-image.md)). This image also
  serves the jobs; in development, Dokploy builds it on the test server from an archive of the commit, without a
  registry (ADR 0019).
- **Packages**: `core` (model, repository format, encryption, signing, schedule, retention, procedures, ports of the
  two seams), `engine-postgres`, `platform-dokploy` (including the API client generated from `openapi.json`),
  `storage-s3` (the adapter of the object storage port,
  [ADR 0018](adr/0018-store-the-repository-in-s3-with-a-minimal-client.md)), `agent`, `server` and `web`
  (section 4.8); and two development tools that never ship, `apps/live` and `apps/restore-cli`. A dependency rule,
  checked at each build, forbids the core to import an adapter.
- **Tool data**: SQLite, through Node's built-in `node:sqlite` module and Drizzle (the tool Dokploy uses), of which
  only version 1.0, still a release candidate, supports it
  ([ADR 0003](adr/0003-keep-the-tool-data-in-sqlite-through-node-sqlite.md): neither native code nor an install
  script, against `better-sqlite3`). A single file, readable by its owner alone, no extra service in the template, and
  the tool backup by the tool itself comes down to copying this file, encrypted.
- **Publication**: the interface image and the agent image, at pinned versions, on GitHub's registry under the name of
  the GitHub organization, `ghcr.io/netbolt-dev` (section 9.2); the template in Dokploy's catalog (section 5.3). The
  interface image carries the reference of the agent image of the same version, by its digest, set when it is built: the
  template pins a single image ([ADR 0038](adr/0038-install-pitrus-from-a-catalog-template-of-one-image.md)). An agent
  keeps the image it was installed with until a person updates it
  ([ADR 0059](adr/0059-update-each-agent-from-the-interface.md)).
- **Website**: `pitrus.dev`, built with VitePress from the repository (`apps/site`) and published by GitHub Pages: the
  guides of `docs/guides` as they are, how Pitrus works and what to know before trusting it, its limits and the figures
  of the trials, the comparison, in English and translated into French and Spanish, English staying the reference; the
  theme of the interface, read from its stylesheet; no analytics and no request to another host
  ([ADR 0051](adr/0051-publish-a-website-built-from-the-repository-in-five-languages.md)).
- Rejected: AdonisJS, far less widespread (1.5 million npm downloads in the month to 2026-12-17, against 112 million
  for NestJS); Go, a second language to review and maintain.

### 4.7 To be proven during v1

Not verified by the prototype, to settle early in the work that depends on each:

- encrypting backups of several gigabytes as a stream with hybrid keys, in Node or with age: **proven**. The library
  in Node is enough on an Apple M1 Pro (section 4.6, ADR 0002). On the test server, Linux amd64 with four EPYC cores,
  measured by a Dokploy job ([ADR 0019](adr/0019-agent-image.md)): one stream encrypts at about 100 MB/s for about 11
  seconds of CPU per GiB; several streams in one process share one core for the encryption itself, five together
  reaching 160 MB/s; while five streams encrypt at full speed, the agent's event loop lags under a millisecond at the
  median, 15 to 22 ms at the 99th percentile and about a quarter of a second at worst, which the agent's timers,
  counted in seconds, do not feel. On such a server the encryption sets the pace of several backups at once; the ways
  out of ADR 0002 stay open if it matters (a worker thread per stream, or the age binary);
- copying back a large database in one transaction: duration, locks, log produced (which the agent's slot retains),
  disk space: **proven** on the generated database of the trials, PostgreSQL 18, 10.8 GB
  ([ADR 0030](adr/0030-generate-the-large-database-of-the-trials-in-the-server.md)), with the measures in
  [ADR 0029](adr/0029-copy-back-each-database-whole-after-a-check.md): the copy back takes 827 s and 1,456 s on two
  runs on a shared test server; it writes 17.1 GB of log for 10.77 GB of databases, 1.6 bytes per byte copied; the
  slot retains at most 2.5 GB; the lock table holds at most 4,730 entries; the disk used grows from 39.1 GB to
  50.9 GB. A copy back that writes more log than the original keeps for the agent leaves a protection gap until the
  next full backup, which the confirmation announces. Open: a planned break of the capture during a copy back,
  proposed in ADR 0029, so that the gap is quiet instead of an incident;
- an agent that watches several `pg_receivewal` in a single container: restarts, and start order after a restart of
  the server (section 7). The restarts are **proven** (ADR 0019): five databases, PostgreSQL 15 to 19, in one agent,
  restarted by Dokploy in one order then in the other, with no false alert and no gap in the chain, on the server of
  the platform as on a remote server. Still open: a restart of the whole server, which only a person can make; the
  trial `pnpm --filter @pitrus/live reboot` waits for it, then checks the windows, the heartbeats and the alerts;
- an agent and a restore on a remote server (`serverId`): **proven**, first by reading the code of Dokploy v0.31.12,
  then by the trials on a remote server of the test Dokploy ([ADR 0014](adr/0014-dokploy-adapter.md), amendment
  "remote servers"); each server has its own Docker, volumes and `dokploy-network`, the agent image builds there in
  development in 147 s, and the interface shows the server of each database. On that server, `s13` activates, backs
  up, restores to the minute in 66 s and discards a copy; `agent` holds five databases through the restarts in 30
  minutes; `restore` restores the five versions, eleven restores of 60 to 74 s each, in 29 minutes. Still open: the
  duration of a call over SSH and the wait in the remote server's queue, which the trials do not measure; and the
  search for the containers a deletion left. Dokploy answers an empty list when it cannot reach a remote server:
  Pitrus believes it only if `dokploy-traefik`, which Dokploy puts on each server, shows there too, and fails closed
  otherwise. The steps that delete a job and the agent carry their server: a resumed step looks for what is left on
  that server alone, without waiting for the others;
- unlocking with a passkey (PRF extension) across browsers and password managers: **proven in part**. The end-to-end
  tests pass in Chromium with a virtual authenticator that supports PRF, and through the passphrase fallback with one
  that does not ([ADR 0011](adr/0011-seal-the-keys-in-the-browser-with-an-account-key.md)). Still open: a trial on
  Safari, Firefox and real devices;
- the duration of a restore and the disk space on a database of a real size: **proven** on the generated database of
  the trials, 10.8 GB, without any real data (ADR 0030). A restore to the minute takes 666 to 700 s, and the disk used
  grows by about 15 GB during it, from 28.8 GB to 44.1 GB (ADR 0029). A restore to a late minute of a long chain (476
  segments) failed until a restore's lists went through the repository instead of the job's compose file
  ([ADR 0040](adr/0040-give-a-restore-s-lists-through-the-repository.md)); a restore of a chain of 455 objects to a
  late minute now finds every row;
- the catalog template, with the interface alone (ADR 0027), accepted by `Dokploy/templates`: **proven** for its
  working ([ADR 0038](adr/0038-install-pitrus-from-a-catalog-template-of-one-image.md)), its rules checked by
  `pnpm check`. On the test Dokploy, `s22` imports the template's files, the image alone replaced, sees Pitrus refuse
  the generated domain over HTTP, turns it to HTTPS with Traefik's default certificate, creates the first account,
  checks that the audit log keeps the address seen by the proxy and not the one a client claims, protects a database,
  restores it to the minute and discards it, in 11 minutes. Still open: its published image, and its acceptance by
  `Dokploy/templates`.

### 4.8 Openness and architecture style

v1 covers only Dokploy and PostgreSQL, but Pitrus is made to open to other self-hosted platforms (Coolify...) and to
other engines (MySQL, MariaDB, MongoDB).

- **Two seams**: the **platform** (list the databases, configure a database and restart it, run and follow a
  container, create a database and prepare its storage, translate each step of a procedure into an API call or a
  manual instruction) and the **engine** (activation, backup, log capture, reconstruction up to a time,
  verification, versions and tools). A single implementation of each in v1; the core knows neither.
- **Neutral from v1**, because costly to change later: the format of the S3 repository and the identity of databases
  (section 4.4), the agent settings (a versioned schema, each database with its engine), the steps of procedures (an
  intent, which the platform translates), the vocabulary of the core and of the screens. Two exceptions speak the
  platform's words: the manual instructions of manual mode, and the advice on creating the platform API key in the
  hint of the access modes that take one (ADR 0027 and its amendment "the advice on the platform key speaks the
  platform's words too").
- **Shared language**: the glossary (`docs/glossary.md`) gives Pitrus's vocabulary, the English name of each notion
  for the code and the screens, the French term, and the Spanish term of the screens, with the
  register of each language.
- **What the other engines require of the seams** (checked against sources, nothing tried;
  [ADR 0006](adr/0006-engine-seam.md)): remotely, MySQL, MariaDB and MongoDB offer only a logical backup
  (`mysqldump`, `mariadb-dump`, `mongodump --oplog`), a physical backup needing the database's volume or a server in
  the agent; their restore reloads a started database, then replays the log through a client, for lack of a restore
  target on the server side; none keeps its log for the agent as a slot does, except perhaps MariaDB from 11.4, which
  by default purges its log only with at least one replica connected, without knowing whether the agent counts as a
  replica (its activation therefore sets that setting); MongoDB must become a replica set (a member key mandatory with
  authentication, with strict permissions that neither Dokploy nor Coolify lets one set, connection strings of the
  applications), MariaDB must restart to open its binary log, MySQL nothing. Coolify
  ([ADR 0005](adr/0005-platform-seam.md)) has no start-up arguments, only one configuration file per engine, and
  creates a database's volume only at its first start.
- **Paper exercise**, done before the ports of the seams were written (ADR 0005 for the platform, 0006 for the
  engine): a step is an intent that the platform observes, applies or describes as a manual instruction; a step that
  creates carries a deterministic name given by the core, by which it finds what it created; what a database really
  applies is observed by the engine; a restore is a sequence of phases placed before or after the first start; the
  positions and the **lineage** (the neutral term for PostgreSQL's timeline) are opaque to the core. Made precise when
  the interfaces were written: the shell keeps a durable cursor of the finished steps and observes only the current
  step; the tasks of a job pass their files to one another through a work volume of the job's own, deleted with it;
  a task of the engine is given the database access explicitly; the agent always knows when it received a segment;
  the change times, which the engine sets on the database's clock, prove that every change made before their end is
  in the log up to the end of the segment, and they alone bound the restore window
  ([ADR 0010](adr/0010-restore-window-schedule-and-retention.md); the PostgreSQL engine sets them,
  [ADR 0013](adr/0013-postgresql-engine.md)); an incremental backup starts from the basis the previous one leaves
  (PostgreSQL's backup manifest), stored in the chain.
- **Style**: hexagonal (ports and adapters), with ports only where a real variant or a test need exists (platform,
  engine, object storage, alerts, key sealing, clock). The core is functional: it computes without side effects the
  restore window, the choice of chain and the plan of a procedure; a shell runs the steps through the adapter or
  shows them to the person. Each step first observes what is already done, so that an interrupted procedure resumes
  or is cleaned up. From DDD, Pitrus takes the shared language, value objects (log position, time range) and separate
  bounded contexts: backup, restore, procedures, trust, accounts.
- **Tests**: the core with fake adapters; each adapter against the real thing (PostgreSQL 15 to 19, a test Dokploy);
  complete journeys on a test server.
- Rejected: a plugin system for third parties; a second implementation in v1; microservices, for a tool installed in
  one click; event sourcing, when the S3 repository is already the authority; the aggregates, domain events and CQRS
  of a full DDD.

## 5. What Dokploy provides (as verified on Dokploy v0.31.12, then v0.31.13)

Pitrus supports Dokploy v0.31.13. What this document says was verified on v0.31.12 was read again in the code of
v0.31.13, where it reads the same unless the document says otherwise
([ADR 0014](adr/0014-dokploy-adapter.md)). The adapter's contract and a restore of each version of PostgreSQL were
tried again there; the switchovers, the large database, the long chain and a remote server were not.

### 5.1 The API

Described by `openapi.json` at the root of the Dokploy repository (554 routes, with no version number). The routes of
use:

| Need                    | Routes                                                                                                                                                                                                               |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| List                    | `project.all`, `environment.byProjectId`, `server.all` (refused to a member, who has `server.withSSHKey`: identifier, name and address), `postgres.search`, `postgres.one` (with the whole row of its remote server) |
| Configure a database    | `postgres.update` (`dockerImage`, `command`, `args`, `env`, resources, Swarm settings...), `postgres.saveEnvironment`, `mounts.create` / `update` / `remove` (mounted file, volume, host path)                       |
| Lifecycle of a database | `postgres.create` (`dockerImage`, `environmentId`, `serverId`, name, user, password, database in PostgreSQL's sense), `postgres.deploy`, `stop`, `start`, `reload`, `rebuild`, `remove`                              |
| Applications            | `application.saveEnvironment`, `application.stop` / `start` / `deploy` / `redeploy`, the same routes for `compose.*`                                                                                                 |
| S3 storage              | `destination.all`, `destination.one` (refused to a member)                                                                                                                                                           |
| Notifications           | `notification.all`, `notification.createCustom` (webhook)                                                                                                                                                            |
| API key                 | `user.createApiKey`: no scope of its own, the key has the rights of its owner                                                                                                                                        |

### 5.2 Rights of a member (free part of Dokploy)

`canAccessToAPI`, `accessedProjects`, `accessedEnvironments`, `accessedServices`, `canCreateServices`,
`canDeleteServices`, `canAccessToDocker`, `canCreateProjects`. A member dedicated to the tool can therefore be created,
limited to the projects and services concerned. Custom roles are in the paid part.

### 5.3 The rest

- **Template catalog**: the repository `Dokploy/templates`, folder `blueprints/<id>/` with `docker-compose.yml`,
  `template.toml`, `meta.json` and the logo (for example `blueprints/databasus`). Its rules were read in that
  repository at revision `21888459` and in the code of Dokploy v0.31.12, the same at v0.31.13
  ([ADR 0038](adr/0038-install-pitrus-from-a-catalog-template-of-one-image.md)), each with its source in
  `catalog/dokploy/README.md` and checked by `pnpm check`: the folder named as the template's id; the four files; a
  complete `meta.json`, the links `github`, `website` and `docs` included; an SVG logo; no `version`, no
  `container_name`, no `networks`, no published port; the main service named as the folder; a restart policy and named
  volumes; the image pinned to the version of `meta.json`, never `latest`; a `[config]` section, a domain with its
  service and port; environment variables as `KEY=VALUE`; an address over HTTP by default; free software; tested on a
  real Dokploy before it is submitted. The generated domain is `<project>-<6 hexadecimal digits>-<IP with
dashes>.sslip.io`, served over HTTP only (`https: false`, no certificate). `${password}` draws its characters from
  `Math.random()`; `${hash:N}` and `${base64:N}` come from `randomBytes`. The folder `catalog/dokploy/blueprints/pitrus`
  of this repository is the template as the catalog takes it: submitting it is a copy.
- **Network** `dokploy-network`: databases are reached by their name, without a published port.
- **Default image of a new PostgreSQL database**: `postgres:15` from July 2024 to 2026-01-03, `postgres:18` since
  (`apps/dokploy/src/components/dashboard/project/add-database.tsx`). A large share of the existing databases is
  therefore probably on 15.
- **Mounted data folder**: Dokploy derives it from the image's name when it creates the database
  (`getPostgresDataPath`, `packages/server/src/utils/databases/mount-path.ts`, since v0.31.13).
  `/var/lib/postgresql/<version>/docker` from 18 for `postgres:<version>` and for the PostGIS, pgvector and
  TimescaleDB variants; `/var/lib/postgresql/data` otherwise, an image with an unknown name included. v0.31.12 had
  the simpler derivation (section 5.5, "Creation"), and Dokploy never moves the mount of a database it created. A
  restored database is created, so it gets the folder of the release that creates it, while the restore job and the
  restored start-up take the original's: on one of the three variants from 18, a database created before v0.31.13
  whose `PGDATA` lies in `/var/lib/postgresql/data` gets a restored database mounted elsewhere, which starts on an
  empty folder and which the restore refuses at its last check. Open: giving a restored database its original's
  data folder.
- **Deployment address (webhook)**: it starts the service again as it is configured, and reads only the branch and the
  commit the git provider sends (`apps/dokploy/server/routes/deploy/compose.ts`): it cannot pass parameters.

### 5.4 What does not exist

- **No extension of the interface**: no tab or page can be added to Dokploy. An extension system is proposed in issue
  [#5739](https://github.com/Dokploy/dokploy/issues/5739) (opened on 2026-10-22, with no answer from the team when it
  was last read): to follow, since it would be the best integration possible.
- **Single sign-on (SSO), and protecting an application by the Dokploy sign-in**: paid part (the `proprietary`
  folders). The tool therefore has its own sign-in.

### 5.5 Verified on a test Dokploy (v0.31.12)

Steps 1 to 5 of the prototype (`prototype/`), with the API key of the owner of the instance, then PostgreSQL 16, 17
and 19, and a dedicated member.

- **Answers not described**: `openapi.json` describes the parameters of each route, but no answer (empty schemas). The
  client is generated for the inputs; Pitrus types the answers itself.
- **Rights**: besides the boxes of a member (section 5.2), `user.getPermissions` returns rights by resource (project,
  service, destination, backup, volume, Docker, registry...).
- **Dedicated member** (free part): invited by `organization.inviteMember`, the member sets their own password and
  creates their own API key (`user.createApiKey` creates a key only for the user who calls it). The owner gives the
  member, through `user.assignPermissions`, the project, the environment and the services wanted, and the right to
  create and delete services and to use the API; Dokploy also gives the member the services the member creates. With
  the member's key, a complete restore goes through (database created, settings copied, job deployed then deleted),
  and the key reads the password of the databases given to the member. Refused: any service not given to the member
  (read, change, deploy, delete), the other projects, creating a project, the servers, the SSH keys and the S3
  destinations. One leak: `docker.getContainersByAppNameMatch` asks only for the right to read services, without
  tying it to a service, and gives the name and state of any container of the server. Since the member can create a
  service, this partitioning protects against mistakes, not against a stolen key (section 6).
- **Creation**: `project.create` also creates a "production" environment. `postgres.create` creates the data volume at
  once, at the location derived from the image at that moment; `postgres.update` does not touch the mounts, and the
  deployment does not compute the location again. In v0.31.12, the derivation is still the simple version
  (`getMountPath`, `packages/server/src/services/postgres.ts`: only `postgres:<version>` is recognized), which
  v0.31.13 extends to the PostGIS, pgvector and TimescaleDB images (section 5.3).
- **Deployment**: `postgres.deploy` answers only once the database is deployed; `compose.deploy` goes through a queue,
  to follow with `deployment.allByCompose`.
- **Reading**: `postgres.one` returns the password of the main user; `environment.one` lists the compose services
  without their `appName` (read it with `compose.one`).
- **Activation through the API alone** (15 and 18): the access rule is mounted as a file (`mounts.create`, type
  `file`), the arguments go through `postgres.update`, and `postgres.deploy` restarts the database. The keyword
  `samenet` of `pg_hba.conf` allows replication from `dokploy-network` without knowing its subnet.
- **Replication role**: created by a job (a compose service deployed by Dokploy on `dokploy-network`) with the main
  user of the database; the role's replication connection then goes through.
- **Scripts without an image to build**: a compose service carries its scripts in its own file (`configs` with
  `content`), on public images; nothing is placed on the server. That is how the tools and the disposable agent of the
  prototype run.
- **S3 destinations**: `destination.one` returns the access key and the secret key to the owner (tested with
  a hosted provider), and refuses a member. rclone, with the settings Dokploy passes it for its own backups
  (`--s3-force-path-style`, `--s3-no-check-bucket`), writes to the bucket with no other configuration.
- **Redeploying a compose service**: Dokploy runs `docker compose up -d --build --remove-orphans`, which creates again
  only the containers whose definition changes. Adding the upload to S3 to the agent therefore did not cut the
  reception of the log. But changing only the content of a `config` (a script) creates nothing again: a label carrying
  the digest of the script makes the only container that uses it be created again.
- **Volume filled in advance**: a database created without being deployed already has its volume in `postgres.one`
  (name and path). A compose service that declares a volume of that name (`name:`) creates and fills it; when the
  database is deployed, Docker Swarm mounts that existing volume and the image starts on the data. `compose.delete`
  with `deleteVolumes: false` (a plain `docker compose down`) deletes the service and keeps the volume.
- **Network of a database**: a `networkSwarm`, even empty, replaces every network of the Swarm service; without it, the
  database joins `dokploy-network` unless `detachDokployNetwork` is set. A database detached that way is not reached by
  a job on `dokploy-network`.
- **Settings outside `openapi.json`**: `postgres.update` accepts and keeps `shmSize` and `logDriverSwarm`, which
  `openapi.json` does not describe as inputs of the route; `postgres.create` does not take them. A database restored
  with the member's key keeps those of the original.
- **Long answers**: Node.js's `fetch` gives up on an answer whose headers take longer than 300 seconds; `postgres.stop`
  and `postgres.deploy`, which answer only once their work is done, can exceed that delay. The adapter goes through
  undici, without that delay, and keeps its own for each call.
- **Database just redeployed**: its name does not resolve at once on `dokploy-network`. A job that connects to it right
  after must wait until it answers (`pg_isready`).
- **Container logs**: `postgres.readLogs` reads those of a database; for a compose service,
  `docker.getContainersByAppNameMatch` then `compose.readLogs`. Both ask only for the right to read the service.
- **Encrypted chain** (step 5 of the prototype): nothing is in clear on the bucket (the backups start with the age
  header), and databases on 15 and 18 restore to the minute from the encrypted chain, with exactly the rows of the
  source. A restore was also verified across a change of chain (18, target 14:01:00, new chain at 14:01:59): the
  segment of the target, completed after the change, existed only encrypted with the key of the new chain, and the job
  decrypted it with that key.
- **Secrets of a job**: the variables of a compose service are in Dokploy's internal database and in a `.env` file
  placed next to its compose file on the server (`getCreateEnvFileCommand`,
  `packages/server/src/utils/builders/compose.ts`). `compose.delete` deletes the service, its deployments and its
  folder, `.env` included, on the service's server: after the restore, no service carries the chain keys any more. It
  ignores the failure of that command, though: a server out of reach keeps the `.env` (read in the code of v0.31.12;
  section 7). Dokploy's audit log (paid part) keeps only the action, the user and the resource, never the values.
- **The adapter of v1** (with the dedicated member's key; [ADR 0014](adr/0014-dokploy-adapter.md)):
  - each route of section 4.3 passes the contract of the platform seam;
  - `postgres.create` and `compose.create` add six random characters to the `appName` given, which no later update
    changes: the host name of a restored database is read after its creation;
  - `applicationStatus` is `idle` both before any deployment and after `postgres.stop`: Pitrus marks in the description
    the databases it creates, then their first start, and takes any other database that is `idle` as stopped, never as
    empty;
  - `postgres.remove` deletes the service but never the data volume: Pitrus empties the volume of a restored database
    before deleting it, and the volume, empty, stays on the server;
  - the data volume of a database that never started does not exist in Docker yet: a job cannot declare it `external`
    unless a helper service created it;
  - `compose.delete` with `deleteVolumes: true` deletes the job's own volumes and keeps a volume declared `external`;
    it ignores a failure to delete the containers, which Pitrus checks itself;
  - a task killed by `kill -KILL` under the wrapper ends with 137, and the wrapper still prints its result line;
  - Dokploy answers 404 for a service that does not exist, and 401 both for a service not given to the member and for
    a key it refuses (verified with a disposable key of the owner, created then deleted): Pitrus checks the key when a
    session opens and again after each 401. It takes a database designated by its reference as deleted only on a 404
    that carries Dokploy's message for a missing service, since an unknown route answers 404 too. A database
    designated by its name and missing from the list is taken as deleted only if the key still sees the environment it
    was in: the one where the session read it, or that of its wipe job, deleted after it. Otherwise, the access may
    have been withdrawn, and the step blocks;
  - an API key created by the route `user.createApiKey` without `rateLimitEnabled: false` is limited in its number of
    calls, and Dokploy answers 429 "Rate limit exceeded" from the first listing of the databases; Dokploy's screen
    creates it without a limit if "Enable Rate Limiting" stays off and "Total Request Limit" empty. The hints of the
    modes that take a key say so, and Pitrus names this refusal instead of reporting a platform out of reach;
  - `compose.readLogs` refuses more than 10,000 lines with a 400 "Input validation failed", without saying why: Pitrus
    never asks for more, the summary of a restore included;
  - `compose.deploy` puts the deployment in a queue per server, behind the builds of the applications: a job
    interrupted after asking for it carries a mark, and a resumed one waits for its deployment before asking again.
    Both may go through all the same; the wrapper never starts again a task that left its code, nor a started task
    whose container was killed, so that a restore never runs twice;
  - a variable of a compose service, written `NAME='value'`, reaches the container intact, quotes, `#`, `$` and line
    breaks included, except a reference that Dokploy or compose resolves (`${NAME}`, `${{NAME}}`), a carriage return,
    or an apostrophe together with a `#` or a line break: Pitrus refuses exactly those, and those on which Dokploy fails
    the deployment (`${{vault.`, a line that starts with `enc:v1:`). In manual mode, the environment is given as the
    exact text to paste.
- **age in the public images**: it is installed at start, as 1.2.1 in `postgres:19` (Debian 13) and as 1.4.0 in
  `rclone/rclone` (Alpine). Both read the same X25519 keys as the `age-encryption` library on the interface's side.
  1.4.0 warns at each encryption to an X25519 key that a future quantum computer could decrypt it; 1.2.1 does not know
  the hybrid post-quantum keys yet.

## 6. Security

The tool can read all the data of the databases and replace it: it is treated as the most sensitive service.

- **No `docker.sock`**: it would give away the whole server and bypass Dokploy (the databases are Swarm services, which
  Dokploy would restart). Everything goes through the Dokploy API.
- **The platform API key, never permanent**: backups and monitoring do not need it (the agent runs alone, the interface
  reads the state from S3). It serves only the administration procedures: protecting a database, installing or setting
  up an agent, restoring, discarding. The user chooses the access mode, all three being in the first version:
  - **sealed key**: the key of a dedicated member, kept encrypted and unlocked for the time of a procedure by an
    administrator's passkey (the PRF extension of WebAuthn), or by a passphrase when the device does not support PRF;
    the browser hands it over to the server, which holds it in memory only, for the session, 15 minutes at most;
  - **disposable key**: created in Dokploy with an expiry for a single procedure, and pasted into Pitrus;
  - **manual mode**: Pitrus shows each step (compose file, settings to copy), the user applies it in Dokploy, and Pitrus
    follows the progress through S3. The user must reread what they paste: a compromised interface could hand them a
    booby-trapped file.
    The person types the server by the name Dokploy shows them (empty for Dokploy's own server) and the database by
    the identifier at the end of its page's address: the adapter forms from them the same references as with a key,
    so that a database is protected only once. From one mode to another, a server's agent is found by its name when
    that name points at one server only; otherwise, Pitrus asks the person whether this server is that of an agent
    already installed, and never installs a second one without asking
    ([ADR 0027](adr/0027-install-each-agent-from-the-interface-and-seal-its-signing-key.md)). A read writes nothing:
    the match and a server's new name are written when a procedure is prepared or run, each in the audit log. One
    exception, labels no procedure relies on: each read keeps the names of the protected databases and where the
    platform shows them ([ADR 0055](adr/0055-tell-databases-of-the-same-name-apart-by-their-place.md)). A
    procedure with a key whose agent, installed by hand, carries a name that points at no server of Dokploy, at
    several, or at one that already has another agent, is refused before any step: give that server a name of its
    own, or, if the agent runs on a server now shown under another name, protect a database of that server and choose
    the agent in the question, then start again. On switching to manual mode, while the session holds the key, every
    agent takes the name Dokploy shows for its server. This reading never stops the switch: if Dokploy does not answer
    or refuses the key, the mode changes all the same, the names kept, and the audit log says they were not read.
    Limit: a server renamed during manual mode, or before a switch made without the key or with a Dokploy that fails,
    keeps its old name in Pitrus until the next procedure with a key; by hand, the person who types the new name is
    asked which server it is.
  - Each procedure is therefore a list of steps, run through the API or followed by the person.
  - Pitrus never touches applications (section 3.4): the key needs rights only on the databases and on Pitrus's own
    services (agent, jobs). A dedicated member is limited to that (verified, section 5.5), but it sees the name and
    state of every container of the server. The agent never holds a key.
  - A key that can create a service is as good as control of the server: Dokploy deploys a compose file without checking
    its content (verified in its code, v0.31.12).
- **Replication user in the database**: the strict minimum for replication; an access rule limited to the Docker subnet.
- **Encryption** of the backups and the log by the agent before upload, with public keys (age), on two levels (verified
  by the prototype):
  - The master key is a key pair: the agent holds only the public key. The private key, shown once at installation, is
    kept off the server. At the user's choice, Pitrus keeps it sealed and unlocks it when it is needed, as it does the
    platform API key (the default), or does not keep it, and an administrator provides it at each restore and at each
    agent installation. It never reaches the agent or the restore job.
  - It is opened only in the browser ([ADR 0007](adr/0007-open-the-master-key-in-the-browser.md)): the browser creates
    it, unseals it with the passkey or the passphrase, certifies the agents, and opens the keys of the chains a restore
    needs, which it hands to the server. The server keeps only the sealed key, and verifies certificates and indexes
    with public keys only. The core therefore runs in the browser too, without any Node.js module or type.
  - Each chain has its own key pair, its chain key, created by the agent at the start of the chain. Its private key is
    sealed to the master public key, stored on S3 with the chain, then forgotten. The backups of the chain, and the log
    uploaded while it is the latest chain, are encrypted to its public key.
  - At a restore, the interface unseals with the master key the keys of the needed chains only (that of the backup, and
    the next one for the log uploaded after the change, or further if uploads lagged;
    [ADR 0010](adr/0010-restore-window-schedule-and-retention.md)) and passes them to the job through its variables. The
    browser unseals them, then hands them to the server, which holds them in memory only, 15 minutes at most, forgets
    them once the step that reads the backups is done, and never receives the master key
    ([ADR 0033](adr/0033-restore-and-discard-from-the-interface.md)). They pass through Dokploy's internal database, the
    service's `.env` file and the container's variables for the time of the restore, and disappear with the service
    (section 5.5). Who can see them meanwhile: whoever reads the service in Dokploy, and a backup of Dokploy's internal
    database made at that moment.
  - Hybrid post-quantum age keys (ML-KEM and X25519) for the master key and the chain keys, from the first version:
    backups live long, and an encryption recorded today could be broken later. For backups and the log, Pitrus refuses
    any other key, to encrypt as to decrypt. The prototype still uses X25519 keys.
  - A decrypted stream is safe only once read to its end without an error: age authenticates each 64 KiB chunk as it
    comes, but sees a truncated stream only at its end. Each object is checked against the signed index
    ([ADR 0008](adr/0008-repository-format.md)): its size before any decryption, its digest during the stream, which
    fails instead of ending if it differs. Whoever reads therefore treats what they receive as unsafe until the end: the
    restore job writes it to a temporary file, put in place only after the end and deleted on an error.
  - A compromised agent reads the database live, but not the history of backups; a restore exposes only the chains
    restored.
- **Signed chain**, from the first version: age encrypts but does not authenticate the sender, and the master public key
  is public. Without a signature, anyone who writes to the bucket can drop a false chain there, and a database restored
  from a booby-trapped backup can run commands (`archive_command`). The agent therefore signs the index of its chain
  (the digest of each object), with a key certified by the master key (section 4.4); the interface refuses any object
  absent from the index or modified, and the restore neutralizes the settings that run commands. This second barrier
  holds even against a compromised agent, which can sign: a backup never makes a command run, not even those that only
  provide a secret (`ssl_passphrase_command`, `pgsodium.getkey_script`). They reach the restored database only through
  its start-up settings, which the platform reports and only the person sets
  ([ADR 0021](adr/0021-start-a-restored-copy-from-the-original-s-start-up.md)).
- **S3 keys and retention**, at the user's choice:
  - lifecycle rules set in the bucket, which Pitrus guides: its keys can then only write, so that a stolen key cannot
    delete, and what it writes over stays an earlier version seven days under the guided rules (object lock
    recommended, to keep it longer). Each rule selects objects by their place (backup, segment...) and an age, never
    the indexes, the sealed keys or the certificates: a rule that takes the index or the key of a chain takes the
    whole chain with it. A rule expires the agents' states superseded, whose newest key is less than a minute old
    while the agent writes
    ([ADR 0061](adr/0061-write-the-agent-s-state-under-a-new-key-every-sixty-states.md)). An S3 prefix does not separate these places: the agent tags each object with
    its place, through the tag `pitrus-place`, when its settings ask for it, and its key must then be allowed to tag
    ([ADR 0010](adr/0010-restore-window-schedule-and-retention.md),
    [ADR 0017](adr/0017-run-the-agent-as-one-worker-per-database.md)). Pitrus computes the window that really remains,
    since an age rule can take a full backup and keep the log that follows it;
  - or Pitrus deletes according to rules set in Pitrus, with a key that can delete; the screen then permanently shows
    that the history is unprotected against erasure. It keeps a restore possible to any minute of a kept duration, and
    deletes whole chains, the oldest first, in the order the agent started them, never the newest, an open chain, the
    newest that restores something, nor a chain that a restore within that duration needs
    ([ADR 0010](adr/0010-restore-window-schedule-and-retention.md)); of an abandoned database (deactivated, or of a
    retired agent), which nothing writes any more, the newest chain and the newest that restores are no longer kept for
    themselves: every chain goes once no instant of the kept duration needs it
    ([ADR 0035](adr/0035-protect-the-history-with-keys-checked-and-rules-guided.md));
  - or nothing is deleted.
  - A database may be kept for less than the others
    ([ADR 0063](adr/0063-keep-a-database-for-less-than-the-others.md)): a kept duration of its own, shorter than the
    general one, attached to the folder of its backups, which holds after a deactivation and is proposed again at the
    next protection. With lifecycle rules, the guide adds rules limited to its folder, the soonest expiration winning;
    with Pitrus deleting, each database follows its own. Wherever a duration is chosen or shown, the screens say after
    how many days at most what is deleted from the database has left its backups, computed from the same values as the
    rules: the segment that stays open until the next backup, the days of the rule, the versions the bucket keeps, and
    a day for each step of the bucket. When a bucket does not keep such a database as set for 24 hours, the interface
    alerts `retention-mismatch`.
  - A change of settings deletes nothing by itself: what the new setting would delete beyond the old one is shown, with
    the window it would lose (including when moving to lifecycle rules), then confirmed by a typed confirmation. A
    deletion by the retention is told apart from an attack: the interface knows whether an absent object was meant to be
    absent.
  - In every case, never delete a bucket nor turn its versioning off, and one key per agent, limited to its prefix when
    the provider allows it.
  - Implementation ([ADR 0035](adr/0035-protect-the-history-with-keys-checked-and-rules-guided.md)):
    - **Key check.** The choice is a statement; the key is what the provider gave. Pitrus checks what its key can do by
      deleting a key that holds no object (`.pitrus-key-check`): refused, the key does not delete; accepted in a
      versioned bucket, it deletes the delete marker left, by its version, to learn whether the key also erases
      versions. It also reads, where the key may, the bucket's versioning, default object lock and lifecycle rules, and
      never guesses what it cannot read. Only a refusal of access (`AccessDenied`) says that the key does not delete; a
      405 or a 501 tells nothing; any other refusal, or a bucket not found, fails the check. The check runs when the
      storage is saved with another location or another key, once a day, at the round that follows a failed check, and
      on demand; a failed check keeps what the previous one found for the same key at the same location.
    - **Warning.** The history is unprotected when Pitrus deletes, and, whatever the choice, until a successful check
      has proved that the key cannot delete: before any successful check; when the last one found a key that erases, or
      that deletes without telling whether the bucket keeps what it deletes; and when the bucket keeps no versions,
      where a key that only writes erases by writing over an object, or when the check could not read whether it keeps
      them. A failed check never proves anything. The banner says so on every page, and the overview next to the alerts,
      with the reason.
    - **Rules guide.** One rule per place that can expire (backup, basis, segment, current segment, and the agents'
      states), under the installation's folder, after the kept duration, one interval between full backups and one
      day; versions no longer current go after seven days. A database kept for less has the rules of its chains again,
      under its own folder, with its own days ([ADR 0063](adr/0063-keep-a-database-for-less-than-the-others.md)). A rule on the `restores/` folder, without a tag, expires after seven days the restore
      inputs that a restore could not delete for lack of the right
      ([ADR 0040](adr/0040-give-a-restore-s-lists-through-the-repository.md)), and a last rule abandons multipart
      uploads left incomplete after three days, which a key without the right to delete cannot abandon. Pitrus gives the
      rules in the format of `put-bucket-lifecycle-configuration`, and the access policy of each key in the format of
      AWS IAM, which denies deletion when Pitrus does not delete, and always denies any change of the bucket. It reads
      back the bucket's rules and reports those that take whole chains, indexes or certificates, those too short or
      unreadable, the places no rule expires, the agents' states among them, and the lack of a rule on versions. When
      Pitrus deletes, the agent deletes the keys of its states before the one before the current one, as it deletes
      the stale uploads of the current segment.
    - **Deletion by Pitrus.** After a monitoring round, once a day as for the tool backups, never within the 24 hours
      after the storage is saved with another choice, another kept duration or another location, nor within the 24 hours
      after a restore of the tool data (the rule of
      [ADR 0032](adr/0032-back-up-the-tool-data-signed-by-a-certified-interface-key.md) as amended, computed by one
      function for both). The change itself deletes nothing: a change that lets Pitrus delete more than the saved
      settings (moving to "Pitrus deletes", keeping for a shorter time, or deleting at another location) is confirmed by
      typing the name of each database that would lose backups, shown with what it would delete in addition, database
      by database; when the server cannot tell which (before it knows the chains, at another location, or without the
      engine of a database), by typing the path of the installation in the bucket; when no database would lose any,
      nothing is typed, and the 24 hours still hold. The server checks the names itself, and the audit log records only
      that they were typed (ADR 0035, amended). The server records each chain, with the keys of its objects,
      before deleting its first object, its full backup: an interrupted deletion resumes first at the next run; a
      recorded chain whose full backup is still there lost nothing, loses its record and goes back to the retention of
      the settings of the moment. The run also checks it in the bucket: it resumes only a chain whose full backup is
      gone, and keeps the record of any other without deleting anything. The monitoring does not take the absence of a
      recorded chain for an attack. The run reads the settings again before each chain, and stops as soon as Pitrus no
      longer deletes or the settings changed. A deactivated database, or one of a retired agent, is abandoned: its last
      chain is no longer kept for itself. In v1, an agent is retired by the clean-up of its installation, which frees
      its server for a new agent. An old chain left open, a blocking chain, which blocks every deletion after it, is
      shown on the overview.
    - **Absences explained.** Only the chains Pitrus recorded and, with lifecycle rules, the objects the rules may have
      expired, computed from the first round after a start on the chains the indexes still list. The rules the bucket
      held before count too, so that a longer duration does not turn what the shorter one expired into damage. An object counts as
      expired by a rule only once its latest possible creation is older than the rule's age (the time the index part
      that listed it was written, plus one hour of clock skew); the window that remains, on the other hand, is foreseen
      with the earliest dates.
    - **An agent's own key**, limited to its folder: the person creates it with the policy Pitrus shows and gives it on
      the agent's page; it is kept as the storage's key is, and written into the agent settings at the next procedure.
      Without it, the agent takes the interface's key. The agents' keys are dropped when the storage changes address or
      bucket.
    - **Trials.** Against SeaweedFS (Apache-2.0) in Docker, its image pinned by its digest: users with policies in the
      AWS format, rights per folder, versioning, object lock and lifecycle rules by tag. The trials of the keys are
      written for a separate, versioned test bucket, whose rules the person sets by following the guide, and run when
      its keys are given (`PITRUS_TEST_S3_ENV`).
- **Sealing by an account key** ([ADR 0011](adr/0011-seal-the-keys-in-the-browser-with-an-account-key.md)): each
  administrator has an account key, a hybrid key pair created in their browser. Its private key is sealed (AES-256-GCM)
  once per passkey that supports PRF (a key derived by HKDF from the PRF output) and once by the passphrase (Argon2id, 3
  passes over 64 MiB). The master key and the platform API key are encrypted with age to the account public key of each
  administrator who holds them: adding or removing a passkey, or changing the passphrase, reseals only the account key,
  and an administrator shares the keys with another without the other being present. Unlocking goes through a WebAuthn
  ceremony that the server verifies before it returns the sealed forms; neither the PRF output, nor the passphrase, nor
  anything derived from them reaches the server. Each sealed copy is bound to its context (installation, account,
  passkey or passphrase), and each sealed secret carries its use (master key, platform API key, or an agent's signing
  key): a moved copy does not open. Keeping the master key, or no longer keeping it, requires providing it (a possession
  proof signed by the certification key, on a single-use challenge of the server, bound to the action, the account and
  the installation): a stolen session cannot erase its sealed copies.
- **A session alone does not change the keys**
  ([ADR 0011](adr/0011-seal-the-keys-in-the-browser-with-an-account-key.md)): any change of a key, a sealed copy or a
  setting that carries a secret (adding or removing a passkey or an unlock method, changing the passphrase, replacing
  the account key, creating, keeping or no longer keeping the master key, sealing the platform API key, sharing,
  changing the platform access, the storage or the alert channel), and anything that gives the means to make one
  (replacing the recovery codes, inviting an administrator), requires a confirmation: an assertion with user
  verification by a passkey of the account, or the answer of its password with its code (below), verified by the server,
  which returns a single-use token valid five minutes for this session. The only exception: setting a new way to sign in
  within the 15 minutes after a sign-in by recovery code. An
  account key created or replaced stays "to be confirmed": nobody else seals a secret to it until an administrator has
  checked its fingerprint with its owner, by voice or in person, and vouches for it by sharing a secret with it, or
  until its owner proves with the rescue file that they hold the master key. When
  Pitrus keeps the master key, only an administrator who holds it can vouch; otherwise, one who holds the sealed
  platform API key, or, when nothing is sealed, one whose own key is confirmed. A new administrator, and a new or
  replaced key, show on every page of the other administrators until then. A sealed copy can never be overwritten, nor
  the last unlock method removed; replacing the account key or changing the passphrase closes every session of the
  account, the one that does it included, and opens a new one for it: a copied cookie no longer works.
- **Two levels, at the person's choice** ([ADR 0054](adr/0054-open-the-keys-at-the-sign-in-or-at-each-gesture.md)): what
  precedes is the **strict** level, that of an installation that never chose, one updated from an earlier version
  included. At the **simple** level, that of a new installation until someone chooses, the sign-in opens the keys and the browser remembers
  them for the duration chosen (an hour, eight hours, a day, or until the sign-out, thirty days at most).
  - The account key stays in the browser's IndexedDB, in a vault closed by a key no script can export and by a half the
    server keeps with the session: a copy of the browser's files or of the server's disk opens nothing alone. The
    sign-out, the end of the duration and the return to the strict level delete the half, from the disk too. A shorter
    duration applies at once, a longer one from the next sign-in.
  - The session is bound to that browser, which signs each request that writes: a cookie copied elsewhere reads the
    lists, changes nothing and opens no key. The signature stands for the passkey to plan a restore, install or match
    an agent, protect a database, and plan a copy back or a repoint, and to fill a place still empty when the server
    writes it: the storage, the platform access, the alert channel, the recovery codes of an account that has none.
    Everything that deletes, switches over, or changes a key, an administrator or a setting wants the passkey at both
    levels.
  - What does not change: the master key opens only in the browser, and the platform API key is in the server's memory for
    15 minutes at most, handed over again by the browser when a procedure needs it. A procedure it stopped then goes on
    alone, but one that deletes or replaces data, which only the page where the person ran it carries on.
  - The price, which the screens say: whoever uses the computer left open can restore, and copy the keys if they know
    how; whoever controls the server of the interface takes the keys at the next visit of a page rather than at the next
    gesture.
- **The way to sign in, at each person's choice** ([ADR 0057](adr/0057-let-each-person-choose-how-they-sign-in.md),
  decided on 2026-12-26): on the first visit, on an invitation, at the sign-in and on the security page of the settings:
  - A passkey, advised; a password and a TOTP code; or a password alone, shown as weak. Each administrator chooses for
    their own account, whose protection is that of its weakest way in. An account keeps at least one.
  - The password is the passphrase of the account: it signs in and opens the keys. It never leaves the browser, which
    derives from it (Argon2id, then HKDF) the key that opens the sealed copy and an Ed25519 key that answers the
    server's challenge. The server keeps the salt, the costs and the verifying key, and cannot reset the password. The
    browser refuses fewer than 12 characters, the most common passwords, and one made of the account's name, of `pitrus`
    or of the address; it also refuses to answer under lower costs than its own.
  - The TOTP secret stays readable in the tool data, since the server checks the codes: the code protects the sign-in,
    not the backups, which the password alone protects from a copy of the disk.
  - The code is asked once the password is right, serves once, and the sealed keys leave the server after both. An
    account made with a password comes with its code and its account key in one request.
  - A password, with its code, confirms wherever a passkey does, in a window that lets the person switch to a passkey
    when the account has both. Replacing the TOTP or turning it off wants its current code: a passkey does not show that
    the person still holds the phone. Setting, changing or removing the password closes the other sessions, and a
    password that no longer signs in stays the passphrase of the keys when nothing else opens them.
  - Attempts are limited per name as well as per address, sign-ins and confirmations together: after five failures in a row, a wait of 30 seconds that doubles up to 15 minutes, which only a complete sign-in
    clears. A name the server does not know gets the same answers as the others, waits included.
  - A way in is added or replaced from the settings, which say what it changes for the protection of the account. The one
    it replaces goes only once the new one has answered a confirmation alone. A passkey added by someone signed in comes
    with its sealed copy of the account key, in one request and one confirmation.
  - The list of administrators shows the ways in of each account, its protection, and whether the backups are open to it;
    an account with a password alone is pointed out there, since each one can do everything.
- **Losing every way in** (ADR 0057): the person gives the rescue file to the page. Its codes alone go to the server,
  which uses up the first still valid and opens a session; its master key stays in the memory of the browser.
  - For 15 minutes, a new way in needs no confirmation. With the file, the account always gets a new account key: the
    browser makes it, opens with the master key what the server keeps for it (the agents' rescue copies), seals to the
    new key the master key and each agent's signing key, and proves that it holds the master key, which confirms the new
    key. The password of the former key goes with it, and its TOTP; a former passkey still signs in and opens nothing,
    and the last page offers to remove it.
  - The platform API key does not come back: it is not in the file, and the last page asks for another one.
  - With a code alone, the new account key is not confirmed: the backups stay closed to the account until another
    administrator shares them, or until the file is given on the security page. If a password of the backups is still
    known, the account key stays and that password opens it.
- **An administrator's departure**: another administrator removes their account, with a confirmation and the account's
  name typed; the last administrator is never removed. The removal deletes their sealed copies and passkeys, closes
  their sessions and is recorded in the audit log. What they could see stays seen, and the screen then says what to do:
  replace the sealed platform API key, know that the master key cannot be revoked, and install a new agent in place of
  each one whose signing key they could open (the documentation repeats it).
- **Agents' signing keys** ([ADR 0027](adr/0027-install-each-agent-from-the-interface-and-seal-its-signing-key.md)): the
  browser creates an agent's signing key, certifies it, and seals it for each administrator whose account key is
  confirmed, as it does the platform API key (use `agent-signing-key`, bound to the agent). For the time of a procedure
  on the agent, it hands it over to the server, which holds it in memory only, 15 minutes at most, with the platform API
  key. The password of each database's replication user derives from it (HKDF, with the agent, the database and a
  generation number kept without any secret): nothing else is stored, and raising the generation changes a password
  without changing the agent.
  - **A rescue copy** ([ADR 0057](adr/0057-let-each-person-choose-how-they-sign-in.md)): the browser also seals the key
    once to the master key, for whoever has nothing but the rescue file left. An agent installed before this copy
    existed gets it the next time the browser of an administrator who holds its key opens the keys. The agent's key
    signs the copy, so that a session alone cannot leave a false one, and the server never replaces it. The settings
    name the agents that still lack one.
- **Storage and alert secrets**
  ([ADR 0012](adr/0012-keep-the-storage-and-alert-secrets-write-only-in-the-tool-data.md)): the S3 secret key and the
  webhook address stay in clear in the tool data, a file readable by its owner only, because the server alone uses them
  (monitoring, alerts, tool backup); the API takes them but never returns them. Changing the storage's address, region,
  addressing style, bucket or access key ID asks for the secret key again; leaving the sealed mode, or changing the
  address of the Dokploy panel, deletes the sealed platform API key, unless the browser seals the same key again for the
  new address in the same confirmed request, which the screen offers before it saves; and any change of mode or panel address forgets the
  keys handed over to the server; the audit log keeps these addresses, never the keys. The heartbeat address, one per
  agent, is kept the same way.
- **Outbound addresses** ([ADR 0028](adr/0028-check-every-outbound-address-of-the-server.md)): every address the server
  calls (panel, storage, alert) or records for an agent (heartbeat) is checked when it is saved, then, for the addresses
  the server calls, at each connection, on the resolved address. Never to loopback, link-local (which includes the
  provider's metadata at `169.254.169.254`), the metadata services that sit in a private range (`100.100.100.200`,
  `fd00:ec2::254`), the unspecified address, multicast, the reserved range `240.0.0.0/4` or broadcast; `https:`
  everywhere else; `http:` only to a private address (RFC 1918, `100.64.0.0/10`, `fc00::/7`), such as
  `http://dokploy:3000` on a single server. An IPv6 address that carries an IPv4 one is judged by the IPv4 one, and no
  redirect is followed. The agent does not check its addresses again in v1: they are the ones the server checked when
  they were saved. The one address the server calls that nobody enters is the public registry of its own image, for its
  new versions ([ADR 0058](adr/0058-update-pitrus-from-its-interface.md)), without an account and without a word about
  the installation; `PITRUS_CHECK_UPDATES=false` keeps it from doing so by itself. For development only, a server started with `PITRUS_ALLOW_CLEAR_OUTBOUND_HOSTS` reaches over public
  `http:` the hosts it names, and those alone; its interface says so on every page, its start writes it to the log, and
  the catalog template never sets it ([ADR 0034](adr/0034-call-listed-public-hosts-in-clear-in-development.md)).
  Loopback likewise is allowed only to a server started with `PITRUS_ALLOW_LOOPBACK_ADDRESSES=true`, for development and
  the tests, which the catalog template never sets either.
- **Secrets never in a log**, neither in those of the containers nor in the audit log (keys, passwords, presigned URLs,
  webhook addresses). An error of the storage names its operation, its key and the code of the provider; the agent's
  log adds the provider's message, kept apart from the error, cut to 200 characters, the identifier and the secret of
  the storage key and the values of the signature parameters removed, which no screen and no alert repeats
  ([ADR 0061](adr/0061-write-the-agent-s-state-under-a-new-key-every-sixty-states.md)).
- **Interface**: sign-in by passkey or by password, at each person's choice, over HTTPS only (section 9.1), and documentation that recommends not exposing it to
  the Internet (Cloudflare Access, or a VPN that serves it on a domain over HTTPS, or an equivalent). Nothing requires
  it to be exposed: the agents do not connect to it. It can even be turned off when not in use (a documented option):
  backups run without it, and the agent's heartbeat (section 3.6) replaces its monitoring.
- **Destructive procedures** (switchover, discarding a restored database, deleting backups): a typed confirmation; by
  default, a restore goes next to the original. Never a deletion of backups as a side effect of a change of settings.
  The confirmation carries its warnings (what was written after the chosen time, a copy back that is not one transaction
  per database, the objects a copy back removes, the applications still connected, its size and what it keeps, the
  databases replaced one at a time and those already copied back, the protection gap it may leave, a working database
  being discarded, the abandonment of the original and whether it is stopped, the settings that never come back to a
  repointed database, each with its remedy); a switchover asks for the original database's name, typed after its
  warnings and before any step, behind a fresh passkey confirmation
  ([ADR 0037](adr/0037-switch-over-from-the-interface.md),
  [ADR 0036](adr/0036-give-a-repointed-copy-its-working-settings.md)); the deletions of the chosen retention rule go
  without asking for it ([ADR 0010](adr/0010-restore-window-schedule-and-retention.md),
  [ADR 0016](adr/0016-procedures-as-plans.md)).
- **Audit log**: who restored or switched over what, when, with the warnings confirmed, made of numbers and names
  ([ADR 0029](adr/0029-copy-back-each-database-whole-after-a-check.md)); and also account creations, sign-ins, failed
  sign-ins and sign-outs, with the source address, which the server takes from `X-Forwarded-For` only through the
  trusted proxy, the platform's own (section 9.1, [ADR 0039](adr/0039-trust-only-the-platform-s-proxy-by-its-name.md)).
  A switchover's confirmation records that the name was typed, never the name
  ([ADR 0037](adr/0037-switch-over-from-the-interface.md)). Never a secret: no token, recovery code, session or WebAuthn
  challenge.
- **The tool backs itself up** ([ADR 0032](adr/0032-back-up-the-tool-data-signed-by-a-certified-interface-key.md)): the
  whole tool data file, taken in one go by `VACUUM INTO`, encrypted to a key pair of the backup's own whose private key
  is sealed to the master key, and signed by the interface signing key; the storage key and the alert address never
  leave it in clear. A backup at the first opportunity, then one a day, one in the minute after each change the audit
  log records (except passkey sign-ins, failed sign-ins, sign-outs, refused setups, unlocks, and handing over or
  forgetting the platform API key; a sign-in by recovery code counts, since it uses up the code), one before each
  upgrade that migrates the data, and on demand; a failed backup is tried again five minutes later. With the retention
  `pitrus_deletes`, the interface keeps everything of the last 24 hours and the newest backup of each of the 30 days
  before, and deletes the rest once a day, never within the 24 hours after the storage is saved with another retention,
  another kept duration or another location, nor within the 24 hours after a restore of the tool data
  ([ADR 0035](adr/0035-protect-the-history-with-keys-checked-and-rules-guided.md)); otherwise it deletes nothing. An
  interface signing key that the master key has not certified, once the storage and the master key are set, counts as
  failing backups: the same alert after fifteen minutes, and the overview offers to certify it. Restoring the tool on a
  new server, with only the master key and the bucket, is done from the first visit with the setup token, and follows
  [`docs/guides/recover-the-tool.md`](guides/recover-the-tool.md).
- **Release chain**: pinned versions, security scans, and real backup-then-restore tests for each major version of
  PostgreSQL before a release that changes what a backup or a restore goes through: the `journeys` suite, at the
  interface of a Pitrus installed from the template, protects a database of each of the five versions and restores it to
  the minute, and plays its switchovers when their code changed; the trials' large database is played on demand. The CI
  is enough for any other release, and says which one it is on the release pull request (ADR 0041). On a pull request,
  the CI runs the long tests of what it touches, on PostgreSQL 15 and 19; on `main`, each night and for a release, all
  of them, on the five versions, and no image is published before they pass
  ([ADR 0060](adr/0060-run-the-long-tests-a-change-needs.md)). Images built by the CI only, signed (cosign, with the CI's
  identity), with their SBOM and a provenance attestation; third-party actions pinned by their digest; no secret for a
  PR from a fork; the catalog template points to a precise version, never `latest`.

## 7. Known pitfalls

- **Log retained by the slot**: if the agent stops, PostgreSQL keeps the log until the disk fills up and the database
  stops. It takes `max_slot_wal_keep_size` and an alert: activation sets `max_slot_wal_keep_size` (2 GB,
  [ADR 0013](adr/0013-postgresql-engine.md)), and the agent alerts when the retained log passes a gibibyte
  (`log-retained`, [ADR 0017](adr/0017-run-the-agent-as-one-worker-per-database.md)). Once the limit is reached, the
  chain is broken and the minute cannot be restored until the next full backup. The engine says so through the seam:
  the capture first gives everything its spool holds, then fails with a neutral error of lost log (`LogLostError`);
  the engine also says how much log the database retains for the agent, and clears what remains of a loss
  ([ADR 0006](adr/0006-engine-seam.md), amendment on version families and lost log).
- **Agent stopped by its update** ([ADR 0059](adr/0059-update-each-agent-from-the-interface.md)): a new version that
  starts and does not work replaces the former one, which no longer runs to take over, and the log retained grows. The
  procedure waits for proof, the state the new version writes with every database followed before, and offers to go back.
- **Abandoned database**: a database the agent no longer tracks (the "Repoint" switchover, deactivation) keeps its
  replication slot, which retains the log up to the limit. The agent can drop only the slot of a database whose
  settings it still has: the database stays in them, marked abandoned, the agent drops the slot, and the interface
  removes the database from the agent settings only once its chains are deleted
  ([ADR 0016](adr/0016-procedures-as-plans.md), amendment on abandoned databases).
- **Original left running after "Repoint"**: it and the working database then both run what the switchover gave back
  to the restored database: scheduled jobs and calls of outbound libraries twice, and archiving into the same archive,
  each on its own timeline; no file of one overwrites the other's, but the archive then holds two histories. Stopping
  the original is therefore ticked by default, and the confirmation says so otherwise
  ([ADR 0036](adr/0036-give-a-repointed-copy-its-working-settings.md)).
- **Start-up order**: after a restart of the server, an agent that starts before its databases sends false "log
  interrupted" alerts. The agent must wait until its databases answer: it waits ten minutes for a database at start-up
  before it alerts ([ADR 0017](adr/0017-run-the-agent-as-one-worker-per-database.md)), a delay that is a setting
  (`PITRUS_DELAY_STARTUP_GRACE`, [ADR 0031](adr/0031-make-the-monitoring-s-delays-settings.md)).
- **New timeline after a restore or a switchover**: a chain never covers two lineages; a new lineage therefore starts
  again from a full backup, in a new chain ([ADR 0010](adr/0010-restore-window-schedule-and-retention.md)). The rules
  of the capture ([ADR 0016](adr/0016-procedures-as-plans.md)):
  - A capture gives only segments of the lineage of its starting position (or, without a position, of the lineage the
    database follows).
  - When the database leaves that lineage, the capture fails: with a neutral error, `LineageEndedError`, when it can
    tell, otherwise with another error. That is the case of a restart, through which a database of the platform changes
    lineage.
  - A capture started again from a position of an ended lineage gives the rest of it, then fails with
    `LineageEndedError`. The agent starts a failed capture again from the end of the last segment it stored, and so
    always sees the end of a lineage. It then closes its chain before starting on a new one.
  - A capture started from a position may give again, from its start, the segment that holds that position, never in
    a version that ends at or before that position. A version given again replaces the one before; if it proves no
    later `changes.end`, or carries none, the one before's still holds, since its log is still there. The index and the
    restore window keep the latest `changes.end` of the versions of a segment: the restore window never goes back.
  - A segment stays readable until the agent asks for the next one, and not after: the agent uploads it before moving
    on.
- **Major version**: a physical backup restores only into the same major version of PostgreSQL; a major upgrade starts
  a new chain. The engine groups versions into version families (for PostgreSQL, the major version): a minor upgrade
  goes on with the chain without a full backup, and a chain restores on any version of its family. A pre-release
  (beta, rc, devel) forms a family of its own: its catalog may change from one pre-release to the next and up to the
  release; since `server_version_num` holds the same number for 18beta1 and 18.0, the engine reads the pre-release
  from `server_version`.
- **Minor version of the restore image**: a minor release may write in the log what an older one cannot replay. The
  restore therefore refuses an image older than the highest version that wrote the chains it replays
  ([ADR 0021](adr/0021-start-a-restored-copy-from-the-original-s-start-up.md)). That version is the one each chain
  records at its start: a minor upgrade goes on with the chain without being recorded in it, and the comparison may
  then be made with a version lower than the latest one that wrote the log. The check stays so. A replay that suffers
  from it fails loudly, and the remedy is the same, a later image of the family: chosen in the advanced options of a
  restore in the interface (`--image` of the development tool `apps/restore-cli`). Keeping the version in each index
  part may come later: an optional field does not break the format.
- **Restore window and change times**: the time a segment was received proves nothing of the times of its changes,
  since the agent may receive late a log written long before (after a stop). The restore window therefore ends at the
  end of the change times of the last segment without a gap, which the engine sets with the segment, on the
  database's clock; data written separately, such as the agent state, never bounds an index written later, and a
  restore never goes to the end of the log to reach a time nothing proves. Without change times, no restore window
  ([ADR 0010](adr/0010-restore-window-schedule-and-retention.md)).
- **Restore duration**: it depends on the volume of log to replay since the last backup, not on the size of the
  database; plan full and incremental backups accordingly.
- **Current segment**: on a quiet database, a 16 MB segment of the log takes hours to fill, and the recent log stays
  in the `.partial` file of `pg_receivewal`. Without it, the last restorable minute falls behind by as much: upload it
  regularly (compressed by `pg_receivewal --compress`, it weighs little) and know how to use it at restore. It grows
  during its own upload, and a tool that checks the file's digest as it uploads then rejects it as corrupt (the
  prototype's rclone did, the checksums differing): upload it without that check, or upload a frozen copy of it. The
  engine gives it as a fresh, complete gzip file at most every 10 seconds
  ([ADR 0013](adr/0013-postgresql-engine.md)), and the agent uploads it at most once a minute
  ([ADR 0017](adr/0017-run-the-agent-as-one-worker-per-database.md)). Uploaded whole each time, a segment cost the
  square of the time it took to fill, 99 % of the bucket on the test agent: the agent uploads a piece, what the segment
  gained since its upload before, cut by the engine (`segmentPiece`), and a whole upload at its first upload since the
  agent started, once a day, and for a chain that could not take the upload before, as one that starts while the
  segment is current ([ADR 0062](adr/0062-upload-the-current-segment-in-pieces.md)). Encrypted, each upload leaves an
  object of its own, and the same segment exists under two keys at a change of chain: the uploads a later whole upload
  or the complete segment replaced are stale, deleted once the segment is complete, after the grace period.
- **Key of the log at a change of chain**: the log is encrypted with the key of the latest chain at the time of
  upload, not with the key of the chain it extends. Restoring from a chain therefore also needs the chain key of the
  next one, and of later ones if uploads lagged: the index of the chain must say which key encrypts each object.
- **Leftover restore settings**: after the restore, `restore_command` and `recovery_target_time` stay in
  `postgresql.auto.conf` of the restored database. They have no effect outside a restore; the engine's task that
  follows the first start removes them (`ALTER SYSTEM RESET`) once the database is open
  ([ADR 0013](adr/0013-postgresql-engine.md)). It fails if the database forbids `ALTER SYSTEM`
  (`allow_alter_system = off`, 17 and later): they then stay, without effect.
- **Command settings passed as arguments**: the restore neutralizes those of the configuration files of the data
  folder ([ADR 0013](adr/0013-postgresql-engine.md)), but a setting passed to `postgres` by `-c` overrides them, and
  the restored database takes the original's command (section 4.5). Closed by
  [ADR 0021](adr/0021-start-a-restored-copy-from-the-original-s-start-up.md): the engine removes these settings from
  the restored start-up, and refuses a mounted configuration file or another data folder (`-D`, `data_directory`),
  which the platform would copy as it is.
- **Dokploy's variables**: the `env` field of a database is not a plain `NAME=value` per line. Dokploy parses it with
  dotenv (16.4.5 in v0.31.12), where a lone `\r` ends a line, a `#` cuts an unquoted value, a quoted value spans
  several lines and the last line of a name wins, then replaces in it the references to shared variables
  (`${{project.X}}`, `${{environment.X}}`, `${{X}}`). The adapter reads the field exactly so, refuses what it cannot
  resolve (vault, encrypted line, missing reference), and reads back the text it writes for the restored database
  before writing it ([ADR 0021](adr/0021-start-a-restored-copy-from-the-original-s-start-up.md)). A new release of
  Dokploy is checked with `live`.
- **Size of a job**: the variables of a job go into one environment, which a kernel bounds at 128 KiB per variable.
  Dokploy writes the compose file and the environment of a service by shell commands that carry them in base64, each as
  one argument that Linux bounds at 131,072 bytes: past about 95 KB of compose, the deployment fails without a line of
  log, on the panel as on a remote server (measured on Dokploy v0.31.12; since v0.31.13, the file and the environment go
  in two commands, bounded apart). The lists of a restore therefore go through its restore inputs in the repository,
  never in the job, and the adapter refuses a compose service of more than 80,000 bytes, file and environment together,
  before it creates or changes it ([ADR 0040](adr/0040-give-a-restore-s-lists-through-the-repository.md)).
- **Deleting a compose service on a server out of reach**: `compose.delete` deletes the service's row, then ignores the
  failure of the command that removes its folder, and the `.env` it holds, on the server. A restore job deleted while
  the server is down therefore leaves the chain keys there: the interface says so.
- **Activation setting equal to its default**: the check after a deactivation expects "no"; a setting equal to its
  default value therefore counts as in effect only if something sets it
  ([ADR 0021](adr/0021-start-a-restored-copy-from-the-original-s-start-up.md)).
- **Target after the last transaction**: PostgreSQL refuses to open a database whose recovery stops before its
  target. The restore therefore sets the target only if a transaction of the log ends after it, and otherwise replays
  the whole log ([ADR 0013](adr/0013-postgresql-engine.md)).
- **Disk space at restore**: the downloaded log is decompressed into `pg_wal`, a whole segment (16 MB) per file, on
  top of the reconstructed database.
- **TimescaleDB and the copy back**: TimescaleDB loads a dump only into the version that wrote it, and in its restoring
  mode. The copy back refuses, at its check and again before any change, a database whose TimescaleDB, in the restored
  database or in the original, is not of the version the original's image creates (the remedy: the same image on both
  sides, then `ALTER EXTENSION timescaledb UPDATE` where it is older, in every database that holds it, `postgres`
  included, since the image creates it there too), loads it in that mode for its session alone, then ends its restore.
  Where the original holds TimescaleDB, the session keeps TimescaleDB's loader out of the load: before 2.26, it refuses
  to create the extension again in a session that loaded it. TimescaleDB's dump keeps the jobs, not their history: after
  a copy back, the original runs each job of the database at once, then on its schedule; the jobs TimescaleDB creates
  itself come back as it creates them ([ADR 0029](adr/0029-copy-back-each-database-whole-after-a-check.md), amendments
  of 2026-12-23).
- **Time zones**: entry in local time, storage and commands in UTC; show both at the confirmation. The hour the clock
  repeats when it goes back (from 2:00 to 3:00, the night of the change to winter time) exists twice: the screen offers
  both passes, each with its offset and its UTC, otherwise the second cannot be reached. The hour the clock skips when
  it goes forward (from 2:00 to 3:00, the night of the change to summer time) does not exist: the screen refuses it
  and says so, rather than restore another minute than the one typed.
- **Pitrus on the same server as the databases**: if it disappears with the server, the backups on S3 remain, and so
  do its tool backups: a new installation, of the same version of Pitrus or a later one, gets back on its feet with
  the master key and the bucket ([Recover the tool](guides/recover-the-tool.md),
  [ADR 0032](adr/0032-back-up-the-tool-data-signed-by-a-certified-interface-key.md)). What does not come back as it
  was: the sessions, all closed; the passkeys, bound to the address of the interface, which no longer work at another
  address (the rescue file, then a new way in; a password still signs in); what changed after the tool
  backup, including an agent installed since, which the registry does not know: delete its service in Dokploy and
  protect its databases again, which installs a new agent; the procedures under way in the tool backup come back
  interrupted, to resume or to clean up
  ([ADR 0027](adr/0027-install-each-agent-from-the-interface-and-seal-its-signing-key.md)). Keep the same address,
  that is, the same `PITRUS_ORIGIN` and `PITRUS_RP_ID`. The agents of that server went with it: the overview shows them
  silent, and the restore windows of their databases stay readable from the bucket. If the lost server may have been
  read, change the S3 key at the provider before the restore, then the address of the alert channel, instead of taking
  them back from the tool backup.
- **Simultaneous creations in Dokploy**: Dokploy gives the member the service it creates by reading its list of
  services, then writing it back. Of two services created at the same time with the member's key, one may be missing
  from the list, and the key that created it no longer sees it (401). The adapter therefore creates the services of a
  Dokploy one at a time, through a queue in the process, and reads each back with the key right after its creation.
  If Dokploy refuses that reading, the procedure stops on an error that names the service and the remedy: the owner
  opens it to the member, or deletes it ([ADR 0014](adr/0014-dokploy-adapter.md), amendment on one creation at a
  time). The development tools, which run several trials at once in separate processes with the same key, also give
  the adapter a shared lock folder: creations then go one at a time across those processes too, as does each rewriting
  of the member's list by the tools.
- **Dokploy slow at times**: during its deployments, Dokploy may leave a call unanswered for more than 30 seconds. The
  adapter makes again a call left unanswered or refused with 502, 503 or 504, four times at most with a growing wait,
  when making it again cannot do anything twice: reads and updates. A creation left unanswered is never made again
  blindly: the adapter looks for the service by its name, and the resumed step looks first. Deployments, stops and
  deletions are not made again ([ADR 0014](adr/0014-dokploy-adapter.md), amendment on a Dokploy out of reach for a
  while).
- **Dokploy's API has no version**: an update of Dokploy can break the tool. Pitrus reads the panel's release
  (`settings.getDokployVersion`) when each procedure opens, since it holds no key outside them (section 6), and warns
  when the release is not supported, without refusing it: the platform session gives its release and says whether the
  adapter supports it, and the screen of the databases, where procedures start, says so at its top. Announce the
  supported releases of Dokploy and test each new release.

## 8. The ecosystem (as surveyed when the project started)

- **Dokploy**: Apache 2.0 except the `proprietary` folders (DSAL licence, paid). The backup code is under Apache 2.0.
  Default branch `canary`.
- **Issue [#5466](https://github.com/Dokploy/dokploy/issues/5466)** (PITR for Postgres), opened on 2026-09-15: on
  2026-10-22 a contributor proposed a version with WAL-G installed in the container, restore into a new service, no
  restore in place, and asked the maintainers four questions (WAL-G rather than pgBackRest, S3 keys in the container,
  free or paid version, internal work under way), without an answer. If Dokploy ships the feature, reassess the
  project.
- **Databasus** (Apache 2.0): physical, incremental, continuous log and logical backups, verification by real restore,
  backup of itself, master key. Physical restore goes through a script and a token. A useful reference for the engine;
  its licence allows drawing on it, respecting its notices.
- **Railway**: restore to the minute from its Backups tab, into a new service. A reference for the user experience.

## 9. Decisions

### 9.1 Taken

- **License**: Apache 2.0, the license of Dokploy and of Databasus. The `LICENSE` and `NOTICE` files are in the
  repository ([ADR 0042](adr/0042-license-pitrus-under-the-apache-license-2-0.md)).
- **Language**: code, identifiers, comments, commits, pull request titles, README and public documentation in English,
  for an open-source project read beyond French speakers. The interface is translatable from its first screen, in
  English by default, and complete in French and Spanish: the language chosen on the device, or else the first of the
  browser that the interface speaks, or else English. The specification the design started from, in French, was
  translated as this document and left the repository before it was published
  ([ADR 0043](adr/0043-write-in-english-and-translate-the-interface.md)).
- **Stack**: TypeScript, NestJS and Vue (section 4.6): one language in one repository, so that the core runs in the
  agent, the server and the browser. Set aside: Go, a second language to review and maintain; AdonisJS, far less
  widespread than NestJS ([ADR 0044](adr/0044-build-pitrus-in-typescript-with-nestjs-and-vue.md)).
- **PostgreSQL versions**: 15 to 19 (sections 2 and 4.1). 15 was Dokploy's default image until 2026-01-03, and
  incremental backups exist only from 17 ([ADR 0013](adr/0013-postgresql-engine.md)).
- **Agent**: one per server that holds databases, with no direct network link to the interface (section 4.2).
  `dokploy-network` is specific to each server and publishing a database's port is ruled out, so the agent runs on
  the databases' server; it opens no port, and the backups go on when the interface is stopped
  ([ADR 0045](adr/0045-run-one-agent-per-server-without-a-network-link-to-the-interface.md)).
- **Restore without an image of Pitrus's own**: the restored database keeps the original's image, and a job fills its
  data volume before its first start (section 4.2). The prototype verified it. No registry, no image per version and
  variant, and no restart to go back to the original's image
  ([ADR 0046](adr/0046-restore-into-the-original-s-image-filled-by-a-job.md)).
- **Frozen architecture** (section 4): the replication user created by a job; jobs on the agent image and the
  database image, with nothing installed at start-up; settings and directives to the agent through its environment
  variables and a redeployment, its only channel; the signing of the chains tied to the master key; the S3
  destination entered in Pitrus
  ([ADR 0047](adr/0047-create-the-replication-user-by-a-job-and-enter-the-storage-in-pitrus.md), with the channel in
  [ADR 0045](adr/0045-run-one-agent-per-server-without-a-network-link-to-the-interface.md) and the signing in
  [ADR 0009](adr/0009-certify-agents-with-a-key-derived-from-the-master-key.md)).
- **Openness and style** (section 4.8): two seams, platform and engine, with one implementation each in v1; the S3
  repository and the identities of the databases neutral from v1, since they are costly to change later; a hexagonal
  architecture around a functional core, with DDD limited to the shared language and the contexts; a paper exercise
  (Coolify, MySQL, MongoDB) before writing the ports of the seams
  ([ADR 0048](adr/0048-build-a-hexagonal-architecture-around-a-functional-core.md); the paper exercise gave
  [ADR 0005](adr/0005-platform-seam.md) and [ADR 0006](adr/0006-engine-seam.md)).
- **PostgreSQL engine** ([ADR 0013](adr/0013-postgresql-engine.md)): the time of the changes of a segment comes from
  readings of the server's clock, then of its position in the log, every 5 seconds in a session kept open in
  replication mode (it does not hold back a "smart" shutdown, and takes a place of `max_wal_senders`), less a margin
  of ten seconds, and the restore window stops at that time, never at the time of receipt. The agent carries the
  client tools of 19 (`psql`, `pg_receivewal`, `pg_basebackup`, `pg_isready`); the reconstruction and the copy back
  run on the database image, with its own tools. The current segment is uploaded in pieces as it grows, each a gzip
  member that the restore joins to the ones before it ([ADR 0062](adr/0062-upload-the-current-segment-in-pieces.md)).
  The restore accepts only files and folders from a backup; it neutralizes, in the configuration files and
  `pg_hosts.conf`, the list of settings of 15 to 19 that run commands or load code, those that only give a secret
  included (`ssl_passphrase_command`, `pgsodium.getkey_script`); at each connection it sets aside those of the
  catalog, its `search_path` and the login triggers; it turns archiving off for good, and removes its own settings
  once the database is open. A restored database acts on nothing outside: its subscriptions are kept but stopped, the
  jobs of pg_cron and TimescaleDB do not start, pg_net, pglogical, citus, spock, pgactive, bdr and pgautofailover are
  not loaded (a list of known libraries), and the tasks never send their password in clear (SCRAM and md5 stay). The
  restore summary lists what the restore keeps off, counts the rows without running code the database chose, and
  says how to restart a subscription. The copy back leaves the original's subscriptions as they are, and refuses a
  `pg_dump` older than 15.14, 16.10 or 17.6, which its check reports. A capture whose `pg_receivewal` loses the server
  starts it again on the same lineage, and fails when its restarts receive nothing for a minute. A capture whose
  database changes timeline first gives all it received of its lineage, then fails with a recognizable error, so that
  the agent starts again on a new chain; a capture gives only its lineage. The replication user opens only replication
  and the database `postgres`.
- **Frame of the open-source repository**
  ([ADR 0049](adr/0049-take-contributions-under-the-dco-with-ai-assistance-declared.md)): the DCO (a `Signed-off-by`
  line per commit) rather than a CLA; contributions written with an AI are welcome and declared in the pull request,
  and the person who opens it has reviewed it and answers for it; a pull request opened by an agent with nobody behind
  it is closed, dependency updates aside; GitHub discussions only, at first; a single maintainer at first, the
  project's founder, and each architecture decision in an ADR
  ([ADR 0001](adr/0001-record-architecture-decisions.md)); release-please for the versions. A rule a tool can check
  (format, types, boundaries of the seams, commits, secrets) goes into the tool and the CI, not into a text;
  `AGENTS.md`, read by coding AIs, keeps only the commands, the map of the repository and the invariants no tool
  checks, and `CLAUDE.md` refers to it.
- **Seams and browser**, after the paper exercise of section 4.8 ([ADR 0005](adr/0005-platform-seam.md),
  [ADR 0006](adr/0006-engine-seam.md), [ADR 0007](adr/0007-open-the-master-key-in-the-browser.md)): the platform seam
  renders each step of a procedure as observable, applicable or described as a manual instruction, and a step that
  creates carries a deterministic name; the engine seam describes a backup as a stream with its positions, a restore
  as phases around the first start, and checks the settings in force; the master key opens only in the browser, and
  the core runs there too, without a Node module or type (section 6).
- **Security in production** (section 6,
  [ADR 0050](adr/0050-hold-no-permanent-platform-key-and-leave-the-security-choices-to-the-person.md)): no permanent
  Dokploy key, since the backups and the monitoring need none, and three access modes for the procedures (a key
  sealed by passkey, a disposable key, by hand); the master key sealed by default, or provided at each restore;
  signed chains and post-quantum hybrid keys from the first version, since anyone who writes to the bucket could
  otherwise plant a chain, and backups live long enough for today's encryption to be broken; retention by the bucket,
  by Pitrus or none, at the user's choice; the switchover always made by the user; the interface switched off when
  unused, as an option, with a heartbeat of the agent.
  - Set aside: proposing to Dokploy a member right that forbids privileged containers and host mounts. Pitrus reduces
    what it holds instead.
- **How often Pitrus asks for the keys** ([ADR 0054](adr/0054-open-the-keys-at-the-sign-in-or-at-each-gesture.md)): two
  levels, simple (at the sign-in, for a duration) and strict (at each gesture), since a restore in a few clicks is why
  Pitrus exists, and some people hold the databases of others. Strict for every installation that did not choose.
- **Databases of the same name** ([ADR 0055](adr/0055-tell-databases-of-the-same-name-apart-by-their-place.md)): told
  apart by their place on the platform, kept in the tool data and followed at each read. Set aside: the host name alone,
  which nobody knows, and a name given in Pitrus, one more thing to type.
- **Renaming a database** ([ADR 0056](adr/0056-rename-a-database-on-the-platform.md)): on the platform, so that a
  database has one name everywhere. Set aside: a name of its own in Pitrus, and restored databases, found by their names.
- **Updating Pitrus** ([ADR 0058](adr/0058-update-pitrus-from-its-interface.md)): from its interface, at a click, the
  image of its own service changed on the platform and nothing else of it, pinned by its digest. The agents keep the
  image they were installed with. Set aside: installing a version without a click, a moving tag, and a container that
  updates others, which needs `docker.sock`.
- **Updating the agents** ([ADR 0059](adr/0059-update-each-agent-from-the-interface.md)): one at a time, at a click, by a
  procedure whose proof is the state the new version writes; going back to the former version is a button, put forward
  after five minutes. Set aside: the agents updated with the interface, one click for all, going back alone after a
  delay, and a second agent beside the first.
- **The current segment in pieces** ([ADR 0062](adr/0062-upload-the-current-segment-in-pieces.md)): each upload holds
  what the segment gained since the one before, and a restore joins them, so that a segment is stored about once. Set
  aside: uploading less often, a shorter rule of the bucket, deleting with the agent's key, making the database switch
  segments.
- **Name**: Pitrus, site at `pitrus.dev` (header of this document). Set aside: names that cite the WAL, a database or
  a platform; those that promise more than v1 (OpenPITR); flat compounds (MinuteRestore, Rewindbase).
- **Logo** (`docs/logo/pitrus.svg`): a citrus slice, echoing the name, with eight symmetric segments. The top left one
  keeps its point and reaches the rind, which opens for it: the instant one restores. Two tones, orange `#E8731F` for
  the rind and that segment, flesh `#F5B27A` for the others. It fills its square and stays legible at 16 px, on a
  light background as on a dark one. Set aside: the all-orange, all-ink and square-icon versions, to take up again if
  an application icon is asked for.
- **Wordmark** (`docs/logo/pitrus-wordmark.svg`, chosen on 2026-12-21,
  [ADR 0052](adr/0052-draw-the-name-as-a-wordmark-beside-the-citrus-slice.md)): the name drawn, never set in a
  typeface. One stroke width, a tenth of the cap height, quarter-circle corners, stroke ends cut square, and four cuts
  that echo the opening rind: the bowl of the P without a left side, the stem of the t, the bottom of the u, the spine
  of the s. A gradient from left to right, from amber `#EEA43C` to rust `#CC5424` through the orange of the logo; one
  colour (orange, ink or white) where the gradient cannot be reproduced, the slice keeping its two tones. The
  horizontal logo first (`pitrus-horizontal.svg`): the slice at 1.28 times the cap height, centred on the capitals;
  the stacked logo (`pitrus-stacked.svg`) for square or narrow formats; the slice alone where the name is already
  written beside it. A margin of half the slice around a logo; the horizontal logo no narrower than 120 px. Set aside:
  the name set in Geist; the image taken as it is or traced. The menu and the single column of the interface and the
  header of the site show the horizontal logo at 28 px high, the head of the README at 320 px wide; the home page of
  the site writes its title without an image, the product shown under it
  ([ADR 0051](adr/0051-publish-a-website-built-from-the-repository-in-five-languages.md), amendment of 2026-12-23).
- **Interface design**: the two tones of the logo on warm neutrals, a dark theme and a light theme, the Geist and Geist
  Mono typefaces served by Pitrus itself, few words on screen (a state as a dot and a word, relative durations with the
  exact time on hover, lists without cards). Each component follows the pattern the most widespread tools made
  familiar, with its rule of use: radio buttons up to six options, a select up to about twelve, a search beyond; a
  switch only for an immediate effect; a date that can always be typed; a toast only to confirm; a typed confirmation
  for what cannot be undone. A short action happens in a dialog over the page, a long procedure on its own page.
  - The components form a kit of Pitrus's own, built on Reka UI
    ([ADR 0025](adr/0025-build-the-interface-kit-on-reka-ui.md)): Reka UI carries the keyboard, the focus and the
    accessibility of the W3C's ARIA patterns, the kit carries the look, the texts and the rules of use. The content
    security policy does not change.
  - Each component has its page in a gallery served in development only, absent from the shipped interface; the
    end-to-end tests run an automatic accessibility check there, in both themes, in English and in French; it shows
    each language of the interface. A screen never
    writes a native control (button, field, list, table...): it takes the kit's, and `pnpm check` refuses the rest.
    Times are shown on a 24-hour clock in every language
    ([ADR 0026](adr/0026-check-the-interface-kit-on-a-gallery-and-refuse-native-controls.md)).
  - Set aside: writing everything by hand (dialog, searchable list, menu and date fields are the hardest to make
    accessible); Headless UI (about ten components, without tooltip, toast or date field); Ark UI (one interface for
    three frameworks, useless here, downloaded sixty times less); the already styled libraries (PrimeVue, Vuetify, Nuxt
    UI), whose look would have to be undone.
- **Sign-in to the interface** ([ADR 0004](adr/0004-sign-in-with-passkeys-only.md), then
  [ADR 0057](adr/0057-let-each-person-choose-how-they-sign-in.md)): local accounts, each signing in by a passkey,
  advised, by a password and a TOTP code, or by a password alone, with recovery codes in the rescue file. The way in also
  unlocks the sealed keys (section 6).
  - HTTPS required, on a domain or on localhost: WebAuthn works only in a secure context and refuses an IP address (W3C
    WebAuthn level 3, sections 4 and 5.1.3), and the domain Dokploy generates for a template (`sslip.io` in v0.31.12)
    is served over HTTP only. Elsewhere the server refuses to start: it stays listening but opens no tool data, and
    its page names the setting at fault and says how to correct it; on the generated domain, attach a domain over
    HTTPS, set `PITRUS_ORIGIN` to it and redeploy
    ([ADR 0038](adr/0038-install-pitrus-from-a-catalog-template-of-one-image.md)). The template and its documentation
    explain how to attach a domain.
  - The first account asks for a setup token the template generates (`${hash:64}`, 32 bytes of `randomBytes` in
    hexadecimal, easy to copy, since `${password}` draws its characters from `Math.random()`), readable in the
    Environment tab of the service: nobody can take the administrator account between the deployment and the first
    visit. Further accounts are invited by an administrator, through a single-use link. One role in v1:
    administrator.
  - A passkey is bound to its domain: changing the domain means registering the passkeys again (through the recovery
    codes) and sealing again the keys they protect.
  - Implementation: SimpleWebAuthn, discoverable passkeys with user verification, no name to type; origin and relying
    party identifier read from the configuration, and a server that refuses to start on an IP address or over HTTP
    outside `localhost`, with a message that says what to change; ten recovery codes of 80 bits per account;
    invitation links valid 72 hours, the token in the fragment of the address; server-side sessions in a `__Host-`
    cookie, `Secure`, `HttpOnly` and `SameSite=Strict`, closed after two hours without a request and after twelve
    hours at most, or, at the simple level, at the end of the duration chosen (section 6); a sign-in by recovery code, adding a passkey and replacing the codes close the account's other
    sessions, which the screen says; tokens and codes kept by their SHA-256 digest; ten attempts per minute and per
    address on the routes that try a secret (`@nestjs/throttler`); headers by helmet, with a CSP without inline script
    or style; origin checked on every request that changes something. The address of a client comes from
    `X-Forwarded-For` only through the platform's proxy
    ([ADR 0039](adr/0039-trust-only-the-platform-s-proxy-by-its-name.md)): the template names it
    (`PITRUS_TRUST_PROXY=dokploy-traefik`), its address is resolved every 30 seconds, and a name that does not resolve
    trusts nobody; without the setting, only the loopback is believed. Traefik replaces the `X-Forwarded-For` of a
    client with the address it sees. A service that joins `dokploy-network` can take the alias `dokploy-traefik` and
    pass for the proxy: Pitrus trusts whoever can deploy on its Dokploy, and that false proxy changes only the address
    of its own requests, which opens nothing.
  - Set aside at first, then taken up again on 2026-12-26: a password, with or without a second factor. A TOTP code can
    be phished, which the screens say; the server stores no password and resets none. Still set aside: a code by email,
    which asks for a mail server first.
  - Set aside: sign-in through an OpenID Connect provider, to look at again after v1.
- **Stream encryption** (section 4.6, [ADR 0002](adr/0002-encrypt-streams-with-the-age-library.md)): the
  `age-encryption` library encrypts and decrypts everywhere, in the agent, the jobs and the interface, as streams and
  in bounded memory; the tests check that it and the age binary read each other's files. For backups and the log,
  only post-quantum hybrid keys are accepted. On an amd64 server of four EPYC cores, one stream encrypts at about
  100 MB/s and five together at 160 MB/s: the encryption sets the pace of several backups at once. The agent's Node
  heap is capped at 256 MiB, at no measured cost ([ADR 0019](adr/0019-agent-image.md)).
- **Repository format and trust** ([ADR 0008](adr/0008-repository-format.md),
  [ADR 0009](adr/0009-certify-agents-with-a-key-derived-from-the-master-key.md)): the index of each chain written in
  signed parts chained by digest, never rewritten; SHA-256 digest of the encrypted bytes, the size checked before
  decryption and the digest during the stream; documents signed on their exact bytes; an Ed25519 certification key
  derived from the master key by HKDF, signatures by `@noble/curves`; the log folder `log/`; the object storage port
  in the core, with its in-memory fake and its contract (section 4.4). The inputs of a restore go under `restores/`,
  outside the format of the chains ([ADR 0040](adr/0040-give-a-restore-s-lists-through-the-repository.md)).
- **Procedures as steps** ([ADR 0016](adr/0016-procedures-as-plans.md)): the plan of each procedure computed by the
  core; a shell with a durable cursor that resumes or cleans up an interrupted procedure; the manual instructions
  rendered from the same steps; the restored start-up derived by the engine; optional additions to the seams
  (section 4.3).
- **Restored start-up** ([ADR 0021](adr/0021-start-a-restored-copy-from-the-original-s-start-up.md)): the platform
  reports the own command of a database with its arguments; the engine reads them as `postgres` reads them, removes
  the settings that run commands, load code or that the restore turns off for good, removes pg_cron and the outbound
  libraries from `shared_preload_libraries`, keeps the commands that give a secret, and refuses an unknown command, a
  mounted configuration file or another data folder, without quoting anything of the start-up. It also receives the
  database's variables, read as Dokploy prepares them (dotenv 16.4.5, references `${{project.X}}`,
  `${{environment.X}}` and `${{X}}`, refusal of what Pitrus cannot resolve), from which it removes any `LD_*`
  variable, `GCONV_PATH`, those from which a shell reads code (`BASH_ENV`, `ENV`, `SHELLOPTS`, `BASHOPTS`, `PS4`) and
  those that make plpython and plperl load code (`PYTHONPATH`, `PYTHONHOME`, `PYTHONSTARTUP`, `PERL5LIB`, `PERLLIB`,
  `PERL5OPT`), naming them in the restore summary, and accepts `PGDATA` only inside the data volume, in plain
  characters, the last line winning; it refuses an image whose entry point it cannot read. A setting counts as in
  force only if something sets it (section 4.5).
  - The restore job downloads, verifies and decrypts on the agent image (`pitrus-agent restore-fetch`), then
    reconstructs on the database image. The lists that grow with the database (objects, backups, segments) go through
    the restore inputs, an object of the repository of which the job carries only the key, the size and the digest,
    never through its variables or its definition
    ([ADR 0040](adr/0040-give-a-restore-s-lists-through-the-repository.md)).
  - The end of the restore compares the system identifier of the database that answers with that of the
    reconstructed folder, and stops if the copy started on another folder.
  - A development tool (`apps/restore-cli`) runs a restore without the interface: it masks the secrets it knows, and
    deletes the jobs at the end, their logs read first, unless `--keep-jobs`.
  - The copy takes the original's image, or another one the person gives (`--image` of the tool, or the interface).
    Before any download, the first task reads the version of that image's binaries, and the engine compares it with
    the highest version that wrote the replayed chains. If it is of another family or older, the restore stops,
    naming both; a newer minor version is accepted.
- **Keys and settings** ([ADR 0011](adr/0011-seal-the-keys-in-the-browser-with-an-account-key.md),
  [ADR 0012](adr/0012-keep-the-storage-and-alert-secrets-write-only-in-the-tool-data.md)): one hybrid account key per
  administrator, sealed by passkey (PRF and HKDF) or by passphrase (Argon2id, 12 characters at least), to which the
  master key and the Dokploy key are encrypted; the master key file in the format of `age-keygen`; the Dokploy key
  handed to the server for 15 minutes at most, in memory only; the storage and alert secrets written only through the
  API; alerts by webhook (Discord, Slack, JSON), without email in v1; a fresh confirmation, by passkey or by password, for any change
  of the keys or of a setting that carries a secret, account keys to confirm by their fingerprint, and sealed copies
  bound to their context (section 6).
- **Tool backup** ([ADR 0032](adr/0032-back-up-the-tool-data-signed-by-a-certified-interface-key.md)): the whole tool
  data file under `interface/` in the repository, encrypted to a key pair of each backup's own whose private key is
  sealed with the master key, with a manifest signed by an interface signing key that the browser certifies with the
  certification key; one a day, after each change, before each update and on demand; when Pitrus deletes, everything
  of the last 24 hours and the latest of each of the 30 days before are kept, the rest deleted once a day, never
  within 24 hours after the storage is saved with another mode, kept duration or place, nor after a restore of the
  tool data ([ADR 0035](adr/0035-protect-the-history-with-keys-checked-and-rules-guided.md)); an alert after fifteen
  minutes of failure; a restore onto an installation without an account, with the setup token, in one transaction,
  which closes the sessions, creates a new interface signing key and retires the old one at the time of the restored
  backup; the screen shows the interface each backup comes from (sections 4.4, 6 and 7). The server keeps a journal
  of its attempts, each copy's as long as the copy exists and each failure's as long as an older copy does, which the
  overview shows over 14 days (amendment of 2026-12-21).
- **Install and protect**
  ([ADR 0027](adr/0027-install-each-agent-from-the-interface-and-seal-its-signing-key.md),
  [ADR 0028](adr/0028-check-every-outbound-address-of-the-server.md)): the catalog template installs only the
  interface, which installs the agent of each server at the first protected database there, since an agent the
  template installed would have neither its settings nor the mark of Pitrus's services; the agent's signing key
  created and sealed in the browser for the administrators, handed to the server for the time of a procedure;
  replication passwords derived from the signing key and a generation number; a registry of the agents and the
  protected databases in the tool data, and one procedure at a time per agent, restores and discards aside
  ([ADR 0033](adr/0033-restore-and-discard-from-the-interface.md)); outbound addresses checked when saved and when
  reached; the departure of an administrator (section 6).
- **Restore and discard** ([ADR 0033](adr/0033-restore-and-discard-from-the-interface.md)): the source of a restore,
  the public keys of its chains and what the copy takes from the original without a secret are fixed when it is
  planned; the browser opens the chain keys with the master key and hands them to the server, which keeps them 15
  minutes at most and forgets them as soon as the step that reads the backups is over; a restore and a discard run
  beside the agent's other procedures; the clean-up of a restore reads nothing of the original; the restored database
  stays until the person discards it, its keep-until date being only a suggestion.
- **Catalog template** ([ADR 0038](adr/0038-install-pitrus-from-a-catalog-template-of-one-image.md),
  [ADR 0039](adr/0039-trust-only-the-platform-s-proxy-by-its-name.md)): one service, an interface image that carries
  the reference of the agent image of the same version; the setup token by `${hash:64}`; a generated domain over
  HTTP, on which the server shows its start-up refusal and what to do; a named trusted proxy, `dokploy-traefik`
  alone; a trial on the test Dokploy by importing the template's files, with only the image replaced by the one built
  on the server.
- **Server names** ([ADR 0014](adr/0014-dokploy-adapter.md), amendment on remote servers): the platform seam gives
  each database the name the platform shows its server by, for display only; it is absent for the platform's own
  server, which Dokploy shows without a name, and which the screens call the server of the platform. A member may not
  list the servers, so the Dokploy adapter reads the name with the database's details and keeps the name alone. The
  registry of the agents keeps it beside the server's reference, and the screens show servers by name; in manual
  mode, Pitrus knows a server only by the identifier the person entered, and shows that. This lifts the limit
  [ADR 0027](adr/0027-install-each-agent-from-the-interface-and-seal-its-signing-key.md) accepted for v1.

### 9.2 To be taken

- A trademark search (INPI, EUIPO) on Pitrus, before any purchase of a domain or any filing.
- `pitrus.dev`, free in its registry on 2026-12-18 (as were `.org`, `.io`, `.sh` and `.app`), was bought on
  2026-12-21: the address of the website (ADR 0051). `pitrus.com` has been taken since 2005, probably for sale.
  `pitrus` was free on npm and Docker Hub on 2026-12-18.
- GitHub organization: `netbolt-dev`, created on 2026-12-23 (the accounts `pitrus` and `netbolt` were taken). The
  repository is `netbolt-dev/pitrus`, and the images `ghcr.io/netbolt-dev/pitrus-server` and
  `ghcr.io/netbolt-dev/pitrus-agent`. The first release is 1.0.0.
- Beyond v1, prepared by the seams (section 4.8): other platforms and other engines, in an order to decide after v1.
  To confirm: PostgreSQL databases started in a compose, Dokploy Cloud.
- Restore a database the platform no longer has: v1 refuses it, keeping its backups, since the copy takes the
  original's image, server and settings. To decide: restore it anyway, with an image and a server the person gives,
  and the settings read from the backup.
- Remove an agent without replacing it: in v1, an agent is removed only by the clean-up of its installation, before a
  new agent takes its server. Is a procedure needed that removes an agent and its service on its server, keeping its
  chains until the retention deletes them?
