# Documentation

The guides follow the screens of Pitrus, step by step, in the order of the journey: from the first install to the
recovery of Pitrus after the loss of its server.

1. [Install Pitrus](/guides/install) on Dokploy, with its first account, its master key, its access to Dokploy, its
   storage and its alert channel.
2. [Protect a database](/guides/protect): the agent of its server, then continuous backups.
3. [Restore a database to a minute](/guides/restore), next to the original.
4. [Switch over](/guides/switch-over) to a restored database: copy it back, or repoint the applications.
5. [Respond to an alert](/guides/alerts): what each alert means, what to check, and the heartbeat that warns when a
   whole server is down.
6. [Recover Pitrus](/guides/recover-the-tool) from its tool backups, after losing its server.

And for reference:

- [Security model](/guides/security-model): the keys, who holds them, and what Pitrus does not protect against.
- [Supported Dokploy versions](/guides/dokploy-versions).

The [architecture](repo:docs/architecture.md) describes how Pitrus is built, and the
[architecture decision records](repo:docs/adr) give the reasons of each decision.

<!-- TODO(V7): serve the architecture and the ADRs on the site once they are published; until then, they are read on GitHub. -->
