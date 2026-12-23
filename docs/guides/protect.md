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
| Restart the database                | Deploys the database again, after you agree: its connections drop for a moment.                                                                                                                                                       |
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
   engine it supports, that are not protected yet. To list them, the server needs the Dokploy key for your session: if
   the page says **Dokploy key to hand over**, click **Access settings**, then **Unlock and hand over** (sealed key) or
   paste a disposable key and click **Hand over this key**, and come back to **Databases**.
2. Click **Protect** on the database's row.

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

## 3. Install the agent of the server

If no agent runs on the database's server yet, the section **Agent of the server** says so:

1. **Heartbeat address** (optional): an https address of a monitoring service (of the Healthchecks kind). The agent
   calls it at regular intervals, and that service warns you when the calls stop, even if the whole server is down
   with Pitrus. It is a secret: Pitrus never shows it again. You can set it later in **Agents**.
2. Click **Install the agent**.
3. If Pitrus does not keep the master key, a dialog asks for the master key file: it certifies the agent's key. Provide
   it, and click **Install the agent** in the dialog.

The agent's signing key is made in your browser, certified with the master key, and sealed for every administrator:
the server never sees it in clear. The page of the procedure, **Installing an agent**, opens **Ready**, with its
steps, the first marked as the next: **Agent's certificate written**, **Agent deployed**, **Agent's first state
read**. Click **Start**: nothing runs until you do. The page follows the progress by itself. When it is
**Finished**, click **Protect the database** to come back.

One agent serves every database of its server; the next database of that server skips this step.

## 4. Protect the database

1. **Engine version**: read from the image's tag when it gives one. Correct it if needed: the first job checks it.
2. Click **Protect the database**. Until the agent is installed, and the box above ticked when the page asks for it,
   the button stays unavailable, with the reason beside it.

The page of the procedure, **Protecting a database**, opens **Ready**: click **Start**. It runs its steps: **Database
checked**, **Start-up settings written**, **Database restarted**, **Settings checked after the restart**,
**Replication account created**, **Agent's settings updated**, **Agent follows the database**.

Before the restart, the procedure stops at **Waiting for your agreement**: the next step restarts the database, and
its connections drop for a moment. Choose your moment, tick **I agree**, then click **Resume**.

While the agent starts, or the database restarts, the page reads **Waiting for the agent** and looks again every 15
seconds: nothing is wrong, and **Resume** or **Clean up** need not be touched.

The server holds the agent's signing key, which your browser hands it when the agent is installed, for 15 minutes
at most. If it no longer holds it when the procedure needs it, the page reads **The agent's signing key is needed:
unlock your keys to hand it over.**: click **Hand over the agent's key** (your passkey unlocks it), and the procedure
goes on by itself. The same holds for the Dokploy key: hand it over again when the page asks.

Each step first checks what is already done. If a procedure stops (an error, a restart of Pitrus, a key that expired
after its 15 minutes), its page says why and offers **Resume**, which goes on from where it was, or **Clean up**, which
removes what that procedure created on Dokploy and nothing else.

In manual mode, the page shows each step as an instruction for Dokploy (the compose file to paste, the settings to
copy), with **It is done** once you applied it. Follow the instructions the page gives.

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

## Deactivate a database

In **Databases**, open the menu **More actions** (the three dots) of a protected database and choose **Deactivate**. The agent stops backing it up and releases what it
kept for it; the backups taken so far stay in the bucket. Tick **Also remove the start-up settings Pitrus added** to
take its arguments and connection rules away, which restarts the database; otherwise they stay, harmless, ready for a
new protection. Click **Deactivate the database** to confirm.

## On a phone

Protecting a database installs an agent and asks for keys: on a phone, the page says it is done on a computer. The
list of databases stays readable there.
