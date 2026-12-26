# Switch over to a restored database

A [restore](restore.md) leaves the original untouched and your applications on it. Switching over makes the restored
state the one your applications use. It is always a deliberate step, never automatic, and there are two ways:

- **Copy back** (the default, and the safer one): the content of the restored database replaces the original's. The
  original keeps its name, its volume and its backups: your applications need no change.
- **Repoint**: your applications are pointed at the restored database, which becomes the **working database** that
  Pitrus protects. The original is no longer backed up; its backups stay in the bucket.

Both start from the row of the restored database, in **Databases**, under **Restored**: open its menu
**Switch over**, and choose **Copy back** or **Repoint**. The page of a finished restore has the same menu, **Switch
over**, with **Copy back into …** and **Point the applications…**. Both are done on a computer: a phone does not offer
them.

Pitrus never touches your applications. Every step on them (stopping them, starting them again, pointing them
elsewhere) is yours: the procedure asks for each, one at a time, shows **What to do**, and waits until you click **It
is done**. In every mode, with a key or by hand.

Each procedure page opens **Ready**, and nothing runs until you click its button: **Start**, or the one the page
names (**Start the check**, **Show what the copy back does**, **Show what the repoint does**). After an agreement, a confirmation or an
interruption, the button is **Resume**. The page then follows the progress by itself.

> [!WARNING]
> Everything written to the original after the minute restored is lost by a switchover, and so is what the
> applications write until they are stopped. Stop the applications that write to the database before you confirm, if
> you can.

## Copy back

### 1. Check

**Copy back** first runs a check, **Checking a copy back**: a job reads both databases and changes nothing (it asks
for no confirmation). Its page then shows **What the check found**:

- **Databases copied back**: each database of the original, with its size in the restored database and in the
  original now. The copy back replaces the content of every database of the original's instance.
- The objects of the original that the restored database does not have, which the copy back removes: most likely
  created after the minute restored.
- The clients connected to the original now: the copy back does not start while one is.
- The free space where the original keeps its data, against what the copy back needs.

If a copy back is not possible as things stand, the page says why, with the remedy:

- the two do not have the same databases: create or drop them by hand in the original first, or repoint instead;
- too little free space where the original keeps its data;
- the original's lock table is too small for its largest database: raise it in its start-up settings, and restart it;
- the restored objects name roles the original does not have: create them in the original first;
- the original's image holds a `pg_dump` older than 15.14, 16.10 or 17.6, which a restored database could make run
  commands: give the original a later image of the same major version;
- TimescaleDB is not at the version the original's image creates, in the restored database or in the original: update
  it in every database that holds it, on both sides ([TimescaleDB](#timescaledb)).

Fix it, then **Check again**. In manual mode, paste the logs of the job's check task when the page asks for them.

### 2. Confirm

Click **Show what the copy back does**. **Before you confirm** lists the warnings, in three groups (**What is lost**,
**What the copy back does**, **What stays**): what is lost, the objects removed,
the clients still connected, the size written into the original, that the databases are replaced one after the other
(an interrupted copy back leaves some replaced until you resume it), and, when the copy back writes more log than the
original keeps for the agent, the gap in the protection until the full backup that follows it ends.

Click **Copy back into …**, type the name of the **original** to confirm, click **Copy back**, and confirm it is
you, with your usual sign-in.

### 3. Follow the copy back

The procedure, **Copying back a restored database**, runs its steps:

1. **Both databases checked**: the check runs again.
2. **Applications stopped**: stop the applications that write to the original, then click **It is done**. The page
   lists the clients the check found connected to it.
3. **Restored content copied into the original**: a job replaces the content of each database of the original with
   the restored one's, one database at a time, each in a transaction of its own.
4. **Applications started again**: start them, then click **It is done**.
5. **Agent asked for a full backup of the original**: the agent's settings are updated and it is deployed again; it
   takes a full backup, which starts a new chain.

On Dokploy, the copy back runs jobs next to the original and deploys the agent again; it changes nothing else of the
original's service.

If a copy back stops midway, the next check shows the databases it already replaced, and the next copy back leaves
them as they are, with what was written in them since, unless you tick **Copy again the databases a copy back already
replaced**.

The restored database stays until you discard it.

### TimescaleDB

TimescaleDB loads its data only into the version that wrote it, and the copy back creates it at the version the
original's image creates. Every database that holds TimescaleDB must be at that version, in the restored database and,
if TimescaleDB is there too, in the original. The check names those that are not, with the versions on each side.

`postgres` is often one of them: the image creates TimescaleDB there too, not only in your application's database. To
update it everywhere:

1. Give the original and the restored database the same image, the later of the two, and deploy them. The images of
   TimescaleDB also hold a `pg_dump` the copy back takes from 2.21.4 on PostgreSQL 16 and 17, and from 2.28.3 on
   PostgreSQL 15.
2. In each database that holds TimescaleDB, `postgres` included, in the original and in the restored database, run
   `ALTER EXTENSION timescaledb UPDATE;` as the first statement of a new session.
3. Click **Check again**.

After the copy back, TimescaleDB runs each scheduled job of the database at once, then on its schedule: the copy brings
back the jobs, not when they last ran.

## Repoint

### 1. Choose

**Repoint** opens **Point the applications at …**. Choose whether to stop the original once the agent has let it go
(**Stop … once the agent has let it go**, with the original's name, ticked by default): its data stays on its volume.
Keep it running only if something besides your applications still needs it: what the repoint gives back to the copy,
such as scheduled jobs and archiving, would then run twice, in the original and in the working database.

### 2. Confirm

Click **Show what the repoint does**. **Before you confirm** lists the warnings, in three groups (**What is lost**,
**What changes for …**, **What the restored database becomes**): what is lost, that the original is no
longer backed up, the settings the restored database takes back from the original (archiving, replication, scheduled
jobs), those that stay left out for good, each with its remedy, and that the restored database cannot be restored to a
minute until its first full backup ends.

Click **Point the applications…**, type the name of the **original** to confirm, click **Repoint**, and confirm it is
you, with your usual sign-in.

### 3. Follow the repoint

The procedure, **Pointing the applications at a restored database**, runs its steps:

1. **Restored database checked, its settings written**: a job checks the restored database and writes back the
   settings the restore kept off.
2. **Agent told to let the original go**: the agent stops backing up the original.
3. **Applications stopped**: stop the applications that use the original, then click **It is done**.
4. **Original stopped**, if you chose it: Pitrus stops the original's service on Dokploy, without deleting it.
5. **Restored database given the original's start-up settings**, then **Restored database restarted**.
6. **Applications pointed at the restored database**: the page gives its host name and port on Dokploy's network.
   Change the connection settings of your applications in Dokploy, start them, then click **It is done**.
7. **Agent told to back up the restored database**: it starts a new chain with a full backup.

Until **Agent told to let the original go**, **Clean up** removes the jobs of the repoint and nothing else; after it,
the repoint goes on to its end.

The restored database is then the **Working database** in **Databases**. Discarding it later deletes your applications'
data: its confirmation says so, and the agent lets it go first.
