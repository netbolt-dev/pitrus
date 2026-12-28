# 0062. Upload the current segment in pieces

- Status: accepted
- Date: 2026-12-28
- Renumbered: 2026-12-28, merged first as 0060, the number the record of the long tests already held

## Context

So that the last minutes stay restorable on a quiet database, the agent uploads the current segment at most once a
minute ([ADR 0017](0017-run-the-agent-as-one-worker-per-database.md)), each time whole, under a key of its own
([ADR 0008](0008-repository-format.md)): the PostgreSQL engine gives it as one gzip stream of everything that arrived
([ADR 0013](0013-postgresql-engine.md)). A segment of 16 MB takes hours to fill on a database that writes a little, so
it is uploaded hundreds of times, each upload holding everything before it: what a segment costs grows with the square
of the time it takes to fill. On a database that writes nothing, the same bytes go again each minute, only to prove a
later change time.

The index keeps only the last upload; the earlier ones are stale once the segment is complete. A key that may delete
removes them after the grace period; with keys that only write, the recommended mode, nothing does but the rule of the
bucket for the current segment, at the delay of the log: 38 days with the default settings, then 7 more for the
versions no longer current.

Measured on 2026-12-28 on the agent of the test Dokploy, three small databases, one of them written continuously,
since 2026-12-21: 58,266 objects and 25.5 GiB, of which the uploads of the current segment are 29,071 objects and
25.3 GiB (99.3 %), the complete segments 48 objects and 0.12 GiB, the backups 0.02 GiB. An installation in production
held 22 GB after four days for two small databases and a test one, where a tool that archives each segment once keeps
about 1.3 GB per database over two weeks.

## Decision

### A piece of the current segment

- A **piece** is what the current segment gained since the agent's previous upload of it, in the engine's format, such
  that an upload that holds the segment from its start, followed end to end by the pieces uploaded after it, is read by
  a restore as the segment up to the last piece's end.
- The engine seam gains `segmentPiece(content, start, from)`: from the content of a version of the current segment,
  which holds the segment from `start`, the piece that follows `from`. `from` lies between `start` and the version's
  end; at its end, the piece holds no change and proves only the later change times of the version.
- The PostgreSQL engine decompresses the version, takes the bytes after the offset of `from`, and compresses them as a
  gzip member of their own: members end to end are one gzip stream (RFC 1952), which the reconstruction's `gzip -dc`
  reads whole, GNU gzip and BusyBox alike. The fake engine writes one line per change, so that its pieces join as
  lines.

### The index

- An entry `current-segment` may carry `from`: the position its piece starts at. Without it, an upload holds the
  segment from its start and replaces the uploads listed before it, as before. With it, the entry is a piece: a reader
  refuses it unless the index lists an upload of that segment, not complete, of the same start, whose end is exactly
  `from` and whose key is the piece's; its `upload` number grows as for any upload. A complete segment still replaces
  every upload of its name.
- The format version stays 1. A reader that predates this decision refuses an index part that has `from`, as it
  refuses any field the format does not define (ADR 0008); the interface is updated before its agents
  ([ADR 0058](0058-update-pitrus-from-its-interface.md), [ADR 0059](0059-update-each-agent-from-the-interface.md)),
  and an agent is updated to the interface's version, so the interface reads what its agents write.
- A segment listed by pieces is its last whole upload and the pieces after it: `IndexedSegment.pieces`, oldest first,
  then `object`, the last upload. Every one is listed (`listedObjects`), so none is stale while the segment is current;
  once the complete segment replaces them, they become stale and are deleted after the grace period, as before.

### The agent's rule

- The next upload of a current segment is a piece that starts at the end of the previous upload this run made of it,
  except when it is the first upload of the segment since the agent started, when the last whole upload of it is a day
  old or more (`currentSegmentWholeEvery`), or when a chain that needs the segment could not take the previous upload.
  Then it is whole.
- A chain takes a piece only when what it lists, or keeps aside, of the segment ends exactly at the piece's `from`.
  Otherwise it leaves the piece, and the next upload is whole if the chain needs the segment. This covers a chain that
  starts while a segment is current: its first part makes the log take its key, it lists nothing of the segment yet,
  and the next upload, whole and encrypted with its key, gives it the segment from its start, as the change of chain
  already did (ADR 0008).
- A chain whose full backup runs keeps the uploads aside as before. When the backup ends, it lists a group of uploads,
  a whole upload of a segment and the pieces after it, when any upload of the group ends after the backup's start.
- The daily whole upload bounds the age of the objects a current segment needs: a rule of the bucket the guide gives
  never expires one of them, since its delay is three days at least (`lifecycleDays`: at least a day kept, plus the
  schedule of full backups, rounded up to the day, plus a day).

### The restore

- A restore reads a segment listed by pieces as its objects end to end. Its inputs
  ([ADR 0040](0040-give-a-restore-s-lists-through-the-repository.md)) list each object; the objects of one file follow
  each other, those after the first marked `append`. The fetch task checks and decrypts them one after the other into
  the same file, which takes its name only once it is whole. The engine's reconstruction reads the file as before.
- The selection a procedure keeps (`RestoreSelection`) gives each segment its `pieces`; a selection kept before this
  decision has none, and reads as before.

## Consequences

- A current segment is stored about once, plus a whole upload a day while it stays current and one at a change of
  chain. On the test agent's databases, its uploads would weigh about as much as the complete segments, a few hundred
  megabytes instead of 25 GiB.
- The number of objects does not change: one upload a minute at most for each database that writes, and one index
  part a minute.
- A restore downloads more objects for the last segment: up to one a minute since its last whole upload, at most a day
  of them, each small. The inputs grow by about 300 bytes per object, far under their limit.
- The uploads already stored stay as they are, and every reader still reads whole uploads. The space they take frees
  itself as the rule of the bucket, or the agent's deletion of stale uploads, takes them.
- An interface older than this decision refuses the index of an agent that writes pieces. An agent installed by hand
  with a later image than its interface's shows its databases as damaged until the interface is updated.
- A piece listed with a wrong `from` would stop the chain's index: the agent's writer applies the reader's rule before
  it signs, so the part is refused before it is stored. The tests cover a change of chain while a segment is current,
  a restart, uploads that lag, a quiet database and a restore from pieces, on the fake engine and on PostgreSQL 15 to
  19, TimescaleDB's BusyBox included.

## Alternatives considered

- **Upload the current segment less often.** Every ten minutes divides the volume by ten, still grows with the square
  of a segment's time, and moves the last restorable minute ten minutes back.
- **Delete the replaced uploads.** Only a key that may delete can, which the recommended mode does not give the agent,
  so that a stolen key cannot erase the history.
- **A shorter rule of the bucket for the current segment.** A rule cannot tell the last upload of a quiet segment from
  the ones it replaced: a short delay would expire the only copy of the recent log.
- **Make the database switch segments often** (`archive_timeout`). Pitrus does not change the settings of a database
  it protects, and each switch costs a segment.
- **Pieces of raw log compressed by the core.** The core knows no engine's format: only the engine can cut its content.
- **A place of its own for pieces.** A new tag and a new rule of the bucket, for objects that expire exactly as the
  uploads of the current segment.
