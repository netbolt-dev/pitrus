# 0042. License Pitrus under the Apache License 2.0

- Status: accepted
- Date: 2026-12-21
- Amended: 2026-12-21, the notices list only what is bundled, and both images hold LICENSE and NOTICE (see "Amendment" below)

## Context

Pitrus is an open-source tool that runs beside Dokploy, is installed from Dokploy's catalog of templates, and drives
it through its API. The projects it sits closest to are published under the Apache License 2.0 (section 8 of
[the architecture](../architecture.md)):

- Dokploy, outside its `proprietary` folders; the code of its backups is under the Apache License 2.0.
- Databasus, the backup tool its first user runs today, a reference for the engine: its license allows Pitrus to draw
  on it, as long as its notices are kept.

The license has to be chosen before the first contribution: changing it later needs the agreement of every
contributor, or a contributor license agreement, which
[ADR 0049](0049-take-contributions-under-the-dco-with-ai-assistance-declared.md) sets aside.

## Decision

Pitrus is licensed under the Apache License 2.0, the license of Dokploy and of Databasus.

- The repository holds the license text in `LICENSE` and the attribution in `NOTICE` ("The Pitrus Authors").
- Contributions are licensed under the same license, as its section 5 states; the Developer Certificate of Origin
  records that each contributor may submit them (ADR 0049).
- The packages declare `Apache-2.0`, and the build of the interface writes the notices of the packages it bundles
  into its `dist/`.

## Consequences

- The same terms as the platform Pitrus extends: whoever already runs Dokploy or Databasus accepts nothing new.
- The license is permissive, with an explicit patent license from each contributor: anyone may run, change and
  redistribute Pitrus without publishing their changes.
- Every dependency must have a license compatible with the Apache License 2.0, and the notices of what an image
  bundles must ship with it.

## Alternatives considered

- **Another license.** None was weighed in detail: sharing the license of the platform and of the tool Pitrus draws
  on was the deciding reason.

## Amendment of 2026-12-21: what the images ship

The preparation of the publication (S25) checked what the images ship, and found two gaps:

- The notices of the interface listed every package the build read, some it then dropped whole, such as the
  development tools of Vue, one of them with no license text. They now list only the packages whose code or files
  (the fonts) end up in `dist/`.
- Neither image held Pitrus's own `LICENSE` and `NOTICE`, which the Apache License 2.0 asks a redistribution to give.
  Both images now hold them in `/app`.

The interface's image holds the notices of the interface in `/app/web/THIRD-PARTY-LICENSES.txt`, the fonts included.
The server and the agent are not bundled: each package under their `node_modules/` keeps its own license text, in its
license file, or in its readme for the few that hold none, and the text of `LICENSE` covers drizzle-orm, under the
Apache License 2.0 without a license file. A unit test of each program runs its Dockerfile's `pnpm deploy` and fails on
a package whose license text the image would not hold.
