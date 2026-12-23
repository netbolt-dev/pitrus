#!/bin/sh
# Runs Turborepo with its telemetry and update check off, whatever the machine's settings.
# `pnpm check` and `pnpm -w turbo <arguments>` go through this script, from any folder of the repository; the remote
# cache is off in turbo.json. Turborepo called any other way (`npx turbo`, `pnpm exec turbo`, `pnpm turbo` from a
# package folder) sends its telemetry.
set -eu

root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)

# The checks run on the major version of Node.js in .nvmrc, the one of the CI.
required=$(cut -d . -f 1 "$root/.nvmrc")
current=$(node --version)
if [ "$(echo "$current" | cut -c 2- | cut -d . -f 1)" != "$required" ]; then
  echo "This is Node.js $current; the repository uses Node.js $required (.nvmrc): run nvm use." >&2
  exit 1
fi

TURBO_TELEMETRY_DISABLED=1
TURBO_NO_UPDATE_NOTIFIER=1
DO_NOT_TRACK=1

# What the cache cannot see in the files: the commit the secrets check scans, and the versions of the
# tools that are not npm packages, since a new version can find new problems. turbo.json hashes them, and
# packages/core/turbo.json the version of age, which the tests of the core run.
# The version of shellcheck counts too: actionlint runs it on the scripts of the workflows when it is installed.
version_of() {
  if command -v "$1" >/dev/null 2>&1; then
    "$@" 2>/dev/null | tr -s '\n' ' '
  else
    echo missing
  fi
}
PITRUS_GIT_HEAD=$(git rev-parse HEAD 2>/dev/null || echo none)
PITRUS_GITLEAKS_VERSION=$(version_of gitleaks version)
PITRUS_ACTIONLINT_VERSION=$(version_of actionlint -version)
PITRUS_ZIZMOR_VERSION=$(version_of zizmor --version)
PITRUS_SHELLCHECK_VERSION=$(version_of shellcheck --version)
PITRUS_AGE_VERSION=$(version_of age --version)

export TURBO_TELEMETRY_DISABLED TURBO_NO_UPDATE_NOTIFIER DO_NOT_TRACK
export PITRUS_GIT_HEAD PITRUS_GITLEAKS_VERSION PITRUS_ACTIONLINT_VERSION PITRUS_ZIZMOR_VERSION PITRUS_SHELLCHECK_VERSION
export PITRUS_AGE_VERSION

exec turbo "$@"
