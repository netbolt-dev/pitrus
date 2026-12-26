# The template of Pitrus for the catalog of Dokploy

`blueprints/pitrus/` is the template of Pitrus in the exact form the repository
[Dokploy/templates](https://github.com/Dokploy/templates) takes it: submitting it is a copy of that folder to
`blueprints/pitrus/` there. It installs the interface alone; the interface installs the agent of each server itself,
from the first database protected there (ADR 0027). Why it is shaped so: [ADR 0038](../../docs/adr/0038-install-pitrus-from-a-catalog-template-of-one-image.md).

| File                 | What it holds                                                                     |
| -------------------- | --------------------------------------------------------------------------------- |
| `docker-compose.yml` | the service `pitrus`: the interface's image, its data volume, its three variables |
| `template.toml`      | the generated domain, the setup token, the environment, the domain's port         |
| `meta.json`          | the entry of the catalog: id, name, version, description, logo, links and tags    |
| `pitrus.svg`         | the logo of Pitrus, the same as `docs/logo/pitrus.svg`                            |

## Installing it

Dokploy generates a domain on `sslip.io`, served over plain HTTP, and the setup token. Signing in needs HTTPS: on
that domain, Pitrus refuses to start and its page says what to do (ADR 0038):

1. In the service's Domains tab, attach a domain over HTTPS (or edit the generated one: HTTPS on, a certificate).
2. In its Environment tab, set `PITRUS_ORIGIN` to `https://` and that domain.
3. Deploy again, open the domain, and create the first account with `PITRUS_SETUP_TOKEN`, read in the same tab.

## The rules it follows

Each rule is checked by `apps/live/src/catalog.test.ts`, part of `pnpm check`, under its number. The sources:

- **T**: the repository Dokploy/templates at revision `21888459532a1c8bec331ed902b108f6d85179da` (20/12/2026): its
  `README.md`, `CONTRIBUTING.md`, `AGENTS.md`, `.github/copilot-instructions.md`, `.github/workflows/validate.yml`,
  `build-scripts/generate-meta.js`, `build-scripts/validate-docker-compose.ts` and
  `build-scripts/validate-template.ts`.
- **D**: Dokploy v0.31.13, revision `3a4b5aeb9249dd0e3209394fd04cf6625d5ab0b0`: `packages/server/src/templates/`
  (`index.ts`, `processors.ts`), `apps/dokploy/server/api/routers/compose.ts` (`deployTemplate`, `import`) and
  `packages/server/src/services/permission.ts` (`templateDomainInput`). They read the same as at v0.31.12
  (revision `62552c32d3f70d9fd07f790e5bc278154ecb1fbe`), where the rules were first read.
- **P**: Pitrus itself (ADR 0038, ADR 0039).

| Rule | What                                                                                                          | Source                                                     | How the template meets it                                                                                                     |
| ---- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| R1   | the folder is named as the template's id, in lowercase with hyphens                                           | T: `generate-meta.js`, `CONTRIBUTING.md`, `AGENTS.md`      | `blueprints/pitrus`, id `pitrus`                                                                                              |
| R2   | the folder holds `docker-compose.yml`, `template.toml`, `meta.json` and the logo                              | T: `validate.yml`, `generate-meta.js`, `README.md`         | those four files, nothing else                                                                                                |
| R3   | `meta.json` has `id`, `name`, `version`, `description`, `links` (`github`, `website`, `docs`), `logo`, `tags` | T: `generate-meta.js`, `CONTRIBUTING.md`                   | every field; the links lead to the repository, the site and its guides                                                        |
| R4   | the logo is a file of the folder, SVG preferred                                                               | T: `generate-meta.js`, `copilot-instructions.md`           | `pitrus.svg`, the logo of Pitrus                                                                                              |
| R5   | no `version`, no `container_name`, no `networks`, no published port                                           | T: `validate-docker-compose.ts`, `AGENTS.md`               | none; `expose: 3000`, which Dokploy's proxy reaches on `dokploy-network`                                                      |
| R6   | services named in lowercase without underscores, the main one as the folder                                   | T: `validate-docker-compose.ts`, `copilot-instructions.md` | one service, `pitrus`                                                                                                         |
| R7   | a restart policy; persistent data in named volumes, never an absolute path of the host                        | T: `AGENTS.md`, `copilot-instructions.md`                  | `restart: unless-stopped`; the volume `pitrus-data` at `/var/lib/pitrus`                                                      |
| R8   | an image pinned to a version that matches `meta.json`, never `latest`                                         | T: `AGENTS.md`, `copilot-instructions.md`, `README.md`     | tag `1.2.0`, the version of `meta.json`, and a digest                                                                         |
| R9   | a `[config]` section; each domain names its service and port, its host from a variable                        | T: `validate-template.ts`, `README.md`                     | one domain: service `pitrus`, port 3000, host `${main_domain}` from `${domain}`                                               |
| R10  | `env` as `KEY=VALUE` entries; each mount with `filePath` and `content`                                        | T: `validate-template.ts`                                  | two entries; no mount                                                                                                         |
| R11  | values from the helpers of Dokploy and the template's own variables                                           | T: `README.md`; D: `processors.ts`                         | `${domain}`, `${hash:64}` and two variables; the person types nothing                                                         |
| R12  | an address built from the generated domain is in HTTP by default                                              | T: `AGENTS.md`, `copilot-instructions.md`                  | `PITRUS_ORIGIN=http://${main_domain}`: Pitrus then shows why it does not start (P)                                            |
| R13  | open source software only                                                                                     | T: `CONTRIBUTING.md`                                       | Apache License 2.0 (`LICENSE`)                                                                                                |
| R14  | secrets from `randomBytes`: `${hash:N}` or `${base64:N}`, never `${password}`, which draws on `Math.random()` | D: `templates/index.ts`; P                                 | `setup_token = "${hash:64}"`: 32 random bytes in hexadecimal                                                                  |
| R15  | no secret in clear; every variable of the compose file set by `template.toml`                                 | T: `AGENTS.md`; P                                          | the setup token is generated at each installation; `PITRUS_ORIGIN` and `PITRUS_SETUP_TOKEN` are set                           |
| R16  | the interface alone, which trusts only the proxy of Dokploy                                                   | P: ADR 0027, ADR 0039                                      | one service; `PITRUS_TRUST_PROXY=dokploy-traefik`; no setting of development, no agent image (it is in the interface's image) |
| R17  | the image of a release, by its version and its digest                                                         | P: ADR 0038                                                | the interface's image of the release, whose digest the release workflow gives                                                 |

`README.md` of Dokploy/templates also asks that a template be tried on a real Dokploy before its pull request:
`pnpm --filter @pitrus/live s22` does that, with the template's files alone (ADR 0038).

## What each release changes

After each release, in a commit of its own, since the digest exists only once the images are published:

- the digest of the image line: that of the release's interface image, which the release workflow builds after the
  agent's image, passing that image's digest as the build argument `PITRUS_AGENT_IMAGE`, and the release's version as
  `PITRUS_VERSION`;
- `version` in `meta.json` and the image's tag, together (R8).
