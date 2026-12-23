<h1 align="center">
  <img src="docs/logo/pitrus-horizontal.svg" alt="Pitrus" width="320">
</h1>

Point-in-time recovery for the PostgreSQL databases of [Dokploy](https://dokploy.com): restore a database as it was
at a precise minute, next to the original, then switch over when you choose to.

> **Status: in development.** The first version is being written; there is nothing to install yet.

## What it does

- **Continuous protection.** An agent, one per Dokploy server, follows each protected database like a replica: it
  streams the write-ahead log with `pg_receivewal` and takes full backups (and incremental ones from PostgreSQL 17)
  with `pg_basebackup`. Nothing is installed in the database image.
- **Encrypted and signed backups.** Backups and log are encrypted by the agent with public keys before they leave
  the server, and stored in an S3-compatible bucket. Each backup chain is signed, so a forged chain is refused.
- **Restore to the minute**, into a new database next to the original. Switching over is a deliberate step, never
  automatic.
- **Everything through the Dokploy API.** Pitrus never touches `docker.sock` and puts nothing on the server by hand:
  its agent and jobs are ordinary services, visible in Dokploy.

The first version supports Dokploy and PostgreSQL 15 to 19. Its core is kept independent of both, so that other
self-hosted platforms and other database engines can follow.

Pitrus is an independent project, built for Dokploy; it is not affiliated with the Dokploy project.

## Documentation

The website, [pitrus.dev](https://pitrus.dev), serves the guides and their translations, with how Pitrus works and
how it compares. The guides follow the screens of Pitrus, step by step:

- [Install Pitrus](docs/guides/install.md) on Dokploy, with its first account, its master key, its access to Dokploy,
  its storage and its alert channel.
- [Protect a database](docs/guides/protect.md): the agent of its server, then continuous backups.
- [Restore a database to a minute](docs/guides/restore.md), next to the original.
- [Switch over](docs/guides/switch-over.md) to a restored database: copy it back, or repoint the applications.
- [Recover Pitrus](docs/guides/recover-the-tool.md) from its tool backups, after losing its server.
- [Security model](docs/guides/security-model.md): the keys, who holds them, and what Pitrus does not protect against.
- [Supported Dokploy versions](docs/guides/dokploy-versions.md).

[docs/architecture.md](docs/architecture.md) describes how Pitrus is built, and [docs/adr](docs/adr) records each
decision with its reasons.

## Contributing

`pnpm install`, then `pnpm check`, runs the checks of the CI. [CONTRIBUTING.md](CONTRIBUTING.md) explains the
prerequisites, the conventions and how to propose a change; [AGENTS.md](AGENTS.md) is the short guide for coding
agents. Security issues are reported privately: see [SECURITY.md](SECURITY.md).

| Folder                      | Contents                                                                 |
| --------------------------- | ------------------------------------------------------------------------ |
| `packages/core`             | The model and the rules, independent of any platform or database engine. |
| `packages/engine-postgres`  | The PostgreSQL engine.                                                   |
| `packages/platform-dokploy` | The Dokploy platform, through its API.                                   |
| `apps/agent`                | The agent that runs next to the databases.                               |
| `apps/server`               | The API, which also serves the web interface.                            |
| `apps/web`                  | The web interface.                                                       |
| `apps/site`                 | The public website, with the guides and their translations.              |
| `docs/guides`               | The guides for the people who install and run Pitrus.                    |
| `docs/adr`                  | Architecture decision records.                                           |
| `prototype`                 | The prototype that validated the architecture, a separate project.       |

## License

Apache License 2.0: see [LICENSE](LICENSE) and [NOTICE](NOTICE).
