---
description: How Pitrus protects the backups of your PostgreSQL databases, what it does not protect against, how to report a vulnerability and how to verify a release.
---

# Security

Pitrus can read every database it protects, and replace it: treat it as the most sensitive service you run. This page
summarizes how it protects the backups, and how to report a vulnerability. The
[security model](/guides/security-model) gives each key, who holds it, and what Pitrus does not protect against.

## How the backups are protected

- **Encrypted before they leave the server**, with [age](https://age-encryption.org) and hybrid post-quantum keys,
  to keys that only your master key opens.
- **Signed**: the agent signs the index of each chain. Pitrus refuses an object the index does not list, or whose size
  or digest differs.
- **The master key stays in your browser.** It never reaches the server, an agent or a job. You keep it in your
  rescue file, away from the server; Pitrus keeps it sealed for each administrator, or not at all.
- **The agent holds no Dokploy key and no main password.** It connects with an account limited to replication, which
  still reads every change, and opens no port. Its password is the barrier: the database accepts that account from
  every network its container is on, and from outside when its port is published.
- **A backup cannot run commands.** A restore never runs a command that a backup brings: the restored database takes
  its start-up settings from Dokploy only.
- **The sign-in you choose**, over HTTPS: a passkey, which Pitrus advises, or a password, with or without a TOTP code.
  Each choice shows what it protects from. Your password never leaves your browser. Every change of the keys or of a
  secret setting asks for your sign-in again, even while you are signed in.
- **One rescue file** signs you in and opens your backups again if you lose everything else: keep it away from the
  server.
- **Simple or strict, as you choose.** At the simple level, signing in opens your keys, and your browser remembers them
  for a time. At the strict level, your sign-in is asked for at each restore and each protection. The
  [security model](/guides/security-model#simple-or-strict) says what a thief could do at each.
- **The history in the bucket.** Let lifecycle rules of the bucket delete old backups, and give Pitrus keys that
  cannot delete: Pitrus gives the rules and the keys' policy, checks what the interface's storage key can do, and warns
  on every page while that key can delete or the bucket keeps no versions; an agent's own key is not checked. A stolen
  key can still write over a backup: with versioning on, the bucket keeps the earlier version seven days under the
  rules Pitrus gives, longer with object lock.
- **Nothing sent to the project.** No telemetry: Pitrus talks only to Dokploy, your databases, your bucket, your alert
  channels, the heartbeat's address and the public registry of its image. It looks for its new versions there, and
  sends nothing about your installation. `PITRUS_CHECK_UPDATES=false` keeps it from doing so by itself.

## What Pitrus does not protect against

Whoever controls the server of the interface, a Dokploy key that can create services, a compromised agent, your own
browser, a lost master key: the [security model](/guides/security-model#what-pitrus-does-not-protect-against) says
what each can do, and what limits it.

## Report a vulnerability

Report it privately, through GitHub's private vulnerability reporting: the **Report a vulnerability** button in the
**Security** tab of the [repository](repo:SECURITY.md). Do not open a public issue, pull request or discussion about
it. Include what an attacker can do, the affected versions and components, and the steps to reproduce.

Vulnerabilities in Dokploy or PostgreSQL themselves are reported to those projects.

## Verify a release

The images of Pitrus are built by its release workflow only, signed with cosign under the identity of that workflow,
and come with an SBOM and a build provenance attestation. The [security policy](repo:SECURITY.md) gives the commands
that check an image before you run it.
