# 0049. Take contributions under the DCO, with AI assistance declared, and put checkable rules in tools

- Status: accepted
- Date: 2026-12-21
- Amended: 2026-12-21, only Renovate and release-please are exempt from the sign-off, by their identity (see "Amendment" below)

## Context

Pitrus will become a public repository with a single maintainer at first. Contributions will come from people and,
more and more, from coding agents: a pull request may be written by an AI, or opened by an agent with nobody behind
it. The license ([ADR 0042](0042-license-pitrus-under-the-apache-license-2-0.md)) needs a record that each contributor
may submit their work. Conventions written only in a text are forgotten by people and agents alike.

## Decision

- **The Developer Certificate of Origin** (a `Signed-off-by` line per commit) rather than a contributor license
  agreement. The CI checks it on every commit of a pull request, merges aside; the commits written by an application
  installed on the repository (Renovate, release-please) need none. The sign-off is the person's own certification,
  never added by a tool on their behalf.
- **Contributions written with an AI are welcome**, and declared in the pull request: the person who opens it has
  reviewed it and answers for it. A pull request opened by an agent with nobody behind it is closed, dependency
  updates aside.
- **GitHub discussions only**, at first, for questions and ideas; issues for bugs and precise requests.
- **A single maintainer at first**, the project's founder, and each architecture decision in an ADR
  ([ADR 0001](0001-record-architecture-decisions.md)).
- **release-please** for the versions, from the Conventional Commits of the history.
- **A rule a tool can check goes into the tool and the CI**, not into a text: format, types, the boundaries of the
  seams, commits, secrets. `AGENTS.md`, read by coding agents, keeps only the commands, the map of the repository and
  the invariants no tool checks; `CLAUDE.md` refers to it. `CONTRIBUTING.md` and `GOVERNANCE.md` hold the rest.

## Consequences

- No agreement to sign before a first contribution; each commit carries its own certification.
- Reviewers know where an AI wrote, and always have a person to ask.
- `AGENTS.md` stays short enough to be read whole; a rule that moves into a tool leaves it.

## Alternatives considered

- **A contributor license agreement**: a document to sign and keep for each contributor, which the Apache License 2.0
  and the DCO make unnecessary.
- **A chat or a forum besides the discussions**: one more place to watch, for a single maintainer.

## Amendment of 2026-12-21: two robots exempt, by their identity

The preparation of the publication (S25) narrows the exemption from the sign-off: it no longer covers every
application installed on the repository, only the two robots named above, recognized by the account id and login of
whoever opened the pull request: Renovate (`renovate[bot]`), and release-please, which opens its pull request with
the token of the release workflow (`github-actions[bot]` with the default token). Choosing another token for
release-please changes its identity, which the list of the CI follows. An application installed later is not exempt
until it is added there, in a pull request that says why.
