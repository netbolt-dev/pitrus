#!/bin/sh
# Lints the GitHub Actions workflows: actionlint for syntax and expressions, zizmor for security.
# Offline: zizmor's online audits run in CI only.
set -eu

for tool in actionlint zizmor; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "$tool is not installed: see Prerequisites in CONTRIBUTING.md." >&2
    exit 1
  fi
done

actionlint
zizmor --offline --no-progress --quiet .github
