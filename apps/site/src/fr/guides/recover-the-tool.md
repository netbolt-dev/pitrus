---
sourceHash: 43f242e962cc066d
---

# Remettre Pitrus en place depuis ses sauvegardes de l'outil {#recover-pitrus-from-its-tool-backups}

Quand le serveur de l'interface est perdu, les copies des bases restent dans le bucket, et les sauvegardes de l'outil
aussi : des copies des propres données de l'interface, faites chaque jour, après chaque changement et avant chaque
mise à jour ([ADR 0032](../adr/0032-back-up-the-tool-data-signed-by-a-certified-interface-key.md)). Une nouvelle
installation récupère tout cela avec deux choses seulement : le fichier de secours et le bucket.

Ce que contient une sauvegarde de l'outil : les comptes, leurs passkeys, leurs mots de passe (jamais en clair) et leurs
codes de secours, les clés de compte et leurs copies scellées, la clé maîtresse, la clé de la plateforme et les clés de
signature des agents scellées pour les administrateurs, les réglages (stockage, canal d'alerte, accès à la plateforme),
le registre des agents et des bases protégées avec l'adresse du signe de vie de chaque agent, les gestes et où en est
chacun, ce que la surveillance garde entre deux tours, et le journal des actions.

Cette page couvre trois cas : un serveur perdu mais que personne n'a lu (un disque en panne, un serveur supprimé), un
serveur que quelqu'un d'autre a pu lire (une compromission), et le retour en arrière d'une mise à jour. Si le serveur
tourne et que vous seul ne pouvez plus entrer, commencez par la section suivante : il n'y a rien à restaurer.

## Vous n'arrivez plus à vous connecter {#you-cannot-sign-in-any-more}

Sur la page de connexion, cliquez sur **Je n'arrive pas à me connecter**. Elle dit ce que demande chaque perte :

| Vous avez perdu                          | Il vous faut                                                               |
| ---------------------------------------- | -------------------------------------------------------------------------- |
| Votre téléphone ou votre ordinateur      | Un autre appareil qui a votre passkey, ou le fichier de secours            |
| Votre mot de passe                       | Le fichier de secours                                                      |
| Le fichier de secours                    | Votre connexion habituelle : créez un nouveau fichier dans **Sécurité**    |
| Votre connexion et le fichier de secours | Un autre administrateur, qui retire votre compte et vous invite de nouveau |

Avec le fichier de secours :

1. Cliquez sur **Utiliser mon fichier de secours**, et donnez le fichier. Il est lu dans votre navigateur : seuls ses
   codes partent vers Pitrus, jamais sa clé. Le premier code encore valable vous connecte, et ne sert plus ensuite.
2. **Choisissez votre nouvelle connexion**, dans les 15 minutes : une passkey, ou un mot de passe. Pitrus ne demande
   rien d'autre entre-temps. La clé du fichier rouvre vos copies avec elle, et rend les clés de signature des agents.
3. **Vous avez de nouveau accès** liste ce qu'il reste à faire : retirer le moyen d'entrer que vous avez perdu, car une
   passkey ouvre toujours Pitrus à qui déverrouille l'appareil ; recréer la clé d'API de Dokploy, qui n'est pas dans le
   fichier ; et créer un nouveau fichier de secours si quelqu'un a pu voir celui-ci.

Les sauvegardes ne se sont jamais arrêtées pendant ce temps. Si vous n'avez que des codes, ou un fichier imprimé,
cliquez sur **Je n'ai que mes codes, ou un fichier imprimé** : ils vous connectent, et un autre administrateur, ou la
clé du fichier, rouvre les copies.

## Avant de commencer : le serveur perdu a-t-il été lu ? {#before-you-start-was-the-lost-server-read}

Si quelqu'un d'autre a pu lire le disque du serveur perdu, cette personne détient peut-être ce que ses données de
l'outil gardent en clair : la clé d'accès au stockage, l'adresse du canal d'alerte, et la clé avec
laquelle l'interface signe ses sauvegardes. Dans ce cas, avant la restauration :

1. **Créez une nouvelle clé d'accès au stockage** chez le fournisseur, pour le même bucket et le même préfixe, et
   **supprimez l'ancienne**. L'ancienne clé peut écrire et supprimer dans le bucket : tant qu'elle fonctionne, qui la
   détient peut effacer ce que la restauration y écrit, dont le retrait de l'interface perdue (voir l'étape 5).
2. **Créez une nouvelle adresse pour le canal d'alerte** (un nouveau webhook de la messagerie, ou une nouvelle adresse
   pour les alertes JSON), et supprimez l'ancienne : qui la détient peut envoyer de fausses alertes, ou lire ce que
   disent les alertes si l'adresse lui appartient.

La restauration ramène les réglages de la sauvegarde, et avec eux l'ancienne clé et l'ancienne adresse : vous saisissez
les nouvelles dès votre connexion (voir « Après la restauration »).

## Ne jamais restaurer sur le bucket d'un serveur encore en marche {#never-restore-against-the-bucket-of-a-server-still-running}

> [!CAUTION]
> Une restauration retire le serveur dont elle restaure la sauvegarde, même s'il tourne encore : les sauvegardes de
> l'outil de ce serveur s'arrêtent jusqu'à ce que sa nouvelle clé soit certifiée avec la clé maîtresse. Arrêtez d'abord
> ce serveur, ou restaurez depuis une copie des sauvegardes de l'outil.

Une restauration retire l'interface qui a fait la sauvegarde qu'elle restaure, que ce serveur soit perdu ou non : le
bucket ne peut pas faire la différence. Restaurer une sauvegarde d'un serveur encore en service, pour répéter ce geste
sur le vrai bucket ou pour déplacer Pitrus sans arrêter d'abord l'ancien serveur, retire ce serveur. Sa sauvegarde
suivante découvre le retrait : il se crée une nouvelle clé d'interface et ses sauvegardes s'arrêtent, comme si sa clé
n'avait jamais été certifiée, puis alertent au bout de quinze minutes. Sa vue d'ensemble propose alors de certifier la
nouvelle clé avec la clé maîtresse, ce qui relance ses sauvegardes.

- Pour répéter, copiez les sauvegardes de l'outil vers un autre préfixe, ou un autre bucket, et restaurez depuis la
  copie.
- Pour déplacer Pitrus, arrêtez l'ancien serveur dans Dokploy avant la restauration, et ne le redémarrez pas.

## Ce qu'il vous faut {#what-you-need}

- **Le fichier de secours**, `pitrus-rescue-<address>-<fingerprint>.txt`, téléchargé à la première visite : il contient la
  clé maîtresse. Une installation faite par une version précédente donnait un fichier de la clé maîtresse,
  `pitrus-master-key-<address>-<fingerprint>.txt`, qui sert de la même façon. Une clé maîtresse que Pitrus gardait
  scellée se trouve dans les données de l'outil qui ont été perdues : ses
  copies ne reviennent qu'une fois la restauration faite, il faut donc le fichier lui-même pour commencer.
- **Le stockage des copies** : l'adresse du service, la région, le bucket et le préfixe de l'installation, et une clé
  d'accès qui peut lire et lister ce préfixe, et y écrire. Après une compromission, la nouvelle clé ; sinon la clé de
  l'installation perdue, si elle est toujours valide.
- **Pitrus dans la même version que celui qui a été perdu, ou une version ultérieure.** Une sauvegarde de l'outil faite
  par une version ultérieure est refusée, et l'écran le dit ; une version ultérieure migre une sauvegarde plus
  ancienne.
- **La même adresse pour l'interface, si vous le pouvez** : le même `PITRUS_ORIGIN` (l'adresse qu'ouvre le
  navigateur) et le même `PITRUS_RP_ID` (le domaine auquel les passkeys sont liées). À la même adresse, chacun se
  connecte comme avant ; à une autre, les mots de passe marchent toujours, et chaque passkey doit être enregistrée de
  nouveau (voir plus bas).

## Les étapes {#the-steps}

1. **Installez Pitrus** à partir de son modèle, comme le fait [l'installation](install.md) (étapes 1 et 2), sur un
   nouveau serveur ou dans un nouveau projet : ses données sur un nouveau volume vide (`PITRUS_DATABASE` nomme le
   fichier des données de l'outil, dans le volume que monte le modèle), les mêmes `PITRUS_ORIGIN` et `PITRUS_RP_ID`
   que celui qui a été perdu si vous le pouvez, et le nouveau jeton d'installation que génère le modèle
   (`PITRUS_SETUP_TOKEN`). Les [variables d'environnement](install.md#environment-variables-of-the-service) décrivent
   chacune d'elles. Ne créez pas le premier compte.
2. **Ouvrez-le.** Sur une installation sans compte, la première page de la visite propose aussi de reprendre un
   Pitrus que vous aviez : cliquez sur **J'avais déjà Pitrus, je veux le récupérer**.
3. **Saisissez le jeton d'installation, le stockage et la clé maîtresse.** La page dérive la clé de certification de
   la clé maîtresse et n'envoie au serveur que cette clé publique ; le serveur liste les sauvegardes de l'outil que la
   clé maîtresse a certifiées. La clé maîtresse ne quitte jamais la page.
4. **Choisissez la sauvegarde.** Les plus récentes sont proposées, de la plus récente à la plus ancienne, avec l'heure à
   laquelle elles ont été faites, à l'heure de votre appareil, et l'interface qui les a faites : après une première
   restauration, le bucket contient les sauvegardes de plusieurs interfaces. Une sauvegarde faite par une version
   ultérieure de Pitrus est signalée, et la plus récente que cette version sait lire est présélectionnée ; les plus
   anciennes sont sous **Une sauvegarde plus ancienne**. Choisissez la plus récente, sauf si vous avez besoin de l'état
   d'un jour antérieur ; après une compromission, choisissez la plus récente faite avant que le serveur ait pu être lu.
   Si la page dit que des objets ont été refusés, certains objets du bucket n'ont pas passé la vérification : ils ne
   sont jamais proposés.
5. **Restaurez.** La page ouvre la clé de cette sauvegarde avec la clé maîtresse, certifie la nouvelle clé d'interface,
   et signe le retrait de l'interface qui a fait la sauvegarde, à l'heure de cette sauvegarde. Le serveur vérifie ces
   trois éléments, télécharge la sauvegarde, vérifie sa taille et son empreinte, la déchiffre, refuse celle d'une autre
   installation ou celle qu'il ne peut pas lire en entier, met à niveau une sauvegarde plus ancienne vers sa propre
   version, et range le retrait dans le bucket ; puis il remplace ses données de l'outil d'un seul coup, en gardant son
   propre journal des actions à la suite de celui de la sauvegarde. Rien ne change si une seule de ces opérations
   échoue. Dès lors, aucune sauvegarde faite par l'ancienne interface après cette heure n'est proposée à une
   restauration : la clé du serveur perdu est peut-être entre d'autres mains. Si ce serveur tourne encore, il s'en
   aperçoit à sa sauvegarde suivante et attend que sa nouvelle clé soit certifiée (voir plus haut).
6. **Reconnectez-vous.** Toutes les sessions ont été fermées.

## Après la restauration {#after-the-restore}

- **Après une compromission, saisissez les nouveaux secrets** tout de suite, dans les réglages : la nouvelle clé
  d'accès au stockage, et la nouvelle adresse du canal d'alerte. Les réglages sont revenus avec les anciens, qui ne
  fonctionnent plus, ou ne devraient plus fonctionner.
- **Après une compromission, changez les mots de passe**, et activez de nouveau chaque TOTP, dans **Sécurité** : le
  disque perdu contient de quoi deviner un mot de passe, et la clé de chaque TOTP. Les passkeys n'ont besoin de rien.
- **Réglages.** Le stockage, le canal d'alerte et l'accès à la plateforme viennent de la sauvegarde, pas de ce que vous
  avez saisi pour la trouver. Si le nouveau serveur joint le stockage à une autre adresse, changez-la dans les
  réglages.
- **Sauvegardes de l'outil.** Elles reprennent aussitôt, sous une nouvelle clé d'interface, à côté des sauvegardes de
  l'installation perdue, qui restent lisibles jusqu'à la sauvegarde restaurée. La vue d'ensemble montre quand la
  prochaine est prévue.
- **Agents et bases.** Le registre revient avec la sauvegarde : la vue d'ensemble montre de nouveau les agents et les
  bases protégées, et, après sa première vérification du bucket, la fenêtre de restauration de chaque base, que le
  bucket garde quoi qu'il soit arrivé aux serveurs.
- **Gestes.** Un geste qui était en cours, en train d'être nettoyé ou qui vous attendait dans la sauvegarde s'affiche
  interrompu, comme après un redémarrage du serveur : aucune exécution du nouveau serveur ne le poursuit. Sa page
  propose de le reprendre, avec la clé de la plateforme et la clé de signature de l'agent remises de nouveau, ou de le
  nettoyer ; un geste qui était en train d'être nettoyé ne peut qu'être nettoyé. Chaque étape vérifie d'abord ce qui
  est déjà fait sur la plateforme : un geste allé plus loin après la sauvegarde reprend donc à partir de ce qu'il
  trouve. Tant qu'il n'est pas terminé ou nettoyé, aucun autre geste n'est prévu sur son agent.

## Quand l'outil était sur le même serveur que les bases {#when-the-tool-was-on-the-same-server-as-the-databases}

L'[architecture](../architecture.md) (section 7) met en garde contre ce cas : si le serveur de l'interface était aussi
celui des bases, les bases et leurs agents sont partis avec lui. Après la restauration :

- la vue d'ensemble montre leurs agents muets, et alerte à ce sujet, puisqu'aucun agent n'écrit plus ;
- les fenêtres de restauration de leurs bases restent lisibles depuis le bucket : leurs copies s'y trouvent, jusqu'au
  dernier segment envoyé par les agents.

Remettre ces bases sur un autre serveur est une restauration des bases elles-mêmes, pas de l'outil, et ce geste ne la
couvre pas. L'interface restaure une base à côté de son originale, sur le serveur de l'originale
([restaurer une base](restore.md)) : ce serveur disparu, il n'y a plus d'originale à côté de laquelle restaurer. Les
copies d'une base perdue restent entières dans le bucket, lisibles avec la clé maîtresse.

## Revenir en arrière après une mise à jour {#rolling-back-an-upgrade}

Avant qu'une mise à jour change les données de l'outil, la nouvelle version les garde telles qu'elles étaient et les
range comme une sauvegarde de l'outil du schéma précédent, avant toute autre. Pour revenir à la version précédente :

1. **Arrêtez Pitrus**, dans Dokploy, et remettez son image à la version précédente, dans le fichier compose de son
   service : celui que change une [mise à jour depuis l'interface](install.md#update-pitrus).
2. **Donnez-lui des données de l'outil vides** : une restauration ne se fait que sur une installation sans compte.
   Dans les réglages du service dans Dokploy, montez un nouveau volume vide là où pointe `PITRUS_DATABASE`, et gardez
   l'ancien volume jusqu'à la fin du retour en arrière.
3. **Démarrez la version précédente**, et restaurez, comme plus haut, la sauvegarde faite juste avant la mise à jour :
   la plus récente faite par la version précédente, que l'écran ne signale pas comme faite par une version ultérieure.
   Sans compromission, il n'y a aucun secret à changer.

Ce qui a été fait entre la mise à jour et le retour en arrière ne se trouve pas dans cette sauvegarde, comme après
toute restauration.

Les agents ne sont pas touchés, et la version précédente de Pitrus ne propose jamais d'en ramener un en arrière. Un agent
[mis à jour](install.md#update-the-agents) entre-temps continue de tourner dans sa nouvelle version, jusqu'au prochain
geste qui change ses bases : la sauvegarde nomme son ancienne image, que ce geste déploie de nouveau.

> [!WARNING]
> Les versions jusqu'à la 1.1.0 ne connaissent que les passkeys. Après un retour à l'une d'elles, les comptes et les
> mots de passe créés depuis la mise à jour ont disparu, car la sauvegarde est plus ancienne qu'eux : chaque
> administrateur se connecte avec la passkey qu'il avait avant. Avant de mettre à jour une telle version, gardez cette
> passkey tant que vous n'êtes pas sûr de ne pas revenir en arrière.

## Ce qui ne revient pas tel quel {#what-does-not-come-back-as-it-was}

- **Sessions** : toutes fermées. Chacun se reconnecte.
- **Passkeys, sur une autre adresse.** Une passkey ne répond que sur le domaine pour lequel elle a été enregistrée
  (`PITRUS_RP_ID`). Si l'interface répond désormais sur un autre domaine, chaque administrateur :
  1. se connecte avec son mot de passe s'il en a un, ou retrouve l'accès avec le fichier de secours ou ses codes de
     secours, comme [plus haut](#you-cannot-sign-in-any-more) ;
  2. enregistre une nouvelle passkey, et retire l'ancienne ;
  3. avec des codes de secours seulement, se fait rouvrir les copies par un autre administrateur, ou donne le fichier de
     secours.
- **Ce qui a changé après la sauvegarde.** Une sauvegarde suit chaque changement d'environ une minute, si bien que peu
  de choses sont perdues, mais tout ce qui a été fait après la sauvegarde choisie n'y est pas : un mot de passe
  changé depuis n'ouvre rien (le précédent, si), un administrateur invité depuis doit être invité de nouveau, et un
  code de secours utilisé depuis fonctionne une fois de plus.
- **Agents installés et bases protégées après la sauvegarde.** Le registre ne les connaît pas, et la clé de signature
  d'un tel agent, scellée après la sauvegarde, est perdue : aucun administrateur ne peut le redéployer. Il continue de
  tourner et d'écrire ses chaînes, qui restent dans le bucket, mais l'interface ne le montre pas et n'agit pas sur lui.
  Supprimez vous-même son service dans Dokploy (Pitrus ne supprime jamais ce que son registre ne connaît pas), puis
  protégez de nouveau ses bases depuis l'interface, qui installe un nouvel agent sur ce serveur.
- **Un geste terminé après la sauvegarde** revient tel qu'il était dans la sauvegarde : interrompu, ou pas encore
  lancé. Reprenez-le : chaque étape trouve son travail fait et passe à la suivante.
- **Ce qui ne vivait qu'en mémoire** : la clé d'API de la plateforme et les clés de signature remises pour un geste,
  l'étape du mode à la main qui vous attendait, et les confirmations de votre connexion. Remettez de nouveau les clés
  pour reprendre un geste.

## Lire une sauvegarde de l'outil à la main {#reading-a-tool-backup-by-hand}

Toute sauvegarde de l'outil peut s'ouvrir sans Pitrus, avec [age](https://age-encryption.org) en version 1.3 ou
ultérieure et le fichier de secours, qu'age lit tel quel, pour l'examiner :

```sh
age --decrypt -i pitrus-rescue-<address>-<fingerprint>.txt -o backup-key.txt interface/<interface>/<backup>/key
age --decrypt -i backup-key.txt -o pitrus.sqlite interface/<interface>/<backup>/data
```

Le résultat est le fichier SQLite des données de l'outil, que n'importe quel client SQLite sait lire. Il contient en
clair la clé secrète du stockage et l'adresse d'alerte : gardez-le là où vous garderiez les données de l'outil
elles-mêmes, et supprimez-le ensuite. Cette façon de faire ne vérifie aucune signature : seule la restauration de Pitrus
vérifie que la sauvegarde a été faite par une interface que la clé maîtresse a certifiée, et qui n'avait pas été retirée
avant.

## Testé {#tested}

`pnpm --filter @pitrus/server test:integration` joue toute la remise en place avec Garage dans Docker : une
installation sauvegarde ses données de l'outil, la chaîne d'un agent est écrite dans le bucket, le dossier de
l'installation est supprimé, et une nouvelle installation dans un dossier vide la restaure avec la clé maîtresse et le
bucket seuls, retire l'ancienne interface, se connecte avec la même passkey, ouvre les mêmes clés, retrouve la fenêtre
de restauration de la chaîne, et sauvegarde de nouveau.
