#!/bin/sh
# Scans the git history reachable from HEAD for secrets, with their values redacted.
# The pre-commit hook scans staged changes; CI runs this script through `pnpm check`.
set -eu

if ! command -v gitleaks >/dev/null 2>&1; then
  echo "gitleaks is not installed: see Prerequisites in CONTRIBUTING.md." >&2
  exit 1
fi

exec gitleaks git --redact --no-banner --verbose --log-opts=HEAD .
