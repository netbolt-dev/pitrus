# 0046. Restore into the original's image, its volume filled by a job before the first start

- Status: accepted
- Date: 2026-12-21

## Context

A restore has to fill the data folder of a new database with a reconstructed backup and the log up to the chosen
minute, before PostgreSQL starts on it. Dokploy databases run many images: the official PostgreSQL, PostGIS,
pgvector, Alpine variants. The prototype tried two ways (section 4.5 of [the architecture](../architecture.md)):
public images in which age is installed at start-up, then a restore that keeps the original's image. The second
restored PostgreSQL 15 to 19 to the minute, open for writing, shown normally by Dokploy, with exactly the rows the
source had written up to that minute.

## Decision

The restored database keeps the original's image, and a job fills its data volume before its first start. Pitrus
publishes no restore image.

1. The interface creates the restored database with `postgres.create`, with the original's image (or a newer minor
   version the person chooses, or another image they give), user and password, and copies onto it the settings that
   run the original, with the start-up the engine derives from it
   ([ADR 0021](0021-start-a-restored-copy-from-the-original-s-start-up.md)), without deploying it. `postgres.one`
   gives the name of its data volume.
2. The restore job fills that volume. Its first task, on the database image, reads the version of its binaries and
   stops, naming both, if it is of another family or older than the highest version that wrote the replayed chains.
   On the agent image, it downloads the chain and the log, verifies each object against the signed index, and
   decrypts them with the keys of the useful chains only. On the database image, it reconstructs the database
   (`pg_combinebackup` of the same major version), puts the log in `pg_wal`, sets the target
   (`recovery_target_time`, `recovery.signal`) and neutralizes the settings that run commands.
3. The interface deploys the database: its own image replays the log up to the minute, then becomes a primary.
4. A last task of the job waits for the database to answer, removes the restore settings (`ALTER SYSTEM RESET`) and
   counts the rows for the restore summary. The job is deleted.

## Consequences

- Any image Dokploy runs restores, with its own extensions and its own tools, without a registry and without an
  image of Pitrus's per version and variant.
- The restored database gets the same data path as the original, since Dokploy derives it from the image.
- The chain keys reach the job through its variables, for the time of the restore (section 6).
- The restore depends on the original's image being pullable, and on its entry point being one the engine can read;
  an image it cannot read is refused.

## Alternatives considered

- **A restore image** (the official PostgreSQL and a script) used as the database's `dockerImage`: a registry and an
  image per version and per variant (PostGIS, pgvector...), the keys passed through the database's variables, and
  one more restart to go back to the original's image.
- **Public images in which age is installed at start-up** (the prototype): a restore would depend on the package
  repositories, and the version of age they carry (1.2.1 in Debian 13) does not read hybrid keys.
