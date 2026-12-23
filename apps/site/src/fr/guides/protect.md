---
sourceHash: 08b7c3365cad5b04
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
| Redémarrer la base                       | Déploie de nouveau la base, après votre accord : ses connexions tombent un instant.                                                                                                                                                                                        |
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
   Dokploy pour votre session : si la page indique **Clé de Dokploy à transmettre**, cliquez sur **Réglages de
   l'accès**, puis sur **Déverrouiller et remettre** (clé scellée), ou collez une clé jetable et cliquez sur
   **Remettre cette clé**, et revenez à **Bases**.
2. Cliquez sur **Protéger** sur la ligne de la base.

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

## 3. Installer l'agent du serveur {#3-install-the-agent-of-the-server}

Si aucun agent ne tourne encore sur le serveur de la base, la section **Agent du serveur** le dit :

1. **Adresse du signe de vie** (facultative) : une adresse https d'un service de surveillance (de type
   Healthchecks). L'agent l'appelle à intervalles réguliers, et ce service vous prévient quand les appels cessent,
   même si tout le serveur tombe, Pitrus avec lui. C'est un secret : Pitrus ne l'affiche plus jamais. Vous pouvez la
   régler plus tard dans **Agents**.
2. Cliquez sur **Installer l'agent**.
3. Si Pitrus ne garde pas la clé maîtresse, une fenêtre demande le fichier de la clé maîtresse : il certifie la clé de
   l'agent. Fournissez-le, et cliquez sur **Installer l'agent** dans la fenêtre.

La clé de signature de l'agent est créée dans votre navigateur, certifiée avec la clé maîtresse, et scellée pour
chaque administrateur : le serveur ne la voit jamais en clair. La page du geste, **Installation d'un agent**, s'ouvre
sur **Prêt**, avec ses étapes, la première marquée comme la suivante : **Certificat de l'agent écrit**, **Agent
déployé**, **Premier état de l'agent lu**. Cliquez sur **Commencer** : rien ne se lance avant. La page suit
l'avancement d'elle-même. Quand le geste est **Terminé**, cliquez sur **Protéger la base** pour revenir.

Un seul agent sert toutes les bases de son serveur ; la base suivante de ce serveur saute cette étape.

## 4. Protéger la base {#4-protect-the-database}

1. **Version du moteur** : lue dans l'étiquette de l'image quand elle en donne une. Corrigez-la si besoin : le premier
   travail la vérifie.
2. Cliquez sur **Protéger la base**. Tant que l'agent n'est pas installé, ou que la case ci-dessus n'est pas cochée
   quand la page le demande, le bouton reste indisponible, avec la raison à côté.

La page du geste, **Protection d'une base**, s'ouvre sur **Prêt** : cliquez sur **Commencer**. Elle déroule ses
étapes : **Base vérifiée**, **Réglages de démarrage posés**, **Base redémarrée**, **Réglages vérifiés après le
redémarrage**, **Compte de réplication créé**, **Réglages de l'agent mis à jour**, **L'agent suit la base**.

Avant le redémarrage, le geste s'arrête sur **En attente de votre accord** : l'étape suivante redémarre la base, et
ses connexions tombent un instant. Choisissez votre moment, cochez **J'accepte**, puis cliquez sur **Reprendre**.

Pendant que l'agent démarre, ou que la base redémarre, la page indique **En attente de l'agent** et vérifie de nouveau
toutes les 15 secondes : rien d'anormal, et il n'y a pas à toucher à **Reprendre** ni à **Nettoyer**.

Le serveur garde la clé de signature de l'agent, que votre navigateur lui remet à l'installation de l'agent, 15
minutes au plus. S'il ne la détient plus quand le geste en a besoin, la page indique **La clé de signature de l'agent
est nécessaire : déverrouillez vos clés pour la transmettre.** : cliquez sur **Transmettre la clé de l'agent** (votre
passkey la déverrouille), et le geste reprend de lui-même. Il en va de même pour la clé Dokploy : remettez-la de
nouveau quand la page la demande.

Chaque étape vérifie d'abord ce qui est déjà fait. Si un geste s'arrête (une erreur, un redémarrage de Pitrus, une clé
expirée après ses 15 minutes), sa page dit pourquoi et propose **Reprendre**, qui continue là où il en était, ou
**Nettoyer**, qui retire ce que ce geste a créé sur Dokploy, et rien d'autre.

En mode à la main, la page montre chaque étape comme une consigne pour Dokploy (le fichier compose à coller, les
réglages à reporter), avec **C'est fait** une fois que vous l'avez appliquée. Suivez les consignes que donne la page.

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

## Désactiver une base {#deactivate-a-database}

Dans **Bases**, ouvrez le menu **Autres actions** (les trois points) d'une base protégée et choisissez **Désactiver**.
L'agent cesse de la sauvegarder et libère ce qu'il gardait pour elle ; les copies faites jusque-là restent dans le
bucket. Cochez **Retirer aussi les réglages de démarrage ajoutés par Pitrus** pour enlever ses arguments et ses règles
de connexion, ce qui redémarre la base ; sinon ils restent, inoffensifs, prêts pour une nouvelle protection. Cliquez sur
**Désactiver la base** pour confirmer.

## Sur un téléphone {#on-a-phone}

Protéger une base installe un agent et demande des clés : sur un téléphone, la page indique que cela se fait sur un
ordinateur. La liste des bases y reste lisible.
