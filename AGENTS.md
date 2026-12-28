# AGENTS.md

Guide for coding agents working on Pitrus: point-in-time recovery for the PostgreSQL databases of Dokploy, driven
through the Dokploy API. [CONTRIBUTING.md](CONTRIBUTING.md) has the full conventions.

## Commands

- `nvm use`, then `pnpm install`: the Node.js version of `.nvmrc`, the dependencies and the git hooks. pnpm must be
  at the version of `packageManager` in `package.json` (`npm install --global pnpm@<version>`): a pnpm 10 or 11
  installed by npm stops at any other version, where the `pnpm` of corepack would download it.
- `pnpm check`: the checks of the CI, through Turborepo. Unchanged tasks come from the cache; the output shows only
  the tasks that fail. `pnpm check`, `pnpm e2e` and `pnpm screenshots` run one at a time on a machine, whatever the
  worktree (`scripts/turn.sh`, docs/adr/0060): one that says it waits is not stuck. Let it wait, in the
  background: do not skip the wait (`PITRUS_NO_TURN=1`), nor stop the run of another session.
- `pnpm -w turbo run <task> --filter=@pitrus/<package>`: one task (`build`, `typecheck`, `lint`, `test`) of one
  package.
- `pnpm format`: Prettier writes every file.
- `pnpm --filter @pitrus/engine-postgres test:integration [test/postgres-17]`: the PostgreSQL engine against
  PostgreSQL 15 to 19 (or one version) in Docker, through Testcontainers (docs/adr/0013), and 17 on the PostGIS,
  pgvector and TimescaleDB images (`test/postgres-17-postgis`, `test/postgres-17-pgvector`,
  `test/postgres-17-timescaledb`), and the copy back alone on the last TimescaleDB of the old loader
  (`test/copy-back-17-timescaledb`, docs/adr/0029). Outside `pnpm check`: it takes minutes, and pulls the `postgres`,
  `postgis/postgis`, `pgvector/pgvector` and `timescale/timescaledb` images pinned in
  `packages/engine-postgres/test/images.ts`; PostGIS has no arm64 image, and runs emulated on an arm64 machine. It
  removes every container, network and volume it starts, labelled `pitrus.test`.
- `pnpm --filter @pitrus/storage-s3 test:integration`: the S3 adapter against Garage in Docker (docs/adr/0018), what a
  key may do and the bucket's settings against SeaweedFS in Docker (docs/adr/0035), and against a real bucket when
  `PITRUS_TEST_S3_ENV` names a file of its variables, outside the repository; the checks of the keys there also need
  the keys the header of `packages/storage-s3/test/bucket-keys.integration.test.ts` lists. Outside `pnpm check`.
- `pnpm --filter @pitrus/server test:integration`: the backup of the tool data and its restore on a new installation
  in an empty folder, against Garage in Docker (docs/adr/0032). Outside `pnpm check`.
- `pnpm --filter @pitrus/agent test:integration [test/postgres-17]`: the agent, in a process of its own, against
  PostgreSQL 15 to 19 (or one version) and Garage in Docker (docs/adr/0017): restarts, a `kill -9`, lost log, a new
  timeline, abandonment; `test/failures` alone proves each failure the agent alerts on, its delays short through its
  settings (docs/adr/0031). It builds the agent first. Outside `pnpm check`: it takes minutes.
- `pnpm --filter @pitrus/agent bench:encryption [GiB] [runs]`: measures the encryption of large streams by the
  library and by the age binary (docs/adr/0002). Outside `pnpm check`: it takes minutes.
- `pnpm --filter @pitrus/restore-cli restore -- <options>`: restores a database of Dokploy next to it, to a minute
  in UTC, with the member's key, and prints the procedure's steps and its jobs' logs, every secret it knows masked.
  Its options: `--database <name> --repository-database <id> --target <minute> --id <id> --agent-image <image>`, and
  `--image <image>`, `--clean-up` or `--keep-jobs`, `--job-logs <file>`. Its jobs are deleted at the end, their logs
  read first, and the copy kept. Its secrets come from its environment (the header of `apps/restore-cli/src/main.ts`
  lists them), never from its arguments. It needs a test Dokploy and a bucket; `pnpm --filter @pitrus/live restore`
  runs it on the test Dokploy.
- `pnpm -w turbo run e2e --filter=@pitrus/web -- keys procedures-fr`: some of the end-to-end tests of the interface, by
  suite (the name of its file) or by suite and language, their servers alone started (`apps/web/e2e/run.ts`); what
  follows the first option goes to Playwright (`-- keys -g "the passphrase"`). Run these for a change, not all of them:
  the CI does.
- `pnpm e2e`: all the end-to-end tests of the interface (`apps/web/e2e`), then of the website, through Turborepo, which
  builds the server and the interface first. Playwright runs them in Chromium, with a virtual authenticator, in English
  and in French;
  `screens.spec.ts` opens each screen, and `refused.spec.ts` the refusal to start, in each of the three languages of the
  interface, failing on a text left in English or past its place (docs/adr/0043). Outside `pnpm check`; Chromium is
  installed once with `pnpm --filter @pitrus/web exec playwright install chromium`. Its servers take ports between 4301
  and 4393 (those of `pnpm screenshots`, 4501 to 4503): another program that listens on one of them, on 127.0.0.1 or
  on ::1, ends the run before its first server, with each port and, as lsof reads it, the program and its folder
  (`apps/web/e2e/ports.ts`). Never stop a program of another project to free a port: ask whoever runs it.
- `pnpm --filter @pitrus/web dev`, then `/gallery`: the gallery of the interface kit, one page per component with its
  rule of use, in both themes and in each language (docs/adr/0026). Served in development only; `build:gallery` builds
  it for the end-to-end tests, and never ships.
- `pnpm --filter @pitrus/site dev`: the public website (`apps/site`, docs/adr/0051), served with its reload;
  `pnpm --filter @pitrus/site build` builds it into `dist/`, failing on a dead link. `pnpm check` builds it, lints it
  and runs its unit tests and the check of its translations (`pnpm --filter @pitrus/site translations`), which fails
  on a translation missing in a published language, behind its English source, or that changed what it must keep
  (code, commands, link targets, anchors). Once the change of an English page or guide is translated,
  `pnpm --filter @pitrus/site translations:mark <translation>...` records it. `pnpm e2e` also visits every page of
  the site in every published language, light and dark.
- `pnpm screenshots`: takes the screenshots of the website (`apps/web/e2e/screenshots.spec.ts`) on a scene of the
  server's development entry made for them (`PITRUS_E2E_SCENE=screenshots`), at twice the pixels, in each language the
  interface speaks, light and dark, into `apps/site/src/public/screens`, and their sizes into
  `apps/site/.vitepress/screens.json`. It builds the interface and the server's development entry first. Never retouch
  them: take them again. The images a shared link of the site shows (`apps/site/src/public/share/`) and its touch icon
  come from them, from the logo and from each home page's hero: `pnpm --filter @pitrus/site share-images` renders
  them again, which the site's unit tests ask for once one of these changed.
- `pnpm --filter @pitrus/live tests-needed`: which long tests (end to end, integration) the CI runs. On a pull request,
  those of what it touches, on PostgreSQL 15 and 19; on `main`, each night, for a release and when started by hand on a
  branch, all of them (docs/adr/0060). With `PITRUS_BASE=origin/main`, the answer for the current branch.
- `pnpm --filter @pitrus/server db:generate`: writes the migration of a change to `apps/server/src/database/schema.ts`
  (drizzle-kit), which the server applies when it starts.
- `pnpm --filter @pitrus/platform-dokploy live`: the Dokploy adapter against the test Dokploy, with the dedicated
  member's key (docs/adr/0014): the platform contract and the adapter's own checks. It reads `DOKPLOY_URL`,
  `DOKPLOY_API_KEY` and `DOKPLOY_MEMBER_API_KEY` from the `.env` file of the main checkout, prints the test Dokploy's
  inventory before and after, deletes whatever it created even after a failure, and fails if the two inventories differ.
  The inventory counts services, not Docker volumes, which no route lists: every database it deletes is emptied first,
  and each run leaves four empty data volumes on the server (on the remote one with `PITRUS_LIVE_SERVER`). Its names
  start with the step's prefix (`PITRUS_LIVE_PREFIX`, `s08-` by default). With `PITRUS_LIVE_SERVER`, the name of a
  remote server of the test Dokploy, the contract's databases go on that server (ADR 0014, remote servers).
  `live:prepare` only creates the test project and opens it to the member. Outside `pnpm check` and the CI: it needs the
  access and takes minutes. It creates and deletes a disposable API key of the owner's. It runs beside the trials of
  `apps/live`: its creations with the member's key and every change of the member's rights take their lock
  (`.git/pitrus-live/locks`), and at its end it takes back only the services it was given that no longer exist, never
  writing back the rights it read at its start. Its prefix is a step's alone (`s27-`), never a lane; its inventory then
  also shows what the other runs changed meanwhile, which fails it without being its own.
- `pnpm --filter @pitrus/platform-dokploy generate:client [release tag]`: writes the Dokploy client
  (`src/generated/routes.ts`) from the `openapi.json` of a Dokploy release; then run `live` before supporting it.
- `pnpm --filter @pitrus/live <tool>`: the development tools on the test Dokploy (docs/adr/0019), with the access of the
  `.env` file of the main checkout. Each builds the packages it runs first. `image:agent` builds the agent's image of a
  commit (`HEAD`, or `PITRUS_COMMIT`) on the server and prints its name, or reuses a build of that commit from the last
  two hours (`PITRUS_LIVE_IMAGE_REUSE_MINUTES`, 0 to build again); `bench:agent` measures the encryption there;
  `capacity` reads the server's processors, memory and disk and says how many trials it takes at once; `receiver`,
  `databases` and `agent` try the receiver, the test databases and the agent with five databases through restarts (the
  end criterion of S10); `reboot` does the same through a restart of the whole server, which a person makes while it
  waits; `monitoring` provokes each failure the monitoring alerts on, after a quiet phase that must alert on nothing
  (the end criterion of S20, with `PITRUS_LIVE_PREFIX=s20-`); `restore` restores five versions with `apps/restore-cli`,
  run as a program (the end criterion of S11); `s16` runs Pitrus on localhost and, at its interface in Chromium,
  installs an agent, protects a database and deactivates it, with a sealed key, a disposable key and by hand (the end
  criterion of S16; `PITRUS_LIVE_MODES` picks modes); `s17` does the same up to the protection, then restores the
  database to a minute and discards the restored database, in English and in French, in the three modes (the end
  criterion of S17, with `PITRUS_LIVE_PREFIX=s17-` by default); `s18` does the same up to the protection, then copies
  a restored database back into the original and points the applications at another, each from the interface, with a
  restore to the minute after each, and finds no slot left on the abandoned original, in the three modes (the end
  criterion of S18, with `PITRUS_LIVE_PREFIX=s18-` by default; `PITRUS_LIVE_SERVER` puts it on a remote server); `s13`
  activates, backs up, restores to a minute and discards a database on a remote server of the test Dokploy (prefix
  `s13-` by default); `s22` imports the files of the catalog template into a compose service, only its image replaced
  by the interface's image of the commit built on the server (with the agent's in it), sees Pitrus refuse the
  generated domain over HTTP, serves it over HTTPS with the default certificate of Dokploy's proxy, and at the
  interface in Chromium protects a database and restores it (the end criterion of S22, prefix `s22-` by default);
  `update-agent` installs the published agent of the catalog's version and, at the interface in Chromium, updates it to
  the image of the commit, goes back, updates it again, restores a database to a minute through it all, then updates it
  to an image that does not exist, with a sealed key and by hand (docs/adr/0059, prefix `s59-` by default;
  `PITRUS_LIVE_MODES` picks modes);
  `journeys` plays the user journeys from end to end (docs/adr/0041, prefix `s23-` by default), and
  `PITRUS_LIVE_ONLY=restore` its restores alone, the trial of a version that changes what a restore goes through, the
  rest on demand (`trial-needed`, which needs no access, says whether the next version asks for one, as the comment of
  the release pull request does: never propose this trial for a version that asks for none): Pitrus
  installed from the template as in `s22`, its settings and an alert channel, the five versions protected, each
  restored to a minute and its rows counted, the copy back and the repoint each followed by a new restore, an alert
  posted by the deployed server itself, then each database deactivated, Pitrus's logs and audit log kept, masked, in
  `.git/pitrus-live/kept-logs/` before its service is deleted;
  `PITRUS_LIVE_ONLY=large-database` plays, alone, the same on the large database, each duration measured; a phase played
  alone plays first the installation, settings and protection it needs; its phase `come-back` loses every way in but the
  rescue file, comes back with it and restores a database; `PITRUS_LIVE_MODES` and `PITRUS_LIVE_VERSIONS` pick modes
  and versions, and `PITRUS_LIVE_SIGN_IN=totp` a password and a TOTP instead of a passkey; `large-database` generates the
  large database of the trials, `shared-large-pg18` (docs/adr/0030), once, kept between runs and taken back from the
  member at each run's start; `copy-back` restores it to a minute, checks and runs the copy back, measuring its
  duration, log, locks, the agent's lag and upload rate, and disk (sampled by the probe of `src/space.ts`; `capacity`
  reads the disk once), then restores to a later minute (the end criterion of S12, docs/adr/0029), in one slot or in two
  (`PITRUS_COPY_BACK_PART=1`, then `2`), and refuses to start without an explicit `PITRUS_LIVE_PREFIX` (`s12-`);
  `long-chain` writes about 7 GB of real log on a small database, restores it to a later minute through a chain of more
  than 400 objects, and checks that every job's compose stays under the bound by which Dokploy deploys it, and the
  rows of the copy (docs/adr/0040): to replay at each release of Dokploy Pitrus supports; it reads the free disk of
  the server first, needs 20 GiB, and refuses to start without an explicit `PITRUS_LIVE_PREFIX` (`s12f-`); `clean`
  puts away what earlier runs left, and the applications that built the agent's or the interface's image of other
  commits over two hours ago, unless a run going on uses them. Every name they give derives from the run's prefix
  (`PITRUS_LIVE_PREFIX`, `s10-` by default). Before deploying anything, each checks the keys, the member's access and
  rights, Dokploy's release, the bucket and the limits of the routes it uses. After, it deletes the services of that
  run, empties its folder of the test bucket (`pitrus-v1/<step>/`), and fails if anything of the run is left; the
  inventory of the whole Dokploy is shown, without failing the run. Outside `pnpm check` and the CI.
  - Several trials at once: give each its own lane, the step's number and a letter, such as
    `PITRUS_LIVE_PREFIX=s27a- pnpm --filter @pitrus/live restore` beside
    `PITRUS_LIVE_PREFIX=s27b- pnpm --filter @pitrus/live agent`. A lane writes under `pitrus-v1/<step>/<lane>/`.
    A second run of the same prefix is refused, and so is the step's own prefix (`s27-`) beside one of its lanes: a
    lock in the git folder (`.git/pitrus-live/`) holds each run, and the trials create services one at a time, the
    Pitrus server of `s16` included. Only one `s16`, `s17`, `s18` or `update-agent` runs at a time, whatever its
    prefix.
  - A remote server: `PITRUS_LIVE_SERVER`, the name of a server attached to the test Dokploy, puts every service a
    tool deploys on that server (ADR 0014, remote servers): the image's build, the receiver, the databases, the agent,
    the jobs and the probes of `receiver`, `databases`, `agent`, `restore`, `monitoring`, `long-chain`, `s13`, `s16`,
    `s18`, `capacity`, `image:agent`, `bench:agent` and the adapter's `live`, `s16` typing its name in manual mode.
    `s13` requires it; `reboot` refuses it, since it sees the restart by Dokploy's API going down, and so do `s17`,
    `s22`, `large-database` and `copy-back`, at their first service. A new tool creates its services through the
    helpers of `apps/live/src` (`deployCompose`, `runOnce`, `createDatabase`), which check the server; a unit test
    finds that check beside each creation of a service. The emptied data volumes of the test databases and the images
    Docker pulled then stay on that server. An application that built the image on another server is deleted in
    Dokploy by hand: `clean` keeps the current commit's.
  - One phase alone: `PITRUS_LIVE_ONLY=changed-object pnpm --filter @pitrus/live restore` plays that phase, with only
    the databases it needs, and `PITRUS_LIVE_ONLY=storage pnpm --filter @pitrus/live monitoring` one of the
    monitoring's. A run that fails names its failed phases and the command that replays them.

From a package folder, add `-w` to run them at the root: `pnpm -w check`. Turborepo always goes through
`scripts/turbo.sh`, which turns its telemetry off: never call `turbo` any other way (`npx turbo`, `pnpm exec turbo`,
`pnpm turbo` from a package folder), since it would send its telemetry.

## Map

- `packages/core`: the model and the rules (backup chains, repository format, encryption, signing, planning,
  retention, administration procedures) and the interfaces of the two seams, platform and engine. It imports no other
  package of the workspace.
- `packages/engine-postgres`, `packages/platform-dokploy`: the adapters of the two seams. `packages/storage-s3`: the
  adapter of the object storage port, for S3-compatible buckets. Each imports only the core.
- `apps/agent`: the program that runs next to the databases, without a framework, and its image (`Dockerfile`).
- `apps/live`: the development tools on the test Dokploy. Never shipped.
- `apps/server`: the NestJS API, which serves the web interface. `apps/web`: the Vue 3 interface.
- `catalog/dokploy`: the template of Pitrus for the catalog of Dokploy, in the form `Dokploy/templates` takes it, and
  the rules it follows with their sources (`README.md`); `apps/live/src/catalog.test.ts` checks them.
- `apps/site`: the public website, VitePress (docs/adr/0051): its pages in `src/`, the guides of `docs/guides` served as
  they are, their translations under `src/<language>/`, the texts of its menus in `.vitepress/i18n`, its address and
  languages in `.vitepress/site.ts`. It takes its colours from `apps/web/src/style.css` when it builds. Never shipped
  in an image.
- `apps/restore-cli`: a development tool that restores a database without the interface, through the core's
  procedure and the adapters. No image holds it.
- `docs/architecture.md`: what Pitrus does and how it is built, the source of truth: read it before any decision.
  `docs/adr`: the architecture decision records. `docs/guides`: the guides for the people who install and run Pitrus,
  which follow the screens as they are. The steps (S00 to S31) and the locks (V1 to V12) that the code, the commands
  and the records name are those of the plan of the first version, which is not published (docs/adr/0001).
- `docs/glossary.md`: the shared language, with the English name of each notion for the code and the screens, the
  French term, and the Spanish term of the screens. Name things as it does.
- `prototype/`: a separate project, outside the workspace and the checks. Do not change it.

## Rules no tool checks

- Never use `docker.sock`: everything goes through the Dokploy API.
- The agent never holds a Dokploy API key, a database's main password, or a private key of the master key pair: it
  encrypts with public keys only.
- Never write a secret to a log, an error or a test snapshot: keys, passwords, tokens, presigned URLs.
- Never delete a bucket or turn its versioning off; never delete backups as a side effect of a change of settings.
- Pitrus never touches applications. A destructive procedure (switchover, discarding a restored database, deletion
  of backups) asks for a typed confirmation; a restore goes next to the original by default.
- The core computes without side effects (restore window, choice of chain, plan of a procedure); effects go through
  ports. A port exists only where a real variant or a test needs one.
- Each step of a procedure first checks what is already done, so that an interrupted procedure can resume or clean up.
- The core, the S3 repository format and the words of the interface stay neutral: no Dokploy or PostgreSQL notion in
  them. Two exceptions speak the words of their platform, under `platform.<name>.*` of `apps/web/src/i18n`: the
  instructions of manual mode, and the advice on creating the platform's account and key in the hints of the access
  modes that take one (docs/adr/0027 and its amendments).
- Limit: the package boundaries are not checked through `eval`, `new Function`, `vm`, a worker, a child process, a
  computed `require()` in a JavaScript file, or the loaders of Vite and Vitest (`import.meta.glob`,
  `vi.importActual`, `vi.importMock`). The ESLint ban of the other forms holds against any later block of the
  configuration, but an inline configuration comment (`/* eslint ... */`) or an `eslint-disable` that covers a whole
  file turns it off unseen.
- Screens are composed with the kit of `apps/web/src/kit` (docs/adr/0025), and follow the rule of use written in the
  first comment of each component. A control the kit lacks is added to it, with its page in the gallery
  (`apps/web/src/gallery`), never written in a screen. The checks refuse native controls and `reka-ui` outside the
  kit, but not a control built from `div` and events.
- The website is translated from English, the reference: whoever changes an English page of `apps/site/src` or a
  guide of `docs/guides` translates the change into each language of `apps/site/src/<language>/` in the same commit,
  then marks them. A translation keeps the code, commands, variables, link targets and heading anchors of its source
  as they are; it names the buttons and screens as the interface does in its language (`apps/web/src/i18n`), and as
  the English screens do in a language the interface does not speak.
- Every text of a screen comes from `apps/web/src/i18n`, by `useTexts`: English in `en.ts`, French in `fr.ts` and
  Spanish in `es.ts`, in the words and the register of the glossary, each with its accents. A new text goes into the
  three files at once. The checks refuse a text written in a template, a key missing in a language, and a text left in
  English that the glossary does not keep, but not a text built in a script: pass it through `t` too.
- A test waits for what it expects, never for a fixed time (docs/adr/0060). ESLint refuses the usual forms of a fixed
  wait; the counts of `eslint-suppressions.json`, those written before the rule, only go down. A test the summary of a
  CI run names as unstable is repaired, not left to its second try.
- No emoji anywhere: code, comments, logs, texts of the screens, documentation, commits.
- Times are stored and passed to commands in UTC; the interface shows local time.
- No infrastructure detail in the repository (addresses, server names, buckets, domains, keys): they come from
  environment variables. One exception: `pitrus.dev`, the public address of the project's website, which the
  documentation names and the configuration of the site takes from one place, `apps/site/.vitepress/site.ts`
  (docs/adr/0051). No other domain, and no address of a server, subdomains of `pitrus.dev` included.
- On a server Dokploy manages, the test servers included, everything goes through Dokploy: services, domains,
  variables, volumes, scheduled tasks, deployments. Never a script, a cron job, a file or a container put on the server
  by hand: what lives outside Dokploy is invisible to whoever runs it.

## Finishing a task

1. `pnpm check` passes, and so do the end-to-end suites of the screens the change touches. The CI runs the rest: do not
   run the whole of `pnpm e2e` nor the integration tests of what the change leaves as it was.
2. Tests cover the change: the core with fake adapters, each adapter against the real thing.
3. A changed decision updates `docs/architecture.md` and the guides it changes, and gets an ADR, in the same commit.
   An accepted ADR is never rewritten: a change is an amendment, dated, at its end.
4. Commits follow Conventional Commits: imperative, a header of 72 characters at most, no emoji. Leave the DCO
   sign-off to the person who certifies the contribution, and ask for it before the pull request opens: the CI refuses
   an unsigned commit.
