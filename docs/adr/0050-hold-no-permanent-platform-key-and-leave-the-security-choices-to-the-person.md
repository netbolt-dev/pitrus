# 0050. Hold no permanent platform key, and leave the choices that weigh on security to the person

- Status: accepted
- Date: 2026-12-21

## Context

Pitrus can read every database it protects and replace it: it is the most sensitive service of the installation
(section 6 of [the architecture](../architecture.md)). A Dokploy key that may create a service is worth the whole
server, since Dokploy deploys a compose file without checking its content. Backups live for months or years, in a
bucket that others may write to. The people who install Pitrus differ in what they accept: some want a restore in a
few clicks, others want no secret kept on the server at all.

## Decision

- **No permanent Dokploy key.** The backups and the monitoring need none: the agent runs alone, and the interface
  reads the state on S3. A key serves only the procedures (protect a database, install or set an agent, restore,
  discard), in one of three access modes, all three in the first version:
  - a **sealed key**: that of a dedicated member, kept encrypted and unlocked for a procedure by an administrator's
    passkey (or passphrase), held by the server in memory only, 15 minutes at most;
  - a **disposable key**: created in Dokploy with an expiry for one procedure, and pasted into Pitrus;
  - **by hand**: Pitrus shows each step, the person applies it in Dokploy, and Pitrus follows the progress on S3.
- **The master key sealed by default, or provided at each restore**, at the person's choice. It never goes to the
  agent nor to the restore job ([ADR 0007](0007-open-the-master-key-in-the-browser.md),
  [ADR 0011](0011-seal-the-keys-in-the-browser-with-an-account-key.md)).
- **Signed chains and post-quantum hybrid keys from the first version**
  ([ADR 0002](0002-encrypt-streams-with-the-age-library.md),
  [ADR 0009](0009-certify-agents-with-a-key-derived-from-the-master-key.md)).
- **Retention by the bucket, by Pitrus or none**, at the person's choice
  ([ADR 0010](0010-restore-window-schedule-and-retention.md),
  [ADR 0035](0035-protect-the-history-with-keys-checked-and-rules-guided.md)).
- **The switchover always made by the person**: Pitrus never touches applications, and never switches over on its
  own.
- **The interface may be switched off when unused**, as a documented option: the backups run without it, and the
  agent's heartbeat replaces its monitoring ([ADR 0023](0023-monitoring.md)).

## Consequences

- A stolen interface at rest holds no key that acts on Dokploy; the manual mode holds none at all, but the person must
  read what they paste, since a compromised interface could hand them a trapped file.
- A dedicated member is limited to the databases and Pitrus's own services, but sees the name and state of every
  container of the server.
- Without a signature, anyone who writes to the bucket could plant a chain whose restore runs commands; hybrid keys
  keep today's backups closed to a decryption possible later.
- A bucket that only Pitrus's rules prune leaves the history exposed to a stolen key: the screens say so on every page.

## Alternatives considered

- **A permanent key on the server**: the most convenient, and the whole server for whoever takes the interface.
- **Asking Dokploy for a member right that forbids privileged containers and host mounts**: Pitrus reduces what it
  holds instead, rather than depend on a change of the platform.

## Amendment of 2026-12-24

One more choice left to the person: how often Pitrus asks for the keys
([ADR 0054](0054-open-the-keys-at-the-sign-in-or-at-each-gesture.md)). At the simple level, the sealed key is opened by the
browser that remembers the account key, without a new passkey, and handed over as before: in memory only, 15 minutes at
most. No permanent key of the platform reaches the server at either level.

## Amendment of 2026-12-26

One more choice left to the person: how they sign in, with a passkey, a password and a TOTP code, or a password alone
([ADR 0057](0057-let-each-person-choose-how-they-sign-in.md)). Pitrus shows what each one protects from, and advises the
passkey. Keeping the master key sealed is no longer asked at the first visit: it is the default, changed in the
settings.
