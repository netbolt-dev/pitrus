# Restore a database to a minute

This guide restores a protected database as it was at a minute you choose, into a **new database next to the
original**: on the same server, in the same environment, with the same image. The original is not touched, and your
applications keep using it. Once you have checked the restored database, you can [switch over](switch-over.md) to it,
or discard it.

## What a restore does on Dokploy

| Step                                               | What Pitrus does on Dokploy                                                                                                                                                                         |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Restore inputs written to the repository**       | Nothing on Dokploy: the list of what the restore reads (backups, log, chain keys to open) is written to the bucket, and fixed, so that a resumed restore reads the same objects.                    |
| **Restored database created**                      | Creates a new PostgreSQL database next to the original, named `pitrus-restore-…`, with the original's image, start-up and main password. It is not started.                                         |
| **Backups downloaded and decrypted**               | Runs a job, a short-lived compose service on that server, that downloads the backups and the log, checks their signatures, decrypts them and fills the new database's volume; then deletes the job. |
| **Restore inputs removed from the repository**     | Removes the list from the bucket.                                                                                                                                                                   |
| **Restored database started, replaying the log**   | Starts the new database, which replays the log up to the minute chosen.                                                                                                                             |
| **Log replayed up to the minute, database opened** | Runs a job that opens the database once the minute is reached, and reads what it holds for the summary.                                                                                             |

The restored database runs with archiving and scheduled jobs off, whatever the original sets: it writes into no
archive and starts no job of its own. Its subscriptions are disabled. Pitrus never touches your applications.

## 1. Choose the database

In Pitrus, open **Databases** and click **Restore** on the protected database's row. The page **Restore** opens.

With a key, Pitrus needs the Dokploy key to restore: if it is not held, the page says so, and the procedure asks for it.

## 2. Choose the minute

**Restore window**, beside the choice, shows the minutes Pitrus can restore to, in the time of your device, read from
the bucket at that moment: **Restorable since …**, each range, and each gap no backup covers. The window starts at the end of the first full backup
and ends at the last change the uploaded log proves: on a busy database, within the minute; on a quiet one, the last
minute something was written. Each range starts at the minute after its
backup ended. The window is read when the page opens: reload the page to see the latest minutes.

1. **Minute to restore to**: choose the **Day** and the **Time**, in the time of your device. The page proposes the
   last minute of the window: change it to the minute you want, by typing it, in the calendar and the columns of hours
   and minutes, or with a shortcut (**yesterday, same time** among them). The calendar greys the days no backup covers,
   and marks with a dot a day with a gap. A minute in a gap is refused: the page offers the minute before it and the
   minute after it. On the day the clock goes back, a time that comes twice asks which one; a time the clock skips does
   not exist.
2. If Pitrus does not keep the master key, provide the master key file: it opens the chain keys, and stays in your
   browser.
3. In manual mode, type the **Main password** of the original: the restored database gets it, and Pitrus holds it for
   this session only.
4. **Advanced options**, **Image of the restored database**: optional. The original's by default; enter another image
   of the same major version, with its tag, only when the check of the restore refuses the original's (for example,
   an original that runs an older minor release than the one that wrote the backups). It must be one of the images
   Pitrus restores, listed in [Protect a database](protect.md).
5. Click **Restore to this minute**.

The confirmation shows the minute in the time of your device and the same minute in UTC. Check both, then click
**Restore**.

## 3. Follow the restore

When you click **Restore**, your browser opens the chain keys the restore needs with the master key (unlocked by your
passkey, or from the file you provided), and hands them to the server, which holds them in memory for 15 minutes at
most and forgets them, in every session, as soon as the backups are read or the restore is cleaned up.

The page of the procedure, **Restoring a database**, opens **Ready**, with the steps above: click **Start**, and the
page follows the progress by itself. Once it is **Finished**, it also shows the restored database, the original and
the minute in UTC.

If the server no longer holds the chain keys when the backups are to be read (the 15 minutes passed, or the server
restarted), the page shows **Open the chain keys**: click it, then **Resume**.

If a job fails, the page says so, and its logs in Dokploy say why. **Clean up** removes what the restore created, then
you can start a new one (with another image in the advanced options, if the image was refused). If the main password
of the original changed since the restore began, the restored database no longer opens with it: clean up and start a
new restore.

In manual mode, each step is an instruction for Dokploy: follow the instructions the page gives, and at the end paste
the logs of the summary task.

## 4. Check the restored database

When the restore is **Finished**, the page shows **What the restored database holds**: each table, with its number of
rows, the settings it runs without, and the variables and subscriptions left out. Check it before you use it: open
its terminal or read its logs in Dokploy, where it runs next to the original, and look in it for what you restored
it for. It takes the original's user, password and database name, which the original's page in Dokploy shows: in
its terminal, `psql -U <user> -d <database>`, then a query of your own, such as the newest rows of a table that
records when they were written, which should stop at the minute you chose. Your applications still use the original.

The restored database runs with the original's image, main user and password, and the start-up settings Pitrus added
to the original for its backups; it is not backed up itself.

The summary lists at most a thousand tables, the largest first, and a hundred subscriptions, and counts the others. If
part of it could not be read, the page says the summary is incomplete: look at the restored database in Dokploy.

## 5. Keep or discard it

**Databases** lists each restored database under **Restored**, with the database and the minute it was restored
from (**Restored from … · to …**), and the date Pitrus proposes to keep it until (**Kept until …**, a week after the
restore). Nothing is deleted at that date: a date past is only flagged. Its menu **More actions** (the three dots)
offers **See the restore**, which opens the page of its restore and its summary again, and **Keep 7 more days**,
which moves the date. A restored database is a database of the platform like another: it also appears under **To
protect on Dokploy**, with **Protect**. Protect it only if you keep it for good.

To discard a restored database, choose **Discard** in its menu **More actions**. It deletes this restored database and
its data from Dokploy; the original and its backups are not touched. Type the name of the restored database to
confirm, click **Discard the restored database**, and confirm with your passkey.

> [!CAUTION]
> A discard cannot be undone. After a [repoint](switch-over.md#repoint), the restored database is the **Working
> database** of your applications: discarding it deletes their data. Its confirmation says so.

The page of the procedure, **Discarding a restored database**, opens **Ready**: click **Start**. Its single step,
**Restored database deleted with its data**, covers what follows.

On Dokploy, a discard stops the restored database, empties its volume with a job, deletes the job, then deletes the
database. A discard that started cannot be cleaned up: it is resumed until it ends.

## Practise a restore

A restore you have practised is one you can count on. A practice proves the whole path: the backups in the bucket,
the master key (unlocked by your passkey, or the file you keep), the access to Dokploy, and the release of Dokploy
you run. A failure then shows on a quiet day, not in an emergency.

Practise regularly, for example each month, and after each upgrade of Pitrus or of Dokploy: a release of Dokploy can
change what the procedures rely on (see [supported Dokploy versions](dokploy-versions.md)).

1. In **Databases**, click **Restore** on a protected database. Keep the minute the page proposes, the last one of
   the window, or choose another recent minute.
2. Click **Restore to this minute**, check the minute, click **Restore**, then **Start**. Follow the restore until it
   is **Finished**, as in [step 3](#3-follow-the-restore).
3. Check the restored database, as in [step 4](#4-check-the-restored-database): the tables and their rows under
   **What the restored database holds**, then a query of your own in its terminal. The newest rows should stop at the
   minute you chose.
4. Discard it, as in [step 5](#5-keep-or-discard-it): in **Databases**, under **Restored**, its menu **More
   actions**, then **Discard**. Do not protect a copy you restored to practise.

> [!NOTE]
> The copy runs next to the original, on the same server, and uses disk space there until you discard it. Pitrus
> deletes nothing at the **Kept until** date: discard the copy once you have checked it.

If the practice fails, the page of the restore says at which step, and the logs of its job in Dokploy say why.
**Clean up** removes what the restore created. After each procedure run with a key, practices included, Pitrus also
checks again whether each protected database can still be restored, and alerts if not (see
[respond to an alert](alerts.md#restore-refused)).

## On a phone

On a phone, the day is chosen in a strip of the window's days and the time on two wheels, the minutes of a gap left
out; **Restore to this minute** stays at the bottom of the screen. A restore in manual mode, or when Pitrus does not
keep the master key, is done on a computer: the page says so. Discarding a restored database is done on a computer
too.

## Next

To make the restored state the one your applications use, [switch over](switch-over.md).
