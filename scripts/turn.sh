#!/bin/sh
# Runs a command once no other checkout of the repository on this machine runs one of its own this way: `pnpm check`,
# `pnpm e2e` and `pnpm screenshots` (docs/adr/0060). Two of them at once take longer than one after the other, fail
# tests on their time limits, and the end-to-end tests share their ports.
#
# The lock is the system's, on a file of the git folder that every worktree shares: it goes with the command, even
# killed. The file names who holds it, for whoever waits. No wait in the CI, which has a machine for each job, with
# PITRUS_NO_TURN=1, or where the system has neither lockf (macOS) nor flock (Linux).
set -eu

if [ -n "${CI:-}" ] || [ -n "${PITRUS_NO_TURN:-}" ]; then
  exec "$@"
fi

lock="$(git rev-parse --path-format=absolute --git-common-dir)/pitrus-turn.lock"
if command -v lockf >/dev/null 2>&1; then
  try() { lockf -k -s -t 0 "$lock" true; }
  hold() { exec lockf -k "$lock" "$@"; }
elif command -v flock >/dev/null 2>&1; then
  try() { flock -n "$lock" true; }
  # -o: what the command leaves behind does not keep the lock.
  hold() { exec flock -o "$lock" "$@"; }
else
  exec "$@"
fi

if ! try; then
  echo "Waiting for other checks of this repository to end: $(cat "$lock"). PITRUS_NO_TURN=1 does not wait." >&2
fi
# A command run by this one has its turn already.
export PITRUS_NO_TURN=1
# shellcheck disable=SC2016 # The inner shell expands these, once it holds the lock.
hold sh -c 'lock=$1; shift; printf "%s, since %s" "$PWD" "$(date +%H:%M)" > "$lock"; exec "$@"' turn "$lock" "$@"
