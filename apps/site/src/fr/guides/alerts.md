---
sourceHash: f364eb584e3566cb
---

# Répondre à une alerte {#respond-to-an-alert}

Pitrus n'alerte que sur les pannes : jamais par un message quand tout va bien, et jamais par un message qui annonce la
fin d'une panne. Ses alertes partent vers le canal d'alerte des **Réglages**
([installation, étape 7](install.md#7-enter-an-alert-channel)).

Elles viennent de deux sources, chacune selon ce qu'elle voit. Chaque agent alerte sur ses bases : leur journal, leurs
copies et leurs envois. L'interface alerte sur les agents qu'elle n'entend plus, sur le bucket, sur la façon dont
Dokploy fait tourner les bases protégées, et sur ses propres sauvegardes de l'outil. Un troisième garde-fou, le
[signe de vie](#the-heartbeat), vous prévient quand tout le serveur est tombé, Pitrus avec lui.

## Les alertes en bref {#the-alerts-at-a-glance}

| Alerte                                          | Ce qu'elle signifie                                                                         | La première chose à faire                                                |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| [`database-unreachable`](#database-unreachable) | La base ne répond pas à l'agent.                                                            | Vérifiez que la base tourne dans Dokploy.                                |
| [`capture-failing`](#capture-failing)           | L'agent ne parvient pas à suivre le journal de la base.                                     | Lisez les journaux de l'agent dans Dokploy.                              |
| [`log-gap`](#log-gap)                           | Le journal a un trou : certaines minutes ne peuvent pas être restaurées.                    | Rien à réparer : l'agent prend une copie complète.                       |
| [`log-lost`](#log-lost)                         | La base a abandonné du journal qu'elle gardait pour l'agent.                                | Cherchez pourquoi l'agent a pris du retard.                              |
| [`log-retained`](#log-retained)                 | La base garde plus de 1 Gio de journal pour l'agent.                                        | Vérifiez les envois, avant la limite de 2 Gio.                           |
| [`backup-failing`](#backup-failing)             | Une copie de la base échoue à répétition.                                                   | Lisez les journaux de l'agent dans Dokploy.                              |
| [`backup-overdue`](#backup-overdue)             | Aucune copie complète ne s'est terminée depuis plus longtemps que le planning ne le permet. | Cherchez des alertes `backup-failing`, et lisez les journaux de l'agent. |
| [`upload-failing`](#upload-failing)             | Les envois vers le stockage échouent à répétition.                                          | Vérifiez le stockage et la clé du stockage de l'agent.                   |
| [`upload-lag`](#upload-lag)                     | Du journal attend plus de 15 minutes d'être envoyé.                                         | Vérifiez le stockage et les journaux de l'agent.                         |
| [`release-failing`](#release-failing)           | L'agent ne parvient pas à libérer une base qu'il ne protège plus.                           | Vérifiez que la base tourne et répond.                                   |
| [`agent-silent`](#agent-silent)                 | Un agent n'a pas écrit son état depuis 15 minutes.                                          | Vérifiez le serveur de l'agent et son service dans Dokploy.              |
| [`repository-damaged`](#repository-damaged)     | La vérification du bucket a trouvé des objets refusés, manquants ou revenus en arrière.     | Vérifiez les règles du bucket, et qui peut y écrire.                     |
| [`restore-refused`](#restore-refused)           | Une restauration de la base serait refusée, telle que Dokploy la fait tourner.              | Annulez le changement de son image, de son démarrage ou de son réseau.   |
| [`tool-backup-failing`](#tool-backup-failing)   | Les sauvegardes des données propres à Pitrus échouent à répétition.                         | Ouvrez **Sauvegardes de l'outil** dans la **Vue d'ensemble**.            |
| [`retention-mismatch`](#retention-mismatch)     | Le bucket ne garde pas une base pendant la durée réglée pour elle.                          | Posez les règles que donne Pitrus, ou lisez pourquoi il s'est arrêté.    |
| [Signe de vie](#the-heartbeat)                  | L'agent a cessé d'appeler votre adresse de signe de vie.                                    | Vérifiez le serveur, dans Dokploy ou chez votre hébergeur.               |

## Lire une alerte {#read-an-alert}

Dans Discord ou Slack, une alerte tient en trois lignes, en anglais quelle que soit la langue de l'interface : une
phrase qui dit ce qui échoue, celle que ce guide cite sous chaque alerte ; où cela échoue, une base et son agent, un
agent, l'interface ou le dépôt ; puis la sorte d'alerte et son heure, en UTC. Par exemple :

```text
Pitrus: The database does not answer.
On database orders (<database>), of agent <agent>.
database-unreachable, 2026-12-23T08:15:00.000Z
```

Une alerte que Pitrus envoie lui-même dit aussi où est la base dans Dokploy, son projet et son environnement, une fois
qu'il les a lus : `On database orders (<database>), in Storefront / production, of agent <agent>.` Un agent ne le sait
pas : quand deux bases portent le même nom, l'identifiant que donne son alerte (`<database>`) est celui que montre
l'adresse de la page **Restaurer** de la base.

En JSON, la même chose arrive sous forme de champs : `kind`, `agent`, `database`, `databaseName`, `databasePlace`,
`message` et `time`.
La sorte d'alerte nomme une section de ce guide. Une alerte ne porte jamais de message d'erreur : les journaux de
l'agent, ou de Pitrus, en disent plus.

Une alerte part une fois, puis au plus toutes les six heures tant que sa panne dure. Une panne qui cesse puis revient
alerte de nouveau. Un agent renvoie une alerte jusqu'à ce que le canal l'accepte, et garde ce qu'il a envoyé sur son
volume : un redémarrage ne répète aucune alerte et n'en perd aucune.

> [!NOTE]
> Aucun message ne dit qu'une panne est finie. La **Vue d'ensemble** montre l'état actuel : les pannes que l'interface
> trouve, sous **Échecs**, et ce que publie l'état de chaque agent (la fenêtre de restauration, la dernière copie
> complète, les envois et le journal retenu), signalé au-delà des seuils de l'agent. Les pannes qu'un agent trouve ne
> vont qu'au canal.

## Les alertes de l'agent {#alerts-of-the-agent}

L'agent alerte une fois qu'une panne a duré cinq minutes. Il alerte tout de suite pour `log-gap`, `log-lost`,
`log-retained`, `upload-lag` et `backup-overdue`. Ses journaux sont dans Dokploy, dans le service de l'agent sur le
serveur de la base, nommé `pitrus-…`.

### `database-unreachable` {#database-unreachable}

« The database does not answer. » (La base ne répond pas.) L'agent ne parvient pas à se connecter à la base. Quand
l'agent démarre, comme après un redémarrage du serveur, il attend d'abord ses bases dix minutes avant d'alerter.

- **En attendant** : l'agent ne prend ni journal ni copie de la base. Il continue d'essayer.
- **À vérifier** : dans Dokploy, que le service de la base tourne, et ce que disent ses journaux. Vérifiez que la base
  est toujours sur le réseau de Dokploy : c'est là que l'agent la joint.
- **Fin** : quand l'agent joint de nouveau la base.

### `capture-failing` {#capture-failing}

« The capture of the database's log keeps failing. » (La capture du journal de la base échoue à répétition.) La
base répond, mais l'agent ne parvient pas à suivre son journal.

- **En attendant** : la base garde son journal pour l'agent, jusqu'à 2 Gio (voir [`log-retained`](#log-retained)). La
  fenêtre de restauration s'arrête au dernier journal envoyé.
- **À vérifier** : les journaux de l'agent, qui disent ce qui échoue. Vérifiez que la base tourne toujours avec les
  réglages de démarrage et les règles de connexion que Pitrus a ajoutés en la protégeant (voir
  [ce que fait la protection](protect.md#what-protecting-does-on-dokploy)).
- **Fin** : quand la capture fonctionne de nouveau.

### `log-gap` {#log-gap}

« The database's log has a gap: a restore cannot reach every moment until the next full backup. » (Le journal de la
base a un trou : une restauration ne peut pas atteindre tous les instants jusqu'à la prochaine copie complète.) Une
partie du journal ne fait pas suite à la précédente.

- **En attendant** : l'agent prend tout de suite une copie complète, qui commence une nouvelle chaîne. La page
  **Restaurer** montre le trou : une minute qui s'y trouve ne peut pas être restaurée.
- **À faire** : rien ne répare le trou. Regardez ce qui est arrivé à la base à ce moment-là.
- **Fin** : quand la copie complète se termine.

### `log-lost` {#log-lost}

« The database dropped log it held for the agent: the chain is broken until the next full backup. » (La base a
abandonné du journal qu'elle gardait pour l'agent : la chaîne est rompue jusqu'à la prochaine copie complète.) La base
a gardé pour l'agent plus de journal que sa limite de 2 Gio ne le permet, et a abandonné ce qui la dépassait.

- **En attendant** : l'agent envoie ce qu'il détient encore, suit de nouveau le journal à partir de ce que la base
  détient maintenant, et prend une copie complète. Les minutes entre les deux ne peuvent pas être restaurées.
- **À faire** : cherchez pourquoi l'agent a pris du retard : il était arrêté ([`agent-silent`](#agent-silent)), ses
  envois échouaient ([`upload-failing`](#upload-failing)), ou la base écrivait du journal plus vite que l'agent ne
  l'envoyait.
- **Fin** : quand la copie complète se termine.

### `log-retained` {#log-retained}

« The database holds a large amount of log for the agent, close to its limit. » (La base garde beaucoup de journal pour
l'agent, près de sa limite.) La base garde plus de 1 Gio de journal pour l'agent. La **Vue d'ensemble** signale aussi
son **Journal retenu**.

> [!WARNING]
> La base garde au plus 2 Gio de journal pour l'agent (`max_slot_wal_keep_size`, que la protection règle). Au-delà, la
> base abandonne le journal, et les minutes qui vont de là à la prochaine copie complète ne peuvent pas être
> restaurées ([`log-lost`](#log-lost)). Agissez avant.

- **En attendant** : le journal prend de la place sur le disque du serveur de la base.
- **À vérifier** : les envois de l'agent ([`upload-failing`](#upload-failing), [`upload-lag`](#upload-lag)), le
  stockage, et les journaux de l'agent. Une grosse écriture, comme une [recopie](switch-over.md#copy-back), le fait
  monter un moment.
- **Fin** : quand la base garde moins de 1 Gio pour l'agent.

### `backup-failing` {#backup-failing}

« A backup of the database keeps failing. » (Une copie de la base échoue à répétition.) Une copie complète ou
incrémentale échoue, tentative après tentative.

- **En attendant** : l'agent réessaie. Si les copies complètes continuent d'échouer,
  [`backup-overdue`](#backup-overdue) arrive ensuite.
- **À vérifier** : les journaux de l'agent, qui disent ce qui échoue.
- **Fin** : quand une copie réussit.

### `backup-overdue` {#backup-overdue}

« No full backup of the database ended for longer than its schedule allows. » (Aucune copie complète de la base ne
s'est terminée depuis plus longtemps que son planning ne le permet.) L'agent prend une copie complète tous les 7 jours,
et une copie incrémentale chaque jour. Il alerte quand une copie complète est due depuis un jour et qu'aucune ne s'est
terminée : 8 jours après la dernière. La **Vue d'ensemble** marque la **Copie complète** comme en retard.

- **En attendant** : le journal est toujours envoyé, et la fenêtre de restauration continue d'avancer. Une restauration
  prend plus de temps : elle rejoue tout le journal écrit depuis la dernière copie.
- **À vérifier** : cherchez des alertes [`backup-failing`](#backup-failing), et lisez les journaux de l'agent.
- **Fin** : quand une copie complète se termine.

### `upload-failing` {#upload-failing}

« Uploads to the storage keep failing: the backups fall behind. » (Les envois vers le stockage échouent à
répétition : les sauvegardes prennent du retard.) L'agent ne parvient pas à écrire dans le bucket.

- **En attendant** : l'agent garde sur son volume le journal qu'il a reçu, jusqu'à 1 Gio, puis cesse d'en prendre
  davantage. La base garde le reste, jusqu'à 2 Gio (voir [`log-retained`](#log-retained)). La fenêtre de restauration
  s'arrête au dernier envoi.
- **À vérifier** : que le stockage répond depuis le serveur de la base, et que la clé de l'agent fonctionne toujours
  chez le fournisseur. **Agents** montre quelle **Clé du stockage** chaque agent utilise : **La sienne**, ou **Celle de
  l'interface**. Une nouvelle clé parvient à l'agent lors de son geste suivant, comme le dit l'écran. Si Pitrus ne
  parvient pas non plus à lire le stockage, le haut de la **Vue d'ensemble** le dit.
- **Fin** : quand les envois réussissent.

### `upload-lag` {#upload-lag}

« The database's log waits too long to be uploaded: the restore window falls behind. » (Le journal de la base attend
trop longtemps d'être envoyé : la fenêtre de restauration prend du retard.) La plus ancienne partie du journal non
encore envoyée a attendu plus de 15 minutes. La **Vue d'ensemble** montre le retard sous **Envois**, signalé
**Envois en retard**. Une base qui attend sa première copie complète ne le déclenche pas.

- **En attendant** : la fenêtre de restauration est en retard sur la base.
- **À vérifier** : les alertes [`upload-failing`](#upload-failing), le stockage, et les journaux de l'agent.
- **Fin** : quand le retard passe sous 15 minutes.

### `release-failing` {#release-failing}

« The agent cannot release what the abandoned database holds for it. » (L'agent ne parvient pas à libérer ce que la base
abandonnée garde pour lui.) Une base a été désactivée, ou abandonnée par un [pointage](switch-over.md#repoint). L'agent
a fermé ses chaînes, et ne parvient pas à libérer ce que la base garde pour lui : son journal, par un slot de
réplication.

- **En attendant** : l'agent continue d'essayer. La base garde son journal pour l'agent, jusqu'à 2 Gio, et le geste qui
  l'a lâchée attend la libération.
- **À vérifier** : dans Dokploy, que la base tourne et répond.
- **Fin** : quand l'agent a libéré la base.

## Les alertes de l'interface {#alerts-of-the-interface}

L'interface vérifie le bucket toutes les minutes (**Vérifier maintenant** vérifie tout de suite), et envoie elle-même
ses alertes. Elles demandent que l'interface tourne : quand son serveur est tombé, seul le
[signe de vie](#the-heartbeat) prévient.

### `agent-silent` {#agent-silent}

« The agent has not written its state for too long: it, its server or the storage may be down. » (L'agent n'a pas
écrit son état depuis trop longtemps : lui, son serveur ou le stockage sont peut-être en panne.) L'agent écrit son état
toutes les minutes ; Pitrus l'a vu inchangé pendant 15 minutes, selon sa propre horloge. La **Vue d'ensemble** montre
l'agent muet sous **Échecs**, et la fenêtre de restauration de ses bases s'arrête.

- **En attendant** : un agent arrêté ne prend ni journal ni copie. Ses bases gardent leur journal pour lui, jusqu'à
  2 Gio chacune.
- **À vérifier** : dans Dokploy, le serveur de l'agent, puis le service de l'agent : s'il tourne, et ce que disent ses
  journaux. Un agent qui tourne mais ne parvient pas à joindre le stockage est muet aussi. Quand le stockage refuse son
  état, ses journaux disent `The state could not be written`, puis ce que le fournisseur a répondu. Un agent d'une
  version antérieure à celle de Pitrus a pu écrire son état par-dessus un seul objet, que finit par refuser un stockage
  qui limite les versions d'un objet : [mettez-le à jour](install.md#update-the-agents). S'il vient d'être
  [mis à jour](install.md#update-the-agents), revenez à son ancienne version depuis la page de la mise à jour.
- **Fin** : quand Pitrus lit un nouvel état de l'agent.

### `repository-damaged` {#repository-damaged}

« The verification of the backups found objects refused, missing or rolled back. » (La vérification des copies a
trouvé des objets refusés, manquants ou revenus en arrière.) Un objet du bucket manque, échoue à la vérification, ou
est une version plus ancienne de ce que Pitrus a lu auparavant.

- **En attendant** : la fenêtre de restauration ne compte que les chaînes dont tous les objets sont là.
- **À vérifier** : les journaux de Pitrus dans Dokploy, qui nomment chaque objet et ce qui ne va pas, après
  `The verification found:`. Puis, dans **Réglages**, **Stockage**, **Protection de l'historique** : ce que la clé du
  stockage peut faire, le versioning du bucket, et **Ce que les règles du bucket cassent** (une règle d'expiration qui
  supprime trop tôt, par exemple). Avec le versioning activé, et une clé qui ne peut pas effacer de versions, un objet
  supprimé reste chez le fournisseur sous forme de version précédente.
- **À faire** : si ni une règle ni une personne de chez vous ne l'explique, quelqu'un d'autre détient peut-être une clé
  du stockage. Remplacez les clés chez le fournisseur, comme après une compromission (voir
  [remettre Pitrus en place](recover-the-tool.md#before-you-start-was-the-lost-server-read)).
- **Fin** : quand la vérification ne le trouve plus. Les journaux indiquent alors `No longer found:`, et l'objet.

### `restore-refused` {#restore-refused}

« The way the platform starts or runs the database would make a restore of it refuse. » (La façon dont la plateforme
démarre ou fait tourner la base ferait refuser sa restauration.) Pitrus ne parvient plus à lire comment Dokploy démarre
la base (son image, sa commande de démarrage, ses arguments), ou la base n'est plus sur le réseau de Dokploy. La
**Vue d'ensemble** montre cette base comme **Restauration refusée**, avec la raison.

Pitrus ne le vérifie qu'avec une clé Dokploy : à la fin de chaque geste mené, pour chaque base protégée. En mode à la
main, il ne le vérifie jamais.

- **En attendant** : les sauvegardes continuent. Une restauration de cette base serait refusée.
- **À faire** : annulez le changement fait dans Dokploy. Faites tourner la base sur une image que Pitrus restaure
  (voir [protéger une base](protect.md)), rendez-lui sa commande de démarrage et ses arguments, ou remettez-la sur le
  réseau de Dokploy.
- **Fin** : à la vérification suivante qui trouve une restauration possible, après le geste suivant mené avec une clé.

### `tool-backup-failing` {#tool-backup-failing}

« The backups of the interface's own data keep failing: it could not be set up again from them. » (Les sauvegardes des
données propres à l'interface échouent à répétition : elle ne pourrait pas être remise en place à partir d'elles.)
Les sauvegardes de l'outil échouent depuis 15 minutes, ou cette installation n'est pas certifiée par la clé maîtresse.
L'alerte ne nomme aucune base : elle est « On the interface » (sur l'interface).

- **En attendant** : les bases restent protégées. Mais [remettre Pitrus en place](recover-the-tool.md) partirait d'une
  sauvegarde de l'outil plus ancienne.
- **À vérifier** : dans la **Vue d'ensemble**, **Sauvegardes de l'outil** dit pourquoi : le stockage ne peut pas être
  joint, le stockage a refusé la sauvegarde (vérifiez les droits de la clé d'accès), ou l'installation n'est pas
  certifiée (**Certifier avec la clé maîtresse**). **Sauvegarder maintenant** réessaie tout de suite.
- **Fin** : quand une sauvegarde de l'outil réussit.

### `retention-mismatch` {#retention-mismatch}

« The storage does not keep the database's backups for the duration set for it: its rules, or a deletion, need
attention. » (Le stockage ne garde pas les copies de la base pendant la durée réglée pour elle : ses règles, ou une
suppression, demandent votre attention.) Elle ne concerne qu'une base qui a
[une durée gardée à elle](protect.md#keep-a-database-for-less), 24 heures après le début de l'écart.

- **En attendant** : les copies continuent. Mais une donnée effacée de la base peut rester dans ses sauvegardes plus
  longtemps que Pitrus ne le dit ou, avec des règles trop courtes, moins de minutes sont restaurables.
- **À vérifier** : **Réglages**, **Protection de l'historique** dit ce qui ne va pas. Des règles absentes, trop longues
  ou trop courtes : ouvrez **Règles d'expiration à poser dans le bucket**, et posez-les toutes de nouveau chez le
  fournisseur. Des copies plus vieilles que les règles ne le permettent : regardez leur étiquette `pitrus-place` dans le
  bucket, car une règle par étiquette ne supprime jamais un objet qui ne l'a pas. Une suppression par Pitrus qui s'est
  arrêtée : la même section dit pourquoi.
- **Fin** : Pitrus relit les règles dans l'heure, ou tout de suite avec **Contrôler maintenant**.

## Le signe de vie {#the-heartbeat}

Chaque alerte ci-dessus demande un programme qui tourne : l'agent, ou l'interface. Quand tout le serveur s'arrête,
l'interface avec lui, personne n'envoie rien. Le signe de vie couvre ce cas.

> [!IMPORTANT]
> Donnez à chaque agent une adresse de signe de vie. C'est le seul avertissement quand le serveur de l'interface est
> tombé.

L'adresse du signe de vie est une adresse https d'un service de surveillance, de type Healthchecks. L'agent
l'appelle après chaque état qu'il écrit, une fois par minute. Le service vous prévient quand les appels cessent, même
quand le serveur est tombé.

1. Dans le service de surveillance, créez un contrôle qui attend un appel toutes les minutes, avec une tolérance de
   quelques minutes, pour qu'un redéploiement de l'agent ne déclenche pas d'avertissement.
2. Dans Pitrus, saisissez son adresse dans **Adresse du signe de vie** : sous **Options de l'agent** quand vous protégez la première base d'un serveur (voir
   [protéger une base](protect.md#3-look-at-the-agent-of-the-server)), ou plus tard dans **Agents**, dans le menu
   **Plus d'actions** de l'agent. L'adresse est un secret : Pitrus ne la montre plus jamais.
3. L'agent prend l'adresse à son geste suivant, comme le dit l'écran, par exemple la prochaine protection d'une base de
   son serveur.

Chaque agent a sa propre adresse, pour qu'un agent muet ne soit pas masqué par un autre qui appelle encore.

Quand le service prévient, vérifiez le serveur dans Dokploy, ou chez votre hébergeur si Dokploy ne répond pas, puis le
service de l'agent.
