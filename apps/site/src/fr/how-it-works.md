---
sourceHash: a3477521af14cf6e
description: Comment Pitrus protège une base PostgreSQL de Dokploy, la sauvegarde dans votre bucket, la restaure à une minute à côté d'elle, et ce qu'il coûte au serveur.
outline: 2
---

# Le fonctionnement de Pitrus {#how-pitrus-works}

Pitrus suit chaque base comme une réplique, garde ses changements chiffrés dans votre bucket, et la restaure à une
minute à côté de l'originale. L'[architecture](repo:docs/architecture.md) donne chaque règle, et les
[décisions d'architecture](repo:docs/adr) leurs raisons.

<HowItWorks />

## Les pièces {#the-pieces}

| Pièce                 | Ce que c'est                                                        | Ce qu'elle détient                                                                                |
| --------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| L'interface           | L'application web, installée depuis son modèle                      | Comptes, clés scellées, la clé du bucket, réglages, journal des actions                           |
| L'agent               | Un service de Dokploy par serveur qui porte des bases protégées     | Des clés publiques, sa clé de signature, une clé du bucket, un compte de réplication. Aucun port. |
| Les travaux ponctuels | Des services de Dokploy éphémères, une tâche chacun, puis supprimés | Ce que leur tâche demande, le temps de la tâche                                                   |
| Votre bucket          | N'importe quel bucket compatible S3, avec le versioning activé      | Les sauvegardes et le journal, chiffrés ; leurs index signés, en clair                            |

Pitrus pilote Dokploy par son API, de l'une des trois façons que vous choisissez dans ses réglages :

- **Clé scellée** : la clé d'API d'un compte propre à Pitrus sur Dokploy, scellée dans votre navigateur et ouverte par
  vos clés le temps d'un geste.
- **Clé jetable** : une clé que vous créez avec une expiration pour un seul geste, et que vous collez à ce moment-là.
  Pitrus ne l'enregistre jamais.
- **À la main** : aucune clé. Pitrus montre chaque étape, vous l'appliquez dans Dokploy, et Pitrus suit l'avancement.

Les sauvegardes et la surveillance ne demandent aucune clé : seuls les gestes qui changent Dokploy en demandent une,
comme protéger une base, la restaurer, basculer et ranger une base restaurée.

## Protéger une base {#protecting-a-database}

PostgreSQL transmet déjà ses changements en flux à des répliques. Pitrus s'en sert, si bien que l'image reste telle
quelle : l'image officielle de PostgreSQL, ou l'image PostGIS, pgvector ou TimescaleDB de Docker Hub, construite sur
elle. Les tests restaurent PostGIS, pgvector et TimescaleDB sur PostgreSQL 17 : leurs extensions et leurs index, et les
hypertables de TimescaleDB, compressées ou non, ses agrégats continus et ses tâches planifiées. Pitrus sauvegarde une
base sur n'importe quelle autre image, y compris votre propre image construite sur l'image officielle, mais prévient
qu'il ne peut pas la restaurer : le [guide](/guides/protect) liste les images.

Par l'API de Dokploy, il :

1. installe l'agent du serveur, s'il n'y en a pas encore ;
2. permet de suivre la base comme une réplique : des arguments de démarrage, et un fichier de règles de connexion qui
   remplace celui de la base par celui de l'image officielle de PostgreSQL ;
3. redémarre la base, une fois que vous êtes d'accord ;
4. crée un compte limité à la réplication ;
5. ajoute la base à l'agent.

<InterfaceScreen name="protect" />

Vos applications gardent leurs chaînes de connexion. Une base qui a ses propres règles de connexion (`pg_hba.conf`)
les perd : vérifiez-les avant de la protéger.

## Des sauvegardes en continu {#continuous-backups}

- **Le journal** : chaque changement, reçu en flux avec `pg_receivewal` sur un slot de réplication. Tant que l'agent est
  arrêté ou en retard, la base lui garde le journal, jusqu'à 2 Gio (`max_slot_wal_keep_size`) ; Pitrus
  [alerte](/guides/alerts#log-retained) au-delà de 1 Gio. Passé la limite, la base abandonne le journal : les minutes
  qui vont de là à la copie complète suivante, que l'agent prend alors, ne peuvent pas être restaurées.
- **Les copies complètes** : `pg_basebackup` une fois par semaine, avec une copie incrémentale chaque jour depuis
  PostgreSQL 17.

Chaque copie complète commence une **chaîne** : la copie, puis le journal et les copies incrémentales qui la suivent.
L'agent chiffre chaque objet avec [age](https://age-encryption.org) avant qu'il ne quitte le serveur, puis signe
l'index de chaque chaîne : la taille et l'empreinte de chaque objet. Pitrus refuse tout objet que l'index ne liste pas,
ou qui ne lui correspond pas.

La **fenêtre de restauration** va de la première copie complète au dernier changement envoyé, environ une minute
derrière la base tant qu'elle écrit.

## Restaurer {#restoring}

<RestoreSteps />

Sous le capot :

1. Votre navigateur ouvre les clés dont la restauration a besoin, avec la clé maîtresse, le temps de la restauration
   seulement.
2. Pitrus crée une nouvelle base dans Dokploy : sur le serveur de l'originale, avec son image, pas encore démarrée.
3. Un travail télécharge les sauvegardes et le journal, vérifie chacun d'après l'index signé, les déchiffre et remplit
   le volume.
4. PostgreSQL rejoue le journal jusqu'à votre minute, puis ouvre la base.

<InterfaceScreen name="procedure" />

## Basculer {#switching-over}

Jamais automatique, toujours après une confirmation tapée :

- **Recopier dans la base d'origine** (par défaut). Pitrus montre d'abord ce que la recopie enlèverait, et les clients
  connectés à l'originale. Vous les arrêtez, Pitrus recopie, vous les redémarrez. La recopie remplace chaque base de
  l'instance de l'originale.
- **Pointer vos applications vers la base restaurée.** Vous changez leurs réglages dans Dokploy ; Pitrus protège la
  base restaurée à partir de là.

<InterfaceScreen name="check" />

Pitrus ne touche jamais à vos applications : il vous dit quand les arrêter, les modifier et les redémarrer.

## La surveillance {#monitoring}

Pitrus n'alerte que sur les pannes : une copie complète en échec ou en retard, du journal en attente d'envoi, une base
injoignable, un agent muet, des objets manquants ou refusés. Chaque alerte part une fois, puis au plus toutes les six
heures, vers Discord, Slack ou votre propre webhook. Les agents peuvent aussi appeler une adresse de signe de vie, sur
un service de surveillance à vous, qui vous prévient quand les appels cessent : même si tout le serveur est tombé,
Pitrus avec lui. [Répondre à une alerte](/guides/alerts) dit ce que chacune signifie et quoi faire.

## Ce qui passe par Dokploy {#what-goes-through-dokploy}

Tout ce que Pitrus crée est un service de Dokploy, nommé `pitrus-…` : l'agent, les travaux, les bases restaurées. Pas
de SSH, pas de `docker.sock`, rien de posé à la main sur le serveur. L'agent rend compte par le bucket : il continue de
sauvegarder pendant que l'interface est arrêtée.

## Avant de lui faire confiance {#before-you-trust-it}

### Combien de données puis-je perdre ? {#how-much-data-can-i-lose}

Ce qui a été écrit dans la dernière minute ou les deux dernières, pendant que l'agent l'envoie. Si les envois
s'arrêtent, la fenêtre s'arrête au dernier envoi, et Pitrus alerte au-delà de 15 minutes de retard ; en attendant,
l'agent garde environ 1 Gio de journal par base, puis la base jusqu'à 2 Gio de plus. Si le serveur de la base est
perdu, ce qui n'a pas été envoyé est perdu avec lui.

### Et si le serveur de la base est perdu ? {#what-if-the-databases-server-is-lost}

Les sauvegardes restent entières dans votre bucket, jusqu'au dernier changement que l'agent a envoyé. Mais cette
version restaure une base à côté de son originale, sur le serveur de l'originale : elle ne reconstruit pas ailleurs
les bases d'un serveur perdu, et aucun guide ne le fait encore à la main.
[Quand le serveur a disparu](/guides/recover-the-tool#when-the-tool-was-on-the-same-server-as-the-databases) dit ce
qui reste dans le bucket.

### Puis-je lire mes sauvegardes sans Pitrus ? {#can-i-read-my-backups-without-pitrus}

Oui, à la main. Les sauvegardes sont des fichiers age : une personne qui a la clé maîtresse ouvre la clé de chaque
chaîne avec le seul outil [age](https://age-encryption.org), en version 1.3 ou plus, puis les objets de la chaîne avec
cette clé. L'organisation du bucket et des index est décrite dans le
[format du dépôt](repo:docs/adr/0008-repository-format.md). Aucun guide ne détaille encore une restauration à la main à
partir d'eux : elle demande une bonne connaissance de la récupération propre à PostgreSQL.

### Combien de temps prend une restauration, et combien de disque ? {#how-long-does-a-restore-take-and-how-much-disk}

Cela dépend de la taille de la base et du journal à rejouer depuis la dernière copie : jusqu'à une journée de journal
depuis PostgreSQL 17, jusqu'à une semaine sur les versions 15 et 16. Dans les essais, une petite base est revenue en
60 à 74 secondes, et une base de 10,8 Go, restaurée à une minute, en 10 à 20 minutes, d'autant plus longtemps qu'il y
a de journal à rejouer ; le disque utilisé a grandi d'environ 15 Go pendant ce temps. La base restaurée est une copie
entière, une seconde instance sur le serveur de l'originale : prévoyez le disque et la mémoire pour elle.

Une restauration laisse vos applications tourner ; basculer les arrête. Une recopie de cette base de 10,8 Go a pris
14 à 24 minutes, applications arrêtées ; un pointage les arrête le temps que la base restaurée redémarre et que vous
changiez leurs réglages.

### Que coûte-t-il à ma base ? {#what-does-it-cost-my-database}

- Un redémarrage, quand vous la protégez.
- Deux connexions de réplication (`max_wal_senders`, 10 par défaut), trois pendant une copie complète, et un slot, qui
  garde le journal tant que l'agent est en retard, jusqu'à 2 Gio.
- Une copie complète par semaine lit toute la base ; depuis PostgreSQL 17, une copie incrémentale chaque jour en lit
  moins. Cette version n'a pas de réglage pour le planning.
- L'agent chiffre sur le serveur : sur un serveur de test à quatre cœurs, environ 11 secondes de processeur par Gio, à
  environ 100 Mo/s.
- Environ 1 Gio de journal par base sur le volume de l'agent, tant que ses envois échouent.

### Comment savoir qu'une sauvegarde se restaurera ? {#how-do-i-know-a-backup-will-restore}

Tant que l'interface tourne, elle vérifie toutes les minutes que chaque objet que listent les index signés est toujours
dans votre bucket, et alerte s'il en manque un ou si un index est revenu en arrière. Un objet modifié ne se voit que
lorsqu'une restauration le lit, et elle le refuse. Pitrus ne restaure pas vos sauvegardes de lui-même pour les tester :
restaurez-en une de temps en temps, à côté de l'originale, puis rangez-la
([s'exercer à restaurer](/guides/restore#practise-a-restore)).

### Quels fournisseurs S3 conviennent ? {#which-s3-providers-work}

N'importe quel bucket compatible S3 avec le versioning activé. Pour laisser le bucket effacer les anciennes
sauvegardes, le choix recommandé, ses règles d'expiration doivent sélectionner les objets par tag. Les tests de
l'adaptateur tournent sur Garage et SeaweedFS dans Docker (les réglages du bucket sur SeaweedFS seulement : Garage n'a
pas de versioning), et les essais sur un service S3 hébergé.

### Pitrus envoie-t-il quelque chose à son projet ? {#does-pitrus-send-anything-to-its-project}

Non. Aucune télémétrie : l'interface parle à Dokploy, à votre bucket, à vos canaux d'alerte et au registre public de
son image, et l'agent à ses bases, à votre bucket, à vos canaux d'alerte et à l'adresse du signe de vie. L'interface
cherche ses nouvelles versions dans ce registre, et n'envoie rien sur votre installation.
`PITRUS_CHECK_UPDATES=false` l'empêche de le faire toute seule.

### Comment une version est-elle testée ? {#how-is-a-release-tested}

Avant une version qui change ce que traverse une sauvegarde ou une restauration, un essai joue les parcours utilisateur
sur un Dokploy de test : Pitrus installé depuis son modèle, les cinq versions de PostgreSQL protégées, chacune restaurée
à une minute et ses lignes comptées. Les bascules, une alerte et le retour avec le fichier de secours sont joués quand
une version les change ([ADR 0041](repo:docs/adr/0041-prove-each-release-by-the-user-journeys-on-a-test-dokploy.md)).
Trois essais restent à faire : un redémarrage de tout le serveur, ses bases et son agent avec lui ; les passkeys hors
de Chromium (Safari, Firefox, téléphones) ; et les règles d'expiration du guide, sur un bucket hébergé.
