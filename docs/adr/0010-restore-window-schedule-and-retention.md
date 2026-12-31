# 0010. Compute the restore window, the schedule and the retention in the core

- Status: accepted
- Date: 2026-12-19
- Amended: 2026-12-20, the chains of a database abandoned, and a deletion cut short (see "Amendment" below)
- Amended: 2026-12-31, a database may have a kept duration of its own, shorter (ADR 0063)

## Context

The core computes without side effects what the interface shows and what the agent and the restore job do
(specification, section 4.8): the restore window of a database, what a restore to one instant reads and which chain
keys it opens, when the agent takes a full or an incremental backup, which uploads of the current segment are stale,
and what the retention deletes. These rules decide whether a minute the interface offers can really be restored and
whether a backup is ever lost by accident, so they are written once, in the core, from what a verification of the
repository accepted (ADR 0008, ADR 0009), never from an object no verified index lists.

What the computations start from:

- the verified indexes of a database's chains: for each backup its kind, its positions, its times and its basis; for
  each segment its positions, when the agent received it (`received`), and what it proves of the times of its changes
  (`changes`), when the engine sets it; for each object the chain whose key encrypts it (`encryptedWith`); for each
  chain its engine and version, its lineage, its sealed key, the chain it follows (`previousChain`), and whether its
  index is closed;
- the keys of the objects the verification refused (missing, of another size or digest, encrypted with the key of a
  chain without a verified index, or whose chain's sealed key does not open);
- the current time, always a parameter: the core never reads the clock.

Positions and lineages are opaque: the core orders positions only with the engine's `compare` and `continues`, which
compare positions of one lineage only. A chain never spans two lineages (ADR 0006), and the format writes every
segment of a chain under the chain's lineage (ADR 0008).

### What proves that a minute can be restored

To restore to an instant `T`, the restore must hold every change made up to `T`. A time of receipt proves nothing of
it: a byte the agent received at `r` was written at or before `r`, which bounds its change from above, never from
below, and the log after the last segment held may have been written long before `r` when the agent was catching up
after a stop. A first version of this decision took a capture lag off the times of receipt, the lag coming from the
agent's state. The review showed that it still announces minutes the log does not hold: a state written before a stop
bounds an index written during the catch-up, and a gap in the past is bounded with today's lag. Replayed: an agent
stopped from minute 10 to minute 120 made it announce the window up to minute 120.9, while the log stopped around
minute 20.

## Decision

The computations are in `packages/core/src/backup`, `packages/core/src/restore` and `packages/core/src/retention`,
each tested with fake chains and the fake engine.

### What `changes` means

`changes` of a segment is no longer the times of its first and last change. On the database's own clock, the clock
of its transactions, `changes.end` means that every change made before it is in the log up to the end of the
segment, and `changes.start` that every change made before it is in the log before the segment. The engine sets them
from the time and the log position it reads from the database at regular intervals, with a small margin (S07 does it
for PostgreSQL), so that they hold on a quiet database too. Only a bound recorded with the segment itself proves
anything: a fact written apart, such as the agent's state, never bounds an index written later. A segment without
`changes`, as an engine that cannot set them gives, proves nothing. `changes.start` is optional (`ChangeTimes` in the
engine seam): the engine leaves it out where it does not prove it, as on the first segment after a restart of the
agent, whose marks before are lost while the segment may hold changes made long before its `end`. No computation
omits a segment by its `start`.

### Reading the chains

- A chain is usable when the engine reads it (same engine name, a version the engine supports) and its sealed key is
  not refused. An object is usable when it is not refused and the chain whose key encrypts it is usable: the log
  uploaded with a later chain's key is lost with that chain's key.
- The chains of a database are ordered by `previousChain`, as the agent started them; the agent's clock only breaks
  ties, between chains that follow no chain given or the same one.
- A chain's segments are taken in log order: the agent lists them so, and the core sorts them with `compare` only if
  they are not. A log run (a stretch of log) runs as long as each usable segment `continues` the one before; a
  missing, refused or discontinuous segment ends it.
- A log run that holds the log without a gap from its start holds every change made before the `changes.end` of its
  latest segment that has one: it proves the instants up to the millisecond before.

### The restore window

- A chain restores from the end of its full backup, the first instant at which the database is consistent, to what
  the log run that holds the full backup proves, never past the current time, which the caller gives, so that a
  database clock ahead of the caller's announces nothing in the future. The current segment extends it to its last
  upload.
- Around a change of chain, the log run of a chain is extended with the segments of the following chains, of the
  same lineage, that continue it, until it reaches the start of the next window: the log the agent listed in a later
  chain only then leaves no false gap, which would raise a gap alert. A following chain without a usable full backup,
  as after a full backup that failed (`nextBackup` then asks for a new one), restores nothing itself: all of its log
  that continues the run extends it, and the extension goes on into the chain after it. A segment that does not
  continue the run, or cannot be used, ends the extension: it never jumps a gap nor a change of lineage.
- A gap in the log after the full backup (a segment missing or refused, a segment that does not continue the one
  before, log the database dropped past its limit) cuts the window until the end of the next usable full backup. An
  incremental backup of the same chain after the gap does not resume it: the agent takes a full backup after a gap.
- A chain whose full backup is unusable restores nothing, its incremental backups included.
- A new lineage, after a restore or a switchover, always starts a new chain from a full backup: the format forbids a
  chain that follows a new lineage, so the second branch of the specification's rule ("the chain must follow it, or
  start from a full backup") is the one Pitrus takes.
- The window of a database is the union of its chains' windows, as sorted ranges apart from one another.

### What a restore to an instant reads

- Of the chains that restore to the instant, the one whose latest usable backup ended before the instant is the
  latest: the least log is replayed. At an equal backup the newer chain wins; after a switchover, the chain of the new
  lineage wins over the original's if the original kept being captured.
- In that chain: the full backup, then the incremental backups up to the latest that ended before the instant and
  whose log the run holds, stopping at the first one that cannot be used.
- The segments run from the one that holds the start of the latest backup to the first one, at or after the end of
  that backup, up to which the run proves the instant: a `changes.end` after the instant in that segment or an
  earlier one of the run, the same proof as the window, so that every instant the window offers is restored even
  when the marks go back between two captures after a clock set back. Every change made up to the instant is then in
  the log up to there. A restore never runs to the end of the log to reach an instant that no `changes.end` proves; such an
  instant is outside the window, and the restore source is undefined.
- The chain keys: the chain's own, then each chain whose key encrypts one of the segments, with its sealed key: the
  next chain for the log uploaded after the change of chain, and further ones when the uploads lagged behind several
  changes. Only these pass through the server (ADR 0007).

### The schedule

`nextBackup` decides, for the latest chain of a database, what the agent knows of the database now, the schedule
(`fullEvery`, `incrementalEvery`, `maxLogBytes`) and the current time:

- nothing while a backup runs: the agent says which one it is taking (`running`), so that a chain whose full backup
  is still running is not taken for one without a full backup;
- a full backup, which starts a new chain, when the database has no chain; when a directive asks for one; when the
  database runs another engine or version than the chain records (a physical backup restores only into its version);
  when it follows another lineage; when the log has a gap after the full backup, in the chain or as the agent saw it
  (`logInterrupted`); when the chain has no usable full backup, or the next incremental backup would build on a backup
  or a basis that cannot be used; when the full backup is older than `fullEvery`;
- an incremental backup, only where `capabilities(version).incrementalBackups` says the engine takes them: the core
  never names a version, and the rule "none before PostgreSQL 17" is the adapter's (S07); when `incrementalEvery` has
  passed since the latest backup, or the log uploaded since its start reaches `maxLogBytes`;
- where the engine takes no incremental backup, a full backup once the log since the latest backup reaches
  `maxLogBytes`: a restore lasts as long as the log it replays (specification, section 7), and the stored size of the
  log is the measure the index gives;
- otherwise nothing, with the instant the next backup is due at the latest.

A chain whose log has not yet reached the end of its full backup is not a gap: the agent lists the backup when its
stream ends, and the log follows. `nextBackup` reads the whole chain, in time linear in its segments (about a tenth of
a second for 200 000): the agent calls it when a backup ends, when the instant it gave comes, when a directive
arrives, when its capture is interrupted, and as log arrives at most once a minute, never for each segment.

### The current segment

The index lists only the last upload of the current segment, then the complete segment (ADR 0008). `staleUploads`
gives, among the keys found under the log folders, the uploads of a segment that a verified index lists as complete,
under any chain's key, that no verified index lists, once the grace period has passed since the caller saw the
complete segment listed. The grace period runs from the listing, not from the receipt: an upload that lagged hours
behind its receipt is still read by restores until the grace has passed after its replacement was listed. The agent
records when it stores each part; after a restart it counts the complete segments already listed as seen then. The
grace period is longer than a restore takes to download its log. An upload that an index lists, such as the last one
of an index closed while the segment was current, is never stale.

### The retention

The three choices of the specification (section 6):

- **Lifecycle rules**: the bucket deletes, Pitrus deletes nothing. A rule selects objects by their place (index,
  sealed key, backup, basis, segment, current segment) and an age. The core foresees an expiry no later than the
  bucket applies it, from the earliest time the index gives of each object: a backup when it started, a segment when
  its first byte was received, the index and the sealed key when the chain started. `remainingWindow` gives the
  window that really remains: a rule can take a full backup and keep the log after it, which restores nothing then; a
  rule that selects the index or the sealed key takes the whole chain with it, since no object of a chain whose index
  is gone can be trusted. Pitrus guides the rules so that they select backups and log only, never indexes, sealed
  keys, certificates or states.
- **Pitrus deletes**: `chainsToDelete` gives the oldest chains, whole, as long as none is kept. A chain is kept when
  it is the newest chain; when it is open, its index not closed, as the chain the agent writes; when it is the newest
  chain that restores to any instant, so that a new chain whose full backup is still running never leaves the
  database with nothing to restore from; when it restores to some instant of the kept duration to which no newer
  chain restores; and when a kept chain lists an object its key encrypts. Every chain after a kept one, in the order
  of `previousChain`, is kept too. What a chain restores to is read from what its index lists, every object usable,
  so that a chain is never deleted because its own objects are missing; what the newer chains restore to is read with
  the objects refused, so that a newer chain that cannot be used never stands in for an older one. A deletion lists
  the backups and their bases, the segments no kept chain lists, the sealed key, then the index parts from the last to
  the first: interrupted, it leaves a readable index whose missing objects are explained, and resumes from it.
- **Nothing deleted**: nothing is.

A change of settings deletes nothing by itself. `retentionDeletions` gives what the established policy deletes now,
without asking; what a proposed policy would make Pitrus delete beyond it; and the instants the established policy
keeps restorable and the proposed one would not, from `remainingWindow` under each. The added deletions and the lost
window are shown, then confirmed by a typed confirmation before the proposed policy becomes the established one: a
move to lifecycle rules that would make the bucket delete restorable backups shows the window it loses too, though
Pitrus deletes nothing then.

`removedByRetention` tells, for a set of keys of absent objects, those the retention explains, in one computation of
the retention, so that the interface tells a deletion by the retention from an attack: with lifecycle rules, the
objects the rules had expired; with Pitrus deleting, the objects of the chains it deletes, computed on the chains as
a previous verification saw them; with nothing deleted, none. A missing object never explains itself, since a
chain's own objects do not count in whether it is deleted.

## Consequences

- The interface shows a window computed from the repository alone, and a restore job is planned from the same
  computation: what the interface offers is what the job restores.
- An engine that sets no `changes` shows no window: S07 sets them for PostgreSQL, and any later engine must too.
- The window ends at the last `changes.end` the agent uploaded: on a quiet database it advances with each upload of
  the current segment, which carries the latest mark.
- An instant after the last change made but before `changes.end` is restorable: every change made up to it is held.
  An engine that refuses to end its replay without passing the target (PostgreSQL from version 13 stops with an
  error when the log ends before the target) must then stop at the end of the log it was given; S07 and S11 handle
  it.
- Commit times are not strictly in log order in PostgreSQL (a commit takes its time before it writes its record):
  the margin the engine takes with its marks covers that disorder.
- The window starts at the end of a full backup, timed by the agent, and ends at marks timed by the database: the
  agent runs next to the database, and a clock far off between the two would shift the start of a chain's window.
- Lifecycle rules must select objects by place, which an S3 prefix cannot do: `chains/<chain>/` holds the index and the
  sealed key next to the backups. The agent will have to mark each object with its place when it uploads it, for
  instance with a tag that the rules filter on, and the access key will need the right to tag; S09 and the step that
  writes the guide of the rules decide it. Until then, a rule on the whole prefix of the installation would delete the
  certificates, the states and the first parts of the indexes, and with them everything.
- The agent deletes stale uploads only with a key that can delete. With lifecycle rules, a rule on the place
  `current-segment` removes them; with nothing deleted, they stay, as objects listed by no index.
- A chain whose index the agent never closes is never deleted: the agent closes a chain's index once it no longer
  lists objects in it (S09).
- The retention is computed by database: the caller gives the chains of one database, and the computations refuse
  chains of two. Each computation is linear in the segments of the chains.

## Alternatives considered

- **The receipt time as the bound, as ADR 0006 wrote it**, relying on the database to stop its replay at the target.
  It offers minutes whose log may not be held while the agent catches up, and PostgreSQL then fails the restore
  instead of stopping at the target.
- **The receipt time less a capture lag measured apart**, the first version of this decision. A lag recorded
  elsewhere than with the segment bounds log it does not describe (see the context).
- **The times of the first and last change read from the log.** They prove the window only up to the last change, so
  a quiet database would show no window past it, and reading them needs a decoder of the log per engine version.
- **Resuming the window after a gap at the next incremental backup of the same chain.** A reconstruction combines
  backups without the log between them, so it would be possible, but the agent takes a full backup after a gap, the
  glossary and the specification say that a broken chain restores again only from the next full backup, and the
  difference lasts until that backup.
- **Ordering the chains by the agent's clock.** A clock set back makes a newer chain look older, and the retention
  would delete the chain the agent writes.
- **Deleting by object age in Pitrus**, as lifecycle rules do. It leaves log without its full backup and chains
  without an index; deleting whole chains keeps every remaining chain restorable.
- **A change of the kept duration that applies only to chains started after it**, so that nothing is deleted at once.
  A shortened duration would take effect only after the old one, which surprises more than a deletion shown and
  confirmed.
- **Explaining an absence from a record of the deletions.** Pitrus deletes from computations the core can repeat; a
  record would be one more object to protect, which a key that can delete could rewrite too.

## Amendment of 2026-12-20: the chains of a database abandoned, and a deletion cut short

[ADR 0035](0035-protect-the-history-with-keys-checked-and-rules-guided.md) changes two points of the retention, for
step S19:

- Of a database abandoned, deactivated or of an agent retired, which nothing writes any more, the newest chain and
  the newest that restores are no longer kept for themselves: every chain goes once no instant of the kept duration
  needs it (`chainsToDelete`, option `abandoned`). The other databases keep them as above.
- A deletion cut short does not resume from the index it leaves: cut between two parts, that index reads like an open
  chain, which blocks every deletion after it. The interface records each chain with the keys of its objects before
  the first one goes, finishes the chains it began before any other, and explains every absence of a chain it
  recorded. A chain recorded whose full backup is still there lost nothing, and goes back to the retention of the
  settings of the moment.

## Amendment of 2026-12-31: a kept duration of a database's own

[ADR 0063](0063-keep-a-database-for-less-than-the-others.md) lets a database be kept for less than the others. The kept
duration of this record is then the general one, and what it says of the window, of the chains deleted and of the rules
holds for each database with the duration that applies to it. A rule of the bucket counts for the objects under its
prefix alone.
