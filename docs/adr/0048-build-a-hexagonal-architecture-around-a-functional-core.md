# 0048. Build a hexagonal architecture around a functional core, with two seams neutral from v1

- Status: accepted
- Date: 2026-12-21

## Context

Version 1 covers only Dokploy and PostgreSQL, but Pitrus is meant to open to other self-hosted platforms (Coolify...)
and other engines (MySQL, MariaDB, MongoDB) (section 4.8 of [the architecture](../architecture.md)). Some choices are
costly to change once backups exist: the layout of the repository, the identity of a database in it, the agent's
settings. Procedures can be interrupted at any step, and must resume or clean up. The core must be testable without a
platform or a database.

## Decision

- **Two seams**: the platform (list the databases, set a database and restart it, run and follow a container, create
  a database and prepare its storage, turn each step of a procedure into an API call or a manual instruction) and the
  engine (activation, backup, log capture, reconstruction to a time, verification, versions and tools). One
  implementation of each in v1; the core knows neither.
- **Neutral from v1**: the S3 repository format and the identity of databases, the agent's settings (a versioned
  schema, each database with its engine), the steps of procedures (an intent the platform translates), the vocabulary
  of the core and of the screens. Two exceptions speak the platform's words: the manual instructions, and the advice
  on creating the platform's key in the hint of the access modes that take one
  ([ADR 0027](0027-install-each-agent-from-the-interface-and-seal-its-signing-key.md), second amendment).
- **A paper exercise before the ports**: the seams were confronted on paper with Coolify, MySQL, MariaDB and MongoDB
  before their ports were written ([ADR 0005](0005-platform-seam.md), [ADR 0006](0006-engine-seam.md)).
- **Hexagonal style**: ports and adapters, with a port only where a real variant or a test needs one (platform,
  engine, object storage, alerts, key sealing, clock).
- **A functional core**: it computes without side effects the restore window, the choice of chain and the plan of a
  procedure; a shell runs the steps through the adapter or shows them to the person. Each step first checks what is
  already done, so that an interrupted procedure resumes or cleans up.
- **DDD, limited**: the shared language (`docs/glossary.md`), value objects (log position, time range) and separate
  contexts: backup, restore, procedures, trust, accounts.
- **Tests**: the core with fake adapters; each adapter against the real thing (PostgreSQL 15 to 19, a test Dokploy);
  complete journeys on a test server.

## Consequences

- A new platform or engine is an adapter of a seam, with the contract tests the core gives; the repository and the
  agent's settings need no migration.
- The core imports no other package of the workspace, and the adapters import only the core: a lint rule refuses the
  rest.
- A neutral word sometimes reads less directly than the platform's own: the glossary maps each to the term of its
  platform or engine.
- The paper exercise only reads sources; nothing of the other platforms and engines is tried until they are built.

## Alternatives considered

- **A plugin system for third parties**: an interface to keep stable for strangers, before a second implementation
  shows what it needs.
- **A second implementation in v1**: twice the work before the first is proven.
- **Microservices**: for a tool installed in one click.
- **Event sourcing**: the S3 repository is already the record that counts.
- **A full DDD**, with aggregates, domain events and CQRS: weight that a tool of this size does not need.
