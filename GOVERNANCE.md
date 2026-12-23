# Governance

This document describes who decides what in Pitrus, and how. It will grow with the project.

## Roles

- **Contributors** are everyone who takes part: issues, reviews, documentation, code.
- **Maintainers** review and merge pull requests, triage issues, publish releases and enforce the
  [code of conduct](CODE_OF_CONDUCT.md). They are listed in [`.github/CODEOWNERS`](.github/CODEOWNERS).

Pitrus has a single maintainer for now, its founder, who has the final say on decisions.

## Decisions

- Day-to-day decisions are made in issues and pull requests, by lazy consensus: a proposal that raises no objection
  from a maintainer goes ahead.
- Decisions about the architecture, the security model or the storage format are recorded as architecture decision
  records in [`docs/adr`](docs/adr), as [ADR 0001](docs/adr/0001-record-architecture-decisions.md) describes. A
  recorded decision changes only through a new record.
- When consensus cannot be reached, the maintainers decide.

## Scope

Pitrus brings point-in-time recovery to self-hosted platforms, starting with Dokploy and PostgreSQL. Other platforms
and other database engines are in scope, as implementations of the two seams of the core: platform and engine. A
plugin system for third parties is not.

## Becoming a maintainer

Contributors who have shown sustained, careful work and good judgment in reviews can be invited by the maintainers.
A maintainer who steps down, or has been inactive for a long time, is removed from the list, with thanks.

## Releases

Maintainers publish releases. Versions follow semantic versioning; the release notes come from the commit messages,
and the release workflow alone builds, signs and attests the images (see [SECURITY.md](SECURITY.md)).

## Changing this document

Through a pull request, approved by the maintainers.
