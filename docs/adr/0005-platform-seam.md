# 0005. Shape the platform seam as steps the platform observes, applies or describes

- Status: accepted
- Date: 2026-12-19
- Amended: 2026-12-21, a blocked observation may name the resource in cause (see "Amendment" below)

## Context

The platform seam hides from the core the self-hosted platform that runs the databases (specification, section 4.8).
v1 has one implementation, Dokploy; Coolify is the next candidate. Before the interface is written, section 4.8
asks for an exercise on paper: confront the seam with Coolify, so that it is not cut to the shape of Dokploy alone.

What the seam must carry comes from the procedures of section 4.3 and the restore of section 4.2:

- every step of a procedure first checks what is already done, so that an interrupted procedure resumes or cleans up;
- a step is an intent, which the platform turns into API calls with a key (sealed or disposable), or into
  instructions a person applies by hand (manual mode, section 6);
- no step ever touches an application: what the user does to their applications is a step for the person.

Sources:

- **Dokploy v0.31.12** (commit `62552c32d3f7`): what the prototype (`prototype/`) did on a test instance, recorded in
  section 5.5 of the specification, and its `openapi.json`. "Verified" below means run there.
- **Coolify v4.7.12** (tag of 2026-12-17, commit `214ea5795b3b3069391d53863ff44b925b469def`), read in its source and
  not run. `C:` below stands for `https://github.com/coollabsio/coolify/blob/v4.7.12/`. "Inferred" means read in the
  code but not tried.

Findings on Coolify that shape the seam:

- **Settings of a database have no argument list.** `PATCH /databases/{uuid}` takes the image, limits, credentials
  and one configuration file per engine (`postgres_conf`, `mysql_conf`, `mariadb_conf`, `mongo_conf`, base64), but no
  extra start-up arguments (`C:app/Http/Controllers/Api/DatabasesController.php`, `$allowedFields`, lines 654 and 744
  to 872). The start command is fixed: for PostgreSQL `postgres`, or `postgres -c config_file=/etc/postgresql/postgresql.conf`
  when `postgres_conf` is set, and that file then replaces the whole configuration
  (`C:app/Actions/Database/StartPostgresql.php`). The MySQL and MariaDB file is mounted at
  `/etc/mysql/conf.d/custom-config.cnf` (`C:app/Actions/Database/StartMysql.php`, `StartMariadb.php`), the MongoDB
  one at `/etc/mongo/mongod.conf` with `mongod --config` (`C:app/Actions/Database/StartMongodb.php`). Dokploy, by
  contrast, takes start-up arguments for every engine (`postgres.update`, `mysql.update`, `mariadb.update`,
  `mongo.update`, field `args`).
- **Some settings are applied but not exposed.** `custom_docker_run_options` (shared memory, ulimits, capabilities)
  shapes the container at start (`C:bootstrap/helpers/docker.php`), but the API refuses it on update and no route sets
  it: the adapter reports it instead of copying it, as Dokploy's adapter does for `shmSize` and the log driver
  (section 4.5).
- **Files can be mounted.** `POST /databases/{uuid}/storages` with `type: file`, `content` and `mount_path`
  (`C:routes/api.php`, lines 376 to 379), as `mounts.create` with `type: file` in Dokploy. Neither takes an owner or a
  mode for the file (Coolify: `create_storage`, around line 4528 of `DatabasesController.php`; Dokploy:
  `mounts.create` in `openapi.json`, fields `content`, `filePath`, `hostPath`, `mountPath`, `serviceId`,
  `serviceType`, `type`, `volumeName`).
- **Restarts and deletions are queued.** `POST /databases/{uuid}/start`, `stop`, `restart` and `DELETE
/databases/{uuid}` or `/services/{uuid}` return a message only ("Database deletion request queued."); progress is
  read by polling `GET /databases/{uuid}` or `GET /services/{uuid}` (`DatabasesController.php`, around lines 3005
  and 3587 to 3830; `C:app/Http/Controllers/Api/ServicesController.php`, around line 1127). In Dokploy,
  `postgres.deploy` answers once the database is deployed, and `compose.deploy` goes through a queue followed with
  `deployment.allByCompose`.
- **A database can be created without starting it**: `POST /databases/postgresql` (and `mysql`, `mariadb`,
  `mongodb`) starts it only with `instant_deploy: true`, false by default (same file, around line 2354). But its data
  volumes (`postgres-data-<uuid>`, `mysql-data-<uuid>`, `mariadb-data-<uuid>`, and two for MongoDB,
  `mongodb-db-<uuid>` and `mongodb-configdb-<uuid>`; `booted()` in `C:app/Models/StandalonePostgresql.php` and its
  siblings) exist only as rows until the first start, which creates them with `docker compose up`. In Dokploy,
  `postgres.create` creates the volume at once, and a job that declares it by name fills it (verified); the path it
  mounts depends on the image name, and in v0.31.12 only `postgres:<version>` is recognized (`getMountPath`, section
  5.5). Filling a Coolify volume before the first start needs another route, inferred: the job creates its own volume,
  and `PATCH /databases/{uuid}/storages` renames the database's data storage to it.
- **Jobs are services.** `POST /services` takes a name, a raw compose file (`docker_compose_raw`, base64),
  `connect_to_docker_network` and `instant_deploy`; `GET /services/{uuid}` gives the state of each container, `GET
/services/{uuid}/logs?sub_service_name=` the logs of one, `DELETE /services/{uuid}?delete_volumes=false` removes it
  with its variables (`ServicesController.php`, around lines 461 and 1024). Coolify keeps the state of a container,
  not its exit code. A volume declared `external: true` is used as written and never deleted with the service; other
  named volumes are renamed `<service uuid>_<name>` (`C:bootstrap/helpers/parsers.php`). A one-shot container needs
  `restart: "no"`, the default being `unless-stopped`.
- **Network.** A database joins its destination's network only (`coolify` by default), under its uuid as host name;
  a service reaches it with `connect_to_docker_network: true` (`C:app/Actions/Service/StartService.php`). Dokploy's
  equivalent is `dokploy-network`, the database's `appName` being its host name.
- **Access keys.** A Coolify token carries abilities (`read`, `read:sensitive`, `deploy`, `write`, `delete`, `root`;
  `C:app/Enums/AccessLevel.php`, where `write` includes `deploy`, `read:sensitive` and `read`) and can be limited to
  projects, environments or resources (`C:app/Enums/AccessScope.php`, `C:app/Services/Access/AccessResolver.php`),
  with an optional expiry of 7 to 365 days. A limited token is refused `/servers` and `/destinations`
  (`C:app/Http/Middleware/ApiAbility.php`). Tokens are created in the web interface only, like a Dokploy member's key.
  Both platforms thus offer a key limited to some services, which the sealed-key and disposable-key modes need.
- **Coolify has no point-in-time restore of its own**: its backups are scheduled dumps run inside the database's
  container (`C:app/Jobs/DatabaseBackupJob.php`).

## Decision

### Shape of the seam

- The core defines the steps of a procedure as data: a closed union of intents, `PlatformStep`, each with what it
  needs and nothing of a given platform. The plan of a procedure (S06) is a list of them, interleaved with steps for
  the person and checks by the engine (ADR 0006).
- The port is split in two, because manual mode has no key:
  - `Platform`, without credentials: `describe(step)` returns the manual instructions for a step, computed without
    side effects; `capabilities` says how the platform carries database settings (below).
  - `PlatformSession`, which `Platform.open(apiKey)` returns for a platform API key: the queries, plus
    `observe(step)` and `apply(step, observed)`.
- `observe(step)` reads the platform and returns one of the following. It is meant for the step a procedure is at:
  the shell keeps a lasting record of the steps it finished (its cursor, S06) and observes only the current one,
  since a step already finished may observe differently once later steps ran (a job deleted after it ran is no longer
  done; a restore job observed again after the start of its database is blocked).
  - `done`, with what the step produced (the reference of a created database, the name of its data volume);
  - `pending`, with what remains to do: everything, or the part an interrupted `apply` left (a database created but
    whose settings are not copied yet), as codes from a closed list (`StepPart`: `create`, `copy-settings`,
    `copy-files`, `files`, `settings`, `restart`, `start`, `deploy`, `run`, `redeploy`, `delete`), which the interface
    translates;
  - `blocked`, with the reason, from a closed list: `name-taken` (a resource with the step's name that Pitrus did
    not create), `volume-not-empty` (a job would write into a data volume that already holds data), `not-found`
    (what the step works on is gone), `job-failed` (a task of the job exited with another code than 0, or stopped
    without reporting), `not-created-by-pitrus` (deleting a database Pitrus did not create). For a job that ran,
    the observation carries its report, so that a task's exit code is an answer the plan reads, not only a failure:
    a check of the settings that exits with 1 says they are not in effect;
  - `unknown`: the platform cannot tell; the shell relies on the next check, or asks the person.
- `apply(step, observed)` takes the observation it follows (the type `Applicable`: `pending` or `unknown`). After
  `pending` it does only the parts listed as remaining; after `unknown`, the whole step. It returns what the step
  produced, makes no decision of its own, and is never called after `done` or `blocked`.
- **A step that creates carries the name of what it creates.** The core gives each resource Pitrus creates a
  deterministic name, `pitrus-<purpose>-<owner>[-<detail>]` (`resourceName`), derived from its own identifiers, which it
  records before the first step: for instance `pitrus-restore-<procedure ID>` for a restored database,
  `pitrus-restore-<procedure ID>-job` for its job, `pitrus-agent-<agent ID>` for an agent. The detail tells apart the
  jobs of one procedure that do the same thing at two moments: `pitrus-activation-<procedure ID>-check-before` and
  `-check-after` for the checks of the settings before and after the restart. Lower-case letters, digits
  and hyphens, at most 63 characters: a host name label (RFC 1123), which every platform accepts as a service name and
  as a host name on its network. The adapter sets that name on the platform (Dokploy: `name` and `appName`; Coolify:
  `name`), with a mark that Pitrus created it (its description), and `observe` finds the resource by that name. An
  interruption between the creation and the recording of its reference thus finds the resource again instead of creating
  a second one.
- References to a database or a server are opaque values the adapter gives and reads back (`DatabaseRef`,
  `ServerRef`); the core stores them next to its own identifiers. A step names a database by its reference, or, for
  one Pitrus created, by its name (`DatabaseHandle`), so that a step after an interrupted creation needs no reference
  recorded. Jobs and the agent's service are known by their name only; data volumes by the name the platform gives.
- Queued platform operations (a Coolify restart or deletion, a Dokploy compose deployment) are followed inside the
  adapter: `apply` returns when the platform has finished, or fails with a timeout.

### Operations

Queries of `PlatformSession`:

| Operation                                                                                                                                                                                                                           | Dokploy v0.31.12 (verified)                                                                                                                                                                                    | Coolify v4.7.12 (read)                                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `listDatabases`: the databases the key sees, with engine, image, server and place (project, environment)                                                                                                                            | `project.all`, `environment.one`, then `postgres.one` (`prototype/src/lib/prototype.ts`)                                                                                                                       | `GET /databases`, filtered by the token's scopes                                       |
| `readDatabase`: image, main user and password, start-up settings as the channel stores them (the user's own included), files mounted, data volumes and where the container mounts them, server, internal host name and port, status | `postgres.one` (password included for a member; section 5.5; the data volume and its `mountPath` among `mounts`, `prototype/src/04-restore.ts`); `mysql.one`, `mariadb.one`, `mongo.one` for the other engines | `GET /databases/{uuid}`, `/storages`, `/envs`; password with `read:sensitive` only     |
| `readDatabaseLogs`                                                                                                                                                                                                                  | `postgres.readLogs`                                                                                                                                                                                            | `GET /databases/{uuid}/logs` (`read:sensitive`; refused when the container is stopped) |
| `readJob`: the state of each task of a job (waiting, running, exited with its code, stopped without a result)                                                                                                                       | `deployment.allByCompose`, `docker.getContainersByAppNameMatch` (state and `Exited (n)`) (`waitForExit`, `prototype/src/lib/prototype.ts`)                                                                     | `GET /services/{uuid}` (state only), then the result line of each task's logs          |
| `readJobLogs`: the last lines of a task's logs                                                                                                                                                                                      | `compose.readLogs`                                                                                                                                                                                             | `GET /services/{uuid}/logs?sub_service_name=`                                          |

Steps (`PlatformStep`, named by their `kind`), each observed, applied or described:

| Step                 | What it means                                                                                                                                                                                                                | Dokploy v0.31.12 (verified)                                                                                                                                                                                         | Coolify v4.7.12 (read, not run)                                                                                                                                                                                                                                                        |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `configure-database` | make a database carry the files and the start-up settings an engine asks for, or remove them; takes effect at the next restart                                                                                               | `mounts.create` (type `file`) and `postgres.update` (`args`), removal by `mounts.remove` and `postgres.update` (`prototype/src/02-prepare-sources.ts`)                                                              | file storages (`POST`/`DELETE /databases/{uuid}/storages`, type `file`); settings written into the engine's configuration file (`PATCH /databases/{uuid}`, `postgres_conf` and its siblings), since there are no arguments                                                             |
| `restart-database`   | restart a database so that new settings take effect, after the person was warned                                                                                                                                             | `postgres.deploy`, which answers once deployed                                                                                                                                                                      | `POST /databases/{uuid}/restart`, queued; poll `status`                                                                                                                                                                                                                                |
| `create-database`    | create a database under its given name next to another one: same server and place, same image, user and password, its running settings and file mounts copied (section 4.5), not started                                     | `postgres.create` (with `serverId`), `postgres.update`, `mounts.create`; the data volume exists at once (`prototype/src/04-restore.ts`)                                                                             | `POST /databases/postgresql` with `name`, `instant_deploy: false`, `server_uuid` and `destination_uuid` of the original, then `PATCH` and file storages; `custom_docker_run_options` reported, not copied; the data volumes are created at the first start only (inferred route above) |
| `start-database`     | start a created database for the first time                                                                                                                                                                                  | `postgres.deploy`                                                                                                                                                                                                   | `POST /databases/{uuid}/start`, queued; poll `status`                                                                                                                                                                                                                                  |
| `run-job`            | deploy a job under its given name: containers on the agent image or the database image, their scripts, their variables (secrets among them), a database's data volume mounted, and the platform's network to reach databases | `compose.create`, `compose.update` (raw compose file with `configs`), `compose.deploy`, followed by `deployment.allByCompose` (`deployCompose`, `prototype/src/lib/prototype.ts`); the data volume declared by name | `POST /services` with `name`, the compose file, `connect_to_docker_network: true`, `instant_deploy: true`; `restart: "no"`; the data volume declared `external: true`                                                                                                                  |
| `delete-job`         | delete a job with its variables and its work volume, never a database's data volume                                                                                                                                          | `compose.delete` with `deleteVolumes: true`, the data volume being declared `external` in the compose file (to verify, see below)                                                                                   | `DELETE /services/{uuid}?delete_volumes=true`, the data volume `external`; queued; poll until gone (to verify)                                                                                                                                                                         |
| `deploy-agent`       | create or update the agent's service, under its given name, on a server with its settings, and redeploy it                                                                                                                   | `compose.create`, `compose.update`, `compose.deploy`, with `serverId` on a remote server                                                                                                                            | `POST /services` or `PATCH /services/{uuid}`, then `POST /services/{uuid}/restart`                                                                                                                                                                                                     |
| `delete-agent`       | delete the agent's service, once it tracks no database                                                                                                                                                                       | `compose.delete`                                                                                                                                                                                                    | `DELETE /services/{uuid}`, queued; poll until gone                                                                                                                                                                                                                                     |
| `delete-database`    | delete a restored database and its data volumes                                                                                                                                                                              | `postgres.remove`                                                                                                                                                                                                   | `DELETE /databases/{uuid}` with its volumes, queued; poll until gone                                                                                                                                                                                                                   |

Steps for the person (stop the applications that write to a database, change their connection settings, restart
them) are not platform steps: they concern applications, which Pitrus never touches, so the plan (S06) holds them
as its own steps, worded by the interface without any platform's screens.

### Choices the exercise forced

- **Database settings are neutral, their channel is the platform's.** The engine states what a database needs as
  settings (name and value) and files (path and content); the step carries them as such. The platform says in
  `capabilities` whether it passes settings as start-up arguments (Dokploy) or as a configuration file (Coolify), and
  the engine renders them in that form, through the core, which keeps the two adapters apart. A platform that writes
  a configuration file merges Pitrus's settings into the user's own file, between markers, and removes only those.
- **The data volume is the platform's business.** `create-database` returns a database whose data volumes a job can
  mount before its first start: Dokploy has them at once, Coolify needs the adapter to arrange it. The core and the
  engine only say "mount the data volume of this database in this job".
- **What is stored is observed by the platform, what is in effect by the engine.** `observe` of `configure-database`
  reads the settings and files the platform holds for the database. No platform tells whether the running database
  already uses them, so `observe` of `restart-database` is `unknown`, and the plan follows the restart with the engine's
  `checkSettings` (ADR 0006). A resumed procedure runs that check first: settings already in effect skip both the
  configuration and the restart. Running a restart twice after an interruption costs a second short outage, never data.
- **A job reports its own result.** Its tasks are wrapped so that each prints, as its last log line, a marker with
  its name and exit code (`pitrus-job-result <task> <code>`). `readJob` reads the exit code from the platform where
  it has one (Dokploy), and from that marker otherwise (Coolify), and a task that stopped without the marker failed.
  The restore job also writes its progress to the repository, which is how manual mode follows it.
- **Jobs are generic, their content is the engine's.** A job is a list of containers, each on the agent image or on
  a database's image, with a script, variables marked secret or not, an optional data volume, an optional work
  volume, the network, and an order between them. Dokploy and Coolify both render it as a compose file, with its
  scripts in `configs` (section 5.5).
- **A job has a work volume of its own.** Its tasks on the agent image download, check and decrypt; its tasks on the
  database image read what they left: they share no folder but a volume. The job declares a named volume in its
  compose file, which its tasks mount at their `workPath`, and `delete-job` deletes it with the job. The data volume
  of a database is declared `external`, which `docker compose down --volumes` never removes; whether Dokploy's
  `compose.delete` with `deleteVolumes: true` and Coolify's `delete_volumes=true` go through it is not verified (S08
  checks it on the test Dokploy before any restore). If either removes an external volume too, the job keeps
  `deleteVolumes: false` and a last task of the job empties its work volume instead.
- **The settings are observed as the platform stores them.** `configure-database` carries the settings rendered for
  the platform's channel, and `readDatabase` returns what the platform stores in that form, the user's own settings
  included: an adapter compares arguments or configuration lines, never parses an engine's syntax.
- **Nothing in the seam acts on an application.**

### Manual mode

`describe(step, known)` returns the same intent as instructions: for `configure-database` the file to mount and the
arguments or configuration lines to add, for `run-job` the compose file to paste into a new service with its
variables, and so on. Without a key, Pitrus does not learn what the platform gives back, such as the name of a data
volume a job must mount, the image or the host name of a database. A described step therefore asks the person for
values (`asks`, the fields of what `apply` returns: for `create-database`, the database, its data volumes, its host
name and its image), with where to read them on the platform's screens; the shell records what the person enters as
it records what `apply` returns, and hands it to the later steps as `known` (`KnownDatabases`, by the database's
reference or name). An instruction that still lacks a fact says so (`missing`), and the shell asks for it first.
A secret, whether a variable or a file such as a key file, is a `Secret` in the instruction: the interface shows it
only on request and never logs it. In manual mode `observe` has no session: the shell follows the progress through
the repository (the agent's state, a job's report) or asks the person (S06).

### How each platform observes

| What `observe` reads                                                    | Dokploy v0.31.12                                                                                                                                                                                                   | Coolify v4.7.12 (read, not run)                                                                                                                                                    |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a database by its name, and the mark of Pitrus                          | `project.all`, then each environment's `postgres` (and `mysql`, `mariadb`, `mongo`) with `name`, `appName` and `description`                                                                                       | `GET /databases`, its `name` and `description`                                                                                                                                     |
| a job or the agent by its name, and the mark                            | the same lists, their `compose` entries, with `name`, `appName` and `description`                                                                                                                                  | `GET /services`, its `name` and `description`                                                                                                                                      |
| `configure-database`: settings and files stored                         | `postgres.one`: `command` and `args`, `mounts` of type `file`                                                                                                                                                      | `GET /databases/{uuid}`: the engine's configuration field (`postgres_conf` and its siblings); `/storages`                                                                          |
| `start-database`, and whether a volume holds data (`volume-not-empty`)  | `postgres.one`: `applicationStatus` (`done` once deployed, as the prototype read; its value before any deployment, to check); a volume that a job of Pitrus filled is known by that job                            | `GET /databases/{uuid}`: `status`; a database never started has no volume yet (ADR above)                                                                                          |
| `run-job`: each task's state and code                                   | `docker.getContainersByAppNameMatch` (`Exited (n)`) and `deployment.allByCompose`                                                                                                                                  | `GET /services/{uuid}` and the result line of each task's logs                                                                                                                     |
| `deploy-agent`: settings stored, and whether the running agent has them | `compose.one`: `env` and `composeFile`; the last of `deployment.allByCompose`, `done`, whose `description` carries the digest of the settings that `compose.deploy` was given (it takes `title` and `description`) | `GET /services/{uuid}`, `/envs`; whether a restart carries a description is unknown: the agent's state in the repository reports the digest of its settings, which the shell reads |
| deletions                                                               | the resource is no longer in the lists                                                                                                                                                                             | the same, once the queued deletion is done                                                                                                                                         |

On Dokploy, the routes and fields are those of its `openapi.json` at v0.31.12 and of the prototype; the response
fields of `postgres.one` and of `deployment.allByCompose` are those the prototype read, the others to be checked by
S08. On Coolify, all is read from its code, nothing run.

### In code

- `packages/core/src/seams/platform.ts`: `Platform`, `PlatformSession`, `PlatformStep` with the nine kinds above,
  `Observation`, `Applicable`, `StepPart`, `BlockReason`, `StepOutcome`, `ManualInstruction`, `KnownDatabases` and
  `PlatformCapabilities`.
  `seams/jobs.ts`: `JobTask` and `reportedExitCode`, which reads a task's result line. `seams/values.ts`:
  `resourceName`, and `Secret`, the type of a key or a secret variable, which shows as `[secret]` in a string, in
  JSON and in a Node.js inspection.
- `@pitrus/core/testing`: `FakePlatform`, in memory, applies each step by parts and can stop after any number of
  them (`interruptAfter`). It reads a task's script in the small subset of the POSIX shell the contract uses, keeps
  the files of data volumes and work volumes, and, linked to the fake engine, makes a database's stored settings take
  effect in it at each start, so that the engine's check of the settings answers. Its tests stop every step of a
  procedure that uses all nine kinds at each of its parts (15 interruptions), resume by observing then applying what
  remains, and reach the state of an uninterrupted run; one resumes an activation whose check finds the settings in
  effect, and skips the configuration and the restart.
- `platformContract` holds the checks a real adapter runs in its own tests, against the platform (S08):
  - every kind of step described, with what the shell knows, without a secret, saying what it lacks;
  - the database the key sees listed and read, with its logs;
  - the deletion of a database Pitrus did not create blocked, and a creation under the Pitrus name of a foreign
    database blocked (`name-taken`);
  - a copy created with the settings and files of the original, found again by its name, filled by a job before its
    first start, started on what the job left (a second job checks it), refused a second filling
    (`volume-not-empty`), restarted, then deleted, the original put back;
  - a job whose tasks, listed out of order, run in the order of their dependencies through the work volume, with
    their exit codes, a task after a failed one never run, a killed task without a result, and the result line last
    in the logs;
  - the agent deployed, redeployed when its settings change, then deleted.
    A check creates only names that carry a word unique to its run, and deletes what it created. Faults injected in the
    fake (a copy without its settings or files, tasks run regardless of their order, a killed task reported, no
    redeployment, a start that empties the volume, no `name-taken`, no `volume-not-empty`) each fail a check.

## Consequences

- A second platform needs an adapter and a `capabilities` value, not a change of the core: Coolify maps to every
  operation above, with three differences the seam absorbs (settings in a file, data volumes created at first start,
  no exit code for a job).
- The adapter for Coolify carries the riskiest part: filling a data volume before the first start by renaming the
  database's storage is inferred from the code and untested. If it fails, the fallback starts the database once with
  an empty volume, stops it, and lets a job empty and refill the volume: that needs a `stop-database` step (Coolify
  `POST /databases/{uuid}/stop`, Dokploy `postgres.stop`), which the seam gains only if the fallback is used. The
  restore of an engine that reloads a started database (ADR 0006) needs neither.
- A configuration file written by Pitrus on Coolify replaces the whole PostgreSQL configuration when the user had
  none (`config_file=`): the engine must then give a complete file, not only its own lines. To check when Coolify is
  implemented.
- Names are part of the contract: two procedures cannot create the same resource, and a resource with Pitrus's name
  but without its mark blocks the step instead of being taken over.
- `observe` makes every adapter read before it writes: more API calls per procedure, in exchange for procedures that
  resume.
- Keys: both platforms give a key limited to some services. On Coolify the least a token needs is `write` (which
  includes `deploy`, `read:sensitive` and `read`: create, configure, restart, read a password and logs) and `delete`
  (discard a restored database, delete a job). Neither platform creates a key through its API, so the screens explain
  how to create it.

## Alternatives considered

- **Split the steps that create into smaller steps**, each observable (create, then copy the settings, then mount the
  files). Each part would still create or change something that has to be found again after an interruption: the
  name is needed anyway, and once it exists, one step that reports what remains is simpler to plan and to show.
- **One method per operation, with no step type** (`createDatabase(...)`, `restart(...)`). Simpler to call, but the
  manual instructions, the observation and the call would be three unrelated methods per operation, and the plan of a
  procedure could not be data computed by the core and rendered by the shell.
- **The platform computes the plan of a procedure.** The order of the steps of a procedure is the same on every
  platform; leaving it to the adapter would duplicate it and its tests in each.
- **Start-up arguments in the seam.** Exactly Dokploy's model, which Coolify does not have.
- **A port per resource (databases, jobs, agent).** More interfaces to fake and to version for the same steps; one
  port with a closed union of steps keeps the change of an operation to one place.

## Amendment of 2026-12-21: a blocked observation names the resource in cause

The page of a blocked procedure says why it is blocked, and the person then looks for what blocks it on the platform:
the reason alone (`name-taken`, `volume-not-empty`) leaves them to guess which service or volume. A `blocked`
observation therefore carries, when the adapter knows it, an optional `resource`: the resource in cause, by the name
the platform shows it. The Dokploy adapter (ADR 0014) gives the name taken, or the path of the file for the settings of
a database; the volume that already holds data; the service Pitrus did not create; and, for `not-found`, the database
only when the step names it. The core passes it on unchanged to the result of the procedure, the interface shows it
under the reason, in monospace. It is a name, never a secret, and an adapter that does not know it leaves it out: the
reason stays the only part every adapter gives.
