# 0014. Drive Dokploy through a generated client, wrapped tasks and owned volumes

- Status: accepted
- Date: 2026-12-19
- Amended: 2026-12-19, for the additions of ADR 0016 to the seam (place, network, settings not copied, derived names),
  the client's wait for long answers, and the copy of the two settings openapi.json does not describe
- Amended: 2026-12-19, the agent's volume at its default data path and a stop grace period of 60 s (ADR 0019; see
  "Amendment" below)
- Amended: 2026-12-20, services created one at a time on each Dokploy, each read back with the key, its identifier
  kept for a resumed step (see "Amendment of 2026-12-20" below)
- Amended: 2026-12-20, one at a time across the processes of a machine given a lock folder, for the development
  tools that run several trials at once (see "Across processes" below)
- Amended: 2026-12-20, calls that Dokploy leaves unanswered for a while tried again when that cannot do them twice,
  and a creation left unanswered looked for (see "Amendment of 2026-12-20: a Dokploy out of reach for a while" below)
- Amended: 2026-12-20, databases on a remote server: the server's name, the leftover containers looked for on the
  deleted service's server, what Dokploy does differently there, and the trials played on one (see "Amendment of
  2026-12-20: remote servers" below)
- Amended: 2026-12-21, every service of the development tools and the live tests on the server
  `PITRUS_LIVE_SERVER` names, and the trials of S27 played there (see "Amendment of 2026-12-21: every service of the
  tools on the remote server" below)
- Amended: 2026-12-21, the seam's deletions of a job and of the agent name their server, where a resumed step looks
  for what a deletion left (see "Amendment of 2026-12-21: deletions name their server" below)
- Amended: 2026-12-21, the member's rights changed under the trials' lock, and the live tests' run taking back only
  what it was given (see "Amendment of 2026-12-21: the member's rights across the trials" below)
- Amended: 2026-12-23, Dokploy v0.31.13 the supported release, what changed since v0.31.12 in what the adapter, the
  tools and the template rely on (see "Amendment of 2026-12-23: Dokploy v0.31.13"
  below)

## Context

ADR 0005 shapes the platform seam and maps each step to Dokploy v0.31.12; `packages/platform-dokploy` implements it.
Some of that mapping was left to check (response fields, the statuses of a database never deployed, whether deleting
a job with its volumes spares a database's data volume), and the implementation met facts that the prototype did not.
All below was read in Dokploy's source at v0.31.12 (commit `62552c32d3f7`, `apps/dokploy/server/api/routers/` and
`packages/server/src/`) and, where marked "verified", run on the test Dokploy with the dedicated member's key, through
the adapter's live tests (`pnpm --filter @pitrus/platform-dokploy live`).

- **openapi.json** describes the input of each of its 554 routes and no response.
- **`appName`.** `postgres.create` and `compose.create` append `-` and six random characters to the `appName` they
  are given (`buildAppName`), and neither `postgres.update` nor `compose.update` changes it afterwards
  (`updatePostgresById`, `updateCompose` drop it). It is the Docker service's name, the compose project's name and the
  host name on `dokploy-network`. Docker refuses a service name over 63 characters.
- **Statuses.** A database's `applicationStatus` is `idle` before any deployment, `running` while `postgres.deploy`
  runs, `done` once deployed, `error` if it failed. `postgres.stop` sets it back to `idle`: a database never deployed
  and a stopped one look the same.
- **`postgres.remove`** removes the Swarm service and the row, never the data volume (`removeService` ignores its
  `deleteVolumes` argument). A database deleted through Dokploy, by its screens or its API, leaves its data on the
  server.
- **`compose.delete`** deletes the row first, then runs `docker compose -p <appName> down [--volumes]` without the
  compose file, and ignores any failure of that command. Without the file, compose finds the project's resources by
  their `com.docker.compose.project` label: `--volumes` removes the volumes that compose created for this project, and
  never a volume declared `external`, nor one created by another project. Verified: a job's work volume is gone after
  `deleteVolumes: true`, and the database's data volume, mounted by the job as external, is still there and the
  database starts on what the job left.
- **A data volume does not exist before the database's first start.** `postgres.create` records a mount, and the
  Docker volume is created by the first container that mounts it. A job that declares it `external` before then fails
  (compose refuses an external volume that does not exist). The prototype declared it by `name:` without `external`:
  compose then creates it and labels it as the job's, and `compose.delete` with `deleteVolumes: true` would remove
  it, data included, as soon as no container uses it.
- **Compose's `depends_on` stops at the first failure.** `docker compose up` stops starting a project's services when
  a dependency does not complete successfully: a task independent of the failed one may never start, depending on
  timing. And `up` waits for every awaited dependency to end, which ties a deployment to the length of a restore.
- **The environment of a compose service** (`env`) is parsed by Dokploy with dotenv, which resolves its own references
  (`${{project.NAME}}`, `${{environment.NAME}}`, `${{NAME}}`), then written again for compose with `\`, `"` and every
  `$` escaped but compose's references (`${NAME}`, `${NAME:-default}`), which compose then interpolates
  (`prepareEnvironmentVariablesForFile`). Verified, by a task that compares the digest of each value it receives: a
  value written `NAME='value'` reaches the container unchanged with `$x`, `$$`, `${ `, `"`, `\`, ` #`, spaces at
  either end, `=`, a single quote, or a line break; it changes with a reference either resolves, a carriage return
  (dotenv turns it into a line break), or a single quote together with `#` or a line break (dotenv then reads the
  value unquoted, up to that character). Dokploy fails the deployment on a value that holds `${{vault.`, closed or
  not, or a line after its first that starts, once trimmed, with `enc:v1:`. A database's main password cannot hold `$`
  nor a quote (`DATABASE_PASSWORD_REGEX`).
- **Refusals.** A service that does not exist gets 404 with `Service not found` (`assertServiceInOrganization` runs
  first, then `findPostgresById` and `findComposeById` say `Postgres not found`, `Compose not found`); a service the
  key's user, a member, was not given gets 401 (`checkServiceAccess`), as does a key Dokploy refuses, wrong, expired or
  deleted. A route the release does not have gets 404 as well, with another message. `project.all` lists for a member
  only the projects, environments and services it was given. Verified, with a disposable key of the owner's, created
  then deleted.
- **Containers by name.** `docker.getContainersByAppNameMatch` with `appType: "docker-compose"` lists the containers
  of one compose project, by its label; without it, the containers whose name starts with the given text.
- **Deployments of compose services run from a queue**, in memory and by server (`in-memory-queue.ts`), behind the
  builds of the user's applications on the same server: `compose.deploy` answers once the deployment is queued, and the
  deployment's row appears when a worker takes it, minutes later at times. Deploying again runs `docker compose up -d`
  again, which starts the ended containers of a job's tasks a second time; the project's volumes stay.
- **`settings.getDokployVersion`** answers the release (`v0.31.12`) to any key, the member's included (verified); it is
  a protected procedure, which a request without a key cannot call.
- **Container logs** (`compose.readLogs`, `postgres.readLogs`) are text, each line prefixed with Docker's timestamp.
- **Networks of a database** (`resolveServiceNetworks`). A `networkSwarm` replaces every network of the Swarm service,
  even an empty one; without it, the service joins `dokploy-network` unless `detachDokployNetwork`. Verified: a
  database given `networkSwarm: []` is not reached by a job on `dokploy-network`, the running fixture is.
- **`shmSize` and `logDriverSwarm`.** `openapi.json` lists neither in the input of `postgres.update`, yet the route's
  schema takes both and stores them (verified: the owner's key sets them on the running fixture, the member's on a
  copy, and both read them back). `postgres.create` does not take them (`apiCreatePostgres` keeps the identity of the
  database). Dokploy gives a database a shared memory of its own only for a size, and a log driver only for one with a
  name; both are empty by default.
- **Long answers.** `postgres.deploy` and `postgres.stop` answer once their work is done. The `fetch` of Node.js
  (undici) gives up on an answer whose headers have not come after 300 seconds (`headersTimeout`), and on a body that
  pauses as long (`bodyTimeout`): a live run met it on `postgres.stop`, as a `TypeError` before the call's own timeout.
- **A task killed by a signal.** Verified: a script that runs `kill -KILL $$` under a wrapper ends with 137, the code
  its shell gives a child killed by `SIGKILL`, and the wrapper still prints the result line. A `sh` run as a
  container's first process ignores that signal from inside, which is why the contract of the seam accepts, for a
  killed task, any end but an exit with 0.

## Decision

### Client

- The client is generated from the `openapi.json` Dokploy publishes at the root of its repository for a release, by a
  script of the package that needs no dependency (`scripts/generate-client.ts`, run by Node.js alone):
  `pnpm --filter @pitrus/platform-dokploy generate:client <release tag> [local openapi.json]`. It writes
  `src/generated/routes.ts`, the type of the input of every route, with the release and the SHA-256 of the file it
  read; ESLint ignores it, the compiler checks it. Responses are narrowed by hand where they are read.
- The client calls only the routes the adapter lists (`ADAPTER_ROUTES`), none of `application.*`: the compiler holds
  the rule that Pitrus never touches the user's applications. The live tests, which stand for the user too, use a
  client of every route.
- The release the client was generated from is the one supported. A session reads the panel's release
  (`DokploySession.version()`) before its first call, and the interface warns when it is not supported, without
  refusing it. Pitrus holds no key between procedures (specification, section 6): the check runs when a procedure opens
  a session, not when the interface starts. The same call checks the key: a key Dokploy refuses fails the session's
  first call (`DokployKeyRefused`).
- **Absent, hidden or refused.** A database read by its reference is `gone` on a 404 that carries Dokploy's message
  for a missing service, and `hidden` on 401, once the key is checked again: if Dokploy refuses the key itself, the
  call fails. Any other 404 (a route the release lacks, a proxy) fails the call. `delete-database` is done only for a
  database that is gone; a hidden one blocks the step (`not-found`).
- Read by its name, a database the key does not list is gone only if the key still lists the environment it was in:
  the one the session read it in, or, for a new session, the one of its wipe job, which a deletion by name removes
  after the database. Otherwise the key may have lost access to its project, its environment or the database itself
  (a member's listing leaves them out): the database is hidden, and its deletion blocks. A resumed deletion whose wipe
  job is gone too, in a new session, blocks as well: the person checks in Dokploy that the database is gone.
- Errors carry the route, the HTTP status and Dokploy's message cut to 200 characters; never the key, the address of
  the panel, nor what the route was given.
- The client sends its calls through undici (a dependency at an exact version, the one Node.js bundles), with an
  `Agent` that has no `headersTimeout` nor `bodyTimeout`: each call's own timeout, an `AbortSignal`, is then the only
  limit, 30 seconds by default and the step's for a deployment.

### Names, marks and references

- A resource keeps its resource name as Dokploy's `name`, which `observe` searches. Its `appName` is the name cut to
  56 characters, so that Dokploy's suffix keeps it within 63; the host name of a restored database is therefore its
  `appName` read back, never the resource name.
- A service named after another, a database's wipe job or a job's volume helper, takes the core's derived name
  (`derivedResourceName`): `<name>--wipe`, `<name>--volume`. No name of the core holds two hyphens in a row, so none
  is ever taken for one of these. The name it is derived from holds at most 53 characters, so that the derived
  `appName`, cut to 56 characters, never comes back to that of the service it is named after, which the search for the
  containers a deletion left would take for it: a longer name is refused before anything is written. The core's
  procedures leave that room.
- Every service Pitrus creates carries the mark of Pitrus as the start of its description, `Created by Pitrus.`. A
  service with a Pitrus name and without the mark blocks the step (`name-taken`), and Pitrus deletes nothing without
  it (`not-created-by-pitrus`).
- Before the first start of a database it created, Pitrus adds `Started by Pitrus.` to its description. A database
  is `never-started` only when it carries the first mark and not the second, and `idle`; every other `idle` database
  is `stopped`, so that the data volume of a database Pitrus did not create, or one it started, is never taken for an
  empty one (`volume-not-empty`).
- In the call that gives a copy its original's settings, Pitrus adds `Settings copied by Pitrus.` to its description.
- Before it asks Dokploy to deploy a job, Pitrus adds `Deployed by Pitrus.` to the job's description; once the wipe
  job emptied a database's data volume, `Emptied by Pitrus.` to the database's.
- A file Pitrus mounts is kept by Dokploy under a name (`filePath`) that starts with `pitrus-`.
- A database's reference is `postgres:<postgresId>`, which leaves room for Dokploy's other database types. A server's
  is its `serverId`, or `dokploy-panel` for the server that runs Dokploy itself.

### Jobs

- A job is a compose service named after it, in the environment and on the server of its database. Its compose file
  starts with a comment that lists its tasks and their order, which `readJob` reads back.
- Each task runs through a wrapper, the container's first process: it waits until each task it comes after has left
  its exit code in the job's control volume, runs the task's script with `sh` only if all exited with 0, writes its own
  code there, and prints `pitrus-job-result <task> <code>` last, after a line break, since the task's last output may
  lack one. A task skipped because one before it failed prints another line, has no result, and leaves `skipped` in
  the control volume, so that the tasks after it are skipped too instead of waiting forever.
- **A task runs once**, whatever Dokploy's queue does: the control volume outlives a second `docker compose up`. A task
  that already left its code prints its line again and ends with it, without running its script; one that started
  (`<task>.started`) and never left a code, its container killed, leaves `interrupted`, prints
  `pitrus-job-interrupted <task>`, and is never run again either. The order is the wrapper's, not compose's
  `depends_on`, so that every task is started
  at once and a failure stops only the tasks after it; the deployment ends as soon as the containers are started, and
  the adapter follows the tasks.
- A task's state comes from its container (`docker.getContainersByAppNameMatch`): exited, with the code of its result
  line, or stopped without a result if that line is missing (a task killed through its wrapper, skipped, or whose
  container never started). A task whose dependency stopped without a result is reported stopped as well, since its
  wrapper would wait forever. A killed task's script is a child of the wrapper: the wrapper reports the code its shell
  gives (137 for `SIGKILL`), which the contract accepts as long as it is not 0.
- Non-secret variables are written into the compose file; secret ones go into the service's environment and the file
  reads them as `${PITRUS_<TASK>__<NAME>}`, each written `NAME='value'`. A value Dokploy would change is refused, and
  only such a value (`changedByDokploy`): a live test sends each kind of value through Dokploy and checks that the rule
  refuses exactly those that change. A value on which Dokploy fails the deployment is refused as well
  (`failsInDokploy`). `observe` and `apply` render the compose file and the environment of a job
  or of the agent before any call that writes: a value Dokploy would change, a task's name or an order the wrapper
  cannot follow fails the step before it creates anything.
- **A queued deployment.** A resumed job that carries `Deployed by Pitrus.` and has no deployment yet waits for one,
  `queueMs` (2 minutes by default), and asks again only after that. Both deployments may then run, when the queue is
  slower than the wait; the wrapper keeps the second from running any task again, and the wait only spares a useless
  `up`.
- **The data volume.** Before a job mounts the data volume of a database that never started, a helper creates it: a
  compose service named `<job>--volume` that declares the volume by name, deployed, then deleted without its volumes.
  The job then declares the volume `external`. The volume belongs to the helper's compose project, which no longer
  exists, so that no deletion with volumes ever reaches it.
- A job is deleted with `compose.delete` and `deleteVolumes: true`, which removes its work and control volumes. Since
  Dokploy ignores a failure to remove containers, the adapter checks that none is left, and fails otherwise. A step
  interrupted between the deletion and that check finds the service gone: it then looks for containers whose name
  starts with the job's `appName` and Dokploy's six characters, leaving out those of the services the key sees whose
  name extends the job's, and fails if it finds any. It looks on the panel's server only, the service's server being
  gone with it. A work volume left by a `docker compose down` that failed has no trace in the API: the last task of a
  restore should empty the work volume (S06, S10).

### Databases

- A restored database copies the original's settings listed in section 4.5 of the specification, and its file mounts,
  through `postgres.update` and `mounts.create`; `observe` compares each copied field and each file.
- Start-up settings are arguments (`args`); `configure-database` adds or removes the run of arguments it carries, and
  the files at their paths. A file of the user's mounted at a path where Pitrus mounts one blocks the step
  (`name-taken`), unless it already holds the content wanted; Pitrus updates and removes only the files it mounted,
  which it tells by their `filePath`. The engine chooses the paths of its files (S10): a path that is Pitrus's own
  never meets a file of the user's.
- `readDatabase` hands the content of every mounted file over as a `Secret`: a user's file may hold credentials, and
  a secret never reaches a log.
- The main password and the content of every mounted file read from Dokploy are `Secret`s from the moment they are
  read. Of the rest of `postgres.one`'s answer, which holds the shared variables of the project and the environment,
  the adapter keeps only the settings a restored database copies.
- **Deleting a restored database empties its data volume first**: Pitrus stops it (`postgres.stop`), runs a wipe job
  (`<database>--wipe`) on the database's image that deletes the volume's content and checks it is empty, marks the
  database `Emptied by Pitrus.`, then removes the database (`postgres.remove`) and the job, in that order for a
  database named by its name, whose wipe job tells a resumed session where it was. The wipe job declares
  the data volume as its own: compose creates the volume of a database that never started, and deleting the job with
  its volumes removes it; a volume that existed stays, empty, since Dokploy's API removes no volume of a database. A
  resumed deletion waits for a wipe job already asked for, and does not empty a database marked as emptied again. A
  wipe that fails keeps the database, so that the step can be tried again.

- A database's details say whether it joins `dokploy-network` (`onPlatformNetwork`), from its `networkSwarm` or, without
  one, its `detachDokployNetwork`: a copy takes both (`COPIED_SETTINGS`), and a job reaches a database only there.
- A copy takes the original's `shmSize` and `logDriverSwarm` with its other settings: a shared memory smaller than
  the original's fails PostgreSQL's parallel queries, and the copy must run as the original does. Both go through
  one named place of the client (`UndescribedInputs`), beyond the generated input of `postgres.update`, whose other
  inputs stay checked. The call that gives the settings also adds `Settings copied by Pitrus.` to the copy's
  description; once the mark is there, a setting of those two that the copy does not hold, read back, is one Dokploy
  did not keep, as a release that stops taking it would: the creation reports it (`notCopied`: `shared-memory-size`,
  `container-log-driver`), from `apply` and from an `observe` that finds it done, through which alone a resumed
  procedure goes, and does not ask for it again. Without the mark, a copy whose other settings are Dokploy's defaults
  would look given its settings before it is.

### The agent

- The agent is a compose service in the place it is given (`AgentDefinition.placeRef`, an `environmentId`, which a
  database's place gives: `DatabaseSummary.placeRef`), or else in the environment the adapter is given
  (`agentEnvironment`), on its server, on `dokploy-network`, with a spool volume at `/var/lib/pitrus` and
  `restart: unless-stopped`.
- An agent of that name on another server or in another environment blocks the step (`name-taken`): moving it would
  leave its spool, what it has not stored yet, behind.
- `compose.deploy` is given, as the deployment's description, `pitrus-settings <SHA-256 of the compose file and the
environment>`. `observe` asks for a redeployment unless the last successful deployment carries the digest of the
  settings wanted. The digest says nothing the environment does not already show to whoever can read it.

### Manual mode

- `describe` gives, for each step, a message key (`dokploy.<kind>`), the values to type and the files to paste: the
  compose file of a job or of the agent and its environment, which the interface shows only on request. A job
  that mounts a data volume also gives the helper's compose file, to deploy first and delete without its volumes.
- Each instruction carries every part `apply` does: starting a database gives the description to set before deploying
  it (`Created by Pitrus. Started by Pitrus.`); deleting one gives, in order, its stop, the wipe job's compose file and
  name, to deploy and check (`pitrus-job-result wipe 0`), the deletion of the job with its volumes, then that of the
  database. It needs the database's image and data volume (`missing`), as a job does, and its name: manual mode
  refuses a database named by its reference only.
- A job, the wipe job included, goes on its database's server and in its environment: the instruction gives the
  `serverId` (`server`, empty for the panel's own server; `missing` lists `server` when it is not known) and the
  database it goes next to (`nextTo`). On another server, the wipe job would empty a new volume of the same name.
- The environment of a job or of the agent is a file to paste, the very text `apply` writes, `NAME='value'` per line:
  typed without quotes, a value would be cut at `#` by dotenv. It is a secret, shown only on request, and refused as
  `apply` refuses it.

### Tests

- Unit tests cover the compose files, names and marks, the release check, the client's errors, the statuses and the
  manual instructions. The wrapper runs under a real `sh`. A Dokploy in memory behind `fetch` (`test/fake-dokploy.ts`)
  replays the seam's whole contract offline, the refused key and the hidden database, the values refused before any
  write, the user's files, the queue, and a procedure interrupted after each call that writes, resumed, which must end
  as an uninterrupted one with each job run once.
- The live tests (`pnpm --filter @pitrus/platform-dokploy live`) replay the seam's contract on the test Dokploy with
  the member's key and check that it called each route of the specification's section 4.3; plus the release check,
  the answers to a refused key and to a hidden or deleted database, the statuses of a database never deployed, the
  settings a copy takes, the values of variables Dokploy changes, and the volumes of a deleted job. They are never part
  of `pnpm check` nor of the CI. A global set-up prepares the test project and the member's access (`live:prepare`
  does only that), takes the inventory of the test Dokploy before, deletes with the owner's key whatever the tests
  left, even after a failure, takes it again after, and fails if the two differ. Every database the tests delete is
  emptied first by the wipe job. The inventory counts services, not Docker volumes, which no route lists: each run
  leaves four empty data volumes, those of the two running fixtures and of the two copies started.

## Consequences

- Each new release of Dokploy needs the client regenerated, the live tests run, and the release added to the supported
  ones. The generated file shows, by its diff, which inputs changed.
- A deleted restored database leaves an empty Docker volume per restore on the server, as do the live tests. Only an
  administrator's `settings.cleanUnusedVolumes`, which prunes every unused volume of a server, removes them; Pitrus
  does not call it.
- A restore deploys one compose service more (the volume helper) than the prototype did.
- The wrapper needs `sh`, `cat`, `mv` and `sleep` in every image a task runs on, and a user that can write to a new
  volume: the agent image (S09) must allow its user to write to the job's volumes, or its tasks run as root.
- Descriptions of services carry Pitrus's marks: a user who edits the description of a restored database makes Pitrus
  take it for one it did not create, which blocks its deletion instead of deleting something by mistake.
- `observe` reads more than it writes: listing services by name calls `project.all`, then one `*.one` per match.

## Amendment of 2026-12-19: the agent's data path and its time to stop

The agent's compose service mounts its volume at `/var/lib/pitrus-agent`, not `/var/lib/pitrus`, and waits 60 s for
it to stop (`stop_grace_period: 60s`). `/var/lib/pitrus-agent` is the agent's default data path (`PITRUS_DATA_PATH`,
ADR 0017), and the folder the agent's image creates for the user `pitrus` (ADR 0019): Docker gives a new named
volume the owner of the folder it is first mounted on, so the agent can write in it without running as root, and
without a setting to say where its data is. On `SIGTERM`, the agent writes its last index parts and its state; the
10 s Docker gives by default would cut that short when the bucket is slow.

## Amendment of 2026-12-20: one creation at a time

On the test Dokploy, two compose services created at once with the member's key left one refused to that key: `401
You don't have access to this service` on the next call. Dokploy gives a service a member creates to that member by
reading the member's list of services and writing it back, so that of two creations at once, one can be left out of
the list. The adapter now:

- creates the services of a Dokploy one at a time: a queue within the process, by Dokploy's address, shared by every
  session, through which every `postgres.create` and `compose.create` goes;
- reads each service back with the session's key right after its creation, before the next one is created;
- reports the identifier Dokploy gives the created service to the shell before it reads it back (`onCreated`, ADR
  0016), which keeps it with the procedure's progress;
- stops the gesture when Dokploy refuses that reading, with `CreatedServiceHidden`, whose message names the service
  and the remedy: the owner of Dokploy opens it to the member, or deletes it. It holds no secret.

The service exists under its Pitrus name, which the key does not see, so the step cannot find it by its name, and
`postgres.create` would not refuse a second one: Dokploy gives each creation an `appName` of its own, six random
characters added. A resumed step therefore reads first the services it created by their identifiers, which the shell
gives back to `observe`: one the key still does not see stops the step again with the same error, and nothing is
created a second time. Once the owner opened it, the step goes on with it; once the owner deleted it, the step creates
it anew. This holds where the procedure's progress outlives the process that runs it, as the server keeps it (S17):
the development tool of S11 (`apps/restore-cli`) keeps it in memory, and a run again with the same identifier is a new
procedure, which may create a second copy beside one the key does not see.

One window stays, from Dokploy's insertion of the service until the shell has written its identifier: an answer to
the creation lost after the service was made (a timeout, a connection cut), a process stopped during the call or
before the writing ends, or a writing that fails. A resumed step then looks for the service by its name alone. A
second copy needs, besides, that the first be hidden from the key, by a creation of another process or of the panel at
the same time, since those of the process wait in the queue: two rare conditions together.

The queue does not cover another process using the same key, such as a second instance of Pitrus, nor a person who
creates a service at the same time in the panel: those stay rare. The reading back sees only a loss that came before
it: a creation elsewhere that rewrites the list just after it shows only at the next call the key is refused, as a
`401` the session reports as for any service the key does not see.

### Across processes

The development tools run several trials at once on the test Dokploy (S27), each in its own process
with the member's key, and a trial runs `apps/restore-cli` as a process of its own: the queue of one process does not
see the others. `DokployPlatformOptions.creationLock` names a folder that such processes of one machine share: each
creation then also holds a lock of that folder for its Dokploy (`withFolderLock`, `dokployLockName`), from its call
until it is read back. A lock is a folder only one process can create, holding its holder's process identifier; a
holder that died leaves it, and the next taker removes it once that process is gone. The tools take the same lock
around their own creations and around each rewriting of the member's list by the owner's key
(`user.assignPermissions`), which would otherwise drop a service created meanwhile. The product leaves the option
out: one process per installation. `apps/restore-cli` takes the folder from `PITRUS_DOKPLOY_CREATION_LOCK`, and so
does the server, for the development tools only, never in the catalog template: the Pitrus server that the trial of
step S16 runs creates services with the member's key too, one at a time with the trials beside it.

A creation waits for the lock as long as the tools do, thirty minutes (`SHARED_LOCK_WAIT_MS`), longer than anything
holds it: the tools hold it around their deletions too, each bounded at fifteen minutes, as a precaution, since
whether Dokploy rewrites the member's list when a service goes is not known. A creation that waits costs a trial
less than one that fails. A taker writes a token in the lock and lets go only of a lock that holds its token; an
abandoned lock is removed by one taker at a time, the one that creates the folder `<lock>.reclaim` beside it, which
looks again before it removes anything: two takers that saw it abandoned at once never both take it. The claim
stays outside the lock's folder, since an entry created in a folder makes it younger, and a lock whose holder died
before it wrote itself down is judged by its age. A taker that removed the lock looks again at once; a lock that
cannot be removed (its folder refused to the taker, for one) fails at the deadline of the wait, as a held one does.

## Amendment of 2026-12-20: a Dokploy out of reach for a while

The proof of S27 ran two trials against the test Dokploy beside a third. Both failed on a call that Dokploy did not
answer in 30 seconds, a read (`compose.one`) and an update (`compose.update`), while the panel was busy with the
other trial's deployments. A user's Dokploy slows down the same way, during its own deployments or backups: one call
left unanswered should not fail a procedure when the next would have gone through.

- **What is tried again.** A call that gets no answer in time or no connection (status 0), or a 502, 503 or 504 from
  Dokploy or the proxy in front of it, is made again, at most four times in all, after waits of 2, 4 and 8 seconds
  (`DEFAULT_RETRIES`): every read, and the updates that set what they are given, `postgres.update`, `mounts.update`
  and `compose.update` (`RETRIED_POSTS`), which a second call after a first that took effect unseen does not change.
  Any other status, a refusal of the rule of the outbound addresses, and every other write are never tried again: a
  deployment would run twice, a stop or a deletion done once answers with an error the second time.
- **A creation left unanswered.** `postgres.create` and `compose.create` are never made again blindly: one still on
  its way would make a second service under the same name. After a passing failure, the session waits one poll and
  looks for the service by its name; one Pitrus created is taken, as if the answer had come. Not found, the creation
  fails as it came, and the step, resumed, looks first and creates then.
- **The timeout.** Each call keeps 30 seconds: a read answers in well under a second, and a Dokploy that takes longer
  is held up, which the calls made again wait out better than one long call. A procedure waits at most some two
  minutes and a quarter on a call before it fails (four calls and 14 seconds of waits).
- **The log.** Each call made again, and each creation looked for, writes a line (`console.warn` by default, or the
  `log` the platform is given) with the route, the status and Dokploy's message only, as the errors do: never the key,
  the address of the panel, nor the input.
- **Tests.** The client against a server of the test that answers late once, or never in time, and never makes again
  a creation; against answers of 502, 503 and 504, and of 500, which is not tried again. The session against the
  fake Dokploy that loses the answer of a call that took effect, or drops a call that never reached it: a lost
  creation is found and not made twice, a dropped one fails and is made when the step resumes, an update is made
  again, a read fails after its fourth call, and a deployment is never made again. The fake's interruptions that
  stand for Pitrus stopping now answer 500, which nothing tries again: they still prove that a resumed step ends as
  an uninterrupted one.

## Amendment of 2026-12-20: remote servers

S13 brings Pitrus to databases on a remote server attached to Dokploy (`serverId`). The code of Dokploy v0.31.12 was
read for it first, then the trials of S13 were played on a remote server of the test Dokploy (lock V3): see "Tried on
a remote server" at the end of this amendment.

- **What Dokploy does there.** Every action on a remote service runs over SSH, one connection per call: `docker`
  commands, Dockerode, the files of mounts and of compose services written on that server. Each server has its own
  Docker, volumes, Swarm and `dokploy-network`: nothing crosses servers but a published port. A database's jobs, a
  copy of it and the agent that backs it up therefore go on its server, which the adapter already did, from the
  database's `serverId`. `serverId` is fixed at creation (`postgres.update` and `compose.update` leave it out); the
  interface's transfer of a service to another server is a WebSocket outside the API, and only changes the
  `serverId` Pitrus reads next.
- **The server's name.** The seam gives each database the name the platform shows its server by
  (`DatabaseSummary.serverName`), absent for the platform's own server, which Dokploy shows without a name. Dokploy
  refuses `server.all` and `server.one` to a member (`withPermission("server", "read")`, which the member role lacks);
  `postgres.one` loads the server's whole row with the database (`server: true`), the token of its monitoring
  included. The adapter keeps its `name` alone, read where it reads the database, and the identifier when the row
  gives no name, so that a remote server is never shown as the panel's own. Nothing else of the row reaches a
  result, a log or a copy's settings, which take only `COPIED_SETTINGS`.
- **Containers a deletion left.** `docker.getContainersByAppNameMatch` reads the panel's Docker unless it is given a
  `serverId`, and answers an empty list, without an error, on any failure on a remote server: SSH refused, a key
  refused, Docker stopped, anything on the command's standard error (`services/docker.ts`). An empty list of a remote
  server therefore counts only once the same route, on the same server, shows `dokploy-traefik`, the container
  Dokploy's set-up runs on every server it prepares; the route lists stopped containers too (`docker ps -a`). Without
  it the check fails, closed, and says which server Dokploy did not reach, by its identifier, never its address. The
  same holds for the check right after `compose.delete`. A server whose owner removed `dokploy-traefik` fails every
  such check until it is back. The two calls are not one: a server that comes back between them passes for clean.
- **Where it looks.** The session reads the `serverId` on the service's row before deleting it, keeps it under the
  service's name until a check passes, and looks on that server only: a remote server Dokploy cannot reach does not
  stop the deletion of a job elsewhere. A session that did not delete the service no longer knows its server, which
  is gone with the service: it looks on the panel's server and on each remote server the key's user may deploy to,
  which `server.withSSHKey` lists to a member (its identifier is kept, not its address), and fails, closed, if one of
  them is out of reach; a refusal of that route leaves the panel's server alone, as before. Known limit: Pitrus's
  server opens a session per step, and the core's shell observes a step, applies it, and does not observe it again;
  there the memory never serves, and every step of deletion that finds its service gone, the first look of a resumed
  one, searches every server and waits for all of them. Only `apps/restore-cli`, one session for a whole procedure,
  and the adapter's tests use it. The remedy is to carry the server in the seam's `delete-job` and `delete-agent`
  steps, which the planners of the core would fill; it waits for the steps that change those planners (S12, S17,
  S18) to be merged.
- **Writes that report success.** `postgres.stop` returns the error of its remote command instead of raising it, and
  `postgres.remove` and `compose.delete` delete Dokploy's row even when the remote clean-up failed. The adapter
  already reads back what a step did instead of trusting the answer (a database's status, the containers of a deleted
  service). The trials met no such failure, which they cannot cause on purpose.
- **Errors that may name the server.** The adapter's errors take Dokploy's own message as it comes, on 200
  characters (`client.ts`, `errorMessage`), into `DokployError` and the log of the calls tried again. A route that
  fails over SSH may name the remote server's address in it. Known limit, left as is: an address is not a secret,
  and the adapter itself keeps nothing of the server's row but its name.
- **Images.** An image lives in the Docker that built it. In development, the agent's image is built on the remote
  server by an application whose `serverId` is that server (Dokploy builds on `buildServerId || serverId`), from the
  same drop deployment (ADR 0019); a build server needs a registry and is left out. In production the image comes
  from the public registry (S25), which each server pulls.
- **Queue.** Deployments go through an in-memory queue partitioned by server, one at a time on a remote server unless
  its owner raises `buildsConcurrency`, which a member cannot; a restart of the panel loses what waits in it, which
  the adapter's wait for a deployment that never comes (ADR 0014, jobs) already covers. `postgres.deploy` is not
  queued.
- **Access.** A member reaches the remote servers of the organization. `accessedServers` restricts them only with an
  enterprise license; `postgres.create` and `compose.create` refuse a server the member may not use.
- **Tests.** The fake Dokploy has remote servers, each with its own containers, volumes and network, and hands the
  whole server row to `postgres.one`; a remote server may be out of reach, and a route refused. The contract runs
  there on the panel's server and on a remote one; checks that removing the `serverId` of the jobs or of the copy
  fails it were made by hand. A database on a remote server is listed with its server's name and nothing else of its
  row; leftover containers are found on the remote server of a deleted job. As in Dokploy, a remote server out of
  reach answers an empty list, and each server Dokploy reaches shows its `dokploy-traefik`: a server out of reach
  does not stop the deletion of a job of the panel's server, and fails closed both the deletion of a job of its own
  and a resumed one; a remote server that answers with nothing left lets a resumed deletion end; a refusal of
  `server.withSSHKey` still looks on the panel's server. The live contract runs on a remote server when
  `PITRUS_LIVE_SERVER` names one.
- **Tried on a remote server.** On 2026-12-20, on a remote server of the test Dokploy (4 processors, 8 GiB, attached
  through Dokploy), with the test member's key:
  - `s13` activated a database of PostgreSQL 17 there, backed it up, restored it to a minute next to itself in 66 s,
    and discarded the copy after a typed confirmation, in 8 minutes in all. The agent's image was built on that
    server by an application of its own in 147 s, from the drop deployment, which Dokploy copies there over SSH.
    Replayed once the sentinel was added, it passed in 10 minutes, the restore in 62 s: the member's key sees
    `dokploy-traefik` on that server, which each check of the restore and of the discard required.
  - `receiver` and `databases` passed there in 2 minutes and 1 minute; `agent` (the end criterion of S10 without the
    restart of the server) in 30 minutes: five databases, PostgreSQL 15 to 19, through both orders of restarts, one
    abandoned, 27 heartbeats and no alert, the agent at 2.4 % of a processor on average and 92 MiB at most.
  - `restore` (the end criterion of S11) passed there in 29 minutes: eleven restores of the five versions, through a
    change of chain and in the current segment, 60 to 74 s each, and a changed object refused.
  - Each run deleted its services and emptied its folder of the bucket. The applications that built the agent's
    image there are kept, shared between runs (ADR 0019). The emptied data volumes of the test databases stay on the
    remote server, which no route of Dokploy lists or deletes, as they stay on the panel's server (ADR 0019), with
    the images Docker pulled there.
  - Not seen: how long a single call over SSH takes, and whether a deployment waited in the remote server's queue;
    the trials measure neither. The activations of the five databases followed one another a minute apart, and no
    call was tried again for a lack of answer.

## Amendment of 2026-12-21: every service of the tools on the remote server

S27 played the trials of `apps/live` on the remote server of the test Dokploy again, to make them shorter and able to
run side by side. Three services of the tools still went to the panel's server, where the agent's image built on the
remote one is not: the storage tunnel and the relay of the interface's alerts of `monitoring`, and the probe of a
job's volumes in the live contract.

- **Every service of the tools follows the server.** Every service a development tool or a live test deploys goes on
  the server `PITRUS_LIVE_SERVER` names: each of their creations of a service checks it first, and refuses the
  panel's server while the variable names another (`requireLiveServer`), so a tool that cannot follow it fails at
  its first service. A unit test of `apps/live` reads the sources of the tools and of the adapter's live tests and
  finds that check beside each creation. `capacity`, `image:agent`, `bench:agent`, `s16` and `s18` follow it;
  `reboot`, `s17`, `s22`, `large-database` and `copy-back` refuse it.
- **Tried on the remote server.** On 2026-12-21, with the test member's key:
  - before the change, `restore` passed there again in 31 minutes, `monitoring` played each of its phases in 24
    minutes, and the live contract passed, each with the three services above on the panel's server;
  - after it, `capacity` read 4 processors, 7.7 GiB of memory and 66 GiB of free disk there, enough for two trials
    at once; `restore` passed in 20 minutes, its five databases activated together; `monitoring` passed every
    phase in one run of 26 minutes, no heartbeat during the cut of the storage; the live contract passed its 14
    tests.
  - No call was tried again for a lack of answer. Each run deleted its services and emptied its folder of the
    bucket.

## Alternatives considered

- **openapi-typescript** for the client, as the prototype did: a dependency for a file the package's own script
  writes in a hundred lines, and it needs TypeScript's JavaScript API, which TypeScript 7 drops.
- **Compose's `depends_on` with `service_completed_successfully`** for the order of the tasks: a failure stops the
  start of tasks that do not depend on it, and the deployment lasts as long as the job.
- **Declaring the data volume by `name:` in the job**, without a helper: the job's project would own the volume, and
  deleting the job with its volumes would remove the restored data.
- **Deleting jobs without their volumes, and emptying the work volume by a last task** (the fallback of ADR 0005):
  leaves an empty volume per job, and a job interrupted before that task leaves decrypted backups on the server.
- **Removing the data volume of a deleted database** through a compose project that owns it: Dokploy gives no
  control over a compose project's name, so that no later service can claim the helper's volumes.
- **Telling a never-deployed database from a stopped one by its containers or its Swarm service**: no route a member
  may call shows a Swarm service, and a stopped service (scaled to 0) keeps no running container either. Not tried: a
  wrong guess there would let a job overwrite a database's data, where the marks cannot.

## Amendment of 2026-12-21: deletions name their server

The amendment of 2026-12-20 left a known limit: a step of deletion that found its service gone looked on every server
the key's user may deploy to and waited for all of them, unless its own session had deleted the service. Pitrus's
server opens a session per step, so every resumed deletion did. It is lifted now that S12, S17 and S18 are merged.

- **The seam.** `delete-job` and `delete-agent` carry `server`, the server the job or the agent runs on. The core's
  planners fill it: a job's is its database's (activation, restore, switchover, repoint, the check of a copy back),
  the agent's is its definition's. A restore's clean-up, which reads nothing of the original, takes it from what the
  restore was planned with; Pitrus's server takes the server of the agent that protects the original, by the one
  function every procedure finds it with (a server known by its name matched first, ADR 0027).
- **Where it looks.** The adapter looks for the containers a deletion left on the step's server alone, from the step,
  whether or not its session deleted the service: a remote server out of reach does not stop a deletion elsewhere,
  and the step's own server out of reach fails it, closed, as before (`dokploy-traefik`). The session's memory of
  the servers it deleted on, and the look on every server through `server.withSSHKey`, are gone; the adapter calls
  that route only to list the servers a person may pick (`listServers`).
- **Another server.** A service of the step's name on another server than the step's is not the one the step means:
  observing the deletion blocks it (`name-taken`), and applying it deletes nothing. A job's run does the same when a
  job of its name is on another server than its database's. Manual mode names the server of a deletion.
- **A job's containers.** Reading a job's report also needs its server's Docker: a remote server out of reach, whose
  list Dokploy answers empty, no longer reads as a job whose containers are gone, which would have reported its tasks
  stopped without a result; the step fails, closed, and resumes once the server answers.
- **Steps that already knew their server.** `stop-database`, `start-database` and every `run-job`, the repoint's
  jobs and the check of a copy back among them, name a database, whose server Dokploy gives: a resumed one finds it
  from the database, without the session.
- **Tests.** The contract checks that a deletion naming another server is blocked, for a job and for the agent. The
  adapter's tests resume each deletion in a new session: leftovers found on the step's remote server, a remote server
  out of reach that does not stop a deletion on the panel's server and does not call `server.withSSHKey`, the step's
  server out of reach that fails closed and then ends once it answers, a job of the step's name on another server
  neither deleted nor taken for the job. Removing the server from each planner, from the clean-up of Pitrus's server,
  or from the adapter's look and checks fails them.
- **Tried on a remote server.** On 2026-12-21, `s13` passed again on the remote server of the test Dokploy, in
  9 minutes: the agent's image built there in 136 s, a restore to a minute in 58 s whose jobs were deleted by steps
  naming that server, and the copy discarded, with no job, copy or object of the bucket left.

## Amendment of 2026-12-21: the member's rights across the trials

On the remote server, S27 ran the live tests beside the trial `restore` of `apps/live`. The live tests read the
member's services as they started, and wrote that list back at their end: the services `restore` had given the member
meanwhile were taken from it, and each of its restores failed, its key no longer seeing its databases.

- **One lock for the rights.** `user.assignPermissions` replaces the member's lists whole, and Dokploy rewrites the
  member's list of services at each creation with its key. Every read, change and write of the member's rights, and
  every creation with the member's key, of the live tests as of the trials of `apps/live`, goes under the same lock
  of the machine: the folder `pitrus-live/locks` of the git folder common to every checkout (`withFolderLock`, named
  after the Dokploy), held only while it lasts.
- **A run takes back only what it was given.** At their end, the live tests read the member's rights again under the
  lock, and take from it the services it did not have before the run and that no longer exist: those the run created
  and deleted. Every service that still exists stays, another trial's grant made meanwhile among them. The run takes
  no right away from the member, so it has none to give back. The trials of `apps/live` already did so.
- **Tests.** A unit test of the live tests plays a run against a fake Dokploy: a grant of another trial made during
  the run stays after its clean-up, the run's own is taken back, and each write is made while the lock is held. With
  the list written back from the run's start, it fails.

## Amendment of 2026-12-23: Dokploy v0.31.13

Dokploy v0.31.13 was released on 2026-12-19 (revision `3a4b5aeb9249`). Pitrus supports it, and only it:
`SUPPORTED_DOKPLOY_RELEASES` takes the release the client is generated from, so v0.31.12 leaves the list, and Pitrus
warns on it as on any release it does not support. The code of both tags was read wherever the adapter, the tools of
`apps/live` and the catalog template rely on it.

The test Dokploy was moved to v0.31.13 by its own updater on 2026-12-23, its 83 services kept. Tried there: the
contract and the adapter's own checks (`live`, its 14 tests), then, on 2026-12-24, Pitrus installed from its template
and a database of each version, 15 to 19, protected, restored to a minute and its rows counted (`journeys`, its
phases up to `restore`). Not tried on v0.31.13, and proven on v0.31.12 only: the switchovers, the alert and the
deactivation, the large database, the long chain, and a remote server, none being attached to the test Dokploy.

- **The client.** The `openapi.json` of v0.31.13 is the same, byte for byte, as v0.31.12's: Dokploy did not generate
  it again for the release. The generated client changes only in its header (`GENERATED_FROM`), and what follows was
  read in the code of the routers, not in that description.
- **The routes the adapter calls.** `postgres.*`, `mounts.*`, `deployment.allByCompose`,
  `docker.getContainersByAppNameMatch`, `project.all`, `server.withSSHKey` and `settings.getDokployVersion` read the
  same. Of `compose.*`, `create`, `deploy`, `delete` and `readLogs` read the same; `one` adds Azure DevOps to the
  sources its access check knows, and `update` refuses a Git repository newly chosen that the organization excludes
  (`assertRepositorySourceAllowed`), which a service of a raw compose file, as Pitrus deploys, never meets. The
  environment of a database is still read with dotenv 16.4.5, as the adapter reads it.
- **The server's row.** `postgres.one` and `compose.one` still give the whole row of a database's server, which now
  holds the settings of Dokploy's new monitoring agent and its token (`agentConfig`, in place of `metricsConfig`).
  The adapter still keeps only the server's name; the fake Dokploy holds the new row, so the test that no secret of a
  server reaches what a session lists still means something. `server.one` and `server.all` now leave those settings
  out: `s13` reads the token and the address it searches Pitrus's outputs for from the row `postgres.one` gives with
  its database.
- **The routes the tools call.** `environment.one`, `domain.*`, `swarm.getContainerStats`, `project.create`,
  `user.*` (rights and keys), `application.create`, `saveBuildType`, `dropDeployment` and `deploy`, and
  `compose.import`, `stop` and `start` read the same. `application.delete` now refuses an application whose build is
  running: `clean` deletes a build only once it has ended, and the clean-up of a run stopped during a build fails on
  it until the build ends. Six routes are gone (`application.readAppMonitoring`, `notification.receiveNotification`,
  `server.getServerMetrics`, `settings.cleanMonitoring`, `user.getContainerMetrics`, `user.getMetricsToken`) and
  others came (Azure DevOps, the exclusion of Git repositories, the monitoring agent's settings and metrics): none is
  one Pitrus or its tools call.
- **The restore check the site cites.** `assertBackupFileInService` (`apps/dokploy/server/api/routers/backup.ts`)
  reads the same, now at lines 656 to 679, and `getPostgresRestoreCommand` is still at line 14 of
  `packages/server/src/utils/restore/utils.ts`: the site's comparison cites them at v0.31.13.
- **The bound of a compose service** ([ADR 0040](0040-give-a-restore-s-lists-through-the-repository.md)). Dokploy now
  writes the domains of a compose service into its file directly (`writeDomainsToCompose`: a file written on the
  panel, written over SSH on a remote server), no longer by an `echo` of that file in base64 in the command that
  deploys the service, beside its environment. The file is still carried in base64 as one argument of a command of
  its own (`getCreateComposeFileCommand`), and the environment in another (`getCreateEnvFileCommand`): they are now
  bounded apart, at about 95 KB each, where v0.31.12 bounded them together. The adapter's bound of 80,000 bytes for
  both together holds, stricter than it needs to be.
- **The data folder of a database.** `getMountPath` became `getPostgresDataPath`
  (`packages/server/src/utils/databases/mount-path.ts`). From PostgreSQL 18, Dokploy now mounts the data volume of
  the PostGIS (`postgis/postgis`), pgvector (`pgvector/pgvector`) and TimescaleDB (`timescale/timescaledb`) images on
  `/var/lib/postgresql/<version>/docker`, as it does for `postgres:<version>`. v0.31.12 mounted them on
  `/var/lib/postgresql/data` at any version, above the folder their image gives `PGDATA` from 18, so that such a
  database kept its data outside its volume unless its `PGDATA` was set inside it. Dokploy derives the folder once,
  when it creates a database, and never moves it. A restore creates the restored database, which gets the folder of
  the release that creates it, while the restore job mounts the data volume on the original's folder (`dataPath`)
  and the restored start-up is checked against it. For an original on one of these three images from 18 (read in
  the code, not tried):
  - created on v0.31.13, both have the same folder, and nothing changes;
  - created on v0.31.12 with its image's `PGDATA`, the restore job fills the volume at its root, where the restored
    database, mounted on that `PGDATA`, now finds it: on v0.31.12, it started on an empty folder and the restore
    refused it;
  - created on v0.31.12 with a `PGDATA` set inside `/var/lib/postgresql/data`, the restore job fills that folder in
    the volume, but the restored database, mounted elsewhere, starts on an empty folder outside it: `FINISH_RESTORE`
    finds another system identifier and refuses, the original untouched. Such a restore fails, closed, until the
    restored database gets its original's folder (`mounts.update` on its data volume before its first start, which
    Dokploy writes to the volume's row only), a change of the seam's copy left to a later step.

  The official image, the only one the trials run on Dokploy, keeps its folder.

- **Remote servers.** Setting a server up now deploys Dokploy's new monitoring agent, the Swarm service
  `dokploy-agent`, in place of `dokploy-monitoring`. The container by which the adapter tells that a server answers
  (`dokploy-traefik`) is unchanged.
- **The template.** The processors of `packages/server/src/templates/`, `compose.import`, `compose.deployTemplate`
  and `templateDomainInput` read the same, with the same `toml` (5.0.1) and `yaml` (2.8.3), and Traefik is still
  3.8.0: `catalog/dokploy/README.md` pins its rules to v0.31.13.
- **Tests.** The fake Dokploy holds the server's row of v0.31.13, the unit tests of the release support v0.31.13 and
  no longer v0.31.12, and the live tests expect `v0.31.13`.
