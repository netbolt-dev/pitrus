---
sourceHash: 1ed70e2cd7d2dba8
---

# Restaurer une base à une minute {#restore-a-database-to-a-minute}

Ce guide restaure une base protégée telle qu'elle était à une minute de votre choix, dans une **nouvelle base à côté
de l'originale** : sur le même serveur, dans le même environnement, avec la même image. L'originale n'est pas
touchée, et vos applications continuent de l'utiliser. Une fois la base restaurée vérifiée, vous pouvez
[basculer](switch-over.md) vers elle, ou la ranger.

## Ce que fait une restauration sur Dokploy {#what-a-restore-does-on-dokploy}

| Étape                                                | Ce que Pitrus fait sur Dokploy                                                                                                                                                                                      |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Entrées de la restauration écrites dans le dépôt** | Rien sur Dokploy : la liste de ce que lit la restauration (copies, journal, clés de chaîne à ouvrir) est écrite dans le bucket, et figée, pour qu'une restauration reprise lise les mêmes objets.                   |
| **Base restaurée créée**                             | Crée une nouvelle base PostgreSQL à côté de l'originale, nommée `pitrus-restore-…`, avec l'image, le démarrage et le mot de passe principal de l'originale. Elle n'est pas démarrée.                                |
| **Sauvegardes téléchargées et déchiffrées**          | Lance un travail, un service compose éphémère sur ce serveur, qui télécharge les copies et le journal, vérifie leurs signatures, les déchiffre et remplit le volume de la nouvelle base ; puis supprime le travail. |
| **Entrées de la restauration retirées du dépôt**     | Retire la liste du bucket.                                                                                                                                                                                          |
| **Base restaurée démarrée, rejeu du journal**        | Démarre la nouvelle base, qui rejoue le journal jusqu'à la minute choisie.                                                                                                                                          |
| **Journal rejoué jusqu'à la minute, base ouverte**   | Lance un travail qui ouvre la base une fois la minute atteinte, et lit ce qu'elle contient pour le résumé.                                                                                                          |

La base restaurée tourne avec l'archivage et les tâches planifiées coupés, quel que soit le réglage de l'originale :
elle n'écrit dans aucune archive et ne lance aucune tâche de son côté. Ses abonnements sont désactivés. Pitrus ne touche
jamais à vos applications.

## 1. Choisir la base {#1-choose-the-database}

Dans Pitrus, cliquez sur **Restaurer** sur la ligne de la base, dans la **Vue d'ensemble** ou dans **Bases**. La page
**Restaurer** s'ouvre. Sous son titre, elle donne l'emplacement de la base, son projet et son environnement dans
Dokploy : vérifiez-le quand deux bases portent le même nom.

Une base protégée par Pitrus 1.0.1 ou une version antérieure montre à la place son nom interne dans Dokploy, jusqu'à ce
que Pitrus lise son emplacement : ouvrez **Bases**, et ouvrez-y la clé Dokploy si la page la demande.

Tant que la première copie complète n'est pas finie, la page dit que la première copie est en cours, ou que la première
minute sera prête quelques minutes plus tard. Elle se met à jour d'elle-même : laissez-la ouverte, ou revenez.

Avec une clé jetable, collez-en d'abord une dans **Réglages**, **Accès à Dokploy** : la page le dit si elle manque.

## 2. Choisir la minute {#2-choose-the-minute}

La **Fenêtre de restauration**, à côté du choix, montre les minutes auxquelles Pitrus peut restaurer, à l'heure de votre
appareil, lues dans le bucket à ce moment : **Restaurable depuis le …**, chaque plage, et chaque trou qu'aucune copie ne
couvre. La fenêtre commence à la fin de la première copie complète et finit au dernier changement que prouve le journal
envoyé : sur une base active, à la minute près ; sur une base calme, la dernière minute où quelque chose a été écrit.
Chaque plage commence à la minute qui suit la fin de sa copie. La fenêtre est lue à l'ouverture de la page : rechargez
la page pour voir les dernières minutes.

1. **Minute à laquelle restaurer** : choisissez une minute d'avant le problème, à l'heure de votre appareil. La page n'en
   propose aucune, car la dernière est souvent après l'erreur : prenez un raccourci (il y a quelques minutes, il y a une
   heure, **hier, même heure**), tapez le **Jour** et l'**Heure**, ou choisissez-les dans le calendrier et les colonnes
   des heures et des minutes. Le calendrier grise les jours qu'aucune copie ne couvre, et marque d'un point un jour qui a un trou. Une minute dans un trou est
   refusée : la page propose la minute d'avant et la minute d'après. Le jour où l'on recule l'horloge d'une heure,
   une heure qui existe deux fois vous demande laquelle choisir ; une heure que l'horloge saute n'existe pas.
2. Si Pitrus ne garde pas la clé maîtresse, fournissez le fichier de secours : sa clé maîtresse ouvre les clés de
   chaîne, et reste dans votre navigateur.
3. En mode à la main, tapez le **Mot de passe principal** de l'originale : la base restaurée le reçoit, et Pitrus le
   garde pour cette session seulement.
4. **Options avancées**, **Image de la base restaurée** : facultatif. Celle de l'originale par défaut ; saisissez une
   autre image de la même version majeure, avec son étiquette, seulement quand la vérification de la restauration refuse
   celle de l'originale (par exemple, une originale qui tourne sur une version mineure plus ancienne que celle qui a
   écrit les copies). Il doit s'agir de l'une des images que Pitrus restaure, listées dans
   [Protéger une base](protect.md).
5. Cliquez sur **Restaurer à cette minute**.

La confirmation montre l'emplacement de la base, la minute à l'heure de votre appareil et la même minute en UTC.
Vérifiez-les, puis cliquez sur **Restaurer**. La restauration commence aussitôt.

## 3. Suivre la restauration {#3-follow-the-restore}

Quand vous cliquez sur **Restaurer**, votre navigateur ouvre les clés de chaîne dont la restauration a besoin avec la
clé maîtresse, et les remet au serveur, qui les garde en mémoire 15 minutes au plus et les oublie, dans toutes les
sessions, dès que les copies sont lues ou que la restauration est nettoyée. Au niveau simple, rien de plus n'est
demandé : vous avez ouvert vos clés en vous connectant. Au niveau strict, votre connexion est redemandée et les ouvre
(voir [à quelle fréquence Pitrus redemande votre connexion](install.md#choose-how-often-pitrus-asks-for-your-sign-in)).
Si Pitrus ne garde pas la clé maîtresse, celle-ci vient du fichier que vous avez fourni.

La page du geste, **Restauration d'une base**, suit d'elle-même l'avancement des étapes ci-dessus. Une fois le geste
**Terminé**, elle montre aussi la base restaurée, l'originale et la minute en UTC.

Si le serveur ne détient plus une clé quand une étape en a besoin (les 15 minutes sont passées, ou le serveur a
redémarré), le navigateur la redonne de lui-même au niveau simple, tant que la page est ouverte. Au niveau strict, la page
la demande : **Ouvrir les clés de chaîne**, puis **Reprendre**.

Si un travail échoue, la page le dit, et ses journaux dans Dokploy disent pourquoi. **Nettoyer** retire ce que la
restauration a créé, puis vous pouvez en lancer une nouvelle (avec une autre image dans les options avancées, si
l'image a été refusée). Si le mot de passe principal de l'originale a changé depuis le début de la restauration, la
base restaurée ne s'ouvre plus avec lui : nettoyez et lancez une nouvelle restauration.

En mode à la main, chaque étape est une consigne pour Dokploy : suivez les consignes que donne la page, et à la fin
collez les journaux de la tâche de résumé.

## 4. Vérifier la base restaurée {#4-check-the-restored-database}

Quand le geste de restauration est **Terminé**, la page montre **Ce que contient la base restaurée** : chaque table,
avec son nombre de lignes, les réglages sans lesquels elle tourne, et les variables et abonnements laissés de côté.
Vérifiez-la avant de vous en servir : ouvrez son terminal ou lisez ses journaux dans Dokploy, où elle tourne à côté de
l'originale, et cherchez-y ce pour quoi vous l'avez restaurée. Elle reprend l'utilisateur, le mot de passe et le nom
de base de données de l'originale, que montre la page de l'originale dans Dokploy : dans son terminal,
`psql -U <user> -d <database>`, puis une requête de votre choix, par exemple sur les lignes les plus récentes d'une
table qui horodate ses écritures : elles devraient s'arrêter à la minute choisie. Vos applications utilisent
toujours l'originale.

La base restaurée tourne avec l'image, l'utilisateur principal et le mot de passe de l'originale, et les réglages de
démarrage que Pitrus a ajoutés à l'originale pour ses copies ; elle n'est pas sauvegardée elle-même.

Le résumé liste au plus mille tables, les plus grandes d'abord, et cent abonnements, et compte les autres. Si une
partie n'a pas pu être lue, la page dit que le résumé est incomplet : regardez la base restaurée dans Dokploy.

## 5. La garder ou la ranger {#5-keep-or-discard-it}

**Bases** liste chaque base restaurée sous **Restaurées**, avec la base dont elle vient, son emplacement, et la
minute à laquelle elle a été restaurée (**Restaurée depuis … · à …**), et la date jusqu'à laquelle Pitrus propose de la garder
(**Gardée jusqu'au …**, une semaine après la restauration). Rien n'est supprimé à cette date : une date dépassée est
seulement signalée. Son menu **Autres actions** (les trois points) propose **Voir la restauration**, qui rouvre la page
de sa restauration et son résumé, et **Garder 7 jours de plus**, qui repousse la date. Une base restaurée est une base
de la plateforme comme une autre : elle apparaît aussi sous **À protéger sur Dokploy**, avec **Protéger**. Protégez-la
seulement si vous la gardez pour de bon.

Pour ranger une base restaurée, choisissez **Ranger** dans son menu **Autres actions**. Cela supprime cette base
restaurée et ses données de Dokploy ; l'originale et ses copies ne sont pas touchées. Tapez le nom de la base restaurée
pour confirmer, cliquez sur **Ranger la base restaurée**, et confirmez que c'est bien vous, avec votre connexion
habituelle.

> [!CAUTION]
> Un rangement est irréversible. Après un [pointage](switch-over.md#repoint), la base restaurée est la **Base de
> travail** de vos applications : la ranger supprime leurs données. Sa confirmation le dit.

La page du geste, **Rangement d'une base restaurée**, suit son unique étape, **Base restaurée supprimée avec ses
données**, qui couvre ce qui suit.

Sur Dokploy, un rangement arrête la base restaurée, vide son volume avec un travail, supprime le travail, puis supprime
la base. Un rangement commencé ne peut pas être nettoyé : il est repris jusqu'à son terme.

## S'exercer à restaurer {#practise-a-restore}

Une restauration déjà répétée est une restauration sur laquelle vous pouvez compter. Un exercice met tout le
parcours à l'épreuve : les copies dans le bucket, la clé maîtresse (que Pitrus garde scellée, ou dans le fichier
que vous gardez), l'accès à Dokploy, et la version de Dokploy que vous faites tourner. Un échec se révèle alors un jour
calme, pas en pleine urgence.

Exercez-vous régulièrement, par exemple chaque mois, et après chaque mise à jour de Pitrus ou de Dokploy : une version
de Dokploy peut changer ce sur quoi reposent les gestes (voir les
[versions de Dokploy prises en charge](dokploy-versions.md)).

1. Dans **Bases**, cliquez sur **Restaurer** sur une base protégée, et choisissez une minute récente avec un raccourci.
2. Cliquez sur **Restaurer à cette minute**, vérifiez la minute, puis cliquez sur **Restaurer**. Suivez la restauration jusqu'à l'état **Terminé**, comme à l'[étape 3](#3-follow-the-restore).
3. Vérifiez la base restaurée, comme à l'[étape 4](#4-check-the-restored-database) : les tables et leurs lignes sous
   **Ce que contient la base restaurée**, puis une requête de votre choix dans son terminal. Les lignes les plus
   récentes devraient s'arrêter à la minute choisie.
4. Rangez-la, comme à l'[étape 5](#5-keep-or-discard-it) : dans **Bases**, sous **Restaurées**, son menu **Autres
   actions**, puis **Ranger**. Ne protégez pas la copie d'un exercice.

> [!NOTE]
> La copie tourne à côté de l'originale, sur le même serveur, et y prend de la place sur le disque jusqu'à ce que vous
> la rangiez. Pitrus ne supprime rien à la date **Gardée jusqu'au** : rangez la copie une fois que vous l'avez
> vérifiée.

Si l'exercice échoue, la page de la restauration dit à quelle étape, et les journaux de son travail dans Dokploy disent
pourquoi. **Nettoyer** retire ce que la restauration a créé. Après chaque geste mené avec une clé, exercices compris,
Pitrus vérifie aussi de nouveau que chaque base protégée peut encore être restaurée, et alerte sinon (voir
[répondre à une alerte](alerts.md#restore-refused)).

## Sur un téléphone {#on-a-phone}

Sur un téléphone, le jour se choisit dans un bandeau des jours de la fenêtre et l'heure sur deux roues, sans les
minutes d'un trou ; **Restaurer à cette minute** reste en bas de l'écran. Une restauration en mode à la main, ou quand
Pitrus ne garde pas la clé maîtresse, se fait sur un ordinateur : la page le dit. Ranger une base restaurée se fait
aussi sur un ordinateur.

## Ensuite {#next}

Pour faire de l'état restauré celui qu'utilisent vos applications, [basculez](switch-over.md).
