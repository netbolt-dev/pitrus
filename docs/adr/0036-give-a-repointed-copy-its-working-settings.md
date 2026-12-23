# 0036. Give a repointed copy its working settings, and repoint in seven steps

- Status: accepted
- Date: 2026-12-20

## Context

A restore keeps off for good what a copy would do outside itself (ADR 0021, `NEUTRALIZE_FUNCTION`): archiving,
logical replication workers, synchronous standbys, the scheduled jobs of pg_cron and TimescaleDB, the libraries that
act outside (`OUTBOUND`), the SNI file of PostgreSQL 19, and the commands that give a secret. Its start-up leaves out
the same settings (`restoredStartup`), since a setting passed at start-up beats the files the restore wrote. That is
right for a copy next to the original, which only the person reads.

The repoint makes that copy the database the applications use (specification, section 3.4). The plan of S06 only
asked the person to point the applications at it and redeployed the agent to track it and abandon the original at
once. The working database then ran for good without the original's archiving, subscriptions, scheduled jobs or
preloaded libraries, without anyone told; its replication account kept the original's password, which the agent no
longer derives for the copy's new identifier (ADR 0027); and the agent tracked the copy while the applications may
still have written to the original.

What was verified: on PostgreSQL 15 to 19, in Docker (`test/working-suite.ts`), `ALTER SYSTEM` on a copy rewrites
the neutralized entries of `postgresql.auto.conf` and keeps the others (`pitrus.disabled_secret_commands`); the
settings take effect at the next start and not before; an enabled subscription of a copy whose workers are kept off
is disabled without a connection to its publisher; PostgreSQL 17 and later refuse `ALTER SYSTEM` where
`allow_alter_system` is off; PostgreSQL 15 refuses `ALTER SYSTEM` on a setting of a library it did not load, which
the task never writes, since it gives back only the settings the original lists in `pg_settings`; and the server
quotes a library given by a path in `shared_preload_libraries`.

## Decision

### The repoint in seven steps

`repointPlan` (`packages/core/src/procedures/repoint.ts`) has seven steps, in this order:

1. **Prepare.** A job on the copy waits for both databases, then checks that activation's settings are in effect on
   the copy (the check answers, as activation's does) and, at the same time, gives the copy its working settings
   (below). The job is then deleted. Nothing so far changes the original or the agent, and a refusal stops here.
2. **Abandon the original.** The agent is redeployed with the original marked abandoned and the copy not yet in its
   settings; the procedure waits until the agent's state says the original is released (slot dropped, chains
   closed). The applications may still write to the original: what they write after the restore target is lost
   anyway, which the confirmation says.
3. **Stop the applications.** A person step.
4. **Stop the original**, when the person keeps the choice that is ticked by default: the platform's new step
   `stop-database`, its data and settings kept, which the person may start again. Unticked, the original keeps
   running and the confirmation says so.
5. **Restart the copy with its working start-up.** `configure-database` adds `engine.workingStartup(original
start-up)` after the copy's own settings, the copy restarts, then a job sets the password of the replication
   account for the copy's identifier (activation's tasks, the password derived as ADR 0027 derives it, generation
   1), which also creates the agent's slot if it is missing. The job is deleted.
6. **Point the applications at the copy.** A person step, with the copy's host and the original's port.
7. **Track the copy.** The agent is redeployed with the copy in its settings, the original still marked abandoned
   until its chains are deleted, and the procedure waits until the agent's state tracks the copy, in a new chain
   that starts with a full backup.

The applications stay stopped for one restart of the copy. The plan carries no notice of a restart: the warning of
the stop of the applications covers it. Its clean-up deletes the two jobs only, and the interface offers it only
before step 2 (`REPOINT_POINT_OF_NO_RETURN`): past it the original is no longer protected, and only the end of the
repoint gives a protected database again. The plan marks the copy as the working database, as before.

### The engine gives the settings back

The engine seam gains three members, at the end of `Engine`:

- `workingStartup(original: RenderedSettings): RenderedSettings`: the settings of the original's start-up to add
  after the copy's own, in the same channel. For PostgreSQL, the last value of each of `archive_mode`,
  `archive_command`, `archive_library`, `max_logical_replication_workers`, `cron.launch_active_jobs`,
  `timescaledb.max_background_workers` and `shared_preload_libraries` (`GIVEN_BACK`), the last only where it names
  installed libraries alone. `postgres` reads the last of each setting, so the copy's own value, left by
  `restoredStartup`, gives way. It refuses what `restoredStartup` refuses, but the image.
- `workingSettings(copy, original): JobTask`: a task on the agent's image, with the main account of each. It refuses,
  writing nothing, a copy that may not change its settings (`settings-locked`), a library of the original's running
  `shared_preload_libraries` given by a path (`library-by-path`) or missing from the copy's image
  (`library-missing`). Otherwise it disables the copy's enabled subscriptions, whose slots are the original's, then
  writes into the copy's `postgresql.auto.conf`, by `ALTER SYSTEM`, the original's value of each setting of
  `GIVEN_BACK` as the original runs it, or resets it where the original leaves it at its default. The statements are
  read from the original into a variable of the shell and piped into the copy's session, whose statement logging is
  off: no value is printed, written to a file or logged. It reloads nothing.
- `readWorkingSettings(output): WorkingSettingsReport`: the neutral report of the task, names only: the settings
  given back, those kept off with a reason, the subscriptions disabled, the refusals. Without its end marker and
  without a refusal, the output is unreadable (`UnreadableWorkingSettingsError`).

### What never comes back, said before confirming

The confirmation lists, besides the loss of what was written after the target and during the check, the abandonment
of the original, and its stop or not (`original-stopped`, `original-kept-running`):

- `settings-given-back`: archiving, logical replication, scheduled jobs and libraries come back as the original runs
  them;
- `kept-off-for-good`, from the restore summary, each with its remedy: the commands that give a secret disabled in
  the backup's files (set them in the copy's start-up arguments), the variables left out of the copy's environment
  (set them again on the copy), and the subscriptions, disabled (give each a slot of its own, then enable it);
  synchronous standbys follow the original and are never waited for by the copy; the SNI file of PostgreSQL 19 stays
  disabled;
- `first-backup-pending`: the copy has no restore window until its first full backup ends, with how long the
  original's latest one took, when known.

## Consequences

- The working database archives, replicates, runs its scheduled jobs and loads its libraries as the original did,
  and the person reads before confirming what stays off and how to turn it back on.
- When the original keeps running, it and the copy both run what the copy got back: its scheduled jobs, the calls
  of its outbound libraries, and its archiving, into the same archive, the copy on its own timeline, so that no file
  of one overwrites the other's, but the archive then holds two histories. The stop of the original is ticked by
  default for that reason, and the warning `original-kept-running` says so.
- The platform seam gains `stop-database`; every adapter observes it (done once stopped) and applies it, and the
  platform contract checks it. Manual mode shows it as an instruction.
- The server must give the plan the original as the platform reads it now, the copy's host (read from the platform,
  or kept from the restore's progress in manual mode), the copy's identifier and the password derived for it, the
  facts of the restore summary, and the duration of the original's latest full backup.
- A refusal at step 1 leaves the original protected and the copy as it was: the person fixes the cause (a library
  installed in the copy's image, `allow_alter_system`) and starts the repoint again.

## Alternatives considered

- **Track the copy first, then abandon the original** (the plan of S06): the agent would back up a copy without its
  working settings, and a restart of the copy would follow. Abandoning first, while the applications may still
  write, loses nothing the restore had not already lost.
- **Give the settings back by the start-up alone.** The original's configuration files hold most of them, which the
  restore commented out of the copy's; only the running values of the original cover both.
- **Copy the original's `postgresql.auto.conf` into the copy.** It would bring back everything the restore
  neutralized, the commands that give a secret included, and the copy's own settings would be lost.
- **Restart the copy before stopping the applications.** The applications would then write to the original after the
  copy took its settings, and the stop of the applications would not bound what is lost.
- **Re-enable the subscriptions.** Their slots and positions are the original's; running them on the copy would skip
  or replay what the original applied. Each needs a slot of its own, which only the person can decide.
