# The image of the agent, which the jobs of the procedures run on too (docs/adr/0019-agent-image.md): Node.js at the
# version of .nvmrc, and the client tools of PostgreSQL 19 (psql, pg_receivewal, pg_basebackup, pg_isready). Built
# from the root of the repository: docker build --file apps/agent/Dockerfile . (Dockerfile.dockerignore, next to it,
# lets only what the build needs in).
#
# Base images are pinned by the digest of their multi-architecture index, so that the image builds the same on an
# arm64 laptop and on an amd64 server, each for its own architecture.

# Node.js 26.15.1 on Debian 13 (trixie), slim.
ARG NODE_IMAGE=node:26.15.1-trixie-slim@sha256:733cc443cf6497f7bbaa3e522c0367f36a806b53713eae68cbc28bfbc5e8849b
# PostgreSQL 19.0 on Debian 13 (trixie): only its client tools and libpq are taken, never its server nor its VOLUME.
ARG POSTGRES_IMAGE=postgres:19-trixie@sha256:ffa9a6909478743bc0d0ad74a0540bba05b2986730665aa4ad8b092ec0422553

# The client tools of PostgreSQL 19 and the libpq they link, gathered under /out for the final image.
FROM ${POSTGRES_IMAGE} AS postgres-tools
RUN set -eu; \
    libpq="$(find /usr/lib -name 'libpq.so.5' | head -n 1)"; \
    mkdir -p /out/bin /out/lib; \
    for tool in psql pg_receivewal pg_basebackup pg_isready; do cp "/usr/lib/postgresql/19/bin/$tool" /out/bin/; done; \
    cp -P "$(dirname "$libpq")"/libpq.so.5* /out/lib/

# The agent built, then gathered with its production dependencies alone.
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
COPY apps/agent apps/agent
ENV CI=true
RUN pnpm install --frozen-lockfile --ignore-scripts --filter "@pitrus/agent..."
RUN pnpm --filter "@pitrus/agent..." run build
# The agent's folder with its production dependencies alone, the packages of the workspace copied with their dist/.
RUN pnpm --filter @pitrus/agent deploy --legacy --prod --ignore-scripts /out

FROM ${NODE_IMAGE}
# The libraries the client tools of PostgreSQL link besides libpq, from Debian 13 as in the image they come from.
RUN set -eu; \
    apt-get update; \
    apt-get install --yes --no-install-recommends \
      libgssapi-krb5-2 libldap2 liblz4-1 libreadline8t64 libssl3t64 libzstd1 zlib1g; \
    rm -rf /var/lib/apt/lists/*
COPY --from=postgres-tools /out/bin/ /usr/local/bin/
COPY --from=postgres-tools /out/lib/ /usr/local/lib/
RUN set -eu; \
    ldconfig; \
    for tool in psql pg_receivewal pg_basebackup pg_isready; do \
      if ldd "/usr/local/bin/$tool" | grep -q 'not found'; then ldd "/usr/local/bin/$tool" >&2; exit 1; fi; \
      "$tool" --version; \
    done; \
    node --version
# The agent's user, not root. Every folder the agent and its jobs mount a volume on exists in the image, owned by it,
# so that a new volume mounted there first by this image takes that owner (docs/adr/0019-agent-image.md): the agent's
# data, a job's control folder, and the work folder of a restore, where its fetch task writes.
RUN set -eu; \
    groupadd --system --gid 10001 pitrus; \
    useradd --system --uid 10001 --gid pitrus --home-dir /var/lib/pitrus-agent --no-create-home \
      --shell /usr/sbin/nologin pitrus; \
    install --directory --owner pitrus --group pitrus --mode 0700 /var/lib/pitrus-agent; \
    install --directory --owner pitrus --group pitrus --mode 0755 /pitrus-control; \
    install --directory --owner pitrus --group pitrus --mode 0700 /pitrus/work
COPY --from=build /out /app
# Pitrus's license and attribution. Each package under node_modules/ keeps its own license file
# (src/image.test.ts).
COPY LICENSE NOTICE /app/
# The program in the PATH, as the jobs of the procedures name it (`pitrus-agent restore-fetch`, docs/adr/0021).
RUN set -eu; \
    printf '#!/bin/sh\nexec node /app/dist/index.js "$@"\n' > /usr/local/bin/pitrus-agent; \
    chmod 0755 /usr/local/bin/pitrus-agent
# What the image was built from, given by the build: the commit, which the agent and the jobs may print.
ARG PITRUS_REVISION=unknown
ENV PITRUS_REVISION=${PITRUS_REVISION} NODE_ENV=production
LABEL org.opencontainers.image.title="Pitrus agent" \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.revision=${PITRUS_REVISION}
USER pitrus
WORKDIR /app
CMD ["node", "--max-old-space-size=256", "dist/index.js"]
