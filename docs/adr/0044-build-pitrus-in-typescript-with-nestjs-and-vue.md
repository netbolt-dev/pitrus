# 0044. Build Pitrus in TypeScript, with NestJS and Vue, in one repository

- Status: accepted
- Date: 2026-12-21

## Context

Pitrus has three programs: the interface and its API, the agent that runs next to the databases, and jobs that run
for the time of a procedure. Its core (backup chains, repository format, encryption, signing, planning, retention,
procedures) must run in each of them, and in the browser too, since the master key opens only there
([ADR 0007](0007-open-the-master-key-in-the-browser.md)). The security of the interface should be assembled from
recognized libraries rather than written by hand. Coding sessions run the checks again and again, so they must stay
fast.

## Decision

- **TypeScript everywhere, in one repository**: pnpm workspaces, orchestrated by Turborepo, which runs the tasks of
  each package (build, types, lint, tests) in the order of their dependencies and caches what did not change. Local
  cache only, telemetry turned off (`TURBO_TELEMETRY_DISABLED=1`, through `scripts/turbo.sh`): nothing goes to Vercel.
- **Interface and API**: NestJS, with a Vue 3 interface (a Vite application served by Nest). Security comes from
  recognized libraries: limits on attempts (`@nestjs/throttler`), headers (helmet), sessions, passkeys (WebAuthn,
  [ADR 0004](0004-sign-in-with-passkeys-only.md)). Screens are composed from a kit of Pitrus's own on Reka UI
  ([ADR 0025](0025-build-the-interface-kit-on-reka-ui.md)).
- **Agent**: a standalone Node program, without a framework, in an image that carries the client tools of
  PostgreSQL 19 ([ADR 0019](0019-agent-image.md)). It encrypts with the `age-encryption` library, as the interface
  does ([ADR 0002](0002-encrypt-streams-with-the-age-library.md)).
- **Packages**: `core`, the adapters (`engine-postgres`, `platform-dokploy`, `storage-s3`), `agent`, `server` and
  `web`. A dependency rule, checked at each build, forbids the core to import an adapter.
- **Tool data**: SQLite, through `node:sqlite` and Drizzle
  ([ADR 0003](0003-keep-the-tool-data-in-sqlite-through-node-sqlite.md)).

## Consequences

- One language to review and maintain; the core is one package, imported by the agent, the server and the browser.
- The core must stay free of any Node module or global to run in the browser: its build types it without the types
  of Node.js (ADR 0007).
- NestJS brings its modules and decorators to the server, and its weight; the agent, which runs on every server,
  carries none of it.
- `pnpm check` replays from the cache what did not change, and must never start Turborepo any other way than through
  `scripts/turbo.sh`.

## Alternatives considered

- **Go**: a second language to review and maintain, and a core that would not run in the browser.
- **AdonisJS**: far less widespread, 1.5 million npm downloads in the month before 2026-12-17, against 112 million for
  NestJS.
