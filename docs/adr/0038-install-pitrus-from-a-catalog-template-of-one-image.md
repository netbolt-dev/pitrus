# 0038. Install Pitrus from a catalog template of one image, which shows why it refuses to start

- Status: accepted
- Date: 2026-12-21
- Amended: 2026-12-23, the organization, the registry and the first version (see "Amendment" below)

## Context

Pitrus is installed in one click from the catalog of Dokploy (specification, section 2). The template installs the
interface alone, which installs the agent of each server itself (ADR 0027). Step S22 writes that template, and proves
it on the test Dokploy: installed from the template's files alone, Pitrus protects a database and restores it.

The rules of the catalog were read in the repository `Dokploy/templates` at revision `21888459` and in the code of
Dokploy v0.31.12 (revision `62552c32`); `catalog/dokploy/README.md` lists each with its source. What shapes the
template:

- A template is a folder `blueprints/<id>/` of four files: `docker-compose.yml`, `template.toml`, `meta.json` and a
  logo. Its image is pinned to the version of `meta.json`, never `latest`. Its services publish no port and join no
  network: Dokploy's proxy reaches them on `dokploy-network`.
- `template.toml` draws values from helpers. `${password}` draws its characters from `Math.random()`; `${hash:N}` is
  `randomBytes(ceil(N/2))` in hexadecimal, `${base64:N}` is `randomBytes(N)` in base64 (`templates/index.ts`).
- The domain Dokploy generates is `<project>-<6 hex>-<IP with dashes>.sslip.io`, and a template's domain is created
  with `https: false` and no certificate (`templateDomainInput`). Passkeys need HTTPS (ADR 0004): the server refuses
  that origin, and until now it then exited, and the person saw a service that restarts in a loop.
- The interface needs the reference of the agent's image, of its own release, to install agents.
- The image the template names is public and pinned by its digest; it does not exist before publication (step S25,
  locks V6 and V7). A trial before then needs another image, and the brief asks that it install Pitrus "from the
  template's files alone".
- Dokploy's "Import" of a compose service (`compose.import`) takes the base64 of `{compose, config}`, the files of a
  template, and processes `template.toml` as the catalog's deployment does (`deployTemplate`): the same helpers, the
  same environment, mounts and domains.

## Decision

**One service, one image.** The template has a single service, `pitrus`, on the interface's image
(`apps/server/Dockerfile`): the server, the web interface it serves, and the reference of the agent's image of the
same release, given by digest as the build argument `PITRUS_AGENT_IMAGE`. The template pins that one image, to its
version and its digest, and names no agent image. The release workflow builds the agent's image first, then the
interface's with that digest (step S25). The tool data is a named volume on `/var/lib/pitrus`; the server runs as a
user of its own, not root.

**What the template asks.** Nothing of the person. It generates the domain (`${domain}`) and the setup token
(`${hash:64}`: 32 random bytes in hexadecimal, which copies whole by a double click, unlike base64), and sets three
variables: `PITRUS_ORIGIN=http://<domain>`, as the generated domain is served, `PITRUS_SETUP_TOKEN`, and
`PITRUS_TRUST_PROXY=dokploy-traefik` (ADR 0039). It holds no secret in clear.

**A refusal to start that explains itself.** When its settings are wrong, the server writes why to its log as before,
but no longer exits: it opens no tool data, runs nothing, and serves the web interface and `GET /api/status`, which
gives the problem (`origin_missing`, `origin_invalid`, `origin_ip`, `origin_http`, `invalid`) and the setting at
fault. For an origin over HTTP or at an IP address it also gives that origin, reduced to its scheme, host and port
(`new URL(value).origin`); an origin refused for its credentials, path, query or fragment, or that is no address, is
never repeated, since the status answers anyone without a session. Every other route of the API answers 503
`server_refused_to_start`. The interface shows one page, `/start-up`, whatever the address asked: for an origin over
HTTP, attach a domain over HTTPS, set `PITRUS_ORIGIN` to it and deploy again. It never shows the value of another
setting.

**The template's folder.** `catalog/dokploy/blueprints/pitrus` is the folder of `Dokploy/templates` as it is:
submitting the template is a copy. Until publication its image is the placeholder
`registry.invalid/pitrus/pitrus-server:0.1.0@sha256:0…0` and its links are empty; `apps/live/src/catalog.test.ts`
checks every rule, and that these placeholders, and only they, are left for step S25.

**The trial.** `pnpm --filter @pitrus/live s22` builds the agent's image of the commit on the test server, then the
interface's with it, and installs Pitrus as a person tries a template: a compose service created empty, then the
template's files imported into it by `compose.import`, with the line of the image alone replaced by the image built
(`apps/live/src/catalog.ts` refuses any other change). Dokploy then generates the domain and the token, and writes the
environment and the domain, as the catalog would. The trial sees Pitrus refuse the generated domain and its page say
why, does what the page says, and goes through the first visit, the settings, the protection of a database and its
restore at the interface, in Chromium with a virtual passkey.

For HTTPS, the trial turns the generated domain to HTTPS with no certificate type (`certificateType: "none"`), so
that Traefik serves its own default certificate: no public authority is asked, and the name of the test server, which
carries its address, reaches no log of certificate transparency. Dokploy v0.31.12 deploys Traefik 3.8.0, whose entry
point `websecure` has Let's Encrypt as its default resolver; but for such a domain Dokploy writes only the label
`tls=true`, and a router with a TLS section of its own, even empty, does not take the entry point's: "Defining a router
`tls` section (even empty, or with any field such as `certResolver`) replaces the entrypoint TLS configuration for
that router (no merge)" (Traefik's reference of entry points; `applyModel` in `pkg/server/aggregator.go` copies the
entry point's TLS only into a router that has none, at v2.11.0 as at v3.8.3). Chromium accepts that certificate
(`ignoreHTTPSErrors`); it then is a secure context, sets the `__Host-` cookie and creates passkeys with PRF, which was
checked on a local server with a self-signed certificate. Chromium resolves the generated domain to the address it
names (`--host-resolver-rules`), and every request of the trial to Pitrus goes from the page, never from Node, so that
no DNS server is asked for that name.

## Consequences

- The person attaches a domain over HTTPS after the installation: one step the template cannot do, which Pitrus's page
  and `catalog/dokploy/README.md` explain. A person who reads the log sees the same reason.
- A server that refuses to start keeps a port open, with the interface's files and a status that names a setting.
  Nothing else answers: no tool data is opened, no route that changes anything exists.
- The interface's image and the agent's are released together: an interface installs the agent of its own release,
  and a new agent comes with a new interface image. An agent image built apart is set by `PITRUS_AGENT_IMAGE` on the
  service, which overrides the image's.
- The trial proves the template's files, Dokploy's processing of them, the image and the path of a person; not the
  click in the catalog's screen, which reads the same files from the published catalog, nor the published image.
- The release workflow (step S25) must build the agent's image before the interface's and pass its digest, and fill
  the placeholders (the image, the links) and the version in `meta.json` and the image's tag together.
- Risk: if a later Traefik or Dokploy gave a domain with no certificate type the entry point's resolver, the trial
  would ask Let's Encrypt for the generated name and publish it, with the test server's address, in the logs of
  certificate transparency. A release of Dokploy supported for Pitrus is read for that before `s22` runs on it.

## Alternatives considered

- Two images in the template, the interface and the agent: the agent's would only be a variable the interface reads,
  pinned twice, and a person could pin two releases that do not match.
- `${base64:32}` for the setup token: as random, but its `+`, `/` and `=` break a double click's selection.
- `${password}`: `Math.random()`.
- An origin over HTTPS in the template: the generated domain is served over HTTP only, so the first visit would fail
  without saying why.
- Exiting at a refusal, as before: Dokploy restarts the service in a loop, and the reason is only in a log.
- A trial that deploys a compose file written by the trial: it would not prove the template's files, nor Dokploy's
  processing of `template.toml`.
- Publishing a test image to a public registry before step S25: forbidden before the maintainer's agreement (lock V7).
- A certificate from Let's Encrypt in the trial: it publishes the name of the test server, with its address, in the
  logs of certificate transparency.

## Amendment of 2026-12-23: the organization, the registry and the first version

The maintainer created the GitHub organization, `netbolt-dev`, and chose 1.0.0 as the first version. The template now
names the image it will have, `ghcr.io/netbolt-dev/pitrus-server:1.0.0`, on GitHub's registry, where the release
workflow pushes, and its links lead to the repository, the site and its guides. One placeholder is left for step S25:
the digest of the image, all zeros until the release exists, so that the template still cannot be pulled before it.
`apps/live/src/catalog.test.ts` checks that this placeholder, and only it, is left.

## Amendment of 2026-12-23: the release builds the agent's image, then the interface's

The release workflow built both images side by side and gave the interface's none of its build arguments: published so,
an interface would have installed no agent. It now builds the agent's image first, and gives its reference, by version
and digest, to the build of the interface's (`PITRUS_AGENT_IMAGE`), with the commit (`PITRUS_REVISION`) to both. The
steps they share are an action of the repository, `.github/actions/publish-image`, called by the workflow: the
signatures and the attestations keep its identity, the one `SECURITY.md` tells how to check.

## Amendment of 2026-12-24: the template names the image of 1.0.0

Pitrus 1.0.0 is published. The template pins its interface's image by version and digest, in place of the zeros, and
can be imported as it is. The digest exists only once the release workflow has pushed the images: the commit that
writes it into the template comes after the release, on `main`, and the template at the tag of a version still names
the image of the version before (none, for 1.0.0). `catalog.test.ts` checks that the image is a release's, by its
version and a digest, never the zeros.

## Amendment of 2026-12-24: the interface built once for every platform

The server and the interface are built once, on the platform of the machine that builds, and copied into the image of
each platform: see the amendment of the same day of [ADR 0019](0019-agent-image.md), which gives the reason and the test
that keeps it sound.
