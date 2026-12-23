#!/bin/sh
# Installs the git hooks of lefthook.yml: the prepare script, run by `pnpm install`.
# Outside a git checkout (an archive, a container build) there is nothing to install.
set -eu

if ! git rev-parse --git-dir >/dev/null 2>&1; then
  echo "Not a git checkout: git hooks not installed."
  exit 0
fi

exec lefthook install
