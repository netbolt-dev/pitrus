# Protect a database

This guide protects a PostgreSQL database of Dokploy: Pitrus installs the agent of its server if there is none, sets
the database up for continuous backups, and the agent starts its first full backup. It assumes Pitrus is
[installed](install.md), with the access to Dokploy, the storage and the master key in place.

Pitrus supports PostgreSQL 15 to 19. It restores a database that runs one of four images of Docker Hub: PostgreSQL's
official image, `postgres`, or one of the three built on it that keep its entry point, `postgis/postgis`,
`pgvector/pgvector` and `timescale/timescaledb`. The tests restore PostGIS, pgvector and TimescaleDB on PostgreSQL 17:
their extensions and indexes, and TimescaleDB's hypertables, compressed or not, continuous aggregates and scheduled
jobs. Pitrus backs up a database on any other image, one of your own built on the official image included, but refuses
to restore it: the page **Protect** warns of it (step 2). Nothing is installed in the database's image.

## What protecting does on Dokploy

| Step                                | What Pitrus does on Dokploy                                                                                                                                                                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Install the agent (once per server) | Creates the compose service of the agent on the database's server, and deploys it.                                                                                                                                                    |
| Write the start-up settings         | Mounts a file of connection rules in the database's service, in place of its own `pg_hba.conf`: the agent's rules, then those of PostgreSQL's official image. Sets its start-up arguments, so that it can be followed like a replica. |
| Restart the database                | Deploys the database again, as you agreed to: its connections drop for a moment.                                                                                                                                                      |
| Create the replication account      | Runs a job, a short-lived compose service next to the database, that creates the account the agent connects with; then deletes the job.                                                                                               |
| Have the agent follow it            | Adds the database to the agent's variables and deploys the agent again. The agent then streams the database's log, takes the first full backup, and uploads both, encrypted.                                                          |

Pitrus never touches your applications: they keep their connection strings, and only the restart is felt. Every
service Pitrus creates is named `pitrus-…`.

## 1. Give the database to Pitrus's member

With a key, Pitrus sees the databases its dedicated member was given in Dokploy, and only those. A database created
after the member: give it to the member first, in Dokploy, in the member's permissions. In manual mode, Pitrus reads
nothing from Dokploy: you enter what Dokploy shows of the database (step 2).

## 2. Open the database

1. In Pitrus, open **Databases**. Under **To protect on Dokploy**, Pitrus lists the databases its key sees, of an
   engine it supports, that are not protected yet. To list them, the server needs the Dokploy key for your session. At
   the simple level, the browser hands over the sealed key by itself. Otherwise the page asks for it: open your keys
   there, or, with a disposable key, click **Access settings** and paste it.
2. Click **Protect** on the database's row. **Place** gives its project and its environment in Dokploy: two databases of
   the same name are told apart by it, here and on every page that names them.

In manual mode, click **Protect a database by hand** instead, enter what the database's screens in Dokploy show, then
click **Check the database**. A field the check needs that is left empty is marked **To fill in.**

The page **Protect** goes in three steps, **The database**, **Agent of the server** and **Before protecting**, each
marked done, current or to come. The first shows the database, its image, its server and its place. It warns only of
what it found wrong:

- A database that is not on Dokploy's network cannot be reached by the agent: Pitrus says so.
- A database whose main password Dokploy does not give cannot be protected: Pitrus needs it to create the replication
  account.
- Either stops the page at its first step: no agent is installed for a database that could not be protected.
- If Pitrus cannot read how the database starts, backups will be taken, but a restore is not possible until its
  start-up command is passed in its arguments.
- If the database runs an image Pitrus does not restore (see above), backups will be taken, but a restore is not
  possible until it runs one of the four images, whatever its start-up: Pitrus then warns of the image, not of the
  start-up.
- To go on despite either warning, tick **I understand that a restore is not possible as things stand**.

## 3. Look at the agent of the server

One agent serves every database of its server. If none runs there yet, the section **Agent of the server** says that
Pitrus installs it with the protection: there is nothing to do.

**Agent options** holds one optional setting, the **Heartbeat address**: an https address of a monitoring service (of
the Healthchecks kind). The agent calls it at regular intervals, and that service warns you when the calls stop, even if
the whole server is down with Pitrus. It is a secret: Pitrus never shows it again. You can set it later in **Agents**.

The agent's signing key is made in your browser, certified with the master key, and sealed for every administrator, and
to the master key, so that the rescue file gives it back: the server never sees it in clear.

## 4. Protect the database

1. **Engine version**: read from the image's tag when it gives one. Correct it if needed: the first job checks it.
2. **Kept duration of this database**: leave it empty to keep this database as long as the others. See
   [Keep a database for less](#keep-a-database-for-less).
3. Click **Protect the database**. While the box above is not ticked, when the page asks for it, the button stays
   unavailable, with the reason beside it.
4. The confirmation says all that happens: the agent installed first if there is none, and **the database restarts
   once**: its connections drop for a moment. Choose your moment, then click **Protect**. If Pitrus does not keep the
   master key, provide the rescue file there: it certifies the agent's key.

That click starts everything. The page **Installing an agent** follows its steps, **Agent's certificate written**,
**Agent deployed**, **Agent's first state read**, then the page **Protecting a database** follows its own: **Database
checked**, **Start-up settings written**, **Database restarted**, **Settings checked after the restart**,
**Replication account created**, **Agent's settings updated**, **Agent follows the database**. At the simple level, one
follows the other by itself. At the strict level (see
[how often Pitrus asks for your sign-in](install.md#choose-how-often-pitrus-asks-for-your-sign-in)), click **Protect the
database** between the two, and your sign-in confirms it. The restart you agreed to is not asked for again, unless you
left the page: the procedure then waits, at **Waiting for your agreement**, for you to tick **I agree** and click
**Resume**.

While the agent starts, or the database restarts, the page reads **Waiting for the agent**. The agent reports once a
minute: allow one to two minutes. The page updates by itself, and **Resume** or **Clean up** need not be touched. Past
five minutes, read the agent's logs in Dokploy.

The server holds the agent's signing key and the Dokploy key for 15 minutes at most. If it no longer holds one when the
procedure needs it, the browser gives it again by itself at the simple level, as long as the page is open. At the strict
level, the page asks for it: click **Hand over the agent's key**, or hand over the Dokploy key again, and the procedure
goes on.

Each step first checks what is already done. If a procedure stops (an error, a restart of Pitrus, a key that expired
after its 15 minutes), its page says why and offers **Resume**, which goes on from where it was, or **Clean up**, which
removes what that procedure created on Dokploy and nothing else.

In manual mode, the agent is installed first, with **Install the agent**, then the database is protected from the same
page. Each step is an instruction for Dokploy (the compose file to paste, the settings to copy), with **It is done**
once you applied it. Follow the instructions the page gives.

## 5. Watch the first backup

The **Overview** lists the protected databases under **Protected databases**. A database's **Restore window** reads
**None yet** until its first full backup ends; then it shows the minutes a restore can reach, from the end of that
backup to the last change the uploaded log proves, to the second. The overview also shows the last full backup, the
upload lag and the log the agent retains, and flags each past the agent's alert threshold.

> [!IMPORTANT]
> While the agent does not take a database's log (the agent is stopped, or its uploads fail), the database keeps the
> log for it, up to 2 GiB (`max_slot_wal_keep_size`, which protecting sets). Past 1 GiB, the agent alerts; a stopped
> agent cannot, and Pitrus alerts that it is silent instead. Past 2 GiB, the database drops the log: the minutes from
> then to the next full backup, which the agent then takes, cannot be restored. See
> [respond to an alert](alerts.md#log-retained).

Pitrus checks the bucket every minute. **Check now** checks at once. The window appears at the first check after the
full backup ends, so **Full backup** may show its time up to a minute before the window appears. A restore reaches whole
minutes only: the page **Restore** shows the same window from the first whole minute inside it.

On a quiet database, the window's end is the last change written, not the last upload: with nothing written, it stays
where it is while the lag under **Uploads** stays near zero. That is expected.

When the protection's procedure is **Finished**, **Back to the databases** returns to **Databases**; the window is on
the **Overview**.

## Keep a database for less

A database can be kept for less than the general duration of the settings, for instance when you promised that what is
deleted from it leaves the backups within 30 days. The others keep theirs. It can only be shorter.

1. In **Databases**, open the menu **More actions** (the three dots) on its row, and choose **Change the kept
   duration**. A database deactivated has it too: its backups stay for as long as its duration says.
2. Choose **A shorter duration** and type the days. Under the field, Pitrus says after how many days at most what is
   deleted from the database has left its backups. That is the figure to compare with your promise, not the kept
   duration: see [how it adds up](#after-how-long-deleted-data-is-really-gone).
3. Click **See what will be lost**: Pitrus shows the minutes that will no longer be restorable, if there are any. When
   Pitrus deletes the old backups itself, you type the name of the database to confirm, and nothing is deleted in the
   24 hours that follow.
4. With **Lifecycle rules of the bucket**, set the new rules in the bucket: **See the rules to set** leads to them, in
   **Settings**, **Protection of the history**. Until then, the bucket keeps the database as before. The rules replace
   the whole document: copy all of it, not only the rules of the database.

With the default schedule and a bucket that keeps versions, 12 days kept hold a promise of 30 days on PostgreSQL 17 and
later, and 6 days on PostgreSQL 15 and 16.

The column **Kept duration** of **Databases** shows, for each database, its duration and the delay the rules of the
bucket really make. When they do not match the duration set, **Protection of the history** and the **Overview** say it,
and Pitrus [alerts](alerts.md#retention-mismatch) after 24 hours.

If you protect the database again later, or point the applications at a restored copy of it, its duration follows it.

### After how long deleted data is really gone

Under the **Kept duration**, Pitrus shows after how many days at most what is deleted from a database has left its
backups. It is longer than the kept duration, because a restore to the oldest minute needs a full backup older than that
minute, and because the bucket takes its time. For 30 days kept, with the rules Pitrus gives and a bucket that keeps
versions:

| What adds up                                                      | PostgreSQL 17 and later | PostgreSQL 15 and 16 |
| ----------------------------------------------------------------- | ----------------------- | -------------------- |
| The log not yet stored, until the next backup on a quiet database | 1 day                   | 7 days               |
| The kept duration                                                 | 30 days                 | 30 days              |
| The full backup before it, with a day of margin                   | 8 days                  | 8 days               |
| The old version the bucket keeps                                  | 7 days                  | 7 days               |
| The bucket, which acts once a day, twice                          | 2 days                  | 2 days               |
| **At most**                                                       | **48 days**             | **54 days**          |

Pitrus computes this delay from the rules, and follows the value as you type it.

The delay does not cover:

- an agent stopped or late, or a provider that deletes late;
- a database you restored next to the original: it keeps its data until you discard it;
- the other backups of the database, such as those Dokploy makes itself: they keep what was deleted for as long as
  their own settings say;
- what PostgreSQL leaves of a deleted row in its own files, which the next full backups copy. No restore shows it. If
  every trace must go, run `VACUUM FULL` on the table after the deletion: it locks the table while it runs;
- the indexes and the sealed keys of the backups, which stay: dates, sizes and names, never the content of a database.

## Rename a database

Dokploy offers the same name, `database`, to each new database. To give one a name of its own, open the menu **More
actions** (the three dots) on its row in **Databases**, choose **Rename**, type the name, and click **Rename the
database**. Dokploy shows the new name too. The database does not restart, and your applications reach it as before: the
internal name they use does not change.

You can also rename it in Dokploy: Pitrus takes the new name the next time it reads Dokploy, when you open **Databases**
for instance. In manual mode, where Pitrus does not reach Dokploy, a protected database keeps the name you typed.

- A name cannot start with `pitrus-`: Pitrus finds what it creates by such names.
- A database Pitrus restored cannot be renamed, for the same reason, and must not be renamed in Dokploy either: Pitrus
  would no longer find it to discard it.
- The alerts an agent sends itself keep the former name until its settings are next written, when a database of its
  server is protected or deactivated for instance.

## Deactivate a database

In **Databases**, open the menu **More actions** (the three dots) of a protected database and choose **Deactivate**. The agent stops backing it up and releases what it
kept for it; the backups taken so far stay in the bucket. Tick **Also remove the start-up settings Pitrus added** to
take its arguments and connection rules away, which restarts the database; otherwise they stay, harmless, ready for a
new protection. Click **Deactivate the database** to confirm.

## On a phone

Protecting a database installs an agent and asks for keys: on a phone, the page says it is done on a computer. So are
renaming one and changing its kept duration. The list of databases stays readable there.
