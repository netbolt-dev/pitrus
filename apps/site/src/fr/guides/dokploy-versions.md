---
sourceHash: 29948d8c415a787e
---

# Versions de Dokploy prises en charge {#supported-dokploy-versions}

L'API de Dokploy n'a pas de version propre : une version de Dokploy peut renommer une route, changer ce qu'une route
accepte, ou changer la façon dont elle déploie un service, et Pitrus pilote tout par cette API. Pitrus prend donc en
charge les versions de Dokploy sur lesquelles il a été vérifié, et seulement celles-là.

| Pitrus | Dokploy  |
| ------ | -------- |
| 1.3.0  | v0.31.13 |
| 1.2.0  | v0.31.13 |
| 1.1.0  | v0.31.13 |
| 1.0.1  | v0.31.13 |
| 1.0.0  | v0.31.13 |

La liste se trouve dans le code : `SUPPORTED_DOKPLOY_RELEASES` dans
[`packages/platform-dokploy/src/version.ts`](../../packages/platform-dokploy/src/version.ts), qui contient la version à
partir de laquelle le client de l'API de Dokploy a été généré
(`GENERATED_FROM` dans `packages/platform-dokploy/src/generated/routes.ts`).

## Ce que Pitrus vérifie {#what-pitrus-checks}

Pitrus lit la version du panneau (la route `settings.getDokployVersion`, que toute clé peut lire) avant le premier
appel de chaque session à Dokploy, et la compare à cette liste. Une version hors de la liste n'est pas refusée, car
elle peut très bien fonctionner. Tant que la session détient la clé Dokploy, le haut de **Bases**, d'où partent les
gestes, signale une version hors de la liste : **La plateforme est en version …, sur laquelle cette version de Pitrus
n'a pas été vérifiée**. Rien n'est refusé, mais un geste peut échouer en cours de route : avant de mettre Dokploy à
jour, consultez cette page.

En mode à la main, Pitrus n'appelle aucune route de Dokploy : les consignes suivent les écrans de la version prise en
charge.

## Avant de mettre Dokploy à jour {#before-you-upgrade-dokploy}

Mettez Dokploy à jour vers une version que liste cette page, ou attendez une version de Pitrus qui liste celle que vous
voulez. La protection elle-même ne dépend pas de Dokploy : les agents continuent de sauvegarder pendant que Dokploy est
arrêté ou mis à jour, puisqu'ils n'appellent aucune de ses routes. Ce qui peut casser sur une version non prise en
charge, ce sont les gestes : protéger une base, installer un agent, restaurer et ranger.

## Ce que demande la prise en charge d'une nouvelle version {#what-supporting-a-new-release-takes}

Pour les contributeurs, les étapes pour prendre en charge une version de Dokploy :

1. Générez le client à partir du `openapi.json` de cette version :
   `pnpm --filter @pitrus/platform-dokploy generate:client <release tag>`, puis `pnpm check`.
2. Lancez les tests de contrat de l'adaptateur sur un Dokploy de cette version, avec la clé d'un membre dédié :
   `pnpm --filter @pitrus/platform-dokploy live`. Il appelle chaque route qu'utilisent les gestes, et vérifie ce sur
   quoi l'adaptateur s'appuie : les droits d'un membre, la création des services un à un, les journaux d'un travail, la
   suppression d'un service et de ses volumes.
3. Lancez les essais des gestes sur cette version, que `AGENTS.md` liste sous `pnpm --filter @pitrus/live` : au moins
   `s22` (installation à partir du modèle du catalogue, protection, restauration à une minute et rangement, depuis
   l'interface) et `long-chain` (une restauration à une minute tardive d'une longue chaîne, qui a déjà échoué à
   cause de la façon dont Dokploy déploie un gros service compose), sur le serveur du panneau et sur un serveur distant
   (`PITRUS_LIVE_SERVER`).
4. Inscrivez la version dans le tableau ci-dessus. `SUPPORTED_DOKPLOY_RELEASES` reprend la version à partir de
   laquelle le client a été généré : la version précédente quitte la liste, sauf si on l'y ajoute à la main et que ses
   essais passent toujours.

## Ce sur quoi l'adaptateur s'appuie dans Dokploy {#what-the-adapter-relies-on-in-dokploy}

Ces comportements de Dokploy v0.31.13 façonnent l'adaptateur, et sont les premiers à vérifier sur une nouvelle
version :

- **Les droits d'un membre.** Un membre est limité aux projets, environnements et services qu'on lui a donnés, et ne
  peut pas s'en donner davantage. Dokploy donne à un membre les services qu'il crée en réécrivant sa liste de
  services : deux créations simultanées peuvent en oublier une, si bien que l'adaptateur crée un service à la fois et
  relit chacun.
- **La taille d'un service compose.** Dokploy écrit le fichier et l'environnement d'un service compose sur le serveur
  par des commandes shell qui portent chacun, encodé en base64, en un seul argument, que Linux borne : au-delà
  d'environ 95 Ko, le déploiement échoue sans la moindre ligne de journal. L'adaptateur refuse un service dont le
  fichier et l'environnement pèsent ensemble plus de 80 000 octets.
- **Le dossier de données d'une base.** Dokploy choisit où monter le volume de données d'une base d'après son image, une
  seule fois, quand il crée la base : `/var/lib/postgresql/<version>/docker` à partir de PostgreSQL 18,
  `/var/lib/postgresql/data` avant. Depuis v0.31.13, il le fait aussi pour PostGIS, pgvector et TimescaleDB, que
  v0.31.12 montait sur `/var/lib/postgresql/data` quelle que soit la version. Une base restaurée est une nouvelle
  base : elle reçoit le dossier de la version qui la crée, alors que la restauration attend celui de l'original. Sur
  l'une de ces trois images à partir de PostgreSQL 18, une base créée avant v0.31.13 dont le `PGDATA` se trouve dans
  `/var/lib/postgresql/data` reçoit une base restaurée montée ailleurs, que la restauration refuse à son dernier
  contrôle.
- **L'environnement d'une base.** Dokploy le lit avec dotenv 16.4.5. L'adaptateur le lit de la même façon, et refuse ce
  qu'il ne peut pas lire à l'identique.
- **La suppression sur un serveur distant hors d'atteinte.** `compose.delete` ignore l'échec de la suppression du
  dossier du service sur ce serveur ; l'interface le signale quand cela arrive.
- **Un panneau lent.** Les lectures et les mises à jour sont retentées quelques fois en cas de délai dépassé ou
  d'erreur 502, 503 ou 504. Les créations sont recherchées par leur nom, jamais retentées à l'aveugle ; les
  déploiements, arrêts et suppressions ne sont pas retentés.

L'[architecture](../architecture.md), sections 5 et 7, et l'[ADR 0014](../adr/0014-dokploy-adapter.md) donnent la
liste complète, avec ce qui a été vérifié sur un Dokploy de test.
