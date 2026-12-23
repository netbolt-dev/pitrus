# 0033. Restore and discard from the interface, with the chain keys opened in the browser

- Status: accepted
- Date: 2026-12-20

## Context

Step S17 of the v1 plan brings the journeys of sections 3.3 (restore) and 3.5 (discard) of the specification to the
interface. The core already plans both (ADR 0016: `restorePlan`, `discardPlan`), computes the restore window and the
restore source without side effects, and step S11 ran a restore end to end from a command line tool
(`apps/restore-cli`), which held the procedure's progress in memory and the master key in its environment. Step S16
gave the server its procedure framework (ADR 0027): plans computed again at each run from the tool data, a durable
cursor, three access modes to the platform, the person of manual mode, the audit log. Four questions came up.

**Where the chain keys are opened.** A restore's download task decrypts the backups and the log with the private keys
of the chains it reads, each sealed in the repository to the master public key (ADR 0007). The master private key
never reaches the server: Pitrus keeps it only sealed for each administrator, or not at all, and the browser opens it.
The server cannot open the chain keys itself.

**What a run reads.** The restore window changes while a restore runs: the agent uploads new log, the retention
deletes old chains, the monitoring finds an object missing. The plan of a procedure is computed again at each run
(ADR 0016): computed from the repository as it is at that run, a resumed restore could read other objects than the
first run, or find the minute gone.

**Who may run beside whom.** ADR 0027 allows one procedure unfinished at a time per agent, since each plan carries
the agent's next definition. A restore and the discard of a restored database do not deploy the agent.

**How long a restored database stays.** Section 3.5 lets the user keep a restored database a few days in case they
regret a switchover. Deleting it is destructive; nothing in Pitrus deletes data as a side effect.

## Decision

### The restore source is frozen when the restore is planned

Planning a restore reads the repository now (`MonitoringService.check`), takes the verified indexes of the database,
leaves out the objects the verification found missing or damaged (`unusableObjects`), and computes the restore source
of the minute with the core's `restoreSource`. A minute outside the window is refused (`outside_window`). The source is
kept in the procedure's input as plain data (`RestoreSelection`: the chain and its engine, the backups, the segments,
the sealed keys to open and the public key of each chain, the agents that wrote them), and every run plans from it:
the jobs of a resumed restore are those of the first run. The target is a whole minute in UTC; the screen picks it in
local time, rounds each start of the window up to the next minute, shows the gaps, refuses a minute in a gap, offers
both offsets of an hour that a change of clock repeats, refuses an hour that it skips, and confirms the minute in
local time and in UTC.

### The browser opens the chain keys and hands them over

The server serves the sealed key of each chain of the source, read from the repository and checked against the digest
its signed index gives (`GET /api/procedures/:id/chain-keys`). The browser opens them with the master key (kept sealed
for the administrator and unlocked, or provided as a file), then hands the private key of each chain to the server
(`POST /api/procedures/:id/chain-keys`), which checks each against the public key its chain's index gave when the
restore was planned, kept in the source (neither the repository nor the monitoring is read again for it, so that a
restart of the server or a change of the repository does not refuse the right keys), and holds it in memory for the
session, under `chain-key:<procedure>:<chain>`, for 15 minutes, like the platform key (ADR 0011).
The server never receives the master key, and never stores a chain key. The handover is recorded in the audit log,
with the number of chains and the expiry.

A run needs the chain keys only until the step that reads the backups is done (`fill`, or `open` for an engine that
reloads a started database). Once that step is done, when the restore finishes and when it is cleaned up, every
session forgets them (`SessionSecrets.forgetNamed`), not only the one that ran it. Past that step, the plan is
computed with placeholders that no task reads. A clean-up computes a plan of its own from the restore's names alone
(`restoreCleanUpPlan`, with the same steps): it reads nothing of the original, so that a restore whose original was
detached or deleted, or whose main password of manual mode expired, is still cleaned up. A
run that needs them and does not hold them stops with `chain_keys_needed`, and the procedure's page asks for them
again. On the restore screen, one unlock of the keys gives the master key, the sealed platform key when it is needed,
and the confirmation of the restore.

### What the copy takes from the original is frozen too

Planning a restore reads the original on the platform once, and keeps in the procedure's input what the copy takes
from it without a secret: its image, its data path, whether it is on the platform's network, its start-up command and
arguments, and the names of the variables of its environment. Each run creates the copy from these, naming the image
on its creation: an original changed, or taken off the network, after the plan does not change the copy. Two things
are read again at each run, since they are secrets that the tool data never holds: the values of those variables,
while the copy is still to be created (a variable gone is refused, `original_changed`), and the main password of the
original, which the restore's jobs open the copy with. A password changed since the plan makes a job fail: the
screen of a failed restore says so, and proposes to clean it up and start a new one. An original the platform no
longer has is refused when the restore is planned (`original_not_on_platform`), its backups kept; restoring it anyway
is an open question (specification, section 9.2).

### Restore and discard are procedures of the framework, beside the agent's lock

Restore and discard are two more kinds of procedure of ADR 0027's framework: the same cursor, the same retries and
clean-up, the same three access modes, the same audit log. They do not deploy the agent and need no signing key, so
the lock of one unfinished procedure per agent leaves them out (ADR 0027, amendment of 2026-12-20): a restore runs
beside an activation of the same agent, and the refusal of a procedure never names a restore or a discard. A discard
of a working database (section 3.5, after a repoint) deploys the agent; step S18 adds it back under the lock when it
brings that case.

The server keeps each restored database in a table of its own, `restored_databases`, by the identifier of its
restore: its name, the minute, its image, its state (restoring, restored, discarding, discarded), its summary, and the
date until which Pitrus proposes to keep it. A restore's clean-up deletes the restored database it created; a discard
that started cannot be cleaned up, only resumed, since the restored database may be gone in part.

### The summary is read from the summary task's logs

The core names the task that checks the image (`check-image`) and the one that prints the summary (`summary`), and
reads the summary from its lines (`readRestoreSummary`): the tables and their rows, the settings the restored
database was started without, the settings that ran a command holding a secret, the variables left out, the
subscriptions disabled. With a platform key, the server reads the summary task's logs just before the step that
deletes the restore's last job; in manual mode, the person pastes them when they report that step done. The task
prints a first line that marks the start of the summary, then the thousand largest counted tables by their rows (a
table not counted ranks with the empty ones) and a count of the others, then the first hundred subscriptions and a
count of the others, then its warnings, and a last line that marks the end. Its output stays far under the 10 000 lines
Dokploy gives of a job's logs, and logs read from their end always hold the warnings. Logs read without the first or
the last line lost part of the summary: the screen says the summary is incomplete, rather than a wrong count or an
empty list. A failure of the task, its sort included, fails the step. The server keeps the first thousand
tables and the count of the others, never the logs. Logs that cannot be read, after three tries, do not hold the
restore back: it finishes, and its summary says that Pitrus could not read it, for the person to look at the restored
database on the platform. The settings the restored database runs with, whatever the original sets, show as
information, with the value the restored database reads, not as warnings.

### A restored database stays until the person discards it

Pitrus proposes to keep a restored database a week after its restore, a date the list shows, flags once past, and
that "Keep 7 more days" moves a week from now. Nothing is deleted at that date. Discarding asks for the restored
database's name, typed, then a passkey: the server checks the name when it plans the discard, and the shell checks it
again before the first step. In manual mode, the discard reads what the restore learnt of the restored database (its
image, its data volume) from the restore's cursor, so that the person is not asked for it again. The instruction that
creates the restored database by hand shows the start-up the restore gives it in place of the original's: its arguments
one per line, as the platform's form takes them, and its command and environment only when it has them, each on
request since the original's settings may hold a secret: without it, the person
would copy the original's start-up, the settings the restore leaves out among them.

## Consequences

- A restore that started reads what it read at its first run, even once the retention deleted it: a run that finds an
  object gone fails its download task, which says so; the window shown on the next restore no longer offers the minute.
- A restore needs the master key at its start and after 15 minutes of pause before its data is read: an administrator
  who does not hold it cannot restore, as before.
- A restored database never goes away by itself: the list of restored databases is where they show, with their date.
- The restore and discard of a database run beside the agent's other procedures: a restore during a long activation
  is possible. S18 must take the lock again for a discard that deploys the agent.
- A pasted summary is limited by the size of a request (100 kB): logs pasted in part, without the summary's first or
  last line, show as an incomplete summary.

## Alternatives considered

- **Opening the chain keys on the server, with the master key handed over for the time of the restore.** Rejected:
  the master key opens every backup of every database; a chain key opens one chain.
- **Computing the source again at each run.** Rejected: a resumed restore could read other objects, or lose its
  minute, and the plan of a procedure must not change under its cursor.
- **Deleting a restored database at the end of its week.** Rejected: Pitrus never deletes data as a side effect
  (section 3.5, AGENTS.md); the date is a proposal the list shows.
- **Keeping the restored databases in the procedures' table only.** Rejected: a restored database outlives its
  restore, and its discard and its date are its own; the table keeps one row per restored database.
