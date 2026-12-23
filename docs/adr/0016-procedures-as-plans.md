# 0016. Plan each procedure in the core, and carry it out from a lasting cursor

- Status: accepted
- Date: 2026-12-19
- Amended: 2026-12-19, the Dokploy adapter copies `shmSize` and `logDriverSwarm` (see "Amendment" below)
- Amended: 2026-12-19, an abandoned database stays in the agent's settings until it is released (see the second
  amendment below)
- Amended: 2026-12-19, `restoredStartup` is required, given by the PostgreSQL engine (see the third amendment below)
- Amended: 2026-12-20, the shell keeps what a step created as soon as it is created (see the fourth amendment below)

## Context

Section 4.3 of the specification lists the administration procedures: install an agent and set its settings,
activate a database, restore next to the original, copy back, repoint, deactivate, discard, and, from section 6, delete
backups. Each is a list of steps; with a key (sealed or disposable) Pitrus carries out each one through the platform's
API, in manual mode it shows each one to the person. Section 4.8 asks for the core to compute the plan of a procedure
without side effects, and for a shell to carry it out. The platform seam (ADR 0005) already shapes one step: an intent
the platform observes, applies or describes; it left to this decision the plan that orders them, the steps for the
person, and the cursor of the steps finished. The engine seam (ADR 0006) gives the tasks of the jobs and the check of
the settings in effect, whose exit code is an answer.

Forces:

- every step first observes what is already done, so that a procedure interrupted anywhere resumes or is cleaned up;
  a finished step may observe differently once later steps ran, so the shell observes only the current step;
- a step of a restore cannot be written before the platform gave the host name of the copy (Dokploy adds a random
  suffix to it, ADR 0014);
- the person's applications are never touched; a destructive procedure carries its typed confirmation;
- the core runs in the browser too (ADR 0007): no module nor type of Node.js, effects through ports.

What came up while writing it, from the review of S08 and the orchestrator's decision of 19/12/2026:

- a setting passed at start-up (`-c archive_command=...`) overrides the configuration files a restore neutralizes, so a
  copy must not take the original's start-up as it is;
- a database detached from the platform's network gives a detached copy, out of reach of the last tasks of a restore;
- after a repoint the restored database is the one the applications use;
- a start the platform reports done may still fail;
- the adapter derives names of its own (`-volume`, `-wipe` in S08) that could meet a name of the core;
- the platform may not copy some running settings (Dokploy: `shmSize`, the log driver), which must not be lost silently;
- the agent's service needs a place on the platform (a project and environment on Dokploy), which the seam lacked.

## Decision

### A plan is data, computed by the core

- `packages/core/src/procedures`: one planner per procedure (`installAgentPlan`, `configureAgentPlan`, `activatePlan`,
  `deactivatePlan`, `restorePlan`, `copyBackPlan`, `repointPlan`, `discardPlan`, `deleteBackupsPlan`), each a pure
  function of what the caller read or the person entered (the database's details, its main password included, the
  restore source and chain keys, the agent's next definition). A plan (`Plan`) holds the steps, the clean-up steps, the
  notices the person accepts first, the typed confirmation of a destructive procedure with its warnings,
  what the shell knows before the first step, and marks it leaves.
- A step (`PlanStep`) is one of:
  - **platform**: a `PlatformStep` of ADR 0005, or a deferred one, written from what the shell knows once earlier steps
    gave the facts it needs (`DeferredPlatformStep`: the jobs of a restore, written with the copy's host name);
  - **person**: what the person does to their applications (stop them, restart them, point them at another database
    and redeploy them), shown by the interface, confirmed by the person;
  - **storage**: an operation of Pitrus on the repository, in every access mode, since Pitrus holds its own storage
    keys: write an object once (the agent's certificate; another content under the key blocks it), delete objects in
    order (a deletion of backups), take back an object the procedure wrote (`take-back-object`: deleted only if it
    still holds what was written and nothing else lies under its prefix);
  - **agent**: a wait until the agent's state, read from the repository, says it reports, tracks a database, or
    abandoned it. The shell does not poll: the procedure returns `waiting`, and runs again later from there. It is how
    manual mode, too, follows the agent.
- **A check** is a job whose task's exit code answers (0 yes, another code no), every other task of the job having to
  succeed; a step may run only when an earlier check gave an answer (`when`), and a check may need an answer to go on
  (`expect`, else `unexpected-answer`). Activation checks the settings in effect before anything: when they are, the
  restart is skipped, and the warning of it with it; the configuration always runs, and observes as done when nothing
  is missing, since settings in effect but gone from the platform's configuration would be lost at the next restart.
  It checks them again after the restart.
- **Notices**: those of the plan (`Plan.notices`) are accepted before anything. A step may carry its own
  (`PlanStep.notices`), asked only when the step is carried out: the shell stops before it (`unconfirmed`, with the
  step and its notices) until the person accepted them. Activation's restart carries the notice `restart`, so an
  activation that finds its settings in effect warns of nothing.
- **Every job first waits for its database to answer** (the engine's `waitUntilReady`, as a task the others come after),
  so that a start or a restart the platform reports done but that failed blocks the procedure there (`job-failed`).
- Names: `procedureResourceName(id, purpose, detail)` derives `pitrus-<purpose>-<procedure>-<detail>` from a procedure
  identifier of at most 20 lower-case letters and digits, without a hyphen, so that the identifier never runs into the
  detail after it (`pitrus-restore-abc-fill` is the job `fill` of `abc`, never the copy of a procedure `abc-fill`), and
  leaves `DERIVED_NAME_ROOM` (10) characters for a name the adapter derives
  with `derivedResourceName(name, word)`, `<name>--<word>`: a name of the core never holds two hyphens in a row, so the
  two never meet.

### The shell keeps a lasting cursor

- `runProcedure(plan, context)` reads the procedure's progress from a `ProgressStore` (the interface keeps it in its
  database), and goes on from the step after the last finished one: it observes it, applies what remains, records it
  as finished with its outcome and answer, and writes the progress before the next step. The progress holds no secret,
  and the facts it learnt (`known`: a created database's reference, volumes, host, image), so that it is stored as it
  is. An error of a port (an interruption) propagates; the progress keeps every step finished before it.
- Nothing runs until the person accepted the notices and typed the expected confirmation (`unconfirmed`); the
  progress records it, so a resumed procedure does not ask again.
- `cleanUpProcedure(plan, context)` runs the plan's clean-up steps for a procedure stopped before its end, each
  observed first, so that it runs from anywhere and again after an interruption of its own: it deletes the jobs, the
  restored copy of an unfinished restore, the service of an agent not installed yet and its certificate when the agent
  wrote nothing next to it, and reminds the person to restart the applications a copy back stopped. What only another
  procedure or the person can undo (a restart, a copy back, settings in effect) has no clean-up step: such a procedure
  resumes to its end, then a deactivation or a discard undoes it.
- The progress's status is written `cleaning-up` before the first clean-up step: a procedure whose clean-up started is
  never resumed, only cleaned up again. A progress that holds every step of the plan is finished whatever its status
  says (the write of `finished` may have been interrupted), and a finished procedure is never cleaned up: a complete,
  open restored database is not deleted without the confirmation of a discard.
- **Access**: with a key, the shell observes and applies through the `PlatformSession`. In manual mode, it shows the
  platform's instruction to the person (`Person.apply`), asks first for any fact the instruction lacks
  (`Person.tell`), and records what the person reports: the values the instruction asks for, the answer of a check, a
  job that failed, which blocks the procedure. The shell tells the person which step may already be done in part
  (`resumed`: the step the procedure stopped in, or a clean-up step), and a job's instruction says how to see whether
  it already ran; running it again repeats no finished task.
  `describeProcedure` renders the same steps as instructions without side effects; a secret stays a `Secret`. The shell's
  events (`onEvent`) carry step identifiers and states only.
- A refusal to plan is a `ProcedureRefusedError` with a code the interface translates: unsupported version, a chain
  of another engine, a detached database, an engine that cannot give a copy's start-up or cannot read the original's,
  a missing chain key, an unknown main password, a working database the agent still tracks.

### Each procedure

| Procedure       | Steps                                                                                                                                                                              | Clean-up                                             |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| install-agent   | write the certificate once; deploy the agent; wait until it reports                                                                                                                | delete its service; take back its certificate        |
| configure-agent | deploy the agent with its new settings                                                                                                                                             | none                                                 |
| activate        | check before; configure; restart, unless in effect, after warning; check after (yes needed); activation job; deploy the agent with the database; wait until it tracks the database | delete the three jobs                                |
| deactivate      | deploy the agent without the database; wait until it abandoned it (its slot released); if asked, remove settings and files, restart, check after (no needed)                       | delete the check job                                 |
| restore         | create the copy with the start-up the engine gives; job before the first start (download, reconstruct), deleted; start; job after (wait, finish, summary), deleted                 | delete both jobs and the copy                        |
| copy-back       | the person stops the applications; copy-back job once both databases answer, deleted; the person restarts them; deploy the agent with the directive of a full backup               | delete the job; the person restarts the applications |
| repoint         | the person points the applications at the copy and redeploys them; deploy the agent; wait until it tracks the copy and abandoned the original                                      | none                                                 |
| discard         | for a working database, deploy the agent without it and wait until it abandoned it; delete the copy                                                                                | none                                                 |
| delete-backups  | delete each chain's objects in the order the retention gives                                                                                                                       | none                                                 |

An engine that reloads a started database (ADR 0006) starts the empty copy first, then runs one job that downloads,
loads, replays and takes the summary. The task that downloads, checks against the index and decrypts is the agent
program's command `pitrus-agent restore-fetch` (S09, S11), given the objects as JSON (file, key, size, digest, chain),
the chain keys as one secret JSON variable, and the storage variables the caller gives. A restore never omits a segment
by its change times: it reads every segment of the source (ADR 0010).

Destructive procedures and their confirmation: copy back and repoint (the original's name; warnings: writes after the
target lost, writes during the check lost unless the applications were stopped, a copy back that is not atomic, the
original abandoned), discard (the copy's name; for a working database, the warning that the applications use it), and
deletion of backups asked by the person or added by a change of settings (the database's name; the chains and the
window lost). The deletions of the retention policy the person chose run without asking (ADR 0010). A repoint marks
the copy as the working database (`ProcedureMarks.workingDatabase`); discarding it then makes the agent abandon it
first, and is refused without the agent's next definition.

### Additions to the seams, and what changes in them

Additions are optional, so that the adapters written before still compile. What changes the existing, on purpose, is
listed after them.

- Platform (`seams/platform.ts`):
  - `create-database` takes an optional `startup`, the start-up settings the copy is created with in place of the
    original's; a restore always gives it.
  - `DatabaseDetails.onPlatformNetwork?`: whether the database joins the platform's network. A restore and an
    activation refuse a database that does not.
  - `PlaceRef`, `placeRef()`, `DatabaseSummary.placeRef?` and `AgentDefinition.placeRef?`: where the agent's service is
    put, a reference the adapter gives and reads back (S08 had an adapter option, `agentEnvironment`).
  - `StepOutcome.notCopied?`, of the closed list `NotCopiedSetting` (`shared-memory-size`, `container-log-driver`): the
    running settings a created database could not be given, which the shell gathers in the progress for the person.
- Engine (`seams/engine.ts`): `restoredStartup?(original)`, the copy's start-up from the original's as the platform
  reports it, the settings that run commands neutralized; `UnreadableStartupError` when the engine cannot read it,
  such as a command of the user's own, never copied as it is. Optional until S11 gives it for PostgreSQL; a restore
  refuses an engine without it.
- Log capture (`seams/engine.ts`, asked by S07, settled by the orchestrator against S07's capture):
  - A capture starts from a position, or without one from the lineage the database follows, and gives in order only
    segments of that lineage, never of an earlier or a later one; what it holds of an earlier lineage may be dropped.
  - A segment may be given again from the same start: the current one as it grows, or the same bytes with a later
    `changes.end` on a quiet database; and the segment that holds the position a capture starts from, which that
    capture may give again from its start, but never in a version that ends at or before the position.
  - A version given again replaces the one before. When it proves no later `changes.end`, or carries no `changes`, as
    S07's engine gives a longer version after a restart, the one before's `changes.end` still holds, since its log is
    still there. The index keeps the latest `changes.end` of the versions of a segment it lists (`IndexedSegment`), and
    the restore window, which reads it, never goes back.
  - The iteration ends only when the capture stops. When the database leaves the lineage, the capture fails: with
    `LineageEndedError`, a neutral error of the core naming the lineage, when it can tell; with another error otherwise,
    as at a restart of the database, which is how a database of the platform changes lineage. A capture started again
    from a position of an ended lineage gives what remains of it, then fails with `LineageEndedError`.
  - So the agent (S09) always sees the end of a lineage: it starts a failed capture again from the end of the last
    segment it stored, and starts on a new lineage only once it closed the chain of the previous one.
- Values (`seams/values.ts`): `derivedResourceName` and `DERIVED_NAME_ROOM`.
- Repository (`repository/layout.ts`): `agentPrefix`, the folder of an agent's objects.
- Contracts (`testing/contract.ts`): `ContractCheck.skipped?(subject)`, why a check does not apply to a subject, which
  a runner reports as skipped (`it.skipIf`); the check itself then passes without checking anything.
- Fakes and contracts:
  - The fake engine keeps the log of the lineages its databases left, gives a capture started from one of them its
    rest then a `LineageEndedError`, and, as options, fails a running capture at once with another error when its
    lineage ends (`endsLineageWith: "failure"`) and gives the segment a capture starts in again, longer, without
    `changes` (`resumesWithoutChangeTimes`), so that S09 tests the agent against both. It also neutralizes its settings `on-archive` and
    `on-restore` and refuses an item that is not a setting.
  - The engine contract checks that a capture never ends unless stopped; that a segment stays readable while the
    database writes more, until the next one is asked for; when the subject gives samples, that a copy keeps no
    setting that runs a command and that an unreadable start-up is refused; and catches a check of continuity that
    accepts a gap. Its last check runs on a separate database the subject gives (`lineageEnd`, with `leaveLineage()`):
    the running capture fails, whatever the error; a capture started again from the last segment received gives the
    rest of the lineage, without a gap, never the segment it started in ending at or before where it started, and with
    the change written before its end, then a `LineageEndedError` naming it; a capture of the new lineage gives only
    segments of it.
  - The fake platform creates a copy with the start-up it is given, reports what it could not copy, keeps the network
    and the place, hands `pitrus-agent` lines to a handler of the test, calls a test's hook before each part of a
    step, and throws `FakeScriptError` on a line of a script it does not read instead of exiting with 127.
- What changes the existing, on purpose:
  - `LogCapture.segments` now says that a segment's content stays readable only until the next is asked for, a new
    constraint on whoever reads a capture and a freedom for whoever writes one. No reader exists yet (S09 starts
    after), so nothing breaks; without it, an engine would have to keep every segment it gave for as long as the agent
    might read it.
  - The fake engine fails a capture whose lineage ended instead of ending it, and the fake platform throws on a script
    line it does not read instead of exiting with 127, or 0 for a `pitrus-fake` line without an engine: the seam says
    an iteration ends only when stopped, and a fake that accepts what the real adapter would refuse hides mistakes.
  - The engine contract's subject gains `lineageEnd`, optional, so that S07's suite, merged first, still compiles; S07
    then gives it and makes it required, a one-line change in `engine-contract.ts`. Done: `lineageEnd` is required
    since S07 gave it.

## Consequences

- The interface (S15, S16) stores one progress per procedure and calls `runProcedure` again to resume, after a
  `waiting` result or an interruption; it shows `describeProcedure` in manual mode and the warnings of the confirmation.
- A procedure re-planned after a change of its inputs may no longer follow its stored progress: the shell refuses it
  rather than observe a step out of order. The inputs must be kept with the progress, or read again unchanged.
- An interruption right after a restart was applied, before the cursor was written, restarts the database a second
  time: a second short outage, never lost data (ADR 0005).
- S11 implements `restoredStartup` for PostgreSQL and in the Dokploy adapter (`postgres.create` then the copied
  `command` and `args` replaced by the given start-up, in `apply` and in `observe`, or the copy always looks still to
  configure), and gives the engine contract its samples. The adapter reports `command` in a database's `startup`, or
  refuses one that is not empty: today it reads only `args`, so a command of the user's own never reaches the engine,
  and the copied settings would carry a `command` holding `-c archive_command=...` into the copy. The message of an
  `UnreadableStartupError` reaches the person through `ProcedureRefusedError`: it never quotes the start-up's items,
  which may hold a secret. S07 throws the core's `LineageEndedError` (replacing its own class) when a capture
  started again in an ended timeline reaches its end, gives only segments of the lineage of its position, and gives
  the contract `lineageEnd` on a database of its own, then makes it required.
- What the Dokploy adapter (S08) does after this step, each with its check in the platform contract, which this step
  leaves out so that the adapter keeps passing it:
  - **Place**: `DatabaseSummary.placeRef` from the `environmentId` it already reads; `AgentDefinition.placeRef` as the
    `environmentId` of `compose.create`. Its `agentEnvironment` option goes, or stays only as a fallback. Check: a
    deployed agent is in the place it was given, and a database's details give its place.
  - **Network**: `onPlatformNetwork` from `detachDokployNetwork`, and from `networkSwarm`, once the test Dokploy shows
    whether a `networkSwarm` without `dokploy-network` detaches the database. Always filled: absent, the core signals
    nothing and plans as for an attached database.
  - **Settings not copied**: `notCopied` from `shmSize` and `logDriverSwarm` when the original's differ from the
    default, in the outcome of `apply` and in that of an `observe` that finds the creation done, since a resumed
    procedure goes only through the latter. Check: both give the same list.
  - **Derived names**: its wipe job and volume helper named `derivedResourceName(name, "wipe")` and
    `derivedResourceName(name, "volume")` instead of `-wipe` and `-volume`. Its `appNameFor`, which cuts at 56
    characters a name that may have 63, finds resources by `name` and is not affected.
  - **Start-up**: `create-database` creates the copy with the `startup` it is given (check: the copy's details give it
    back), with S11's work above.
- S09 reads each segment to its end and stores it before asking for the next, lists a version given again as the
  new upload of its segment, starts a failed capture again from the end of the last segment it stored, and closes the chain of a
  lineage on `LineageEndedError` before starting a new one.
- The interface generates procedure identifiers without hyphens, shows a step's notices when `runProcedure` stops
  before it, and keeps a procedure's `cleaning-up` progress so that it offers only to clean it up again.
- S09 implements `pitrus-agent restore-fetch` and an agent state that lists exactly the databases the agent tracks,
  removing one only once it released its slot: the waits of activation, deactivation, repoint and discard rely on it.
- An agent waiting step reads the latest verified state: a state written before the redeployment may still list an
  abandoned database, which only delays the procedure.

## Amendment of 2026-12-19: the adapter copies the shared memory and the log driver

The decision above took `shmSize` and `logDriverSwarm` for settings no route of Dokploy v0.31.12 sets. The test
Dokploy shows otherwise: `postgres.update` takes and keeps both, though `openapi.json` does not describe them. The
Dokploy adapter therefore copies them with the other settings, since a copy must run as its original does (a smaller
shared memory fails PostgreSQL's parallel queries). `StepOutcome.notCopied` and `NotCopiedSetting` stay as they are:
the adapter reports there a setting the copy does not hold once given it, as with a release of Dokploy that stops
taking one (ADR 0014). The contract's subject says which settings of `existing` the platform cannot copy: none on
Dokploy, where the check of `notCopied` sees an empty list.

## Amendment of 2026-12-19: an abandoned database stays in the agent's settings until it is released

The table above deploys the agent without the database it abandons (deactivate, repoint, discard), and waits until its
state no longer lists it. The agent cannot release what a database holds for it once the database is gone from its
settings: it no longer knows how to reach it, and the database would keep its log for an agent that never comes back.
The procedures therefore deploy the agent with the database marked abandoned in its settings, not removed
(`AgentChange`), and the step `until: "abandoned"` is reached once the agent's state lists the database as `released`
(ADR 0008), or no longer lists it. The agent releases the database, closes its chains, then says so in its state (ADR
0017). The interface removes the database from the agent's settings only once its chains are deleted.

## Amendment of 2026-12-19: `restoredStartup` is required

S11 gives `restoredStartup` for PostgreSQL (ADR 0021): the seam requires it of every engine, and the restore no longer
refuses an engine without it (the refusal `engine-cannot-start-copies` is gone). The engine contract checks it on
samples of start-ups each engine's tests give.

## Amendment of 2026-12-20: the shell keeps what a step created

A step observes what is done by the names it gives, but a platform may create a resource that the key then does not
see (on Dokploy, a creation that another one at the same time left out of the member's list, ADR 0014): a resumed
step would then find nothing by its name and create a second resource beside the first. The platform session reports
each resource it creates, by a reference of the platform's own that the core does not read, as soon as the platform
answered (`apply(step, observed, onCreated)`); the shell writes it into the procedure's progress
(`ProcedureProgress.created`, by step) before the step goes on, and gives it back to the step's next observation
(`observe(step, created)`). The platform reads those resources first: one the key does not see stops the step again,
and nothing is created twice. The field is optional, so a progress written before it is read as it was.

## Amendment of 2026-12-20: the repoint gives the copy its working settings

The repoint is no longer one person step and two agent waits: it checks and prepares the copy, has the agent abandon
the original, stops the original if the person chose so (the platform step `stop-database`), restarts the copy with
the settings the restore kept off and sets its replication password for its new identifier, then has the agent track
it (ADR 0036). Its clean-up deletes its jobs, and is offered only before the agent abandons the original.

## Alternatives considered

- **The plan as an interpreter of instructions (a small language with branches).** One condition (a check's answer)
  covers every procedure of section 4.3; a language would be one more thing to verify.
- **Build the whole plan once the platform gave every fact.** The steps that create those facts belong to the plan
  too; deferred steps keep one plan from the first step to the last, rendered the same in manual mode.
- **Poll the agent's state inside the shell.** A procedure would hold a request open for as long as an agent takes to
  redeploy; returning `waiting` lets the interface resume it, in the same way in manual mode.
- **Copy the original's start-up and rely on the restore to neutralize the files.** A setting passed at start-up
  overrides them: a copy of a database started with `-c archive_command=...` would run the original's command.
- **Clean up by undoing every step** (removing settings, restarting): it needs a decision and an outage the person did
  not ask for; deactivation is that procedure.
- **Refuse to discard a working database.** It may be what the person wants once another copy took over; the agent
  abandons it first and the confirmation warns of it.
