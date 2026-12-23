---
sourceHash: 1695310dd17a33fd
aside: false
pageClass: wide-page
description: Pitrus face aux sauvegardes de Dokploy, à Databasus, pgBackRest, WAL-G et Barman, pour les bases PostgreSQL de Dokploy, chaque réponse avec sa source.
---

# Pitrus face aux autres outils {#pitrus-compared}

Pitrus face aux sauvegardes de Dokploy lui-même et aux outils de sauvegarde de PostgreSQL, sur une base de Dokploy.

## En bref {#at-a-glance}

<ComparisonTable />

## Lequel choisir {#which-one-to-choose}

### Pitrus {#pitrus}

**Choisissez-le** pour restaurer une base PostgreSQL de Dokploy à une minute, depuis une interface, sans image à
construire et sans SSH.

**Ses limites**, aujourd'hui :

- Pas encore de version publiée : aucun recul en production.
- Ni sauvegarde ni restauration en parallèle, et pas de reprise : une très grosse base prend plus de temps.
- Pas de restauration sur place : il restaure à côté de l'originale, puis recopie.
- Pas de restauration d'une seule table : une restauration ramène toute la base.
- À la minute : pas de restauration à une seconde précise, ni à une transaction.
- Pas de restauration une fois le serveur de la base perdu : les sauvegardes restent entières dans le bucket, mais
  cette version restaure à côté de l'originale, sur son serveur.
- PostgreSQL 15 à 19 seulement, sur l'image officielle de PostgreSQL ou les images PostGIS, pgvector et TimescaleDB
  construites sur elle.
- Les règles de connexion propres à la base (`pg_hba.conf`) cèdent la place à celles de l'image officielle de
  PostgreSQL.
- Dokploy seulement : chaque version de Pitrus est vérifiée sur des [versions de Dokploy](/guides/dokploy-versions)
  précises ; avec une clé Dokploy, elle prévient sur toute autre.

### L'onglet Backups de Dokploy {#dokploys-backups-tab}

**Choisissez-le** quand vous pouvez accepter de perdre ce qui a été écrit depuis le dernier dump, ou pour MySQL, MariaDB
ou MongoDB. Il est intégré, et un dump se charge aussi dans une version plus récente de PostgreSQL. Gardez-le à côté de
Pitrus : c'est une seconde copie fiable. ([sauvegardes](https://docs.dokploy.com/docs/core/databases/backups),
[restauration](https://docs.dokploy.com/docs/core/databases/restore))

### Databasus {#databasus}

**Choisissez-le** pour plusieurs moteurs, pour des restaurations d'essai régulières de ses sauvegardes, ou hors de
Dokploy. Il est dans le catalogue de Dokploy, et sauvegarde sans toucher à l'image. Sa restauration à un instant précis
demande PostgreSQL 17 ou plus récent, et se fait par un script que vous lancez sur le serveur, en suivant les
instructions de son interface. Son chiffrement n'a qu'une clé, que le service de sauvegarde détient.
([FAQ](https://databasus.com/faq/), [vérification des restaurations](https://databasus.com/restore-verification),
[chiffrement](https://github.com/databasus/databasus/blob/main/openspec/specs/backup-encryption/spec.md))

### pgBackRest {#pgbackrest}

**Choisissez-le** pour les très grosses bases, où les restaurations parallèles et différentielles (delta) raccourcissent
l'attente, ou hors de Dokploy. ([guide de l'utilisateur](https://pgbackrest.org/user-guide.html))

Sur Dokploy, il doit être intégré à l'image de la base, que Pitrus laisse telle quelle :

<SetupCompared />

Les plateformes d'hébergement qui utilisent pgBackRest ou WAL-G construisent leurs propres images. Sur Dokploy, l'image
est à vous.

### WAL-G {#wal-g}

**Choisissez-le** pour plusieurs moteurs, ou à grande échelle, en ligne de commande. Il peut aussi recevoir le journal
en flux hors de la base.
([PostgreSQL](https://github.com/wal-g/wal-g/blob/master/docs/PostgreSQL.md))

### Barman {#barman}

**Choisissez-le** pour un serveur de sauvegarde unique au service de nombreux serveurs PostgreSQL. Son mode streaming
suit la base comme une réplique, comme Pitrus ; une restauration écrit les fichiers d'une base que vous démarrez
ensuite vous-même. ([architectures](https://docs.pgbarman.org/release/3.21.0/user_guide/architectures.html),
[restauration](https://docs.pgbarman.org/release/3.21.0/user_guide/recovery.html))
