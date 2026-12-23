---
aside: false
pageClass: wide-page
description: Pitrus beside Dokploy's backups, Databasus, pgBackRest, WAL-G and Barman, for the PostgreSQL databases of Dokploy, each answer with its source.
---

# Pitrus compared

How Pitrus compares with Dokploy's own backups and the PostgreSQL backup tools, on a database of Dokploy.

## At a glance

<ComparisonTable />

## Which one to choose

### Pitrus {#pitrus}

**Choose it** to restore a PostgreSQL database of Dokploy to a minute, from an interface, with no image to build and
no SSH.

**Its limits**, today:

- No release yet: no years of use in production.
- No parallel backup or restore, and no resume: a very large database takes longer.
- No restore in place: it restores next to the original, then copies back.
- No restore of a single table: a restore brings back the whole database.
- To the minute: no restore to a precise second, nor to a transaction.
- No restore once the database's server is lost: the backups stay whole in the bucket, but this version restores next
  to the original, on its server.
- PostgreSQL 15 to 19 only, on PostgreSQL's official image or the PostGIS, pgvector and TimescaleDB images built on it.
- The database's own connection rules (`pg_hba.conf`) give way to those of PostgreSQL's official image.
- Dokploy only: each version of Pitrus is checked on given [releases of Dokploy](/guides/dokploy-versions); with a
  Dokploy key, it warns on any other.

### Dokploy's Backups tab

**Choose it** when losing what was written since the last dump is acceptable, or for MySQL, MariaDB or MongoDB. It is
built in, and a dump also loads into a later PostgreSQL version. Keep it beside Pitrus: it is a sound second copy.
([backups](https://docs.dokploy.com/docs/core/databases/backups),
[restore](https://docs.dokploy.com/docs/core/databases/restore))

### Databasus

**Choose it** for several engines, for regular test restores of its backups, or outside Dokploy. It is in Dokploy's
catalog, and backs up without touching the image. Its point-in-time restore needs PostgreSQL 17 or newer, and runs as a
script you start on the server, following its interface's instructions. Its encryption uses one key, which the backup
service holds.
([FAQ](https://databasus.com/faq/), [restore verification](https://databasus.com/restore-verification),
[encryption](https://github.com/databasus/databasus/blob/main/openspec/specs/backup-encryption/spec.md))

### pgBackRest

**Choose it** for very large databases, where parallel and delta restores shorten the wait, or outside Dokploy.
([user guide](https://pgbackrest.org/user-guide.html))

On Dokploy, it must be built into the database's image, which Pitrus leaves as it is:

<SetupCompared />

Hosting platforms that use pgBackRest or WAL-G build their own images. On Dokploy, the image is yours.

### WAL-G

**Choose it** for several engines, or at large scale, from the command line. It can also stream the log from outside
the database.
([PostgreSQL](https://github.com/wal-g/wal-g/blob/master/docs/PostgreSQL.md))

### Barman

**Choose it** for one backup server serving many PostgreSQL servers. Its streaming mode follows the database like a
replica, as Pitrus does; a restore writes the files of a database you then start yourself.
([architectures](https://docs.pgbarman.org/release/3.21.0/user_guide/architectures.html),
[recovery](https://docs.pgbarman.org/release/3.21.0/user_guide/recovery.html))
