---
sourceHash: ee8a613e2c8cb1b6
---

# Installer Pitrus {#install-pitrus}

Ce guide installe Pitrus sur Dokploy et le prépare à protéger des bases : l'interface, puis sa première visite, en cinq
étapes : votre compte, le stockage des copies, l'accès à Dokploy, le fichier de secours, et les alertes. Ensuite,
[protégez une base](protect.md).

Pitrus n'installe que l'interface. L'agent de chaque serveur s'installe plus tard, par l'interface, quand vous
protégez la première base de ce serveur. Pitrus ne touche jamais à vos applications et ne pose rien à la main sur un
serveur : tout ce qu'il crée est un service de Dokploy, nommé `pitrus-…`, que vous voyez dans Dokploy.

## En bref {#at-a-glance}

Il vous faut Dokploy dans une version prise en charge, un nom de domaine servi en HTTPS, un bucket compatible S3 avec
le versioning activé, et un endroit sûr pour le fichier de secours : voir [ce qu'il vous faut](#what-you-need).
Ensuite :

1. [Créez le service](#1-create-the-service-from-the-template) à partir du modèle **Pitrus**, et déployez-le.
2. [Servez-le en HTTPS](#2-serve-it-over-https) sur votre domaine, et réglez `PITRUS_ORIGIN` sur cette adresse.
3. [Créez le premier compte](#3-create-the-first-account), en vous connectant comme vous le voulez : une passkey, ou un
   mot de passe.
4. Suivez les étapes suivantes de la visite : [le stockage des copies](#4-enter-the-storage-of-the-backups),
   [Dokploy](#5-choose-how-pitrus-reaches-dokploy), [le fichier de secours](#6-keep-the-rescue-file), puis
   [un canal d'alerte](#7-enter-an-alert-channel) si vous en avez un. Chaque étape est enregistrée dès que vous la
   finissez : fermez la page quand vous voulez, Pitrus reprend là où vous en étiez.
5. [Protégez une base](protect.md).

Les [variables d'environnement](#environment-variables-of-the-service) du service sont listées à la fin.

## Ce qu'il vous faut {#what-you-need}

- **Dokploy**, dans une version que Pitrus prend en charge : voir les
  [versions de Dokploy prises en charge](dokploy-versions.md).
- **Un nom de domaine** pour l'interface, pointé vers le serveur de Dokploy et servi en HTTPS : ce qui ouvre vos copies
  se passe dans votre navigateur, qui ne le permet qu'en HTTPS, et les passkeys ne fonctionnent jamais sur une adresse
  IP. Gardez ensuite cette adresse : les passkeys y sont liées.
- **Un bucket compatible S3** pour les copies, avec le versioning activé, et une clé d'accès à ce bucket (voir
  [le stockage](#4-enter-the-storage-of-the-backups)). Gardez le bucket loin des serveurs dont Pitrus protège les
  bases.
- **De quoi vous connecter**. Une passkey est conseillée : votre téléphone, votre ordinateur, une clé de sécurité ou un
  gestionnaire de mots de passe la garde. Sinon, un mot de passe, avec une application TOTP (Google Authenticator,
  Aegis, ou votre gestionnaire de mots de passe).
- **Un endroit sûr pour le fichier de secours**, loin du serveur de Dokploy : un gestionnaire de mots de passe, un
  disque hors ligne, ou une copie imprimée dans un coffre. Il contient la clé maîtresse, sans laquelle aucune copie ne
  peut être lue une fois le serveur perdu, ni par vous ni par personne.

## 1. Créer le service à partir du modèle {#1-create-the-service-from-the-template}

Dans Dokploy, dans le projet et l'environnement de votre choix, créez un service à partir du modèle **Pitrus** du
catalogue, puis déployez-le.

Le modèle crée un service compose, `pitrus`, avec :

- l'image de l'interface, dans la version du modèle ;
- un volume nommé, `pitrus-data`, monté sur `/var/lib/pitrus` : les données de l'outil, la base propre de Pitrus
  (comptes, clés scellées, réglages, registre des agents et des bases, journal des actions) ;
- un domaine généré par Dokploy, sur `sslip.io`, routé vers le port 3000 ;
- deux variables dans son onglet **Environment** : `PITRUS_ORIGIN`, l'adresse qu'on ouvre (réglée sur le domaine
  généré, en HTTP), et un jeton d'installation aléatoire, `PITRUS_SETUP_TOKEN` ;
- dans le fichier compose lui-même, `PITRUS_TRUST_PROXY=dokploy-traefik`, pour que seul le proxy de Dokploy puisse
  indiquer l'adresse d'un client. Laissez-le tel quel.

Les [variables d'environnement](#environment-variables-of-the-service), à la fin de ce guide, décrivent chacune
d'elles.

Tant que le catalogue ne le liste pas, ou sans le catalogue, le même modèle s'importe à la main, à partir des fichiers
de
[`catalog/dokploy/blueprints/pitrus`](../../catalog/dokploy/blueprints/pitrus) :

1. Créez un service compose vide (de type Docker Compose) dans le projet et l'environnement de votre choix.
2. Importez-y le modèle par la route `compose.import` de l'API de Dokploy. La route prend deux champs : `composeId`,
   l'identifiant du service, qui termine l'adresse de sa page dans Dokploy (`…/services/compose/<composeId>`), et
   `base64`, le Base64 de cet objet JSON, avec les deux fichiers tels quels :

   ```json
   {
     "compose": "<the text of docker-compose.yml>",
     "config": "<the text of template.toml>"
   }
   ```

   Par exemple, avec `jq` et `curl`, depuis le dossier du modèle, avec une clé d'API de votre compte Dokploy dans
   `DOKPLOY_API_KEY`, l'identifiant du service, et l'adresse de votre panneau :

   ```sh
   jq --null-input --rawfile compose docker-compose.yml --rawfile config template.toml \
     '{compose: $compose, config: $config}' | base64 | tr -d '\n' > template.b64
   jq --null-input --arg composeId "<the composeId of the service>" --rawfile base64 template.b64 \
     '{composeId: $composeId, base64: $base64}' |
     curl --fail --request POST --header "x-api-key: $DOKPLOY_API_KEY" \
       --header "content-type: application/json" --data @- \
       https://dokploy.example.com/api/compose.import
   ```

   L'import écrit le fichier compose et l'environnement du service, génère le jeton d'installation et ajoute le
   domaine.

3. Déployez le service. Son déploiement prend une minute ou deux ; il est terminé quand l'onglet **Deployments** du
   service montre le dernier déploiement achevé, et que le domaine répond.

## 2. Le servir en HTTPS {#2-serve-it-over-https}

Ouvrez le domaine généré. Pitrus ne démarre pas dessus, et sa page, **Pitrus ne peut pas démarrer**, explique
pourquoi : la connexion exige le HTTPS, et le domaine généré est servi en HTTP en clair. Faites ce que dit la page.

> [!WARNING]
> Les passkeys que vous créez ensuite sont liées au nom de domaine sur lequel Pitrus est servi. Choisissez ce nom
> maintenant, et gardez-le : le changer plus tard oblige à retrouver l'accès avec le fichier de secours et à enregistrer
> de nouveau chaque passkey.

1. Dans l'onglet **Domains** du service `pitrus`, ajoutez votre nom de domaine, avec HTTPS activé et un certificat
   (Let's Encrypt, ou le vôtre), toujours routé vers le port 3000. Sans domaine à vous, modifiez plutôt le domaine
   généré : HTTPS activé, et un certificat. Avec le type de certificat **None**, le proxy de Dokploy sert son propre
   certificat par défaut, contre lequel les navigateurs mettent en garde : suffisant pour un essai, pas pour un usage
   quotidien.
2. Dans son onglet **Environment**, réglez `PITRUS_ORIGIN` sur `https://` suivi de ce domaine : un protocole et un
   hôte, sans chemin. Par exemple :

   ```sh
   PITRUS_ORIGIN=https://pitrus.example.com
   ```

3. Déployez de nouveau le service.

La page laisse alors place à Pitrus. S'il refuse encore de démarrer, la page nomme le réglage en cause, et les journaux
du service disent quoi changer.

## 3. Créer le premier compte {#3-create-the-first-account}

Ouvrez l'adresse en HTTPS. **Voici ce que vous allez mettre en place** montre les cinq étapes, celles qui sont
obligatoires, et ce qu'il faut avoir sous la main. Cliquez sur **Commencer**.

À la première étape, **Créez votre compte** :

1. **Jeton d'installation** : copiez la valeur de `PITRUS_SETUP_TOKEN` depuis l'onglet **Environment** du service.
2. **Votre nom** : affiché dans le journal des actions. Avec un mot de passe, il sert aussi à vous connecter.
3. **Comment voulez-vous vous connecter ?** Chaque choix montre de quoi il protège :

   | Votre choix             | Protection | Pour qui                                                                                                       |
   | ----------------------- | ---------- | -------------------------------------------------------------------------------------------------------------- |
   | **Passkey** (conseillé) | Très forte | Tous ceux qui ont un appareil récent ou un gestionnaire de mots de passe. Il n'y a aucun mot de passe à voler. |
   | **Mot de passe + TOTP** | Forte      | Qui ne veut pas de passkey : un mot de passe, puis un code à six chiffres.                                     |
   | **Mot de passe seul**   | Faible     | Un essai, ou un Pitrus fermé à Internet : qui a le mot de passe entre, et peut lire vos copies.                |

4. Cliquez sur **Créer ma passkey**, et suivez votre appareil. Ou choisissez un mot de passe d'au moins 12 caractères,
   et cliquez sur **Activer le TOTP**, puis scannez le QR code avec votre application et tapez les six chiffres qu'elle
   affiche. Avec un mot de passe seul, cliquez plutôt sur **Créer mon compte**.

La même connexion ouvre vos copies : il n'y a pas d'autre clé à retenir. Votre mot de passe ne quitte jamais votre
navigateur, si bien que Pitrus ne le connaît pas et ne peut pas le réinitialiser : le fichier de secours est là pour ça.
Vous pourrez changer d'avis plus tard, ou ajouter un deuxième moyen d'entrer, dans
[les réglages de sécurité](#sign-in-another-way-or-in-two-ways).

Si votre passkey vous connecte mais ne peut pas ouvrir vos copies là où elle est rangée (il lui manque l'extension PRF),
la page **Ajoutez un mot de passe pour vos sauvegardes** suit : choisissez-en un d'au moins 12 caractères, demandé pour
protéger ou restaurer une base, jamais pour vous connecter. Ou cliquez sur **Créez la passkey ailleurs**, par exemple
dans le gestionnaire de votre téléphone.

## 4. Saisir le stockage des copies {#4-enter-the-storage-of-the-backups}

À la deuxième étape, **Où ranger vos sauvegardes ?** :

- **Adresse du stockage** (avec son protocole, par exemple `https://s3.example.com`) et **Nom du bucket** : ceux de
  votre bucket compatible S3.
- **Identifiant de la clé** et **Clé secrète** : la clé d'accès de l'interface. Le secret ne s'affiche plus jamais.
- **Réglages avancés** contient trois valeurs que vous pouvez laisser telles quelles : la **Région**, que Pitrus lit
  dans l'adresse de la plupart des fournisseurs ; le **Dossier dans le bucket**, `pitrus` par défaut, pour qu'un même
  bucket puisse accueillir plusieurs installations (des lettres minuscules, des chiffres et des traits d'union, en
  parties séparées par des barres obliques, par exemple `pitrus/production`) ; et la **Durée gardée**, 30 jours par
  défaut, la période pendant laquelle une restauration à n'importe quelle minute reste possible.

Cliquez sur **Vérifier et continuer** : Pitrus écrit un petit fichier d'essai dans le dossier et le relit, puis
enregistre. S'il refuse, son message nomme le champ, ou dit ce que le stockage a répondu.

Plus tard, **Réglages**, **Stockage** contient les mêmes valeurs, et une de plus, **Nommer le bucket dans le chemin** :
laissez-la cochée pour la plupart des stockages auto-hébergés (Garage, SeaweedFS, MinIO), et pour les fournisseurs qui
acceptent les requêtes de style chemin (path-style) ; décochez-la pour un fournisseur qui ne nomme le bucket que dans
l'hôte (`<bucket>.<endpoint>`).

Les anciennes copies sont supprimées par les règles d'expiration du bucket, au-delà de la durée gardée, tant que vous
n'en décidez pas autrement. Dans **Réglages**, **Suppression des anciennes copies**, choisissez qui supprime les copies
au-delà de la **Durée gardée** (le champ disparaît avec **Rien n'est supprimé**) :

- **Règles d'expiration du bucket** (recommandé) : donnez à Pitrus des clés qui ne peuvent qu'écrire. Une clé volée ne
  peut alors pas supprimer une copie, mais elle peut écrire par-dessus : le bucket garde la version précédente sept
  jours avec les règles que donne Pitrus, plus longtemps avec le verrouillage d'objets. Pitrus montre les règles
  d'expiration à poser dans le bucket, au format de `put-bucket-lifecycle-configuration`, et la politique d'accès de la
  clé ; il ne peut pas les poser lui-même. L'une d'elles, `pitrus-state`, fait expirer les états des agents que des
  états plus récents ont remplacés : si vous avez posé les règles avec une version antérieure de Pitrus, ajoutez-la,
  car **Ce que les règles du bucket cassent** compte les états des agents parmi les places gardées pour toujours tant
  qu'elle manque. Les règles sont repliées sous **Règles d'expiration à poser dans le bucket** : cliquez dessus pour
  les lire et les copier.
- **Pitrus les supprime** : Pitrus a besoin d'une clé qui peut supprimer, et qui la vole peut effacer l'historique.
  Chaque page le rappelle. Quand le bucket garde des versions, ce que Pitrus supprime y reste en ancienne version
  jusqu'à ce qu'une règle la supprime : le même endroit donne alors cette règle.
- **Rien n'est supprimé** : le bucket grandit sans fin.

Cliquez sur **Enregistrer ce choix**. Quand **Pitrus les supprime** supprimerait des copies que le choix enregistré
garde, Pitrus montre d'abord ce qu'il supprimerait, base par base, et vous demande de taper le nom de chaque base qui
perdrait des copies ; avant d'avoir lu le bucket, il demande à la place le chemin de l'installation dans le bucket
(`<bucket>/<prefix>`). Rien n'est supprimé dans les 24 heures qui suivent un changement.

Sous la **Durée gardée**, Pitrus indique après combien de jours au plus une donnée effacée d'une base a quitté ses
sauvegardes : plus que la durée gardée, 48 jours pour 30 jours gardés sur PostgreSQL 17 et suivants, 54 jours sur
PostgreSQL 15 et 16. Voir
[au bout de combien de temps une donnée effacée disparaît vraiment](protect.md#after-how-long-deleted-data-is-really-gone).
Une base peut aussi être [gardée moins longtemps que les autres](protect.md#keep-a-database-for-less).

**Protection de l'historique** montre ensuite ce que peut faire la clé du stockage, tel que Pitrus le vérifie : si
elle supprime, si elle peut effacer des versions, le versioning du bucket, le verrouillage d'objets et les règles
d'expiration, et ce qu'il faut corriger. Activez le versioning : sans lui, une clé qui ne peut qu'écrire efface quand
même une copie en écrivant par-dessus. Pitrus ne désactive jamais le versioning et ne supprime jamais le bucket.

Tant que la clé peut effacer l'historique (elle peut supprimer, ou le bucket ne garde pas de versions, ou aucune
vérification n'a encore prouvé le contraire), chaque page l'annonce par un bandeau, et **Pour finir l'installation**
liste **Protection de l'historique**. Pour le faire disparaître, donnez à l'interface une clé qui ne peut qu'écrire,
comme le décrit la politique d'accès montrée dans cette section (écrite pour AWS IAM : chez un autre fournisseur,
donnez à la clé les mêmes droits, lecture, liste et écriture sur le préfixe, lecture du versioning et des règles
d'expiration du bucket, et aucune suppression), avec le versioning activé dans le bucket, puis **Contrôler
maintenant**. Pitrus fonctionne de la même façon tant que le bandeau s'affiche : il dit ce que pourrait faire une clé
volée, pas que les sauvegardes échouent.

L'interface commence ses **sauvegardes de l'outil** une fois le stockage réglé : une copie de ses propres données,
chiffrée pour la clé maîtresse, rangée à côté des copies, chaque jour, après chaque changement et avant chaque mise à
jour. C'est d'elles que [remettre Pitrus en place](recover-the-tool.md) a besoin.

## 5. Choisir comment Pitrus joint Dokploy {#5-choose-how-pitrus-reaches-dokploy}

Protéger une base, la restaurer et installer un agent sont des gestes sur Dokploy. Les sauvegardes et la surveillance
n'ont besoin d'aucune clé. La troisième étape, **Reliez Pitrus à Dokploy**, demande comment Pitrus y agit ;
**Réglages**, **Accès à Dokploy**, le change plus tard :

- **Avec une clé qu'il garde** (**Clé scellée** dans les réglages) : la clé d'API du compte de Pitrus sur Dokploy,
  scellée dans votre navigateur pour chaque administrateur, et ouverte par votre connexion le temps d'un geste. Le plus
  simple.
- **Avec une clé à usage unique** (**Clé jetable**) : une clé que vous créez sur ce compte, avec une expiration, pour un
  seul geste, et que vous collez à ce moment. Pitrus ne la garde jamais.
- **Sans clé, à la main** (**À la main**) : Pitrus montre chaque étape d'un geste, vous l'appliquez dans Dokploy, et
  Pitrus suit l'avancement par le bucket. Les écrans de chaque geste donnent les consignes, dans les mots de Dokploy.

Avec une clé, Pitrus a d'abord besoin de son propre compte sur Dokploy, un **membre dédié** aux droits limités :

1. Dans Dokploy, invitez un nouveau membre, réservé à Pitrus, et créez son compte à partir de l'invitation.
2. Donnez-lui ces permissions, et aucune autre : **Access to API/CLI**, **Create Services**, **Delete Services**, et
   l'accès aux projets et environnements qui contiennent les bases à protéger (ou à ces seules bases). Il n'a besoin
   d'aucun accès à Docker, aux fichiers de Traefik, aux clés SSH ni aux fournisseurs Git, et d'aucun droit sur vos
   applications. Un membre ne peut pas se donner de droits lui-même : une base créée plus tard doit lui être donnée de
   la même façon avant que Pitrus la voie. Les bases que Pitrus crée (les copies restaurées) lui sont données
   aussitôt. Donnez-lui aussi le service de Pitrus lui-même : c'est ce qui permet à Pitrus de
   [se mettre à jour](#update-pitrus).
3. Connecté en tant que ce membre, créez une clé d'API, avec **Enable Rate Limiting** désactivé et **Total Request
   Limit** vide : une clé limitée en nombre d'appels arrête un geste en cours de route. Pour le mode jetable, donnez
   plutôt une expiration à chaque clé, et créez-la quand un geste la demande.

Puis, à la troisième étape :

1. **Adresse de Dokploy** : si Pitrus tourne sur le serveur de Dokploy lui-même (c'est le cas quand il est installé à
   partir du modèle sans choisir d'autre serveur), utilisez l'adresse du panneau dans le réseau de Dokploy, que montre
   l'aide du champ :

   ```text
   http://dokploy:3000
   ```

   Sinon, l'adresse https du panneau.

2. **Clé d'API de Dokploy** : collez la clé du membre. Pitrus l'essaie sur Dokploy, puis la garde scellée : le serveur
   ne peut pas la lire ensuite.
3. Cliquez sur **Vérifier et continuer**.

Dans **Réglages**, **Accès à Dokploy**, l'adresse et la clé s'enregistrent séparément : **Enregistrer l'accès**, puis
**Sceller cette clé**. Changer l'adresse ou le mode efface la clé scellée, et la page le dit avant que vous
enregistriez : une clé ne part jamais vers une adresse que personne n'a confirmée. Si c'est le même Dokploy à une autre
adresse, cochez **Garder la même clé pour cette adresse** : Pitrus la scelle de nouveau pour la nouvelle.

Un geste a besoin de la clé tant qu'il s'exécute : votre navigateur ouvre la clé scellée et la remet au serveur (de
lui-même, ou une fois que vous vous êtes reconnecté : voir [à quelle fréquence Pitrus redemande votre
connexion](#choose-how-often-pitrus-asks-for-your-sign-in)), ou vous collez une clé jetable et cliquez sur **Remettre
cette clé**. Le serveur la garde en mémoire 15 minutes au plus, pour votre session seulement, et **L'oublier
maintenant** l'efface plus tôt.

## 6. Garder le fichier de secours {#6-keep-the-rescue-file}

La quatrième étape, **Gardez votre fichier de secours**, donne un seul fichier, pour le jour où vous perdez votre
connexion ou votre serveur. Il contient :

- vos **codes de secours** : chacun vous connecte une fois, quand vous avez perdu votre connexion, ou quand l'adresse de
  Pitrus a changé ;
- la **clé maîtresse** : chaque copie est chiffrée pour elle, et elle les relit si le serveur est perdu.

1. Cliquez sur **Télécharger le fichier de secours**. Le fichier s'appelle `pitrus-rescue-<address>-<fingerprint>.txt`.
   Rangez-le dans votre gestionnaire de mots de passe, sur une clé USB chez vous, ou imprimé dans un coffre.
2. Cochez **J'ai rangé ce fichier hors de ce serveur**, puis cliquez sur **Continuer**.

> [!CAUTION]
> Qui trouve le fichier de secours peut se connecter et lire vos copies. Ne le gardez ni sur le serveur, ni dans le
> stockage à côté des copies, ni dans un email ou un dossier partagé. Si la page se ferme avant que vous cliquiez sur
> **Continuer**, la suivante donne un nouveau fichier, qui le remplace : jetez le premier.

Au quotidien, votre connexion suffit : le fichier sert
[quand vous n'arrivez plus à vous connecter](recover-the-tool.md#you-cannot-sign-in-any-more), ou quand
[le serveur est perdu](recover-the-tool.md).

Pitrus garde la clé maîtresse scellée pour chaque administrateur, pour qu'une restauration ne demande aucun fichier ; le
serveur ne peut pas l'ouvrir. Si vous préférez que rien sur le serveur ne puisse ouvrir les copies, cliquez sur **Ne
plus la garder** dans **Réglages**, **Clé maîtresse** : chaque restauration et chaque nouvel agent demandent alors le
fichier de secours.

## 7. Saisir un canal d'alerte {#7-enter-an-alert-channel}

La cinquième étape, **Être prévenu si une sauvegarde échoue**, est facultative : Pitrus fonctionne sans elle, et **Pour
finir l'installation**, dans la **Vue d'ensemble**, la liste tant qu'elle n'est pas faite. Sans elle, les échecs ne
s'affichent que dans la **Vue d'ensemble**. **Passer cette étape** continue sans elle, et **Réglages**, **Canal
d'alerte**, la règle plus tard.

Choisissez **Discord**, **Slack** ou **Autre** (JSON), et collez l'**Adresse du webhook**. L'adresse est un secret :
Pitrus ne l'affiche plus jamais. **Envoyer un message d'essai** vérifie qu'il arrive ; cliquez ensuite sur **Enregistrer
et terminer**.

Pitrus n'alerte que sur les échecs, jamais par un message quand tout va bien : une copie complète qui échoue ou qui
est en retard, du journal qui attend d'être envoyé, une base injoignable, un agent muet, des objets du bucket
refusés ou manquants, des sauvegardes de l'outil qui échouent. Une alerte est envoyée une fois, puis au plus toutes
les six heures tant que l'échec dure. [Répondre à une alerte](alerts.md) dit ce que signifie chaque alerte et quoi
faire.

Saisissez le canal avant de protéger la première base. Un agent prend le canal quand Pitrus le déploie : à son
installation, puis à chaque geste qui change ce qu'il suit, comme protéger ou désactiver une base de son serveur. Un
agent installé avant que le canal soit enregistré n'envoie ses alertes nulle part jusque-là.

Les agents peuvent aussi appeler une adresse de signe de vie, qui vous prévient quand tout le serveur est tombé,
Pitrus avec lui : voir [le signe de vie](alerts.md#the-heartbeat).

## Après la visite {#after-the-visit}

**Pitrus est prêt** clôt la visite : cliquez sur **Protéger ma première base**. Ce qui suit peut attendre, et se trouve
dans **Réglages**, **Sécurité**, **Ouvrir la sécurité**, que votre nom, en bas du menu, ouvre aussi.

### Se connecter autrement, ou de deux façons {#sign-in-another-way-or-in-two-ways}

- **Un deuxième moyen d'entrer** vous évite de sortir le fichier de secours quand vous perdez le premier. Cliquez sur
  **Ajouter** : la passkey d'un autre appareil ou d'un autre gestionnaire de mots de passe, ou un mot de passe. Pitrus
  essaie le nouveau avant de vous laisser retirer l'ancien.
- **Changer**, à côté de votre connexion, liste **Vos moyens d'entrer**, où vous changez le mot de passe, activez le
  TOTP, ou changez le téléphone qui le garde. Le dernier moyen d'entrer ne peut pas être retiré.

Votre compte vaut le moins protégé de ses moyens d'entrer : la page le dit avant que vous en ajoutiez un plus faible.
Chaque administrateur peut tout faire, donc **Administrateurs** montre comment chacun se connecte.

### Choisir à quelle fréquence Pitrus redemande votre connexion {#choose-how-often-pitrus-asks-for-your-sign-in}

**Quand redemander votre connexion ?** vaut pour tous les administrateurs :

- **Une fois, en ouvrant Pitrus** (conseillé, et le choix d'une nouvelle installation) : protéger et restaurer ne
  demandent plus rien, car ce navigateur se souvient de vos clés. Ce guide l'appelle le niveau simple.
- **À chaque restauration et à chaque protection** : vos clés se referment après chaque geste, et votre connexion est
  demandée à chaque fois. Pour un ordinateur partagé, ou si vous gérez les bases de vos clients. Ce guide l'appelle le
  niveau strict.

Au niveau simple, choisissez combien de temps le navigateur se souvient de vos clés : 1 heure, 8 heures, 24 heures, ou
jusqu'à la déconnexion, 30 jours au plus, comme le fait une nouvelle installation. Une durée plus courte vaut aussitôt
partout, une durée plus longue à partir de la prochaine connexion. **Verrouiller maintenant**, et **Verrouiller et se
déconnecter**, les oublient aussitôt.

> [!WARNING]
> Au niveau simple, qui utilise votre ordinateur ouvert pendant que vous êtes connecté peut restaurer vos bases, et
> copier vos clés s'il s'y connaît. Verrouillez votre écran quand vous partez, ou choisissez une durée courte.

Aux deux niveaux, votre connexion est toujours demandée pour supprimer une base restaurée, basculer, désactiver une
base, changer une clé, un réglage ou votre façon de vous connecter, et inviter ou retirer un administrateur. Avec un
TOTP, chaque confirmation prend un nouveau code : deux de suite peuvent attendre le suivant, une demi-minute au plus. Le
[modèle de sécurité](security-model.md#simple-or-strict) dit ce qu'un voleur pourrait faire à chaque niveau.

Une installation mise à jour depuis une version où personne n'a fait ce choix est stricte, et le reste tant que personne
ne le change.

### Mettre Pitrus à jour {#update-pitrus}

Pitrus cherche ses nouvelles versions quatre fois par jour. Quand il y en a une, **Mise à jour disponible** s'affiche en
bas du menu, sur chaque page. Ce lien mène à **Version de Pitrus**, que l'on trouve aussi dans **Réglages**,
**Version** :

1. Lisez **Ce que change cette version** : une version peut demander une action avant la mise à jour.
2. Cliquez sur **Mettre à jour vers** la nouvelle version. Pitrus change l'image de son propre service dans Dokploy, et
   rien d'autre de ce service, puis le déploie. Il demande votre connexion comme le fait une restauration.
3. Attendez sur la page : Pitrus est injoignable environ une minute, puis la page se rouvre toute seule, dans la nouvelle
   version.

Vos bases, vos sauvegardes et vos réglages restent en place, et les sauvegardes continuent pendant ce temps. Si Dokploy
ne peut pas déployer la nouvelle version, l'ancienne continue de tourner et la page le dit. Pour revenir en arrière
après une mise à jour, voyez
[revenir en arrière après une mise à jour](recover-the-tool.md#rolling-back-an-upgrade).

- **La première fois**, Pitrus peut dire que sa clé ne voit pas le service où il tourne : dans Dokploy, ouvrez les
  permissions de son membre et donnez-lui accès au service de Pitrus. C'est à faire une seule fois.
- **À la main**, ou si l'image du service ne vient pas de son fichier compose dans Dokploy, la page donne la ligne à
  mettre dans ce fichier.
- **Les agents déjà installés gardent leur version** : vous [mettez ensuite à jour chacun d'eux](#update-the-agents).
- Une mise à jour est refusée tant qu'un geste est en cours, et se fait sur un ordinateur.

### Mettre les agents à jour {#update-the-agents}

Après une mise à jour de Pitrus, la **Vue d'ensemble** dit combien d'agents tournent dans une version plus ancienne. Dans
**Agents**, chacun d'eux montre la version disponible :

1. Cliquez sur **Mettre à jour** à côté de l'agent. Si vous en avez plusieurs, commencez par le serveur le moins
   important.
2. Lisez ce que fait la mise à jour, et ce qui rend un autre moment préférable : une base qui garde déjà beaucoup de
   journal pour l'agent, ou une première sauvegarde complète pas encore terminée. Puis cliquez sur **Mettre à jour
   l'agent**.
3. Attendez sur la page du geste : Pitrus déploie de nouveau le service de l'agent dans Dokploy avec la nouvelle image,
   puis attend que la nouvelle version suive toutes les bases que l'agent suivait. Comptez une à deux minutes.

Vos bases continuent de tourner : aucune ne redémarre. Elles gardent leur journal pour l'agent pendant son arrêt : aucune
minute ne manque donc à la fenêtre de restauration. Une sauvegarde complète en cours recommence depuis le début.

- **Si Dokploy ne peut pas déployer la nouvelle version**, l'ancienne continue de tourner, et le geste s'arrête et le
  dit.
- **Si la nouvelle version ne prend pas le relais**, cliquez sur **Revenir à la version** suivie du numéro de l'ancienne.
  Pitrus met ce bouton en avant au bout de cinq minutes, et ne revient jamais en arrière tout seul. Ne laissez pas un
  agent arrêté : une base garde au plus 2 Gio de journal pour lui ([`log-retained`](alerts.md#log-retained)).
- **À la main**, la page donne le fichier compose et l'environnement à mettre dans le service de l'agent. Modifiez le
  service qui existe : son volume contient ce que l'agent n'a pas encore envoyé.
- Un agent se met à jour à la fois, sur un ordinateur. Pendant sa mise à jour, aucune base de cet agent ne peut être
  protégée ni désactivée.

## Ensuite {#next}

- [Protéger une base](protect.md).
- Invitez un autre administrateur depuis **Administrateurs**, **Créer un lien d'invitation**. Cette personne choisit sa
  propre façon de se connecter, et télécharge ses propres codes de secours. Cliquez ensuite sur **Vérifier** :
  faites-vous lire l'empreinte de son compte, de vive voix ou en personne, comparez-la, et cliquez sur **Lui ouvrir les
  sauvegardes**. Elle peut restaurer à votre place, et vous rouvrir l'accès si vous perdez tout.
- Lisez le [modèle de sécurité](security-model.md).

## Variables d'environnement du service {#environment-variables-of-the-service}

Pitrus lit ces variables au démarrage. Changez-en une dans l'onglet **Environment** du service `pitrus`, puis déployez
de nouveau le service. Une valeur que Pitrus ne sait pas lire l'arrête : sa page, **Pitrus ne peut pas démarrer**,
nomme le réglage, et les journaux du service disent quoi changer.

| Variable               | Ce qu'elle fait                                                                                                                                                                                                         | Par défaut                                                               |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `PITRUS_ORIGIN`        | L'adresse qu'on ouvre : un protocole et un hôte, et un port s'il le faut, sans chemin. Elle doit être `https://` suivi d'un nom de domaine, jamais une adresse IP ; le HTTP en clair ne fonctionne que sur `localhost`. | Aucune : obligatoire. Le modèle règle `http://` suivi du domaine généré. |
| `PITRUS_SETUP_TOKEN`   | Demandé pour créer le premier compte, ou pour remettre Pitrus en place depuis ses sauvegardes de l'outil. Au moins 32 caractères.                                                                                       | Aucune. Le modèle génère 64 caractères hexadécimaux aléatoires.          |
| `PITRUS_TRUST_PROXY`   | Les proxys qui peuvent indiquer l'adresse d'un client : des adresses IP, des sous-réseaux, les mots `loopback`, `linklocal` et `uniquelocal`, ou des noms d'hôte, séparés par des virgules.                             | `loopback`. Le modèle règle `dokploy-traefik`, dans le fichier compose.  |
| `PITRUS_RP_ID`         | Le domaine auquel les passkeys sont liées : l'hôte de `PITRUS_ORIGIN`, ou un domaine dont il fait partie. Gardez-le : une passkey ne répond que sur son domaine.                                                        | L'hôte de `PITRUS_ORIGIN`.                                               |
| `PITRUS_DATABASE`      | Le fichier des données de l'outil, la base propre de Pitrus. Gardez-le dans le volume que le modèle monte sur `/var/lib/pitrus`.                                                                                        | `/var/lib/pitrus/pitrus.sqlite`, réglé par l'image.                      |
| `PITRUS_AGENT_IMAGE`   | L'image des agents que Pitrus installe, avec son étiquette. Sans elle, Pitrus n'installe aucun agent.                                                                                                                   | L'agent de la même version, réglé à la construction de l'image.          |
| `PITRUS_CHECK_UPDATES` | `false` empêche Pitrus de chercher tout seul ses nouvelles versions. **Vérifier maintenant**, sur la page de la version, le fait toujours.                                                                              | `true`                                                                   |
| `PITRUS_HOST`          | L'adresse sur laquelle le serveur écoute.                                                                                                                                                                               | `0.0.0.0`                                                                |
| `PITRUS_PORT`          | Le port sur lequel le serveur écoute. Le domaine du service est routé vers ce port : changez les deux ensemble.                                                                                                         | `3000`                                                                   |
| `PITRUS_WEB_ROOT`      | Le dossier de l'interface web construite. Laissez-le tel que l'image le règle.                                                                                                                                          | `/app/web`, réglé par l'image.                                           |

Trois délais de la surveillance sont aussi des réglages. Chacun est une durée, comme `90s`, `5m` ou `1h`, entre des
bornes ; une valeur hors de ses bornes arrête Pitrus, qui nomme les bornes.

| Variable                     | Ce qu'elle fait                                                                                                                              | Par défaut | Bornes         |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | -------------- |
| `PITRUS_DELAY_MONITOR_ROUND` | La fréquence à laquelle Pitrus vérifie le bucket.                                                                                            | `1m`       | 10 s à 1 min   |
| `PITRUS_DELAY_AGENT_SILENT`  | Combien de temps l'état d'un agent peut rester inchangé avant que Pitrus alerte que l'agent est muet.                                        | `15m`      | 2 min à 1 h    |
| `PITRUS_DELAY_UPLOAD_LAG`    | Au-delà de ce retard des envois d'une base, les écrans préviennent. Les agents alertent au-delà de 15 minutes, quelle que soit cette valeur. | `15m`      | 1 min à 1 jour |

Pour le développement seulement, jamais sur un serveur en service : `PITRUS_ALLOW_LOOPBACK_ADDRESSES` (`true` permet
au serveur d'appeler les adresses de sa propre machine ; `false` par défaut) et `PITRUS_ALLOW_CLEAR_OUTBOUND_HOSTS`
(les hôtes que le serveur peut appeler en HTTP en clair ; vide par défaut, et l'interface prévient sur chaque page tant
qu'elle est réglée).
