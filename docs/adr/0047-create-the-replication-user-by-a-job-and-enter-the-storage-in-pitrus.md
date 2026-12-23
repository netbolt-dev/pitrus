# 0047. Create the replication user by a job, run jobs on existing images, and enter the storage in Pitrus

- Status: accepted
- Date: 2026-12-21

## Context

The prototype settled how Pitrus acts on a Dokploy server without touching it directly (sections 4.2 and 4.5 of
[the architecture](../architecture.md)). Some actions need more than the agent should hold: creating the replication
user needs the main password of the database, and filling a restored volume needs the chain keys. Dokploy can deploy
a compose service for the time of an action and delete it with its variables. A member's key cannot read the S3
destinations of Dokploy: `destination.one` gives the keys to the owner only (section 5.5).

## Decision

These rules complete the architecture, together with the agent's single channel
([ADR 0045](0045-run-one-agent-per-server-without-a-network-link-to-the-interface.md)) and the signing of the chains
by a key certified with the master key ([ADR 0009](0009-certify-agents-with-a-key-derived-from-the-master-key.md)).

- **Jobs**: compose services the interface deploys for the time of a procedure, then deletes with their variables
  (`compose.delete`). Their scripts are in their own compose file (`configs`), and they run on the agent image or on
  the image of the database concerned: nothing is installed at start-up, nothing is placed on the server. There are
  three:
  - **activation**: with the main user of the database, creates the replication user and checks its connection;
  - **restore**: fills the volume of the restored database
    ([ADR 0046](0046-restore-into-the-original-s-image-filled-by-a-job.md));
  - **copy back**, for the switchover "Copy back": a check that changes nothing, then the copy of each database of
    the restored instance into the original
    ([ADR 0029](0029-copy-back-each-database-whole-after-a-check.md)).
- **The replication user is created by the activation job**, never by the agent. It is granted what replication
  needs and nothing more, with an access rule limited to the Docker subnet.
- **The S3 destination is entered in Pitrus** (address, bucket, keys), at installation. Pitrus does not reuse the
  destinations of Dokploy.

## Consequences

- The main password of a database is used for the time of its activation only, and leaves with the job.
- Everything a job needs runs from an image already on the server or the agent's own: a restore depends on no package
  repository.
- A job's definition passes through Dokploy's internal database and the service's `.env` file: whoever reads the
  service in Dokploy sees it while it runs (section 6). A list that grows with a database goes through the repository,
  not the job ([ADR 0040](0040-give-a-restore-s-lists-through-the-repository.md)).
- The storage is Pitrus's own setting, whatever Dokploy uses: its secret is kept write-only in the tool data
  ([ADR 0012](0012-keep-the-storage-and-alert-secrets-write-only-in-the-tool-data.md)), and an agent may get a key of
  its own, limited to its folder ([ADR 0035](0035-protect-the-history-with-keys-checked-and-rules-guided.md)).

## Alternatives considered

- **The agent creates the replication user**: it would keep the main password of each database permanently, and a
  compromised agent would have every right on them instead of reading only.
- **Installing tools at start-up** in a public image: a procedure would depend on package repositories.
- **Reusing Dokploy's S3 destinations**: a member cannot read them, and the manual mode has no key at all.
