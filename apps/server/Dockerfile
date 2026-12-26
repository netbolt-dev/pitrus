# The image of the interface (docs/adr/0038): the server, which serves the built web interface, on Node.js at the
# version of .nvmrc. It is the one image the catalog template runs; the image of the agents it installs is set when it
# is built (PITRUS_AGENT_IMAGE, the agent of the same release, by digest), so that the template pins a single image.
# Built from the root of the repository: docker build --file apps/server/Dockerfile . (Dockerfile.dockerignore, next
# to it, lets only what the build needs in).
#
# Base images are pinned by the digest of their multi-architecture index, so that the image builds the same on an
# arm64 laptop and on an amd64 server, each for its own architecture.

# Node.js 26.15.1 on Debian 13 (trixie), slim: the same as the agent's.
ARG NODE_IMAGE=node:26.15.1-trixie-slim@sha256:733cc443cf6497f7bbaa3e522c0367f36a806b53713eae68cbc28bfbc5e8849b

# The server and the interface built, then the server gathered with its production dependencies alone.
# On the platform of the machine that builds, once for every platform of the image: what it gathers is JavaScript, the
# same everywhere (src/image.test.ts), and emulating another processor to make it again crashes at times.
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS build
WORKDIR /src
# pnpm at the exact version of packageManager, checked against the digest written there before it is installed.
COPY package.json ./
RUN set -eu; \
    manager="$(node -p 'require("./package.json").packageManager')"; \
    version="${manager#pnpm@}"; version="${version%%+*}"; \
    expected="${manager##*+sha512.}"; \
    cd /tmp; npm pack --silent "pnpm@$version" > /dev/null; \
    actual="$(sha512sum "pnpm-$version.tgz" | cut -d ' ' -f 1)"; \
    if [ "$actual" != "$expected" ]; then echo "pnpm $version does not match packageManager" >&2; exit 1; fi; \
    npm install --global --no-audit --no-fund "/tmp/pnpm-$version.tgz"; \
    rm "/tmp/pnpm-$version.tgz"; \
    pnpm --version
COPY pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages packages
COPY apps/server apps/server
COPY apps/web apps/web
# The interface shows the logo of docs/logo, and links to the website at the address apps/site/.vitepress/site.ts
# names (docs/adr/0051), which its build reads.
COPY docs/logo docs/logo
COPY apps/site/.vitepress/site.ts apps/site/.vitepress/site.ts
ENV CI=true
RUN pnpm install --frozen-lockfile --ignore-scripts --filter "@pitrus/server..." --filter "@pitrus/web..."
RUN pnpm --filter "@pitrus/server..." --filter "@pitrus/web..." run build
# The server's folder with its production dependencies alone, the packages of the workspace copied with their dist/,
# and its migrations (drizzle/), which it applies as it starts.
RUN pnpm --filter @pitrus/server deploy --legacy --prod --ignore-scripts /out

FROM ${NODE_IMAGE}
# The server's user, not root. The tool data is a volume on /var/lib/pitrus, which exists in the image, owned by it,
# so that a new volume mounted there takes that owner.
RUN set -eu; \
    groupadd --system --gid 10001 pitrus; \
    useradd --system --uid 10001 --gid pitrus --home-dir /var/lib/pitrus --no-create-home \
      --shell /usr/sbin/nologin pitrus; \
    install --directory --owner pitrus --group pitrus --mode 0700 /var/lib/pitrus
COPY --from=build /out /app
# The interface, with the notices of the packages it bundles, fonts included (web/THIRD-PARTY-LICENSES.txt).
COPY --from=build /src/apps/web/dist /app/web
# Pitrus's license and attribution. Each package under node_modules/ keeps its own license text: in its license file,
# or in its readme for the few that hold none; drizzle-orm, under the Apache License 2.0 without a license file, is
# covered by the text of LICENSE (src/image.test.ts).
COPY LICENSE NOTICE /app/
# The image of the agents this interface installs: the agent of the same release, with its digest, given by the build.
# Empty, the interface installs no agent, and says so.
ARG PITRUS_AGENT_IMAGE=
# What the image was built from, given by the build: the commit, and the version of a release. Without a version, the
# interface offers no update (docs/adr/0058).
ARG PITRUS_REVISION=unknown
ARG PITRUS_VERSION=
ENV NODE_ENV=production \
    PITRUS_WEB_ROOT=/app/web \
    PITRUS_DATABASE=/var/lib/pitrus/pitrus.sqlite \
    PITRUS_AGENT_IMAGE=${PITRUS_AGENT_IMAGE} \
    PITRUS_REVISION=${PITRUS_REVISION} \
    PITRUS_VERSION=${PITRUS_VERSION}
LABEL org.opencontainers.image.title="Pitrus" \
      org.opencontainers.image.description="Point-in-time recovery for the PostgreSQL databases of Dokploy" \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.revision=${PITRUS_REVISION}
USER pitrus
WORKDIR /app
EXPOSE 3000
CMD ["node", "dist/main.js"]
