# 0045. Run one agent per server, with no network link to the interface

- Status: accepted
- Date: 2026-12-21

## Context

Capturing the log of a PostgreSQL database continuously means a client connected to it at all times, by a
replication slot (section 4.1 of [the architecture](../architecture.md)). On Dokploy, a database is reachable by its
name only on `dokploy-network`, which is specific to each server; publishing a database's port is ruled out. The
interface, for its part, may run on another server, may be switched off when unused, and should not be exposed to
the Internet (section 6). Whatever runs next to the databases holds the most sensitive access after the interface.

## Decision

- **One agent per server that holds protected databases**, not one per database. It is a single compose service,
  visible in Dokploy, that joins `dokploy-network` to reach the databases by their name. A Node program watches one
  `pg_receivewal` per database, on a slot `pitrus`, schedules the full and incremental backups, encrypts and uploads
  everything to S3, keeps the signed index of each chain, writes its state, and sends its heartbeat and its failure
  alerts. A volume of the service keeps the log and the backups until they are uploaded. A database that fails does
  not stop the others: each has its own worker and folder
  ([ADR 0017](0017-run-the-agent-as-one-worker-per-database.md)).
- **What it holds**: neither a Dokploy key nor the main password of a database, only the password of the replication
  user, and public keys to encrypt.
- **No direct network link with the interface**: the agent opens no port, and the interface never speaks to it.
  - From the interface to the agent, one channel, through Dokploy: settings and directives (protected databases,
    schedule, access, a full backup after a switchover) are the agent's environment variables, written before it is
    redeployed, through the API or by hand depending on the access mode. The slot keeps the log during the restart.
  - From the agent to the interface, through S3: the chain (backups, log, signed index) and a regular state (last
    upload, lag, retained log). The interface reads it to show the restore window and to spot a silent agent.
- **A repository that stands on its own**, as with pgBackRest or WAL-G: a new installation finds and verifies
  everything in it with the master key alone. Backups go on while the interface is stopped, and the agent sends its
  own failure alerts.
- The interface installs the agent of a server at the first database protected there
  ([ADR 0027](0027-install-each-agent-from-the-interface-and-seal-its-signing-key.md)).

## Consequences

- Each server that holds protected databases runs one more service, whose resources grow with its databases.
- A directive takes a redeployment of the agent: a few seconds of restart, during which the slot keeps the log.
- The interface sees an agent only through what it writes to S3: a silent agent is noticed late, by its heartbeat
  and its state, not at once.
- Nothing needs to reach the interface from the servers, so it can sit behind an access proxy or a VPN, or be off.

## Alternatives considered

- **One agent per database**: as many services to install, update and watch as protected databases, where one per
  server already reaches them all.
- **The agent calls the interface over HTTPS**: the interface would have to be reachable from every server.
- **An order file written to S3**: a second channel, that anyone who writes to the bucket could use.
