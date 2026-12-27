# 0041. Prove each release by the user journeys, played at the interface on a test Dokploy

- Status: accepted
- Date: 2026-12-21
- Amended: 2026-12-24, the restores alone gate a release (see "Amendment of 2026-12-24: a short trial gates a release"
  below); 2026-12-24, and only a release that changes what a restore goes through (see "Second amendment of 2026-12-24:
  no trial for what a restore does not go through" below); 2026-12-27, and once the whole CI passed on its commit (see
  "Fourth amendment of 2026-12-27: the images wait for the CI" below)

## Context

The release chain asks for real backups and restores of each major version of PostgreSQL before each version of the
tool (specification, section 6). Each step of the v1 proved its own part on the test Dokploy with a tool of its own:
the agent and its restarts (`agent`), the restore by the development tool (`restore`), each screen on a Pitrus run on
the developer's machine (`s16`, `s17`, `s18`), the monitoring through a relay of the trial's (`monitoring`), the
installation from the catalog template (`s22`). None of them plays what a person does from the installation to the
last discard, on the Pitrus a person gets, for every version at once.

The interface's alerts were proven by a shell of the trial's that relayed what the interface computed: not by the
`MonitoringService` of a deployed server posting to the channel itself. The delays of the server are settings
(ADR 0031), but the template's compose file lists its environment in full: a Pitrus installed from it runs with the
production delays, and the agent it installs too, since the interface writes none.

The interface lets a restore and a discard run beside the other procedures on one agent, and holds a platform key for
the session for fifteen minutes; a copy back and a repoint wait for the agent's other procedures (ADR 0033).

## Decision

A suite of `apps/live`, `journeys`, plays the user journeys at the interface, on a Pitrus installed from the files of
its catalog template as `s22` installs it (ADR 0038): its image built on the server from the commit, the generated
domain refused over HTTP, then served over HTTPS with the default certificate of Dokploy's proxy, the first visit with
the setup token. It runs before each version, and its phases are, in order:

- `install`, `settle` (storage, master key, access, and an alert channel in JSON at the trial's receiver), `protect`
  (the agent installed from the first protection, then one database of each of the five versions);
- `restore`: each database restored to a minute between two rows, two at a time, its rows counted with SQL in the
  restored database itself, then discarded;
- `copy-back` and `repoint` (step S18): each followed by a new restore to the minute, and after the repoint no
  replication slot left in the original;
- `alert`: a complete segment an index lists deleted from the repository, and `repository-damaged` received from the
  deployed server's own monitoring, at the production delays, within five minutes;
- `deactivate`: each database deactivated, its start-up settings given back as they were;
- `large-database`, played only when named: the large database of the trials (ADR 0030) protected, restored, switched
  over and given back, each duration measured.

The suite runs in the sealed mode, the product's default; the two other modes run on demand (`PITRUS_LIVE_MODES`),
since steps S16 to S18 prove them. A phase played alone plays first, as its set-up, the installation, settings and
protection it needs. A run passes only if no alert reaches the channel before the alert phase, no secret the trial
knows shows in Pitrus's logs, and the page logs no error.

A version is released only once `journeys` and `PITRUS_LIVE_ONLY=large-database pnpm --filter @pitrus/live journeys`
both passed on the test Dokploy, on the commit released.

The suite does not take the lock of the interface's trials (`holdInterfaceTrial`): that lock keeps apart the trials
that run a Pitrus server on the developer's machine; a Pitrus installed on the test Dokploy names its agents and
procedures by chance, and the run's own lock (its prefix) keeps two runs of the same lane apart.

## Consequences

- One command says whether a commit can be released, and a failed phase replays alone, with its set-up.
- What the suite proves: the template's installation path, the first visit, the agent installed and certified by
  the interface, a restore to the minute to the row of each version, both switchovers and a restore after each, no
  slot left after a repoint, an alert of the interface by the direct path, the discard and the deactivation, and the
  durations on a database of a real size, on the release of Dokploy the test server runs.
- What it does not prove, and what does: the published image, its signature, its SBOM and its provenance (the CI,
  step S25); a real domain with a certificate of a public authority; the formats of Discord and Slack (unit tests of
  the core); a hardware passkey, or one without PRF; the agent's alerts and heartbeat (`monitoring`, the agent's
  integration tests); the tool's backup and its restore elsewhere (S21); the retention (S19); an upgrade from one
  version of Pitrus to the next, which has no earlier version yet; other releases of Dokploy (`long-chain` and the
  adapter's `live`, to replay at each); real applications stopped and started again; a long chain (`long-chain`).
- The suite takes about an hour with the switchovers of five versions, which run one at a time on an agent, and the
  large database's phase about two hours and a quarter more, its restores near twenty minutes each: it is a gate of a
  release, not of each change.
- The trial's own SQL jobs (rows written, rows counted) run with the owner's key: Pitrus creates its services with the
  member's key outside the lock of the trials, and Dokploy writes the member's whole list of services back at each
  creation (ADR 0014), so a job of the trial's created with the member's key at the same moment may lose its access.
- Before the run's services are deleted, Pitrus's logs, its audit log and the logs of the services it left (its
  jobs) are kept, masked, in the git folder (`.git/pitrus-live/kept-logs/`): a failed phase can be read after the
  run.
- A failure of the suite in the product is fixed with a test that proves it, as any defect.

## Alternatives considered

- Chaining the existing trials (`s22`, `s17`, `s18`, `monitoring`): each proves one journey on one version, most on
  a Pitrus run on the developer's machine, and the alerts through a relay; their sum never plays a person's whole
  path on the Pitrus a person installs.
- Shortening the server's delays in the suite by editing the template's environment: the Pitrus tried would not be
  the one released. An alert the interface raises at once, a damaged repository, proves the direct path at the
  production delays.
- Playing every access mode by default: it triples the time, for what steps S16 to S18 already prove; a release that
  changes the access plays them on demand.

## Amendment of 2026-12-24: a short trial gates a release

The gate of this record took more than three hours of the test server, driven from a developer's machine that had to
stay awake: too long for what it adds to a release that changes little. The maintainer replaces it with the one
question a person asks of Pitrus, whether a database comes back.

A version is released once `PITRUS_LIVE_ONLY=restore pnpm --filter @pitrus/live journeys` passed on the test Dokploy:
Pitrus installed from its template, a database of each version protected, rows written, each database restored to a
minute between two rows and its rows counted. `PITRUS_LIVE_VERSIONS` narrows it to one version while trying a change.
It runs on the commit released, or on one that only documentation, translations and the release itself separate from
it.

The rest is no longer a gate. The switchovers, the alert, the deactivation, the large database and the long chain
(`long-chain`) are played on demand, by whoever changes what they prove. What a release then leaves unproven on Dokploy
is said here rather than supposed: a defect that only shows in a switchover, at a real size or on a long chain is met
later, by the integration tests of the CI or by a person. A restore goes next to the original, which such a defect in
a restore leaves untouched; a copy back and a repoint act on the original, and keep their checks before they start.

## Second amendment of 2026-12-24: no trial for what a restore does not go through

Version 1.0.1 only brings a dialog in front of another, and the first amendment asked it for the same half hour of the
test server as a change of the agent. The maintainer keeps the trial for the versions it can say something about:

| What changed since the last version                                                                 | What the release asks for                                     |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Screens, website, documentation, translations, tests, development tools                             | The CI alone                                                  |
| Packages (core, PostgreSQL engine, Dokploy adapter, storage), agent, server, keys, catalog template | The CI, and `PITRUS_LIVE_ONLY=restore` once                   |
| Among them, the copy back or the repoint                                                            | The CI, and `PITRUS_LIVE_ONLY=restore,copy-back,repoint` once |

"Once" is for a version, on its last commit, never for each change. The large database and the long chain stay on
demand.

Nobody sorts the files: `pnpm --filter @pitrus/live trial-needed` reads what changed since the last tag and answers, and
`release.yml` writes its answer on the release pull request at each push to `main`. It informs, and blocks nothing: the
maintainer merges.

What it leaves out on purpose:

- The version and the digest a release writes in the catalog template once it is published: they would ask the next
  version for a trial every time.
- The lock file alone: Renovate renews it every week. A dependency an installation runs counts by its `package.json`;
  what changes below it is met by the integration tests of the CI, on real PostgreSQL servers and a real bucket.
- A screen that would break on a real Dokploy only: the end-to-end tests play the journeys of the interface on a fake
  one. The code of the keys, which the browser runs, does count.
- A change of the switchovers in a file whose name does not say so: whoever makes it plays their phases.

## Third amendment of 2026-12-26: the way in of the trial, and the way back

Each person now chooses how they sign in (docs/adr/0057), and the trials knew the passkey alone.

- `PITRUS_LIVE_SIGN_IN=totp` has the person of `journeys` sign in with a password and a TOTP, typed at each confirmation
  with a new code; without it, a passkey answers as before. Either is enough for a release: what a restore goes through
  is the same once the keys are open. A version that changes the password plays that one.
- A new phase, `come-back`, loses every way in but the rescue file, signs in with it, gives the key of Dokploy again and
  restores a database to a minute. It shows on a real Dokploy that the file is enough to read the backups, and that the
  signing keys of the agents came back with it. It is played by default, and on demand beside `restore` for a version
  that changes the rescue file.

## Fourth amendment of 2026-12-27: the images wait for the CI

"The CI" of the table above meant what each pull request had run. A pull request now runs the tests of what it touches,
on PostgreSQL 15 and 19 (docs/adr/0060): the versions between them, and the extensions, are tested on `main` and on the
pull request of the release. `release.yml` therefore waits for the CI of the commit it publishes, every long test on
every version, before it builds an image. When a test fails there, the version is tagged and nothing is published: once
the failed jobs of the CI pass, those of `release.yml` run again.
