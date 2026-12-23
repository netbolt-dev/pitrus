# 0037. Switch over from the interface: check, copy back, repoint

- Status: accepted
- Date: 2026-12-20

## Context

The core plans both switchovers (ADR 0029 for the copy back, ADR 0036 for the repoint), and S17 runs restores and
discards from the interface (ADR 0033): a restored copy is a row of `restored_databases`, its summary kept, until a
discard the person confirms. The server must now offer the two switchovers on a restored copy: freeze what each plan
is computed from, keep the registry true at every step (which database the agent protects, which it abandons, which
copy is the working database), show the warnings before the person types the original's name, and resume or clean up
as every procedure does (ADR 0016). Every keyed procedure finds its agent's server through `planOf` (S16): the
switchovers go the same way.

## Decision

### Three procedures

`procedures.kind` gains `copy-back-check`, `copy-back` and `repoint`.

- **`copy-back-check`** runs `copyBackCheckPlan` on a restored copy (`restored_databases.state = restored`). It deploys
  no agent, so it runs beside the agent's other procedures, as a restore does (the unique index of unfinished
  procedures leaves it out). The session reads the check task's logs before the job is deleted, as it reads the
  restore summary (`summarizing`), and keeps what `Engine.readCopyBackCheck` gives in the procedure's `detail`: names,
  sizes and counts, no secret. In manual mode, the person pastes the check task's logs when they report its step, as
  they paste the summary's. Started from the restored copy's row, it needs no passkey: it changes nothing.
- **`copy-back`** runs `copyBackPlan`. It is planned from a finished check of the same copy, whose findings are frozen
  in its input (`CopyBackCheck`), with the pace of the original's latest full backup (`latestFullBackup` of its chain
  index, read from the repository at planning) and the agent's outbox limit: the plan's warnings come from these
  measures (ADR 0029). The outbox is counted as the agent's fixed limit, 64 files of 16 MiB. The agent is redeployed
  with the directive of a full backup of the original. It takes the agent's lock. The copy stays `restored`: the
  person discards it when they choose.
- **`repoint`** runs `repointPlan`. Planned from a restored copy, the person's choice to stop the original (ticked by
  default), the restore summary's facts (`secretCommands`, `leftOutVariables`, `subscriptions`) and the pace of the
  original's latest full backup. It takes the agent's lock.

The copy's host is read from the platform when a key is held, and in manual mode from what the restore learnt of its
copy (its progress' `known`), as the discard does: the server keeps no host of its own.

In manual mode, the server knows the original by what the person read before its activation. A finished activation
also keeps the arguments its `configure` step had the person add (`configured` in its input). The original is then
the details read before, with those arguments after them, unless they are there already, as the adapter adds them. A
later deactivation that removed the settings takes them away again. Without them, a restore gave its copy the start-up
from before the activation. A repoint's `prepare` then found the activation's settings missing on the copy, and its
check refused it: the end-to-end trial of manual mode stopped there.

### The typed confirmation, after the warnings

A switchover is planned without a confirmation. Its first run stops before any step, `unconfirmed`, with the plan's
warnings and the name expected in its `detail`; the screen shows them, then the field where the person types the
original's name. A route of its own, `POST /api/procedures/:id/confirmation`, behind a fresh passkey, compares the name,
records `procedure_confirmed`, and runs the procedure with it; the shell compares it again, so a name typed for another
plan does nothing, and keeps the confirmation in the progress: a resumed run asks for nothing more. The warnings
are the core's, translated by the interface (`warning.<kind>`), with their numbers (target, sizes, durations) shown in
local time and units.

### The registry through a repoint

Planning a repoint gives the copy a database identifier of its own and inserts its `protected_databases` row:
`activating`, the copy's platform reference, name and host, the original's port and replication user, password
generation 1; the original goes `deactivating`, which the monitoring reads as no longer expected, and the restored row
`repointing`. The plan's two agent definitions are computed from these rows, not from the agent's last deployment:
`abandonOriginal` marks the original abandoned and leaves the copy out; `trackCopy` adds the copy, the original still
abandoned. The replication password of the copy derives from its own identifier (ADR 0027).

At the end, the original is `abandoned`, the copy `protected`, and the restored row `working`. A repoint cleaned up
before the agent abandoned the original (the only clean-up it offers, ADR 0036) deletes the copy's row and puts the
original back to `protected` and the restored row to `restored`.

The discard of a `working` copy is the discard of the database the applications use: it takes the agent's lock,
plans `discardPlan` with `working: true` and the agent with the copy marked abandoned, and its confirmation says so.
The unique index of unfinished procedures therefore leaves out restores and checks, and discards but working ones.

### What the audit log keeps

`procedure_planned`, `procedure_finished` and `procedure_cleaned_up` as for every procedure, with the restored copy's
identifier; a copy back also records its check and whether it copies again, a repoint the copy's new database
identifier and whether the original was stopped. `procedure_confirmed` records that the name was typed, not the name.

## Consequences

- The copy back and the repoint run in the three access modes as every procedure does, resumable at every step.
- A repoint changes which database the registry protects: the screens of the databases show the copy as protected
  under its own name once it ends, and the original as abandoned until its chains are deleted.
- The schema gains three kinds of procedure and two states of a restored copy (`repointing`, `working`), by a
  migration of `apps/server/src/database/schema.ts`.
- A check older than the copy back is not trusted on its own: the copy back compares its expectations again before it
  removes anything (ADR 0029).

## Alternatives considered

- **Keep the copy's host in `restored_databases`.** The platform knows it, and the restore's progress keeps it for
  manual mode; a second copy could go stale.
- **Take the confirmation when planning, as the discard does.** The person would type the name before reading the
  warnings, which depend on measures the plan computes.
- **Reuse the original's database identifier for the copy.** Its chains are the original's: the copy's backups would
  continue a lineage they do not belong to, and the replication password would not change.
