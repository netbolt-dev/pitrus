# 0001. Record architecture decisions

- Status: accepted
- Date: 2026-12-18

## Context

Pitrus is meant to outlive its first contributors and to open to other platforms and database engines. Its structure
rests on decisions whose reasons are not visible in the code: why the core imports no adapter, why the agent holds no
Dokploy API key, why backup chains are signed. Contributors, reviewers and coding agents need these reasons before
they change what depends on them, and they need to know which decisions still hold.

Until now, decisions were recorded in the specification (`docs/specification.md`, in French), which mixes the need,
the design and the decisions, and is rewritten as they change.

## Decision

Each architecture decision is recorded as an architecture decision record (ADR) in `docs/adr`:

- One file per decision, named `NNNN-title-in-kebab-case.md`, numbered in sequence from 0001, written in English from
  [the template](template.md).
- An ADR records a decision that is costly to reverse or that constrains other parts: the interfaces of the seams, the
  storage format, the security model, a choice of library or tool made on measurements, a convention of the
  repository.
- An ADR comes in the same pull request as the change it decides. It is proposed in that pull request and accepted
  when the pull request is merged.
- Once accepted, an ADR is not rewritten: a decision that changes gets a new ADR, and the old one is marked
  superseded, with a link to its successor. Typos and links can still be fixed.
- The decisions already recorded in the specification become ADRs when the specification is translated into English.

## Consequences

- The reasons for the structure are written down where the code lives, and reviewed with it.
- Reading the ADRs in order tells the history of the architecture; reading the latest ones tells its current state.
- Writing an ADR takes time; a decision that is cheap to reverse does not need one.
- Two pull requests can take the same number: the second one to merge renumbers its ADR.

## Alternatives considered

- **Keep decisions in the specification only.** It is rewritten as decisions change, so the reasons for a past choice
  get lost, and the document grows without bound.
- **Decisions in issues or pull request descriptions.** They live outside the repository, are hard to find, and do
  not say which decisions still hold.

## Amendment of 2026-12-23: the specification and the plan left before publication

The specification, in French, was translated as `docs/architecture.md`, which keeps its section numbers, and left the
repository before it was published, with the plan of the first version. In the records, "the specification, section N"
is the section N of `docs/architecture.md`; the steps (S00 to S31) and the locks (V1 to V12, what a step waited for from
the maintainer) are those of that plan. The published history starts from the state of the project on that day: what a
record says stays in the history of the repository, such as the German and Portuguese translations of ADR 0043 and 0051,
is in the history before it, which the maintainer keeps.
