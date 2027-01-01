---
sourceHash: dc14900223875c6a
---

# Protéger une base {#protect-a-database}

Ce guide protège une base PostgreSQL de Dokploy : Pitrus installe l'agent de son serveur s'il n'y en a pas, règle la
base pour une sauvegarde continue, et l'agent lance sa première copie complète. Il suppose Pitrus
[installé](install.md), avec l'accès à Dokploy, le stockage et la clé maîtresse en place.

Pitrus prend en charge PostgreSQL 15 à 19. Il restaure une base qui tourne sur l'une de ces quatre images de Docker
Hub : l'image officielle de PostgreSQL, `postgres`, ou l'une des trois construites sur elle qui gardent son point
d'entrée, `postgis/postgis`, `pgvector/pgvector` et `timescale/timescaledb`. Les tests restaurent PostGIS, pgvector et
TimescaleDB sur PostgreSQL 17 : leurs extensions et leurs index, et les hypertables de TimescaleDB, compressées ou non,
ses agrégats continus et ses tâches planifiées. Pitrus sauvegarde une base sur n'importe quelle autre image, y compris
votre propre image construite sur l'image officielle, mais refuse de la restaurer : la page **Protéger** le signale
(étape 2). Rien n'est installé dans l'image de la base.

## Ce que fait la protection sur Dokploy {#what-protecting-does-on-dokploy}

| Étape                                    | Ce que Pitrus fait sur Dokploy                                                                                                                                                                                                                                             |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Installer l'agent (une fois par serveur) | Crée le service compose de l'agent sur le serveur de la base, et le déploie.                                                                                                                                                                                               |
| Écrire les réglages de démarrage         | Monte un fichier de règles de connexion dans le service de la base, à la place de son propre `pg_hba.conf` : les règles de l'agent, puis celles de l'image officielle de PostgreSQL. Règle ses arguments de démarrage, pour qu'elle puisse être suivie comme une réplique. |
| Redémarrer la base                       | Déploie de nouveau la base, comme vous l'avez accepté : ses connexions tombent un instant.                                                                                                                                                                                 |
| Créer le compte de réplication           | Lance un travail, un service compose éphémère à côté de la base, qui crée le compte avec lequel l'agent se connecte ; puis supprime le travail.                                                                                                                            |
| La faire suivre par l'agent              | Ajoute la base aux variables de l'agent et redéploie l'agent. L'agent reçoit alors en continu le journal de la base, prend la première copie complète, et envoie l'un et l'autre, chiffrés.                                                                                |

Pitrus ne touche jamais à vos applications : elles gardent leurs chaînes de connexion, et seul le redémarrage se fait
sentir. Chaque service que crée Pitrus est nommé `pitrus-…`.

## 1. Donner la base au membre de Pitrus {#1-give-the-database-to-pitruss-member}

Avec une clé, Pitrus voit les bases que son membre dédié a reçues dans Dokploy, et seulement celles-là. Une base créée
après le membre : donnez-la d'abord au membre, dans Dokploy, dans les permissions du membre. En mode à la main, Pitrus
ne lit rien dans Dokploy : vous saisissez ce que Dokploy montre de la base (étape 2).

## 2. Ouvrir la base {#2-open-the-database}

1. Dans Pitrus, ouvrez **Bases**. Sous **À protéger sur Dokploy**, Pitrus liste les bases que voit sa clé, d'un
   moteur qu'il prend en charge, qui ne sont pas encore protégées. Pour les lister, le serveur a besoin de la clé
   Dokploy pour votre session. Au niveau simple, le navigateur remet la clé scellée de lui-même. Sinon la page la
   demande : ouvrez vos clés sur place, ou, avec une clé jetable, cliquez sur **Réglages de l'accès** et collez-la.
2. Cliquez sur **Protéger** sur la ligne de la base. **Emplacement** donne son projet et son environnement dans
   Dokploy : c'est lui qui distingue deux bases du même nom, ici et sur chaque page qui les nomme.

En mode à la main, cliquez plutôt sur **Protéger une base à la main**, saisissez ce que montrent les écrans de la base
dans Dokploy, puis cliquez sur **Vérifier la base**. Un champ nécessaire à la vérification et laissé vide est marqué
**À remplir.**

La page **Protéger** se déroule en trois étapes, **La base**, **Agent du serveur** et **Avant de protéger**, chacune
marquée faite, en cours ou à venir. La première montre la base, son image, son serveur et son emplacement. Elle ne
signale que les problèmes qu'elle a trouvés :

- Une base qui n'est pas sur le réseau de Dokploy ne peut pas être jointe par l'agent : Pitrus le dit.
- Une base dont Dokploy ne donne pas le mot de passe principal ne peut pas être protégée : Pitrus en a besoin pour
  créer le compte de réplication.
- L'un ou l'autre arrête la page à sa première étape : aucun agent n'est installé pour une base qui n'a pas pu être
  protégée.
- Si Pitrus ne sait pas lire comment la base démarre, les copies se feront, mais une restauration restera impossible
  tant que sa commande de démarrage ne passe pas dans ses arguments.
- Si la base tourne sur une image que Pitrus ne restaure pas (voir plus haut), les copies se feront, mais une
  restauration restera impossible tant qu'elle ne tourne pas sur l'une des quatre images, quel que soit son démarrage :
  Pitrus signale alors l'image, pas le démarrage.
- Pour continuer malgré l'un ou l'autre avertissement, cochez **Je comprends qu'une restauration est impossible en
  l'état**.

## 3. Regarder l'agent du serveur {#3-look-at-the-agent-of-the-server}

Un seul agent sert toutes les bases de son serveur. S'il n'y en a pas encore, la section **Agent du serveur** dit que
Pitrus l'installe avec la protection : il n'y a rien à faire.

**Options de l'agent** contient un réglage facultatif, l'**Adresse du signe de vie** : une adresse https d'un service de
surveillance (de type Healthchecks). L'agent l'appelle à intervalles réguliers, et ce service vous prévient quand les
appels cessent, même si tout le serveur tombe, Pitrus avec lui. C'est un secret : Pitrus ne l'affiche plus jamais. Vous
pouvez la régler plus tard dans **Agents**.

La clé de signature de l'agent est créée dans votre navigateur, certifiée avec la clé maîtresse, et scellée pour chaque
administrateur, et pour la clé maîtresse, afin que le fichier de secours la rende : le serveur ne la voit jamais en
clair.

## 4. Protéger la base {#4-protect-the-database}

1. **Version du moteur** : lue dans l'étiquette de l'image quand elle en donne une. Corrigez-la si besoin : le premier
   travail la vérifie.
2. **Durée gardée de cette base** : laissez vide pour garder cette base aussi longtemps que les autres. Voir
   [garder une base moins longtemps](#keep-a-database-for-less).
3. Cliquez sur **Protéger la base**. Tant que la case ci-dessus n'est pas cochée, quand la page le demande, le bouton
   reste indisponible, avec la raison à côté.
4. La confirmation dit tout ce qui va se passer : l'agent installé d'abord s'il n'y en a pas, et **la base redémarre une
   fois** : ses connexions tombent un instant. Choisissez votre moment, puis cliquez sur **Protéger**. Si Pitrus ne garde
   pas la clé maîtresse, fournissez le fichier de secours à cet endroit : il certifie la clé de l'agent.

Ce clic lance tout. La page **Installation d'un agent** suit ses étapes, **Certificat de l'agent écrit**, **Agent
déployé**, **Premier état de l'agent lu**, puis la page **Protection d'une base** suit les siennes : **Base vérifiée**,
**Réglages de démarrage posés**, **Base redémarrée**, **Réglages vérifiés après le redémarrage**, **Compte de
réplication créé**, **Réglages de l'agent mis à jour**, **L'agent suit la base**. Au niveau simple, l'une suit l'autre
d'elle-même. Au niveau strict (voir [à quelle fréquence Pitrus redemande votre
connexion](install.md#choose-how-often-pitrus-asks-for-your-sign-in)), cliquez sur **Protéger la base** entre les deux,
et votre connexion le confirme. Le redémarrage que vous avez accepté n'est pas demandé une seconde fois, sauf si vous
avez quitté la page : le geste attend alors, sur **En attente de votre accord**, que vous cochiez **J'accepte** et
cliquiez sur **Reprendre**.

Pendant que l'agent démarre, ou que la base redémarre, la page indique **En attente de l'agent**. L'agent donne de ses
nouvelles une fois par minute : comptez une à deux minutes. La page se met à jour toute seule, et il n'y a pas à toucher
à **Reprendre** ni à **Nettoyer**. Au-delà de cinq minutes, lisez les journaux de l'agent dans Dokploy.

Le serveur garde la clé de signature de l'agent et la clé Dokploy 15 minutes au plus. S'il n'en détient plus une quand le
geste en a besoin, le navigateur la redonne de lui-même au niveau simple, tant que la page est ouverte. Au niveau strict,
la page la demande : cliquez sur **Transmettre la clé de l'agent**, ou remettez de nouveau la clé Dokploy, et le geste
reprend.

Chaque étape vérifie d'abord ce qui est déjà fait. Si un geste s'arrête (une erreur, un redémarrage de Pitrus, une clé
expirée après ses 15 minutes), sa page dit pourquoi et propose **Reprendre**, qui continue là où il en était, ou
**Nettoyer**, qui retire ce que ce geste a créé sur Dokploy, et rien d'autre.

En mode à la main, l'agent s'installe d'abord, avec **Installer l'agent**, puis la base se protège depuis la même page.
Chaque étape est une consigne pour Dokploy (le fichier compose à coller, les réglages à reporter), avec **C'est fait** une
fois que vous l'avez appliquée. Suivez les consignes que donne la page.

## 5. Suivre la première copie {#5-watch-the-first-backup}

La **Vue d'ensemble** liste les bases protégées sous **Bases protégées**. La **Fenêtre de restauration** d'une base
indique **Pas encore** jusqu'à la fin de sa première copie complète ; elle montre ensuite les minutes qu'une
restauration peut atteindre, de la fin de cette copie jusqu'au dernier changement que prouve le journal envoyé, à la
seconde près. La vue d'ensemble montre aussi la dernière copie complète, le retard d'envoi et le journal que retient
l'agent, et signale chacun quand il dépasse le seuil d'alerte de l'agent.

> [!IMPORTANT]
> Tant que l'agent ne prend pas le journal d'une base (l'agent est arrêté, ou ses envois échouent), la base lui garde le
> journal, jusqu'à 2 Gio (`max_slot_wal_keep_size`, que la protection règle). Au-delà de 1 Gio, l'agent alerte ; un
> agent arrêté ne le peut pas, et Pitrus alerte à la place qu'il est muet. Au-delà de 2 Gio, la base abandonne le
> journal : les minutes qui vont de là à la prochaine copie complète, que l'agent prend alors, ne peuvent pas être
> restaurées. Voir [répondre à une alerte](alerts.md#log-retained).

Pitrus vérifie le bucket toutes les minutes. **Vérifier maintenant** vérifie tout de suite. La fenêtre apparaît à la
première vérification qui suit la fin de la copie complète : **Copie complète** peut donc afficher son heure jusqu'à une
minute avant que la fenêtre n'apparaisse. Une restauration n'atteint que des minutes entières : la page **Restaurer**
montre la même fenêtre à partir de la première minute entière qu'elle contient.

Sur une base calme, la fin de la fenêtre est le dernier changement écrit, pas le dernier envoi : sans écriture, elle
ne bouge pas, tandis que le retard affiché sous **Envois** reste proche de zéro. C'est normal.

Quand le geste de protection est **Terminé**, **Retour aux bases** ramène à **Bases** ; la fenêtre se trouve dans la
**Vue d'ensemble**.

## Garder une base moins longtemps {#keep-a-database-for-less}

Une base peut être gardée moins longtemps que la durée générale des réglages, par exemple quand vous avez promis que ce
qui en est effacé quitte les sauvegardes en 30 jours. Les autres gardent la leur. Sa durée ne peut être que plus courte.

1. Dans **Bases**, ouvrez le menu **Autres actions** (les trois points) sur sa ligne, et choisissez **Changer la durée
   gardée**. Une base désactivée l'a aussi : ses copies restent aussi longtemps que le dit sa durée.
2. Choisissez **Une durée plus courte** et saisissez les jours. Sous le champ, Pitrus indique après combien de jours au
   plus une donnée effacée de la base a quitté ses sauvegardes. C'est ce chiffre qu'il faut comparer à votre promesse,
   pas la durée gardée : voir [comment il se calcule](#after-how-long-deleted-data-is-really-gone).
3. Cliquez sur **Voir ce qui sera perdu** : Pitrus montre les minutes qui ne seront plus restaurables, s'il y en a.
   Quand Pitrus supprime lui-même les anciennes copies, vous tapez le nom de la base pour confirmer, et rien n'est
   supprimé dans les 24 heures qui suivent.
4. Avec les **Règles d'expiration du bucket**, posez les nouvelles règles dans le bucket : **Voir les règles à poser** y
   mène, dans **Réglages**, **Protection de l'historique**. D'ici là, le bucket garde la base comme avant. Les règles
   remplacent tout le document : copiez-le en entier, pas seulement les règles de la base.

Avec le planning par défaut et un bucket qui garde des versions, 12 jours gardés tiennent une promesse de 30 jours sur
PostgreSQL 17 et suivants, et 6 jours sur PostgreSQL 15 et 16.

La colonne **Durée gardée** de **Bases** montre, pour chaque base, sa durée et le délai que donnent vraiment les règles
du bucket. Quand elles ne correspondent pas à la durée réglée, **Protection de l'historique** et la **Vue d'ensemble**
le disent, et Pitrus [envoie une alerte](alerts.md#retention-mismatch) au bout de 24 heures.

Si vous protégez de nouveau la base plus tard, ou si vous branchez les applications sur une copie restaurée de cette
base, sa durée la suit.

### Au bout de combien de temps une donnée effacée disparaît vraiment {#after-how-long-deleted-data-is-really-gone}

Sous la **Durée gardée**, Pitrus indique après combien de jours au plus une donnée effacée d'une base a quitté ses
sauvegardes. C'est plus long que la durée gardée, parce qu'une restauration à la minute la plus ancienne demande une
copie complète plus vieille que cette minute, et parce que le bucket prend son temps. Pour 30 jours gardés, avec les
règles que donne Pitrus et un bucket qui garde des versions :

| Ce qui s'ajoute                                                            | PostgreSQL 17 et suivants | PostgreSQL 15 et 16 |
| -------------------------------------------------------------------------- | ------------------------- | ------------------- |
| Le journal pas encore déposé, jusqu'à la copie suivante sur une base calme | 1 jour                    | 7 jours             |
| La durée gardée                                                            | 30 jours                  | 30 jours            |
| La copie complète qui la précède, avec un jour de marge                    | 8 jours                   | 8 jours             |
| L'ancienne version que garde le bucket                                     | 7 jours                   | 7 jours             |
| Le bucket, qui agit une fois par jour, deux fois de suite                  | 2 jours                   | 2 jours             |
| **Au plus**                                                                | **48 jours**              | **54 jours**        |

Pitrus calcule ce délai à partir des règles, et il suit la valeur que vous saisissez.

Le délai ne couvre pas :

- un agent arrêté ou en retard, ni un fournisseur qui supprime en retard ;
- une base que vous avez restaurée à côté de l'originale : elle garde ses données jusqu'à ce que vous la rangiez ;
- les autres sauvegardes de la base, comme celles que Dokploy fait lui-même : elles gardent ce qui a été supprimé aussi
  longtemps que leurs propres réglages le disent ;
- ce que PostgreSQL laisse d'une ligne supprimée dans ses propres fichiers, que les copies complètes suivantes
  reprennent. Aucune restauration ne la montre. Si toute trace doit disparaître, lancez `VACUUM FULL` sur la table après
  la suppression : il verrouille la table pendant qu'il tourne ;
- les index et les clés scellées des copies, qui restent : des dates, des tailles et des noms, jamais le contenu d'une
  base.

## Renommer une base {#rename-a-database}

Dokploy propose le même nom, `database`, à chaque nouvelle base. Pour en donner un à l'une d'elles, ouvrez le menu
**Autres actions** (les trois points) sur sa ligne dans **Bases**, choisissez **Renommer**, saisissez le nom, puis
cliquez sur **Renommer la base**. Dokploy montre aussi le nouveau nom. La base ne redémarre pas, et vos applications la
joignent comme avant : le nom interne qu'elles utilisent ne change pas.

Vous pouvez aussi la renommer dans Dokploy : Pitrus prend le nouveau nom à sa prochaine lecture de Dokploy, par exemple
quand vous ouvrez **Bases**. En mode à la main, où Pitrus n'accède pas à Dokploy, une base protégée garde le nom que vous
avez saisi.

- Un nom ne peut pas commencer par `pitrus-` : c'est par ces noms que Pitrus retrouve ce qu'il crée.
- Une base que Pitrus a restaurée ne peut pas être renommée, pour la même raison, et ne doit pas l'être non plus dans
  Dokploy : Pitrus ne la retrouverait plus pour la ranger.
- Les alertes qu'un agent envoie lui-même gardent l'ancien nom jusqu'à la prochaine écriture de ses réglages, par
  exemple quand une base de son serveur est protégée ou désactivée.

## Désactiver une base {#deactivate-a-database}

Dans **Bases**, ouvrez le menu **Autres actions** (les trois points) d'une base protégée et choisissez **Désactiver**.
L'agent cesse de la sauvegarder et libère ce qu'il gardait pour elle ; les copies faites jusque-là restent dans le
bucket. Cochez **Retirer aussi les réglages de démarrage ajoutés par Pitrus** pour enlever ses arguments et ses règles
de connexion, ce qui redémarre la base ; sinon ils restent, inoffensifs, prêts pour une nouvelle protection. Cliquez sur
**Désactiver la base** pour confirmer.

## Sur un téléphone {#on-a-phone}

Protéger une base installe un agent et demande des clés : sur un téléphone, la page indique que cela se fait sur un
ordinateur. Renommer une base et changer sa durée gardée aussi. La liste des bases y reste lisible.
