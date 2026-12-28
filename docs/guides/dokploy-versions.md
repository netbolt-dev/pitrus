# Supported Dokploy versions

Dokploy's API has no version of its own: a release of Dokploy can rename a route, change what one takes, or change how
it deploys a service, and Pitrus drives everything through that API. So Pitrus supports the releases of Dokploy it was
checked against, and only those.

| Pitrus | Dokploy  |
| ------ | -------- |
| 1.3.0  | v0.31.13 |
| 1.2.0  | v0.31.13 |
| 1.1.0  | v0.31.13 |
| 1.0.1  | v0.31.13 |
| 1.0.0  | v0.31.13 |

The list is in the code: `SUPPORTED_DOKPLOY_RELEASES` in
[`packages/platform-dokploy/src/version.ts`](../../packages/platform-dokploy/src/version.ts), which holds the release
the client of the Dokploy API was generated from
(`GENERATED_FROM` in `packages/platform-dokploy/src/generated/routes.ts`).

## What Pitrus checks

Pitrus reads the release of the panel (the route `settings.getDokployVersion`, which any key may read) before the first
call of each session with Dokploy, and checks it against that list. A release outside the list is not refused, since
it may well work. While the session holds the Dokploy key, the top of **Databases**, where procedures start, says
when the release is outside the list: **The platform runs release …, which this version of Pitrus was not verified
against**. Nothing is refused, but a procedure may fail midway: before you upgrade Dokploy, check this page.

In manual mode, Pitrus calls no route of Dokploy: the instructions follow the screens of the supported release.

## Before you upgrade Dokploy

Upgrade Dokploy to a release this page lists, or wait for a release of Pitrus that lists the one you want. The
protection itself does not depend on Dokploy: the agents keep backing up while Dokploy is down or upgraded, since they
call no route of it. What may break on an unsupported release are the procedures: protecting a database, installing
an agent, restoring and discarding.

## What supporting a new release takes

For contributors, the steps to support a release of Dokploy:

1. Generate the client from that release's `openapi.json`:
   `pnpm --filter @pitrus/platform-dokploy generate:client <release tag>`, then `pnpm check`.
2. Run the adapter's contract checks against a Dokploy of that release, with a dedicated member's key:
   `pnpm --filter @pitrus/platform-dokploy live`. It calls every route the procedures use, and checks what the adapter
   relies on: the rights of a member, the creation of services one at a time, the logs of a job, the deletion of a
   service and its volumes.
3. Run the trials of the procedures on that release, which `AGENTS.md` lists under `pnpm --filter @pitrus/live`: at
   least `s22` (installing from the catalog template, protecting, restoring to a minute and discarding, at the
   interface) and `long-chain` (a restore to a late minute of a long chain, which once failed on how Dokploy deploys a
   large compose service), on the panel and on a remote server (`PITRUS_LIVE_SERVER`).
4. Write the release in the table above. `SUPPORTED_DOKPLOY_RELEASES` takes the release the client was generated
   from: the release before leaves the list, unless it is added by hand and its trials still pass.

## What the adapter relies on in Dokploy

These behaviours of Dokploy v0.31.13 shape the adapter, and are the first to check on a new release:

- **The rights of a member.** A member is limited to the projects, environments and services it was given, and cannot
  give itself more. Dokploy gives a member the services it creates by rewriting its list of services: two creations at
  once can leave one out, so the adapter creates one service at a time and reads each back.
- **The size of a compose service.** Dokploy writes a compose service's file and its environment on the server through
  shell commands that carry each, encoded in base64, as one argument, which Linux bounds: past about 95 KB, the
  deployment fails without a line of log. The adapter refuses a service whose file and environment weigh more than
  80,000 bytes together.
- **The data folder of a database.** Dokploy chooses where a database's data volume is mounted from its image, once,
  when it creates the database: `/var/lib/postgresql/<version>/docker` from PostgreSQL 18, `/var/lib/postgresql/data`
  before. Since v0.31.13, it does so for PostGIS, pgvector and TimescaleDB too, which v0.31.12 mounted on
  `/var/lib/postgresql/data` at any version. A restored database is a new database: it gets the folder of the release
  that creates it, while the restore expects its original's. On one of these three images from PostgreSQL 18, a
  database created before v0.31.13 whose `PGDATA` lies in `/var/lib/postgresql/data` gets a restored database mounted
  elsewhere, which the restore refuses at its last check.
- **The environment of a database.** Dokploy reads it with dotenv 16.4.5. The adapter reads it the same way, and
  refuses what it cannot read alike.
- **Deleting on a remote server out of reach.** `compose.delete` ignores the failure to remove the service's folder
  there; the interface says so when it happens.
- **A slow panel.** Reads and updates are retried a few times on a timeout or a 502, 503 or 504. Creations are looked
  for by name, never retried blindly; deployments, stops and deletions are not retried.

The [architecture](../architecture.md), sections 5 and 7, and
[ADR 0014](../adr/0014-dokploy-adapter.md) give the full list, with what was verified on a test Dokploy.
