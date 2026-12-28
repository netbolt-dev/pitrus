# 0017. Run the agent as one worker per database, with segments kept on disk until listed

- Status: accepted
- Date: 2026-12-19
- Amended: 2026-12-19, the engine seam tells of lost log, and the agent no longer probes the slot (see "Amendment" below)
- Amended: 2026-12-20, ADR 0023 adds the alerts `backup-overdue` and `upload-lag`, and `PITRUS_ALERT_FORMAT`; an
  alert goes again until the channel takes it, and what the agent knows of its alerts survives a restart (see
  "Amendment of 2026-12-20" below)

## Context

The agent runs next to the protected databases of a server, one process for all of them (specification, section
4.2). It captures each database's log through the engine seam, takes the backups the schedule asks for, encrypts
everything with public keys only, uploads it to the repository, writes the signed index of each chain, its state, its
heartbeat and its failure alerts. The core decides without side effects (the format of the repository, ADR 0008; the
schedule and the stale uploads, ADR 0010; the engine seam, ADR 0006); the agent holds every effect, and the rules no
function of the core states: which chain encrypts a segment, which indexes list it, when a chain opens and closes, how
often a part is written and the current segment uploaded, and what survives a crash.

Constraints met on the way:

- A segment's content is readable only until the capture is asked for the next one: the engine may then drop it.
- After a restart, the engine may give the current segment again, shorter than an upload already listed.
- An index entry may name an object encrypted with the key of a later chain, never with that of the chain's previous
  chain (ADR 0008); a chain's header records its engine version and lineage in its first part.
- The engine reports a database's version only in the bounds of a backup, once it has ended.
- The agent holds no private key: it cannot read back a backup's basis, nor any object it stored.
- A capture that sees its database leave its lineage fails with the error of the end of a lineage, once it has given
  all of the old lineage; started again from a position of the ended lineage, it gives what is left, then the same
  error (orchestrator's decision of 19/12/2026, S06 adds the error to the core).
- The engine seam does not tell whether a database dropped log it held past its limit (`max_slot_wal_keep_size` for
  PostgreSQL), nor how much it holds.

## Decision

### One process, one worker per database

- A supervisor reads the settings, starts one worker per database and writes the state. A worker that fails is
  started again after a delay that doubles up to five minutes; the other databases go on.
- Each database has its own engine instance with its own folder on the agent's volume (`engines/<database>/`), so
  that the spool of one never mixes with another's.
- A worker runs three loops: the capture, a tick (index parts, current segment, retained log, stale uploads) and the
  backups. Everything that fails is retried with a backoff from one second to one minute, ten times longer for
  backups.

### Settings

Environment variables, read and checked whole at start-up. An error lists every wrong variable by name and by what is
wrong, never with its value, and the agent exits with code 2.

| Variable                                                      | What it holds                                                                                                                                        |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PITRUS_AGENT_SETTINGS_VERSION`                               | The version of the schema, `1`. Another version is refused.                                                                                          |
| `PITRUS_AGENT_ID`, `PITRUS_AGENT_SIGNING_KEY`                 | The agent's identifier and signing key (ADR 0009).                                                                                                   |
| `PITRUS_MASTER_PUBLIC_KEY`                                    | The master public key, which seals each chain's private key.                                                                                         |
| `PITRUS_DATA_PATH`                                            | The agent's volume, `/var/lib/pitrus-agent` by default.                                                                                              |
| `PITRUS_S3_ENDPOINT`, `_REGION`, `_BUCKET`, `_PREFIX`         | Where the repository is (ADR 0018).                                                                                                                  |
| `PITRUS_S3_ACCESS_KEY`, `PITRUS_S3_SECRET_KEY`                | The storage key.                                                                                                                                     |
| `PITRUS_S3_PATH_STYLE`                                        | Path-style addresses, `true` by default.                                                                                                             |
| `PITRUS_S3_TAG_PLACES`                                        | Tag each object with its place, `false` by default.                                                                                                  |
| `PITRUS_S3_DELETE_STALE_UPLOADS`                              | Delete stale uploads, `true` by default; the agent also stops at the first refusal.                                                                  |
| `PITRUS_HEARTBEAT_URL`, `PITRUS_ALERT_URL`                    | Where the heartbeat and the alerts go; both optional.                                                                                                |
| `PITRUS_ALERT_FORMAT`                                         | The shape of an alert for its channel, `discord`, `slack` or `json` (ADR 0023); `json` by default.                                                   |
| `PITRUS_FULL_BACKUP_EVERY`, `PITRUS_INCREMENTAL_BACKUP_EVERY` | The schedule, as durations such as `6h` or `7d`; `7d` and `1d` by default.                                                                           |
| `PITRUS_MAX_LOG_BYTES`                                        | The most log a restore may replay after the latest backup (ADR 0010), unset by default.                                                              |
| `PITRUS_DATABASES`                                            | The databases, a JSON array: `id`, `engine`, `host`, `port`, `account`; optionally `name`, `platform`, `schedule`, `fullBackupRequest`, `abandoned`. |
| `PITRUS_DATABASE_PASSWORD_<ID>`                               | The replication account's password, by database, its ID in capitals with `_` for `-`.                                                                |

The keys, the passwords, the storage key and the two addresses are `Secret`s: they print as a placeholder, and the log
also replaces every one of their texts, escaped or not, wherever a tool's message would quote it.

### The agent's volume

- `databases/<database>/record.json`: the database's chains, with their lineage and whether each is closed (with its
  number of parts), the version of the engine and the bounds of the latest backup, with what the next incremental
  one builds on, the last directive honoured, the size of the latest full backup, the end of the last complete segment
  a chain listed in each lineage (closed chains included), and a mark while the agent clears lost log. A new chain
  enters the record before anything of it is stored.
- `databases/<database>/outbox/`: each complete segment received and not yet listed, its content then what describes
  it, both written and flushed to the disk before the capture is asked for the next segment. A segment leaves the
  outbox once every index that lists it has stored its part. Uploads read a segment from the outbox when their turn
  comes: no segment waits in memory. At 64 segments waiting (a gibibyte of PostgreSQL's), the capture stops: a
  receiver that only stopped being read would still write its spool and move its slot on, filling the agent's volume.
  The database then holds its log for the agent, up to its own limit. Once the uploads emptied half of the outbox, a
  capture starts again from the end of the last segment kept. Segments kept before a start count in the limit as soon
  as the agent starts.
- `databases/<database>/parts/<chain>/`: a copy of each index part stored for an open chain, so that a restart reads
  the index without downloading it.
- `state.json`: the sequence of the latest state, recorded before the state is stored.

Every file is replaced whole: written beside, flushed, then renamed. Losing the volume loses the segments not yet
listed and the basis of the next incremental backup; the agent rebuilds its record from the bucket, and takes a full
backup.

### Chains

- A segment is encrypted with the key of the newest chain of its lineage whose first index part is stored: "the log
  uploaded while the chain is the latest" (ADR 0008).
- A chain lists the segments from the start of its full backup to the segment that holds the end of the next chain's
  full backup, then closes: its last part is written at once. Uploads run in parallel, four at a time; their entries
  are listed in the order the segments were received, so that a chain never closes before a segment it needs.
- A new chain in the lineage of an open one stores its first part when its full backup starts, with the version the
  agent knows, so that the log uploaded during the backup already takes its key and the older chain can list it. If
  the backup then reports another version, as after a minor upgrade, the schedule sees a chain whose version differs
  and takes one more full backup (`engine-version`).
- The first chain of a lineage stores its first part once its full backup ends, with the version and lineage the
  backup reports, and the backup in the same part. Until then, the segments of that lineage wait on disk; those that
  end before the backup's start are dropped, since no chain needs them.
- A full backup that fails is taken again in the same chain: its backup is never listed until it ends, and a chain
  whose first part was never stored is deleted at the next start, since nothing lists its objects.
- The schedule (`nextBackup`) is computed when a backup ends, when the time it gave comes, when the log is interrupted
  or a lineage ends, and as log arrives at most once a minute. An incremental backup needs the bounds of the previous
  backup, which only the agent's volume holds: without them, the agent takes a full backup.
- If the upload of a backup fails, its stream is cancelled, which stops the engine's tool. A stop of the agent
  (`SIGTERM`) does the same to a backup in progress: the upload is abandoned, the agent exits, and the backup is taken
  again later.
- A full backup's upload says to expect twice the size of the latest full backup, so that the adapter sizes its parts
  to never pass 10 000 of them (ADR 0018). An upload that failed records what it had sent when that is larger, so that
  the next attempt sizes its parts from it.
- A backup that ends in another lineage than its chain is discarded, and the chain stays open: the capture gives the
  end of the lineage, then the end of the lineage closes the chain. No backup starts before the capture gives a
  segment again or ends the lineage.

### Index parts and the current segment

- A chain's entries wait in a queue; a part is written when entries wait and a minute has passed since the previous
  one (ADR 0008). The part that closes an index and a chain's first part are written at once.
- The current segment is kept in memory, its latest version only, and uploaded at most once a minute, when it grew or
  carries a later `changes.end`. On a quiet database, the engine gives the same bytes with a later `changes.end` at
  its own rhythm (every minute for PostgreSQL, ADR 0013): the upload that follows moves the end of the restore window,
  so the window lags the database by two minutes at most, plus the engine's margin.
- A version shorter than the upload already listed, as after a restart, is never uploaded; nor a version that ends
  where the last complete segment ended. The upload numbers of a segment continue from the index after a restart.
  A version takes its number when it is queued, and keeps it through retries: versions are listed with growing
  numbers.
- A chain lists its log in the order received: behind a segment held for its chain, later segments and versions of
  the current segment wait too, and a version goes up only once the log before it is kept, so that the core never
  sees a gap that is only an order of listing.
- A full backup never starts before the capture holds the log: after lost log, the end of a lineage or a backup
  discarded, it waits for the capture's first segment; at start, for at most a minute, since a database that writes
  nothing may give no segment for long.
- Stale uploads: once a segment whose versions the agent uploaded is listed complete, and the grace period (a day) has
  passed since, the agent lists that segment's keys and deletes what `staleUploads` gives. It stops deleting at the
  first refusal of the storage: the bucket's lifecycle rules take over. Uploads of segments completed before a
  restart are left to the rules.

### Lineages and lost log

- A capture that fails with the end of its lineage, never recognized by its message: the agent uploads the last version of the current segment, waits for every segment of the lineage to be
  listed, closes the lineage's chains, then captures the database again without a position. The new lineage starts a
  chain at its full backup.
- A capture starts from the end of the last log kept, a complete segment kept or listed by any chain (a closed one
  included, from the record) or a version of the current one uploaded, else from the start of the lineage's latest
  full backup, and gives only that lineage: a segment of another lineage is a fault, refused with an error and never filed. Each
  failed capture starts again from there, with a bounded backoff; one started from an ended lineage gives what is
  left, then the error of the end of the lineage, which is how the agent sees every end of a lineage.
- No backup starts while the ended lineage's chains close: a chain is closed durably before anything starts on the
  next lineage. The next lineage's full backup waits for the next capture's first segment, as after lost log: started
  before the capture holds the new lineage's log, its chain would miss the log from its start.
- A version of a segment given again, as long or longer, replaces the one kept, and is uploaded once as the segment's
  next upload without the agent comparing change times: as long, it proves later change times, as the PostgreSQL
  engine gives on a quiet database, and the index keeps the latest `changes.end` of a segment's versions. One shorter
  than what the agent kept is refused with a warning and not uploaded.
- The agent knows the end of a lineage by the core's `LineageEndedError` only, never by an error's name or message.
- The program takes a command, `run` by default, so that later steps add theirs, such as the download of a restore
  job.
- An object a closed index lists is never written again. A complete segment that a chain already lists, the newest
  closed chain of its lineage included, is listed with the same object by the chains that still need it; one that no
  open chain needs is forgotten without an upload; one that ends no later than the end recorded for its lineage is
  refused.
- A complete segment that does not continue the previous one marks the log interrupted: the agent alerts (`log-gap`)
  and takes a full backup, which starts a new chain.
- Where the engine's glue tells it (`LogRetentionProbe`), the agent checks every minute, apart from the rest of its
  work, whether the database dropped log it held for the agent. If it did, the agent alerts (`log-lost`) and stops the
  capture, which gives what it still holds. Once the capture ended, the agent marks the recovery in its record, has
  the glue clear what the database held, removes the mark, captures from what the database holds now, and takes a
  full backup once that capture gave a segment. A kill in between leaves the mark: the next start resumes the
  recovery before any capture. A full backup that started before a loss does not mend it. The retained bytes go to the state, and alert
  past a gibibyte (`log-retained`). For PostgreSQL, the glue reads the agent's slot in `pg_replication_slots`, over
  the session in database replication mode that the access rule lets the agent's role open on the database
  `postgres`: `wal_status = 'lost'` is lost log, and the distance from the slot's `restart_lsn` to the current
  position is what the database holds. Clearing drops the slot (the engine's `release`) and empties the spool. The
  probe's session is hardened as the engine's (catalog names only, read only, a statement timeout), and psql is
  stopped past thirty seconds. The spool is emptied only after the capture ended: PostgreSQL ends the session of a
  slot whose log it dropped, so the spool no longer grows by then.

### Abandonment and directives

- An abandoned database (`abandoned: true`): the agent lists what it kept, closes its chains, then releases what the
  database holds for it (`Engine.release`), retrying until it succeeds. Then its state marks the database `released`
  (ADR 0008): what the procedures that abandon a database wait for (ADR 0016). A closed index tells the interface that
  nothing more comes; the database and its chains stay in the state, and in the settings, until the chains are
  deleted. A database marked abandoned again after it was tracked once more is released again. An agent stopped
  before every chain is closed releases nothing and marks nothing: the next start closes the chains, then releases.
- `fullBackupRequest`: a value the agent has not honoured asks for one full backup. The agent records the value once
  the backup is listed, so that a restart does not take it again.

### State, heartbeat and alerts

- The state is written every minute, after the index parts it counts, with every chain of the settings' databases
  that has a stored part, closed ones included, the last upload, the upload lag (the age of the oldest segment not
  yet listed) and the retained log. Its `sequence` is the larger of the agent's record and the stored state, plus one.
  A last state is written when the agent stops. Every hour, the agent forgets the closed chains whose first index
  part is gone from the bucket, deleted by the retention.
- After each state stored, a `GET` to the heartbeat address.
- A failure alerts once it has lasted five minutes, or at once for a gap or lost log, then at most every six hours.
  The agent waits ten minutes for a database at start-up before it alerts. An alert is a `POST` of a JSON document
  with the agent, the database's ID and name, the kind of failure and a neutral sentence: `database-unreachable`,
  `capture-failing`, `log-gap`, `log-lost`, `log-retained`, `backup-failing`, `upload-failing`, `release-failing`. It
  never carries an error's message. No alert says that a failure is over. `upload-failing` lasts while segments or the
  index parts of some chain fail: a segment that goes up, or a part of another chain, does not clear the failure of a
  part.

### Object places

With `PITRUS_S3_TAG_PLACES`, each object is tagged `pitrus-place` with its place: `index`, `sealed-key`, `backup`,
`basis`, `segment`, `current-segment` or `state`. Lifecycle rules filter on it; the storage key then needs the right
to tag. Off by default, since a key without that right fails every upload.

## Consequences

- A killed agent loses only the current segment's latest version in memory and the entries waiting for a part: the
  outbox and the index on the bucket give everything back at the next start, which captures from the end of the last
  segment kept.
- The agent's volume holds at most the outbox's limit of complete segments, plus what the engine's spool held when the
  capture stopped: a storage down for long makes the database hold its log, until `max_slot_wal_keep_size` drops it
  and the agent alerts (`log-retained`, then `log-lost`).
- An index lists objects only after they are stored, and its parts a minute apart: the restore window lags the
  database by up to two minutes, more on a quiet database whose engine refreshes `changes.end` rarely.
- The seam lacks what the agent needs to tell a database's version before a backup, and whether log was dropped:
  `LogRetentionProbe` is the agent's own until the seam takes it (report of S09): a neutral error of the capture that
  gives what the spool holds first, then the engine's `release`. Until then, the files the spool receives between
  the capture's last reading and its stop are not given, which the end of the slot's session makes unlikely.
- Deleting a database from the settings stops the agent from reporting its chains, and leaves it holding log for an
  agent that can no longer release it: the interface marks it abandoned first, and removes it only once its chains are
  deleted.

## Amendment of 2026-12-19: lost log comes through the engine seam

The seam now says what `LogRetentionProbe` said (ADR 0006, amendment of the same day), and the probe is gone: the agent
knows PostgreSQL only through its engine.

- The agent learns of lost log from the capture, which fails with `LogLostError` once it gave everything it still
  held. It alerts (`log-lost`), marks the recovery in its record, uploads the last version of the current segment, has
  the engine clear what remains (`Engine.clearLostLog`), removes the mark, captures from what the database holds now,
  and takes a full backup once that capture gave a segment. A kill in between leaves the mark, and the next start
  resumes the recovery before any capture.
- Out of the tick loop, on its own rhythm (`retentionCheck`), the agent reads `Engine.retainedLog`: the bytes go to the
  state, and alert past a gibibyte (`log-retained`). A reading that hangs holds back nothing else.
- The spool is emptied only by `clearLostLog`, after the capture gave what it received: the files the spool received
  between a probe's reading and the capture's stop are no longer a case.
- A minor upgrade of the database goes on with the chain: the schedule compares version families.

## Amendment of 2026-12-20: the alerts of the monitoring

The monitoring (ADR 0023) adds to what the agent sends; the rest of the decision holds.

- Two kinds of alert: `backup-overdue`, when no full backup of a database ended for longer than its schedule allows,
  and `upload-lag`, when a database's log waits too long to be uploaded and the restore window falls behind.
- `PITRUS_ALERT_FORMAT` (in the table of the settings): the shape of an alert for its channel, `discord`, `slack` or
  `json`, `json` by default. The document an alert carries is the one of the core (`alertDocument`), the same for the
  agent and the interface.
- Another value of `PITRUS_ALERT_FORMAT` is named among the problems of the settings, and the agent exits with the
  code 2, as for any setting it cannot read.
- `upload-lag`: the oldest complete segment not yet listed has waited for more than fifteen minutes, except while the
  lineage waits for its first full backup, whose chain has no stored part yet. `backup-overdue`: a full backup has been
  due for longer than the shorter of a day and half the interval of full backups, failing or not. Both alert at once
  once past their threshold, which already measures a duration, rather than after five more minutes.
- The overdue full backup counts from what survives a restart: the end of the latest full backup, which the index
  copies on the volume list, plus the schedule, or the moment the agent first saw a full backup due, kept in the
  database's record (`fullDueSince`) until one ends. An agent that restarts more often than the delay, or that a full
  backup kills again and again, still alerts.
- An alert counts as sent once the channel answered with a success. Until then it goes again, after a wait that
  doubles from thirty seconds up to thirty minutes, even once its failure is over: a gap or lost log is never left
  untold.
- Since when each failure goes on, when its alert went and the alerts that wait are kept on the agent's volume, in
  `alerts.json`, written whole as its other files. A restart neither sends again the alert of a failure that goes on,
  before the six hours, nor starts its threshold over, nor forgets an alert that waits.
- Neither the alerts nor the heartbeat follow a redirection.
- The times of `alerts.json` are kept only for the databases of the settings, and only after a stop shorter than the
  threshold: `state.json` records, with the sequence of each state, when the agent wrote it, and a longer stop forgets
  them, so that a failure seen again after it waits for its threshold. The alerts that wait go in any case. The file is
  read entry by entry: an entry the agent does not understand is left out with a warning, and never stops the agent.
- An alert raised while another one is being sent goes after it: the sending goes on until nothing waits, or until the
  channel refuses.

## Alternatives considered

- **One process per database**: isolates a failure, but multiplies the containers the platform shows, against the
  specification (one service per server).
- **Upload each segment before asking for the next, without an outbox**: a slow storage then holds the capture, and a
  crash between the receipt and the index loses the segment from the agent's view while the engine dropped it.
- **Write a new chain's first part at the end of its full backup in every case**: the log uploaded during the backup
  would take the previous chain's key, which the new chain's index may not list (ADR 0008); it would be uploaded
  twice.
- **Read the database's version from the settings**: the platform's image tag and the engine's version are not
  written alike; a mismatch would start a full backup at every check.
- **Rebuild the index from the bucket at each start**: a week of parts is ten thousand objects; the agent's copy reads
  them locally, and the bucket only for the parts after it.

## Amendment of 2026-12-28: the agent writes its state under a new key every sixty states

The agent writes its state under `<agent>/states/<n>`, a new key every sixty states ([ADR 0061](0061-write-the-agent-s-state-under-a-new-key-every-sixty-states.md)), and reads the newest at
its start, the key of the first layout included, to continue its sequence. `PITRUS_S3_DELETE_STALE_UPLOADS` also has it
delete the keys of its states before the one before the current one, and the key of the first layout; a refusal stops
it, as for the stale uploads.
