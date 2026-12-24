# 0019. Build the agent's image from Node.js and PostgreSQL 19's client tools, on the server in development

- Status: accepted
- Date: 2026-12-19
- Amended: 2026-12-19, the image names the agent's program `pitrus-agent` in its PATH (see "Amendment" below)
- Amended: 2026-12-20, one application per commit, its build reused, for trials at once (see "Amendment of
  2026-12-20" below)

## Context

The agent runs next to the databases of a server, one service per server, and its image also runs the jobs of the
procedures on the agent's side (specification, section 4.2): the download, check and decryption of a restore, the
checks of an activation. It needs Node.js, at the version of `.nvmrc`, and the client tools of PostgreSQL 19, which
read the log and take the backups of the versions 15 to 19 (section 4.5): `psql`, `pg_receivewal`, `pg_basebackup`,
`pg_isready`. It must run on the server's architecture, while the machine Pitrus is written on is arm64.

Until the CI publishes signed images (section 6, step S25), the test Dokploy needs the image of each commit under
test, and nothing may leave the machine but what the maintainer allowed: deploying services in the test project (lock
V2, decided by the orchestrator on 2026-12-19: built on the server by Dokploy, from an archive sent through the API).

Two risks of section 4.7 belong here: encrypting streams on the amd64 servers that will run the agent, several at once
in one process, and what that costs the agent's event loop (ADR 0002 measured an Apple M1 Pro only); and an agent that
watches several `pg_receivewal` in one container.

What was verified, on the test Dokploy (v0.31.12) with the dedicated member's key:

- **Drop deployments.** `application.dropDeployment` takes a zip file in a form, through tRPC
  (`/api/trpc/application.dropDeployment`, the API key in `x-api-key`), unpacks it into the application's folder on
  the server (single top folder removed, paths escaping the folder, links and devices refused), and queues the build.
  With `buildType: "dockerfile"`, Dokploy runs `docker build -t <appName> -f <dockerfile> <context>` on the server,
  then deploys a Swarm service of the image, of `replicas` tasks. The member's key creates the application, sends the
  archive and reads the build's log (`deployment.readLogs`): no registry is needed.
- **The image's name** is the application's `appName`, `<name>-<six characters>`, tagged `latest`, which compose
  services on the same server use as their `image` without pulling it. Deleting an application removes its service,
  folder and deployments, not its image: no route of the API removes an image (only an administrator's
  `settings.cleanUnusedImages`, which prunes the whole server).
- **The server** of the test Dokploy is amd64: 4 cores (AMD EPYC), 8 GiB, Linux 6.12. A build from scratch takes about
  a minute, a build whose layers are cached a few seconds.
- **Base images.** The official `postgres` image declares a `VOLUME`: a container of an image built on it gets an
  anonymous volume at each creation, which neither the agent nor a job wants. The client tools of PostgreSQL 19 are
  dynamic executables that link libpq and Debian's libraries (OpenSSL, Kerberos, LDAP, LZ4, Zstandard, zlib,
  readline).

### How the encryption was measured

`pnpm --filter @pitrus/live bench:agent` builds the image from the commit, then runs
`node bench/linux.ts <GiB> <runs> <heaps>` (`apps/agent/bench/linux.ts`) in a job of the test project, a compose
service on the image, deleted after. For each heap of Node.js and each case, it starts a child process that encrypts
(or decrypts) through the core's `StreamEncryption`, as the agent does, streams read from a pipe (`head -c <size>
/dev/zero`), and prints one line: throughput of plaintext, CPU time of the process (`process.cpuUsage`), peak resident
memory, and the lag of its event loop (`monitorEventLoopDelay`, sampled every 10 ms; the lag is what the loop adds
to that interval, the time a timer of the agent would wait late). The decryption reads what another process of the
library encrypts upstream, on another core: its throughput is a lower bound. Nothing else ran on the server but its
usual services (load average 1.0 before, 4.3 after, on 4 cores).

Three runs of 2 GiB per stream, the cases alternating within each run, on 2026-12-19 from 15:25 (UTC+1), commit
`72be19c`. Median of the runs, lowest and highest in parentheses. MB/s: 10^6 bytes of plaintext per second, of every
stream together. Cores: CPU time over elapsed time.

| Heap of the old space | Case               | MB/s          | CPU s/GiB        | Cores            | Peak RSS, MiB | Loop lag p99, ms | Loop lag max, ms |
| --------------------- | ------------------ | ------------- | ---------------- | ---------------- | ------------- | ---------------- | ---------------- |
| Node.js's default     | encrypt, 1 stream  | 98 (85–107)   | 11.2 (10.2–12.5) | 1.02 (0.99–1.02) | 174 (166–176) | 15.9 (13.9–16.6) | 94 (89–153)      |
|                       | decrypt, 1 stream  | 65 (60–81)    | 10.3 (8.9–11.0)  | 0.63 (0.61–0.67) | 165 (161–170) | 14.9 (10.7–18.2) | 204 (170–273)    |
|                       | encrypt, 2 streams | 149 (104–152) | 8.1 (7.9–11.3)   | 1.11 (1.10–1.12) | 170 (168–172) | 12.6 (10.4–35.0) | 199 (180–299)    |
|                       | encrypt, 5 streams | 160 (151–168) | 7.7 (7.5–8.2)    | 1.15 (1.14–1.18) | 185 (178–192) | 21.9 (18.0–25.7) | 239 (225–375)    |
| 64 MiB                | encrypt, 1 stream  | 77 (71–96)    | 14.0 (12.3–16.4) | 1.07 (1.01–1.10) | 126 (123–133) | 27.8 (27.4–38.3) | 232 (193–349)    |
|                       | decrypt, 1 stream  | 60 (49–68)    | 14.3 (12.4–14.9) | 0.78 (0.69–0.80) | 128 (127–129) | 18.8 (13.6–20.1) | 263 (258–307)    |
|                       | encrypt, 2 streams | 102 (98–111)  | 12.2 (12.0–13.0) | 1.18 (1.16–1.24) | 134 (132–134) | 35.6 (34.4–43.5) | 303 (196–327)    |
|                       | encrypt, 5 streams | 114 (113–141) | 11.6 (9.4–11.7)  | 1.23 (1.21–1.24) | 142 (130–142) | 41.6 (30.5–42.6) | 516 (167–530)    |
| 16 MiB                | encrypt, 1 stream  | 56 (48–88)    | 26.5 (18.1–30.5) | 1.38 (1.36–1.49) | 99 (99–103)   | 43.4 (25.9–71.9) | 258 (114–527)    |
|                       | decrypt, 1 stream  | 38 (37–66)    | 28.3 (18.0–28.9) | 1.00 (1.00–1.12) | 96 (96–100)   | 52.4 (25.0–55.0) | 295 (91–410)     |
|                       | encrypt, 2 streams | 81 (71–95)    | 20.6 (18.2–23.4) | 1.55 (1.55–1.60) | 103 (100–103) | 37.9 (34.0–43.7) | 273 (199–458)    |
|                       | encrypt, 5 streams | 73 (68–93)    | 23.6 (18.8–24.3) | 1.60 (1.55–1.63) | 103 (101–103) | 73.4 (45.5–77.9) | 516 (385–534)    |

- On this server, one stream encrypts at about 100 MB/s, a third of the Apple M1 Pro (ADR 0002), and costs about 11
  seconds of CPU per GiB. Several streams in one process share one core for the encryption itself: five streams
  together reach 160 MB/s, not five times one. 1 Gbit/s to S3 is 125 MB/s: on such a server, a full backup on its own
  is about as fast as the network, and several backups at once are held back by the encryption.
- The median lag of the event loop stays under a millisecond; its 99th percentile is 15 to 22 ms with the default
  heap, and its worst case a quarter of a second, while five streams encrypt at full speed. The agent's timers
  (heartbeat, state, index parts, current segment) count in seconds: the encryption on the main thread does not delay
  them in a way that matters.
- A smaller heap saves memory and costs CPU, throughput and lag: 64 MiB saves 43 MiB with five streams for 50 % more
  CPU per GiB and 30 % less throughput; 16 MiB saves 82 MiB for three times the CPU and less than half the throughput.
  S03 measured the same direction on the M1 (half the memory, 65 % more CPU).

A second measure compared the default heap with a cap of 256 MiB: two runs of 2 GiB per stream, on 2026-12-19 from
15:58 (UTC+1), commit `1cb207b`, the server busier than for the first (load average 3.6 before, 2.6 after). Lowest
and highest of the two runs.

| Heap of the old space | Case               | MB/s    | CPU s/GiB | Cores     | Peak RSS, MiB | Loop lag p99, ms | Loop lag max, ms |
| --------------------- | ------------------ | ------- | --------- | --------- | ------------- | ---------------- | ---------------- |
| Node.js's default     | encrypt, 1 stream  | 99–124  | 8.8–10.9  | 1.01      | 164–174       | 9.0–11.2         | 155–190          |
|                       | decrypt, 1 stream  | 67–81   | 9.1–10.3  | 0.64–0.68 | 164–165       | 10.3–15.0        | 49–167           |
|                       | encrypt, 2 streams | 111–132 | 8.8–10.5  | 1.08–1.09 | 172–174       | 16.2–20.0        | 91–280           |
|                       | encrypt, 5 streams | 147–160 | 7.7–8.5   | 1.15–1.16 | 186–229       | 19.5–24.0        | 181–411          |
| 256 MiB               | encrypt, 1 stream  | 98–104  | 10.1–11.1 | 0.98–1.01 | 163–170       | 11.3–13.5        | 106–146          |
|                       | decrypt, 1 stream  | 60–80   | 9.5–10.8  | 0.61–0.71 | 162–163       | 12.0–13.4        | 80–169           |
|                       | encrypt, 2 streams | 138–153 | 7.8–8.5   | 1.09–1.11 | 165–169       | 13.2–18.1        | 219–262          |
|                       | encrypt, 5 streams | 153–167 | 7.5–8.1   | 1.15–1.17 | 175–176       | 16.9–22.7        | 251–375          |

- A cap of 256 MiB costs nothing measurable: throughput, CPU and lag stay within the spread of the default heap. It
  holds the peak with five streams at 176 MiB, where the default heap reached 186 to 229 MiB from one run to the
  next: Node.js's default heap grows with the memory of the machine, not with what the agent needs.

## Decision

### The image

- `apps/agent/Dockerfile`, built from the root of the repository. Three stages:
  - the client tools of PostgreSQL 19 (`psql`, `pg_receivewal`, `pg_basebackup`, `pg_isready`) and libpq, copied
    from the official `postgres:19-trixie` image;
  - the agent built and gathered with its production dependencies alone (`pnpm deploy --legacy --prod`, which keeps
    the `dist/` of the workspace's packages), by pnpm at the exact version of `packageManager`, whose tarball is
    checked against the digest written there before it is installed;
  - the final image on `node:<.nvmrc>-trixie-slim`, the same Debian 13 as the tools come from, with the Debian
    libraries the tools link, installed by apt, and the tools in `/usr/local/bin`.
- Both base images are pinned by the digest of their multi-architecture index: the same file builds on an arm64
  laptop and on an amd64 server, each for its own architecture. Renovate raises the digests (S25).
- It runs as `pitrus` (uid and gid 10001), not root. `/var/lib/pitrus-agent`, the agent's data path by default
  (ADR 0017), where the adapter mounts its volume (ADR 0014), `/pitrus-control`, a job's control folder, and
  `/pitrus/work`, a restore's work folder, exist in the image and belong to it, so that Docker gives a new volume
  mounted there the same owner.
- What reaches the image is what the packages ship: `"files"` in `package.json` gives `dist/` alone for the core and
  the adapters the agent runs, `dist/` and `bench/*.ts` for the agent, and `pnpm deploy` copies nothing else into
  `/app`. That holds by itself, whichever builder runs: an `.env` file, a file git does not follow or the tests, put
  anywhere in the build's context, stay in the build stage. Checked by local builds with a fake `.env` in the agent's
  folder, a `.env.local` in the core, and untracked files in the core's `src/` and the agent's `bench/`: with or
  without the ignore file below, no `.env*` and no fake value in the image, the packages hold `dist/` and
  `package.json` alone, and `/app` holds `bench/` (its three scripts), `dist/`, `node_modules/` and `package.json`.
  Only an untracked `.ts` file of `bench/` would still reach `/app` in a local build.
- `apps/agent/Dockerfile.dockerignore`, an allowlist, also keeps the rest of the working copy out of the build's
  context. Only BuildKit reads an ignore file of a Dockerfile's own; whether Dokploy builds with it is not checked, and
  nothing depends on it: on Dokploy the context is the `git archive` of the commit, tracked files only, and the
  `"files"` fields hold.
- It works from `/app`, the agent's package, and starts `node --max-old-space-size=256 dist/index.js`.
  `PITRUS_REVISION` and the label `org.opencontainers.image.revision` give the commit it was built from.
- About 300 MB, of which Node.js and Debian 13 slim take most; the agent and its dependencies about 9 MB.

### Its construction in development

- `pnpm --filter @pitrus/live image:agent` builds the image of a commit (`HEAD`, or `PITRUS_COMMIT`) on the test
  Dokploy, with the member's key, and prints its name. It is a tool of `apps/live`, the development tools on the test
  Dokploy, outside `pnpm check` and the CI, like the live tests of the adapter.
- The archive is a `git archive` of the commit, of the paths the Dockerfile copies alone: it holds tracked files only,
  never the `.env` file nor a file git does not follow, and the tool refuses a commit that would hold an environment
  file. It warns when the working tree has changes the archive leaves out.
- The archive goes to the application `shared-agent-image` of the test project as a drop deployment: a Dockerfile
  build, no replica (the service exists with none), no environment, no `.env` file written into the build folder.
  The commit goes in as a build argument. The application stays from one step to the next (`shared-`).
- The image is `<appName>:latest`. A job or an agent of the tests gives it as `image`; the next build on the same
  application moves the tag.

### The heap

- The agent starts with an old space of 256 MiB at most (`node --max-old-space-size=256 dist/index.js`, the image's
  command). On the test server the cap costs nothing measurable and keeps the peak with five streams at 176 MiB,
  against up to 229 MiB with Node.js's default heap, whose size depends on the machine's memory. Its memory stays
  bounded by what it streams, not by the size of the backups (ADR 0002).
- The cap is not a tight one: 16 or 64 MiB would save 40 to 80 MiB more for 50 % to three times more CPU, on servers
  where the encryption already sets the pace (first measure). It turns a leak into a crash that Dokploy restarts and
  the heartbeat shows, rather than a slow growth on the user's server.
- The cap is in the image's command, not in `NODE_OPTIONS`: the jobs that run Node.js on the image (a restore's
  download and decryption) keep their own command and their own heap.

### The agent on Dokploy

- The adapter mounts the agent's volume at `/var/lib/pitrus-agent`, the agent's default data path (ADR 0017), which
  the image creates for its user, and gives the service `stop_grace_period: 60s`: at SIGTERM the agent writes its
  last index parts and its state, which Docker's ten seconds by default could cut short (ADR 0014).
- `pnpm --filter @pitrus/live agent` is the end criterion of S10 on the test Dokploy, and replays it whole. It builds
  the image of the commit; creates five databases, PostgreSQL 15 to 19, with the owner's key and gives them to the
  member; installs the agent and activates each database through the core's procedures (`installAgentPlan`,
  `activatePlan`) and the Dokploy adapter, with the member's key; then:
  - restarts everything through Dokploy in one order (the agent stopped, the databases stopped and started, the agent
    started), then in the other (the databases stopped, the agent restarted while they are down, the databases
    started), writing a row in each database after each;
  - after each stage, reads the repository from the bucket with the master key (`verifyRepository`) and computes each
    database's restore window (`restoreWindow`): it must reach the last row, in one range of one chain;
  - requires no alert and at least one heartbeat at the receiver;
  - deactivates PostgreSQL 19 (`deactivatePlan`, the database marked abandoned), which ends once the agent's state
    says it released it; its slot must be gone, the four others kept;
  - searches every line of every container of the agent (read before each redeployment replaces it), of the receiver
    and of the tool for every secret of the trial: API keys, storage key, passwords, signing key, master private key,
    tokens of the receiver's addresses;
  - requires no full backup that failed in the agent's log, and no `FATAL` line in the databases' own logs, read
    through the platform.
- `pnpm --filter @pitrus/live reboot` is V8: the same set-up, then it asks for the server to be restarted, waits until
  Dokploy's API stops answering for 30 seconds in a row (60 minutes at most, `PITRUS_REBOOT_WAIT_MINUTES`) and answers
  again, requires the receiver to have started once more, the proof that the server restarted, and checks the
  windows, the heartbeats sent after the restart and the alerts. Only a person can restart the server: they do it
  while the command waits.

On 2026-12-19 (commit `bc0e6ce`, S09's agent and S11's engine), the criterion passed in 29 minutes: one range of
one chain for each of the five databases after the activation and after both orders, 27 heartbeats and no alert, no
full backup that failed, no `FATAL` line in the five databases' logs, the deactivation finished with PostgreSQL 19's
slot gone and its chain closed, the repository verified with no issue, no secret in the agent's 65 lines nor the
receiver's 30; 192 objects deleted after, none left, and Dokploy's inventory the same as before. Sampled every 20
seconds through Dokploy (`docker stats`, which the owner's key alone reads), the agent tracking five quiet databases
used 2.6 to 6.6 % of a core on average, 23.9 % at most, and 86 to 109 MiB of memory, over five runs.

## Consequences

- The image needs no registry before S25, and the test Dokploy builds what is tested, from the commit alone. A build
  sends the paths of the image, about 1.5 MB, to the test server, through Dokploy's API.
- Each build leaves an image on the server, as each deleted restored database leaves an empty volume (ADR 0014): the
  layers of the base images are shared, and each new build adds the agent's layers. Only an administrator's
  `settings.cleanUnusedImages` removes them; the tools do not call it.
- The Debian libraries of the tools come from Debian's mirrors when the image is built, at the versions of the day:
  the digest of the base pins Node.js and the tools, not them. The build fails rather than produce tools that miss a
  library (`ldd` of each tool, then `--version`).
- `.nvmrc` names Node.js 26.15.1, released on 2026-12-17: no image of it is three days old before 2026-12-20. The pin
  is the oldest image of that version (built on 2026-12-17, recorded by Docker on 2026-12-17 23:57 UTC), against the
  three days asked of any new dependency. The digest of `postgres:19-trixie` was built on 2026-12-16.
- Every folder the agent and its jobs mount a volume on exists in the agent's image, owned by `pitrus`:
  `/var/lib/pitrus-agent`, `/pitrus-control`, and `/pitrus/work`, the work folder of a restore, where its `fetch`
  task writes (`RESTORE_WORK_PATH`); `/pitrus` itself stays root's. A new mount point for the agent's tasks is added
  to the `Dockerfile` the same way, or a new named volume mounted there stays root's and `pitrus` cannot write in it
  (reproduced on `/pitrus/work` before it was added).
- A job whose tasks mix the agent's image and a database's shares volumes between users: the agent's tasks run as
  `pitrus` (10001), the database's as root. Docker gives an empty named volume the content and owner of the mount
  point in the image of the container that mounts it, as long as it is empty; once a task on the database's image has
  written in it, it stays a folder of root's, and the agent's tasks cannot write their exit code or what they
  download. A task of root's that mounts it without writing changes nothing (reproduced both ways). What such a job
  does (S11):
  - every task on the database's image, root, that writes in a shared volume first gives it to 10001
    (`chown 10001:10001 /pitrus-control <work path>`), which changes nothing when the agent's image came first;
  - every task on the agent's image waits, bounded, until it can write there (`[ -w /pitrus-control ]`) before it
    leaves its first mark, rather than fail at once;
  - the agent's tasks never run as root to get round it.
- The receiver of heartbeats and alerts (`apps/live/receiver`, `apps/live/src/receiver.ts`) serves the trials of
  later steps: `Receiver.deploy(client, environmentId, image, "<step>-receiver")` deploys it with the member's key on
  the agent's image, on `dokploy-network`, with no published port, and waits until it listens;
  `receiver.url("heartbeat" | "alert", token)` gives an address for the agent's settings; `receiver.received()` reads
  back, through Dokploy's API, each request's channel, the digest of its token (`tokenDigest`), never the token, and
  its JSON body (an alert's fields, S20); `receiver.delete()` removes it. A compose file written by hand doubles every
  `$` of an inline content (`$$`): compose interpolates the whole file.
- The trials put away what they create by its name (`apps/live/live/global-setup.ts`): a service named with the step's
  prefix (`PITRUS_LIVE_PREFIX`, `s10-` by default; `shared-` for what steps share, such as the image builders, which
  stay), or a name the core derives, `pitrus-<purpose>-<owner>[-<detail>]`, whose owner (an agent, a procedure, a
  database) starts with the step's word: an agent `s11-agent`, a procedure `s11restore1`. Databases are emptied before
  they are deleted, and the run fails if Dokploy's inventory differs after. Objects go under `pitrus-v1/<step>/`, which
  each trial empties at its end.
- The tools reach the databases' contents only through jobs on the agent's image, with the main password in the
  job's environment in Dokploy: never by `docker.sock` or SSH.
- A client tool of PostgreSQL run on the agent's image names its user and database, `pg_isready` included: without
  them it tries the image's user, `pitrus`, on a database `pitrus`, which the database refuses with a `FATAL` line in
  its log (seen in the trial's own jobs before they named them).
- The encryption sets the pace of several backups at once on a small amd64 server. If it matters, the ways out of ADR
  0002 stay open: a worker thread per stream, or the age binary behind `StreamEncryption`.

## Alternatives considered

- **The official `postgres:19` image as the base, with Node.js copied in.** One base fewer, the tools and their
  libraries as they come; but its `VOLUME` gives every container an anonymous volume, and it carries the server.
- **`postgresql-client-19` from PostgreSQL's apt repository** in the Node.js image. Simpler, but the repository keeps
  the latest version only: a pinned version stops building when the next one comes out, and an unpinned one changes
  with the day.
- **A private registry** deployed as a service of the test project. Not needed: the member's key builds by drop
  deployment. It stays the fallback of V2 if a release of Dokploy refuses it.
- **Building on the laptop for amd64** (`docker buildx --platform linux/amd64`, through emulation) and sending the
  image: slower, and Dokploy's API takes no image without a registry.

## Amendment of 2026-12-19: the program in the PATH

The jobs of the procedures run the agent's program by its name: the fetch task of a restore runs
`pitrus-agent restore-fetch` (ADR 0021). The image writes `/usr/local/bin/pitrus-agent`, a shell script that runs
`node /app/dist/index.js` with its arguments; the agent's service keeps its own command, with its heap capped. The
fetch task streams what it downloads, decrypts and writes, and runs with Node's default heap.

## Amendment of 2026-12-20: one application per commit, for trials at once

Step S27 runs several trials at once on the test Dokploy, from checkouts at different commits: on the one application
`shared-agent-image`, a build of one commit would move the tag another trial runs. This replaces the application and
the tag of "Its construction in development":

- Each commit has its own application, `shared-agent-image-<12 characters of the commit>`, built as before (a drop
  deployment, a Dockerfile build, no replica, no environment, the commit as a build argument): two builds of different
  commits never move each other's tag, and trials running at once share the image of their commit. Its image is
  `<appName>:latest`. `shared-agent-image` itself stays, untouched.
- A build of the same commit done less than two hours ago is reused (`PITRUS_LIVE_IMAGE_REUSE_MINUTES`, 0 to build
  again): Dokploy's daily cleanup of Docker, when the server has it on, removes the images no container uses, and a
  new build of the same commit takes seconds from the server's cache. The trials of the machine build one commit at a
  time (a lock in the git folder, `apps/live/src/run-lock.ts`): the second waits, then reuses.
- The applications stay from one step to the next (`shared-`). `pnpm --filter @pitrus/live clean` deletes those of
  other commits built over two hours ago that no run going on uses (each run writes down the commit of its image),
  and prints Docker's use of the disk before and after, which says whether their images go with them. The tools never
  prune Docker's images: `settings.cleanUnusedImages` acts on the whole server.

## Amendment of 2026-12-24: the JavaScript is built once, for every platform

A release builds each image for amd64 and arm64 on an amd64 runner, where arm64 is emulated (QEMU). The build of the
interface's image of 1.1.0 crashed twice there, on an illegal instruction in the middle of `pnpm install`, and passed
the third time without a change. The agent's image has the same step, and did not crash so far.

- **The stage that builds and gathers the program runs on the platform of the machine that builds**
  (`FROM --platform=$BUILDPLATFORM`), in both Dockerfiles, once for all the platforms of the image. The final image, its
  Node.js, the libraries of Debian and the client tools of PostgreSQL stay each platform's own.
- **What that stage gathers has to be the same everywhere.** It is: in the images of 1.0.1 and 1.1.0, whose two
  platforms were built apart, `/app` differs only by the file where pnpm notes its installation. A test of each program
  (`src/image.test.ts`) runs the Dockerfile's own `pnpm deploy` and fails on a compiled file, or on a package made for
  some platforms only. The day one is needed, this stage goes back to each platform, or gathers that package for each.
- **BuildKit is needed to build them**, which Docker uses by default since its version 23: the older builder does not
  know `BUILDPLATFORM`.

What is still emulated in a release is short, and hardly runs Node.js: the packages of Debian, the users and folders,
and the checks of the tools. Not chosen: a runner of each platform, whose two images are then joined in one index, which
emulates nothing but makes the signed release longer to follow; and trying again after a crash, which hides it.
