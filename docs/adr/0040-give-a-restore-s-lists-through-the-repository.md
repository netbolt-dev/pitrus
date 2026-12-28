# 0040. Give a restore's lists through the repository, and refuse a service Dokploy cannot deploy

- Status: accepted
- Date: 2026-12-21
- Amended: 2026-12-21, inputs a rule of the bucket expired before an interrupted restore resumed, written again or
  refused clearly, and the inputs a key may not delete shown as left (see "Amendment of 2026-12-21" below)
- Amended: 2026-12-28, a file of several objects, for a segment uploaded in pieces (see "Amendment of 2026-12-28" below)

## Context

The second part of the copy-back trial of S12 (ADR 0029) restored the large database to a later minute, and the job
that fills the copy failed twice the same way: its deployment ended in `error` with an empty log, and none of its
tasks ran. The job then carried the restore's lists as files of its compose file (ADR 0021, "The restore job"): the
objects to download, about 280 bytes of JSON each, and the segments of the reconstruction. The chain held 476 objects
since its full backup, which made a compose file of about 159 KB.

A trial on the test Dokploy (Dokploy v0.31.12) deployed compose files of growing size, one large `configs` entry each,
with the member's key: 61,627 and 92,347 bytes deployed; 97,467, 99,515, 102,587 and 153,787 bytes ended in `error`
with an empty log. Two restores of a small database written with 500 and 2,000 switches of segment passed, but the
agent packs near-empty segments, and they read only 172 and 160 objects. The threshold of the old design was about
280 objects: some 4.4 GB of log since the last full backup.

The source of Dokploy v0.31.12 explains the limit:

- `packages/server/src/services/compose.ts` (`deployCompose`, lines 255 to 318) builds two commands and runs each with
  `execAsync` (the panel) or `execAsyncRemote` (a remote server). The first ends with `getCreateComposeFileCommand`
  (`packages/server/src/utils/providers/raw.ts`, line 6), which writes the raw compose file by
  `echo "<base64>" | base64 -d > docker-compose.yml`. The second is `getBuildComposeCommand`
  (`packages/server/src/utils/builders/compose.ts`, line 20): it writes the file again, rewritten with the domains by
  `writeDomainsToCompose` (`packages/server/src/utils/docker/domain.ts`, lines 121 to 138: `stringify` with
  `lineWidth: 1000`, then `echo "<base64>" | base64 -d`), and the environment by `getCreateEnvFileCommand` (line 256:
  the service's `env` with the project's and the environment's variables, `echo "<base64>" | base64 -d > .env`),
  then runs `docker compose up`.
- `packages/server/src/utils/process/execAsync.ts`: `execAsync` is Node's `child_process.exec` (line 27), which runs
  `/bin/sh -c <command>`; `execAsyncRemote` (line 178) runs the command through ssh2's `conn.exec` (line 196), which
  the remote sshd hands to a shell's `-c` as well.

So each command is one argument of a shell, which Linux bounds at 131,072 bytes (`MAX_ARG_STRLEN`). Past it `execve`
fails with `E2BIG` before the shell starts: no line reaches the deployment's log, and no container runs. Base64
makes 92,347 bytes 123,132, under the bound with the rest of the command; 97,467 bytes make 129,956, over it. The
same holds on the panel and on a remote server. Dokploy's other bound, the body of a request (10 MiB), is far away.

## Decision

### The restore's inputs, an object of the repository

- A restore writes its inputs to the repository before it creates anything, at `restores/<restore>/inputs`
  (`restoreInputsKey`), `<restore>` the identifier of its procedure: JSON in UTF-8,
  `{ "format": 1, "type": "restore-inputs", "objects": [...], "files": [...] }`. `objects` are the objects the fetch
  task downloads, each with its file name in the work volume, its key, size, digest and the chain whose key encrypts
  it. `files` are the engine's files, each a name at the top of the work volume and a content.
- The engine gives the lists that grow with the chain as `RestorePlan.workFiles`, never as files of a task. The
  PostgreSQL engine writes `restore-backups` and `restore-segments`, which the reconstruction reads through
  `PITRUS_BACKUPS_FILE` and `PITRUS_SEGMENTS_FILE` under its work path. A name is lower-case letters, digits and
  hyphens, as the objects' files, and shares no name with an object's file.
- The job's definition carries only the inputs' key, size and digest (`PITRUS_RESTORE_INPUTS_KEY`,
  `PITRUS_RESTORE_INPUTS_SIZE`, `PITRUS_RESTORE_INPUTS_DIGEST`). `pitrus-agent restore-fetch` reads the object whole,
  256 MiB at most: its size before a byte is read, its digest at its end, and it refuses any other content before it
  parses it. It then checks every object and file, writes each file under a temporary name and renames it, and
  downloads the objects as before.
- The core computes the inputs when it plans, from the engine's plan for the original's address: the lists depend on
  the chain, not on the copy's host. When the job is built with the copy's host, the core computes them again and
  fails if they differ from those it wrote. The bytes are fixed, key order included, so a resumed procedure writes the
  same object again.
- The inputs are neither encrypted nor signed. They hold no secret: object keys, sizes and digests, chain
  identifiers, file names and the list of segments with their timelines and positions, all of which the repository's
  keys and indexes already show to whoever can list the bucket. The digest the job's definition carries is what the
  fetch task trusts: Dokploy keeps that definition behind its API, and whoever may write to the bucket can change the
  object but not the digest, so a change is refused before anything is downloaded. A signature would add a key the
  restore does not otherwise need, and `apps/restore-cli` has none.
- The inputs are written with `put` alone, which a key that may only write can do (S19). Once the jobs that read them
  are deleted, the restore deletes them (`remove-inputs`, in its clean-up too). A deletion the storage refuses to the
  key (`AccessDeniedError`, which the S3 adapter raises on `403 AccessDenied`) leaves the object, and the step is
  skipped with a note; any other failure fails the step. What stays expires by a rule of the guide,
  `pitrus-restore-inputs`, on the folder `restores/` without a tag: current versions after seven days
  (`RESTORE_INPUTS_DAYS`), others after the guide's delay for versions no longer current. The review leaves rules under
  `restores/` out, as those under `interface/`: they take no chain.
- `restores/` is outside the format of the chains, as `interface/`: the verification of the repository does not list
  it, and an agent cannot be named `restores`.

### A guard in the Dokploy adapter

Before it creates or updates a compose service, the adapter refuses one whose file and environment weigh more than
80,000 bytes together, in UTF-8 (`MAX_COMPOSE_BYTES`), with a message that gives the size and the limit and quotes
neither. It holds for every compose service the adapter deploys: jobs, the agent and the volume helpers. Base64 makes
80,000 bytes about 106,700, which leaves some 24,000 bytes of the bound for the rest of the commands, the file's
rewriting with the domains and the project's variables. Databases are not compose services, and are not concerned.
The largest jobs today weigh 27,793 bytes (the check of a copy back) and 20,674 bytes (the copy back).

## Consequences

- A restore's job no longer grows with its chain: a restore of any length deploys, on the panel as on a remote
  server. The fetch task holds the inputs in memory, about 300 bytes an object, and refuses more than 256 MiB: some
  800,000 objects.
- A job that would not deploy fails at once, with its size, rather than as a deployment in `error` with an empty log.
  A future job that grows with a database must give its lists another way, as this one does.
- The repository holds one more object a restore, for a few seconds when the key may delete, for seven days at most
  with the guide's rules otherwise. The review does not require the rule of the inputs: a bucket without it keeps the
  inputs of every restore whose key may not delete, a few kilobytes to a few megabytes each, until someone deletes
  them.
- The fake engine and the fake platform play the inputs as the real ones do: the core's tests prove that the job
  carries only their key, size and digest, that a change in the repository blocks the fill, and that a refused
  deletion leaves them while another error fails.
- The integration of the agent proves the download of 450 objects through the S3 adapter against Garage, and the
  refusal of inputs changed in the bucket; the PostgreSQL engine's suites give the reconstruction its lists in the
  work volume.

## Alternatives considered

- **Several fill jobs, each with part of the list.** Each would still be bounded, the reconstruction needs the whole
  list of segments in one place, and the jobs would multiply with the chain.
- **The lists in variables.** A kernel caps a variable at 128 KiB and an environment at 2 MiB, and Dokploy writes the
  environment by the same base64 command as the compose file: the same bound.
- **A compressed list in the compose file.** It moves the threshold without removing it; Dokploy does not decompress.
- **The fetch task reads the chains' indexes and chooses the objects itself.** It would need the certification key's
  public half and the core's choice of source, which belongs to the core; the restore would no longer be the plan the
  person confirmed.
- **Signed inputs.** See above: the digest the job carries already refuses any change, without a new key.
- **Raise the bound in Dokploy.** It is the kernel's, and Pitrus does not change Dokploy.

## Amendment of 2026-12-21: inputs gone before a restore resumes

A restore interrupted between the writing of its inputs and the job that reads them may resume after the rule of the
bucket expired them (`pitrus-restore-inputs`, seven days): the job would then fail in its fetch task, as for inputs
changed, with no word of the cause.

- **The step that reads them checks them first.** A step of a plan names the objects of the repository its job reads
  (`reads`): the fill, or the open job of an engine that reloads a started copy. Before the step deploys its job, or
  asks the person to, the shell looks for each object. One gone is written again from the content the plan gives:
  the restore's plan always has it, and the bytes are fixed, so the object is the one the job's digest names. A plan
  that cannot give it again stops the procedure on `input-gone`, which the interface explains without naming a
  platform; the plan of a clean-up has no inputs, but never builds a job. A job already done is not looked at again:
  its step is found done before any check.
- **Inputs left are shown as left.** A deletion the storage refuses to the key now marks its step as `left` in the
  procedure's progress, and the interface names the step "Restore inputs left for the bucket to expire" instead of
  "removed".
- **Tests.** The core's tests stop a restore once its inputs are written, delete them, and resume it in both access
  modes: they are written again and the copy filled; without their content, the restore stops on `input-gone` and
  nothing is downloaded. The server's tests show the step left when the bucket refuses the deletion.

## Amendment of 2026-12-28: a file of several objects

A segment uploaded in pieces ([ADR 0060](0060-upload-the-current-segment-in-pieces.md)) is several objects that make
one file of the work volume. In the inputs, the objects of one file follow each other, and each one after the first
carries `"append": true`; no other object names a file twice. The fetch task checks and decrypts them in their order
into the file being written, which takes its name only once the last one is verified to its end. A file already under
its name is whole, and an interrupted run fetches all its objects again.
