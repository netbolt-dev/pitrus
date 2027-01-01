# 0063. Keep a database for less than the others

- Status: accepted
- Date: 2026-12-31

## Context

The kept duration is one for the whole installation ([ADR 0010](0010-restore-window-schedule-and-retention.md),
[ADR 0035](0035-protect-the-history-with-keys-checked-and-rules-guided.md)). A database under a commitment to erase,
"what is deleted has left the backups within 30 days", then shortens the window of every other one.

And the kept duration does not say when data is gone. An object of the log may hold data older than itself: a segment
closes when it is full or when a backup begins, so on a database that writes little it stays open until the next
backup. The rule of a place counts the kept duration, the time between two full backups and a day (ADR 0035); a bucket
that keeps versions then keeps each expired object as a version; and a bucket acts at the first midnight in UTC after
the days of a rule. With 30 days kept, the last object that holds a deleted row goes 48 days after the deletion on
PostgreSQL 17 and later, 54 days on 15 and 16, which take no incremental backup. No screen said it.

Verified on PostgreSQL 16 and 17: a segment stays open on a quiet database until the next backup; a row deleted is
still in the files of its table after `VACUUM`, thus in the next full backups, and gone after `VACUUM FULL`.

## Decision

### The duration of a database

- A database may have a kept duration of its own, in whole days, shorter than the general one. The one that applies is
  the shorter of the two (`keptDuration`). A general duration that becomes shorter wins, and the database's own comes
  back if the general one grows again. Without one, nothing changes for a database.
- It belongs to the folder of the backups, `<agent>/<database>`, in a table of its own (`database_retention`), not to
  the row of the protection: a database deactivated keeps it for the backups it left, and so does one whose agent was
  replaced. The table is empty after an update.
- A database protected again gets a new folder: the page proposes the last duration it had, and the person may change
  it. The working database a repoint makes of a copy takes the duration of its original, whose data it holds.
- While nothing is deleted (`keep_everything`), the durations of their own wait, without effect.

### The rules

- The guide keeps the general rules as they were, and adds, for each database kept for less, one rule per place of its
  chains (backup, basis, segment, current segment) under `<prefix>/<agent>/<database>/`, with the days of its own
  duration. They stay in the guide after a deactivation until nothing but indexes and sealed keys is left in the folder.
  Several rules then select the same object: the soonest expiration applies, as Amazon documents.
- A rule read in the bucket keeps its prefix, and counts only for the objects under it. The review tells, by database,
  rules missing or too long (`kept-too-long`), too short (`too-short`) and versions kept (`versions-kept`). General
  rules written folder by folder, for a provider where the soonest would not apply, are read as well.
- With Pitrus deleting, a bucket that keeps versions needs a rule too: what Pitrus deletes stays there as a version,
  which its key must not erase. The guide then gives one, without a tag, since the agents mark no object in this mode.
- Pitrus remembers the rules it read in the bucket and those they replaced (`followRules`): an object an earlier,
  shorter rule expired stays explained once the duration grows. Before, it was reported as damage to the repository.

### The delay shown

- Wherever a kept duration is chosen or shown, the screens say after how many days at most what is deleted from the
  database has left its backups, counted from its deletion in the database. The core computes it from the days of the
  rules it guides, the schedule the agents follow, the versions and the lock of the bucket (`erasureMargins`), or from
  the rules read (`bucketErasureDays`); the server gives the screens the margins to add to a duration as it is typed.
  No screen holds a figure.
- The delay of the general duration is that of the slowest of the databases that follow it. When some of the backups
  never go, the screens say so in place of a number.
- The delay does not cover an agent stopped or late, a provider late, restored databases, the backups another tool
  makes of the database, nor what PostgreSQL leaves of a deleted row in its files until the table is rewritten. The
  guide says it. Indexes and sealed keys stay: they hold dates, sizes and names, never the content of a database.

### Changes and alerts

- A shorter duration is shown first with what it would no longer restore, whoever deletes. The name of the database is
  typed only when Pitrus deletes and it would lose backups, or when Pitrus cannot tell yet, as ADR 0035 asks for the
  general one. Pitrus deletes nothing of a database in the 24 hours after its own duration changed.
- Of the databases with a duration of their own, a promise is watched. When the bucket has not kept one as set for 24
  hours (rules missing, longer or shorter, versions kept, a deletion that stopped or is blocked), the interface alerts
  `retention-mismatch`. When the rules have been right for two days, Pitrus also looks at the facts: a backup older than
  its rules allow still listed in the bucket is told, and alerts, since a rule by tag never expires an object stored
  without its tag. The bucket's rules are read once an hour while a gap lasts, once a day otherwise.
- The rules for the others are told on the screens as before, and do not alert.

## Consequences

- After an update, nothing changes until a person sets a duration: same rules, same deletions, same alerts.
- Setting a duration does nothing in a bucket until its owner sets the new rules: the dialog, the protection screen, the
  overview then the alert say it.
- The guide gives four more rules per database kept for less. S3 takes 1,000 rules per bucket.
- To hold 30 days with the default schedule and a bucket that keeps versions, a database is kept 12 days on PostgreSQL
  17 and later, 6 days on 15 and 16.
- The rules by place and by prefix rest on the provider applying the soonest of several expirations. The review cannot
  see a provider that does otherwise, but the check by the facts does: it alerts on the backups left. This was not
  tried on a provider's bucket before the release. Where the soonest does not apply, the database stays for as long as
  the general rules say: longer than the delay shown, never less.

## Alternatives considered

- **A longer duration for a database.** The general rules would expire its objects first, unless they were written
  folder by folder, and set again for each new database. Not asked for.
- **Counting the delay from the upload of an object.** 13 days kept would read 30 days. The figure would be wrong for
  whoever promises an erasure: data may be a day or a week older than the object that holds it.
- **A column on the protection's row.** It goes with the row when a protection is cleaned up, while the backups and
  their rules stay.
- **Pitrus setting the rules itself.** Its keys only write, on purpose (ADR 0035).
