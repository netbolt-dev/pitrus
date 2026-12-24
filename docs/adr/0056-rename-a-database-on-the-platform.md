# 0056. Rename a database on the platform

- Status: accepted
- Date: 2026-12-24

## Context

A platform offers the same default name to each database: on Dokploy, `database`. The place tells two of them apart
([ADR 0055](0055-tell-databases-of-the-same-name-apart-by-their-place.md)), but a person who sees two databases named
`database` in Pitrus wants to give one a better name, there and then. Until now they had to open the platform, and
Pitrus kept the former name.

On Dokploy, the name of a database is a label. Its containers, its volume and its host name take another name, made
when the database is created. The route that changes the name (`postgres.update`) writes it in Dokploy's own database and
does nothing else, as the code of the release Pitrus supports shows: no deployment, no restart.

The adapter finds what Pitrus created, the restored databases among them, by names of its own, `pitrus-` and what they
are for. The name of a database is therefore not a label for those.

## Decision

- **Pitrus changes the name on the platform**, from the menu of a protected database, and follows it at once. The
  interface says that the database does not restart and that applications reach it as before.
- **It is one write, not a procedure**: nothing stops halfway, so there is nothing to resume or clean up. The adapter
  reads the name back, since Dokploy drops a field it does not know without an error.
- **It destroys nothing**, so it asks for the light confirmation of
  [ADR 0054](0054-open-the-keys-at-the-sign-in-or-at-each-gesture.md): the browser's signature at the simple level, a
  passkey at the strict one, whose one gesture also hands over the platform's key when the server lacks it. The audit
  log keeps the two names as they were.
- **A name that starts with `pitrus-` is refused**: a database of the person's could be taken for a restored one, and
  deleted when that one is discarded. So is a name with a character no screen shows, which could pass for another.
- **A database Pitrus created keeps its name**, a restored one the applications were pointed at included. The
  interface does not offer the rename; the adapter refuses it too, by the description Pitrus wrote on it.
- **On a computer only**, as every gesture that changes the platform
  ([ADR 0053](0053-keep-the-gestures-that-change-the-platform-to-a-computer.md)). In manual mode, where Pitrus does not
  reach the platform, it is not offered.
- **A name changed on the platform is followed too**, as the place is, by each read of the platform, without a line in
  the audit log.

## Consequences

- The name typed to confirm a destructive gesture is the one the screens show, so the new one.
- **An agent's own alerts give the former name for a while**: it reads the name in its settings, which are written at
  the next protection, deactivation or repoint on its server. Writing them for a rename alone would restart the agent
  for a label. The alerts of the interface give the new name at once.
- The backups taken before a rename keep, in the repository, the name the database had then.
- The rename was read in Dokploy's code and is part of the platform contract, which `live` plays on a test Dokploy
  before each release.

## Alternatives considered

- **A name of its own in Pitrus**: it works in manual mode and for restored databases, but one database would then have
  two names, and a person would look in Dokploy for one that is not there.
- **Letting a restored database be renamed**: the adapter would have to find it by its reference, in each procedure that
  creates, starts or deletes it. Worth doing if someone keeps a restored database for good and asks for it.
- **Writing the agent's settings at each rename**: a deployment, which interrupts the capture of every database of the
  server, for the text of an alert.
