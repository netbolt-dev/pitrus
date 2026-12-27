---
description: How Pitrus protects a PostgreSQL database of Dokploy, backs it up into your bucket, restores it to a minute next to the original, and what it costs your server.
outline: 2
---

# How Pitrus works

Pitrus follows each database like a replica, keeps its changes encrypted in your bucket, and restores it to a minute
next to the original. The [architecture](repo:docs/architecture.md) gives every rule, and the
[decision records](repo:docs/adr) their reasons.

<HowItWorks />

## The pieces

| Piece         | What it is                                                   | What it holds                                                               |
| ------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------- |
| The interface | The web application, installed from its template             | Accounts, sealed keys, the bucket's key, settings, audit log                |
| The agent     | One service of Dokploy per server with protected databases   | Public keys, its signing key, a bucket key, a replication account. No port. |
| The jobs      | Short-lived services of Dokploy, one task each, then deleted | What their task needs, for its duration                                     |
| Your bucket   | Any S3-compatible bucket, with versioning on                 | The backups and the log, encrypted; their signed indexes, in clear          |

Pitrus drives Dokploy through its API, in one of three ways you choose in its settings:

- **Sealed key**: the API key of an account of Pitrus's own on Dokploy, sealed in your browser and opened by your keys
  for the time of a procedure.
- **Disposable key**: a key you create with an expiry for one procedure, and paste then. Pitrus never stores it.
- **By hand**: no key. Pitrus shows each step, you apply it in Dokploy, and Pitrus follows the progress.

Backups and monitoring need no key: only the procedures that change Dokploy do, such as protecting a database,
restoring it, switching over and discarding a restored database.

## Protecting a database

PostgreSQL already streams its changes to replicas. Pitrus uses that, so the image stays as it is: PostgreSQL's official
image, or the PostGIS, pgvector or TimescaleDB image of Docker Hub, built on it. The tests restore PostGIS, pgvector and
TimescaleDB on PostgreSQL 17: their extensions and indexes, and TimescaleDB's hypertables, compressed or not, continuous
aggregates and scheduled jobs. Pitrus backs up a database on any other image, one of your own built on the official
image included, but warns that it cannot restore it: the [guide](/guides/protect) lists the images.

Through Dokploy's API, it:

1. installs the agent of the server, if there is none yet;
2. lets the database be followed like a replica: start-up arguments, and a file of connection rules that replaces the
   database's own with those of PostgreSQL's official image;
3. restarts the database, once you agree;
4. creates an account limited to replication;
5. adds the database to the agent.

<InterfaceScreen name="protect" />

Your applications keep their connection strings. A database with connection rules of its own (`pg_hba.conf`) loses
them: check them before you protect it.

## Continuous backups

- **The log**: every change, streamed with `pg_receivewal` on a replication slot. While the agent is stopped or
  behind, the database keeps the log for it, up to 2 GiB (`max_slot_wal_keep_size`); Pitrus
  [alerts](/guides/alerts#log-retained) past 1 GiB. Past the limit, the database drops the log: the minutes from then to
  the next full backup, which the agent then takes, cannot be restored.
- **Full backups**: `pg_basebackup` once a week, with an incremental one each day from PostgreSQL 17.

Each full backup starts a **chain**: the backup, then the log and the incremental backups that follow it. The agent
encrypts each object with [age](https://age-encryption.org) before it leaves the server, then signs the index of each
chain: the size and digest of each object. Pitrus refuses any object that the index does not list or match.

The **restore window** runs from the first full backup to the last change uploaded, about a minute behind the database
while it writes.

## Restoring

<RestoreSteps />

Under the hood:

1. Your browser opens the keys the restore needs, with the master key, for the time of the restore only.
2. Pitrus creates a new database in Dokploy: on the original's server, with its image, not started yet.
3. A job downloads the backups and the log, checks each against the signed index, decrypts them and fills the volume.
4. PostgreSQL replays the log up to your minute, then opens.

<InterfaceScreen name="procedure" />

## Switching over

Never automatic, always after a typed confirmation:

- **Copy back into the original** (the default). Pitrus first shows what the copy back would remove, and the clients
  connected to the original. You stop them, Pitrus copies, you restart them. The copy back replaces every database of
  the original's instance.
- **Point your applications at the restored database.** You change their settings in Dokploy; Pitrus protects the
  restored database from then on.

<InterfaceScreen name="check" />

Pitrus never touches your applications: it tells you when to stop, change and restart them.

## Monitoring

Pitrus alerts on failures only: a full backup failed or late, log waiting to be uploaded, a database out of reach, a
silent agent, objects missing or refused. Each alert goes once, then at most every six hours, to Discord, Slack or a
webhook of your own. The agents can also call a heartbeat address, on a monitoring service of yours, which warns you
when the calls stop: even if the whole server is down, Pitrus with it. [Respond to an alert](/guides/alerts) says what
each one means and what to do.

## What goes through Dokploy

Everything Pitrus creates is a service of Dokploy, named `pitrus-…`: the agent, the jobs, the restored databases. No
SSH, no `docker.sock`, nothing put on the server by hand. The agent reports through the bucket, so it keeps backing
up while the interface is stopped.

## Before you trust it {#before-you-trust-it}

### How much data can I lose?

What was written in the last minute or two, while the agent uploads it. If uploads stop, the window stops at the last
upload, and Pitrus alerts past 15 minutes of lag; meanwhile the agent keeps about 1 GiB of log per database, then the
database up to 2 GiB more. If the database's server is lost, what was not uploaded is lost with it.

### What if the database's server is lost?

The backups stay whole in your bucket, up to the last change the agent uploaded. But this version restores a database
next to its original, on the original's server: it does not rebuild the databases of a lost server elsewhere, and no
guide does it by hand yet.
[When the server is gone](/guides/recover-the-tool#when-the-tool-was-on-the-same-server-as-the-databases) says what
stays in the bucket.

### Can I read my backups without Pitrus?

Yes, by hand. The backups are age files: a person who has the master key opens the key of each chain with the
[age](https://age-encryption.org) tool alone, version 1.3 or later, then the chain's objects with that key. The layout
of the bucket and the indexes is written down in the [repository format](repo:docs/adr/0008-repository-format.md). No
guide yet walks through a restore by hand from them: it takes a good knowledge of PostgreSQL's own recovery.

### How long does a restore take, and how much disk?

It depends on the size of the database and on the log to replay since the last backup: up to a day of log from
PostgreSQL 17, up to a week on 15 and 16. In the trials, a small database came back in 60 to 74 seconds, and a database
of 10.8 GB, restored to a minute, in 10 to 20 minutes, longer with more log to replay; the disk used grew by about
15 GB during it. The restored database is a full copy, a second instance on the original's server: plan the disk and
the memory for it.

A restore leaves your applications running; switching over stops them. A copy back of that 10.8 GB database took 14
to 24 minutes with them stopped; a repoint stops them while the restored database restarts and you change their
settings.

### What does it cost my database?

- One restart, when you protect it.
- Two replication connections (`max_wal_senders`, 10 by default), three during a full backup, and a slot, which keeps
  the log while the agent is behind, up to 2 GiB.
- A full backup a week reads the whole database; from PostgreSQL 17, an incremental one each day reads less. This
  version has no setting for the schedule.
- The agent encrypts on the server: on a test server of four cores, about 11 seconds of processor per GiB, at about
  100 MB/s.
- About 1 GiB of log per database on the agent's volume, while its uploads fail.

### How do I know a backup will restore?

While the interface runs, it checks every minute that each object the signed indexes list is still in your bucket,
and alerts on one missing or an index rolled back. A changed object shows only when a restore reads it, which refuses
it. Pitrus does not restore your backups on its own to test them: restore one now and then, next to the original, and
discard it ([practise a restore](/guides/restore#practise-a-restore)).

### Which S3 providers work?

Any S3-compatible bucket with versioning on. To let the bucket delete old backups, the recommended choice, its
lifecycle rules must select objects by tag. The adapter's tests run against Garage and SeaweedFS in Docker (the
bucket's settings against SeaweedFS only: Garage has no versioning), and the trials against a hosted S3 service.

### Does Pitrus send anything to its project?

No. No telemetry: the interface talks to Dokploy, your bucket, your alert channels and the public registry of its
image, and the agent to its databases, your bucket, your alert channels and the heartbeat's address. The interface looks
for its new versions in that registry, and sends nothing about your installation. `PITRUS_CHECK_UPDATES=false` keeps it
from doing so by itself.

### How is a release tested?

Before a release that changes what a backup or a restore goes through, a trial plays the user journeys on a test
Dokploy: Pitrus installed from its template, the five versions of PostgreSQL protected, each restored to a minute and
its rows counted. The switchovers, an alert and the way back with the rescue file are played when a release changes them
([ADR 0041](repo:docs/adr/0041-prove-each-release-by-the-user-journeys-on-a-test-dokploy.md)). Three trials are still
open: a restart of the whole server, its databases and agent with it; passkeys outside Chromium (Safari, Firefox,
phones); and the lifecycle rules of the guide, on a hosted bucket.
