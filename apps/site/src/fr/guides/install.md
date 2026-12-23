---
sourceHash: 665d548f10b23ea1
---

# Installer Pitrus {#install-pitrus}

Ce guide installe Pitrus sur Dokploy et le prépare à protéger des bases : l'interface, son premier compte, la clé
maîtresse, l'accès à Dokploy, le stockage des copies et le canal d'alerte. Ensuite,
[protégez une base](protect.md).

Pitrus n'installe que l'interface. L'agent de chaque serveur s'installe plus tard, par l'interface, quand vous
protégez la première base de ce serveur. Pitrus ne touche jamais à vos applications et ne pose rien à la main sur un
serveur : tout ce qu'il crée est un service de Dokploy, nommé `pitrus-…`, que vous voyez dans Dokploy.

## En bref {#at-a-glance}

Il vous faut Dokploy dans une version prise en charge, un nom de domaine servi en HTTPS, un bucket compatible S3 avec
le versioning activé, un appareil avec une passkey, et un endroit sûr pour le fichier de la clé maîtresse : voir
[ce qu'il vous faut](#what-you-need). Ensuite :

1. [Créez le service](#1-create-the-service-from-the-template) à partir du modèle **Pitrus**, et déployez-le.
2. [Servez-le en HTTPS](#2-serve-it-over-https) sur votre domaine, et réglez `PITRUS_ORIGIN` sur cette adresse.
3. [Créez le premier compte](#3-create-the-first-account) avec une passkey. Conservez les codes de secours et le
   fichier de la clé maîtresse.
4. [Choisissez comment Pitrus joint Dokploy](#4-choose-how-pitrus-reaches-dokploy) : une clé scellée, une clé jetable,
   ou à la main.
5. [Saisissez le stockage des copies](#5-enter-the-storage-of-the-backups), et choisissez qui supprime les anciennes
   copies.
6. [Saisissez un canal d'alerte](#6-enter-an-alert-channel). Puis [protégez une base](protect.md).

Les [variables d'environnement](#environment-variables-of-the-service) du service sont listées à la fin.

## Ce qu'il vous faut {#what-you-need}

- **Dokploy**, dans une version que Pitrus prend en charge : voir les
  [versions de Dokploy prises en charge](dokploy-versions.md).
- **Un nom de domaine** pour l'interface, pointé vers le serveur de Dokploy et servi en HTTPS. On se connecte à Pitrus
  avec des passkeys, qui ne fonctionnent qu'en HTTPS et sur un nom de domaine, jamais sur une adresse IP. Gardez ensuite
  cette adresse : les passkeys y sont liées.
- **Un bucket compatible S3** pour les copies, avec le versioning activé, et une clé d'accès à ce bucket (voir
  [le stockage](#5-enter-the-storage-of-the-backups)). Gardez le bucket loin des serveurs dont Pitrus protège les
  bases.
- **Un appareil avec une passkey** : un téléphone, une clé de sécurité, ou un gestionnaire de mots de passe qui gère
  des passkeys.
- **Un endroit sûr pour le fichier de la clé maîtresse**, loin du serveur de Dokploy : un gestionnaire de mots de
  passe, un disque hors ligne, ou une copie imprimée dans un coffre. Sans ce fichier, aucune copie ne peut être lue, ni
  par vous ni par personne.

## 1. Créer le service à partir du modèle {#1-create-the-service-from-the-template}

> [!IMPORTANT]
> Avant la première version publiée, le modèle nomme une image qui n'existe pas encore (son empreinte n'est faite que de
> zéros) : elle ne peut pas être téléchargée. Remplacez la ligne `image:` de `docker-compose.yml` par une image de
> l'interface construite depuis le dépôt (`apps/server/Dockerfile`) avant d'importer le modèle, ou changez-la dans le
> fichier compose du service avant de le déployer.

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
pourquoi : les passkeys exigent le HTTPS, et le domaine généré est servi en HTTP en clair. Faites ce que dit la page.

> [!WARNING]
> Les passkeys que vous créez ensuite sont liées au nom de domaine sur lequel Pitrus est servi. Choisissez ce nom
> maintenant, et gardez-le : le changer plus tard oblige à se connecter avec les codes de secours et à enregistrer de
> nouveau chaque passkey.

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

Ouvrez l'adresse en HTTPS. Pitrus affiche **Créer le premier compte** :

1. **Jeton d'installation** : copiez la valeur de `PITRUS_SETUP_TOKEN` depuis l'onglet **Environment** du service.
2. **Votre nom** : affiché dans le journal des actions et sur votre passkey.
3. Cliquez sur **Créer le compte avec une passkey**, et laissez votre appareil créer la passkey.

Ensuite :

1. **Conservez vos codes de secours.** Chaque code vous connecte une fois sans votre passkey, si vous la perdez ou si
   l'adresse de Pitrus change. Ils ne s'affichent qu'à ce moment : **Copier**, gardez-les loin du serveur,
   cochez **J'ai conservé ces codes**, puis **Continuer**.
2. **Protéger vos clés.** Pitrus garde les clés de l'installation scellées, et votre passkey les déverrouille dans
   votre navigateur : cliquez sur **Utiliser ma passkey**, et confirmez avec la passkey. Si votre passkey ne peut pas
   déverrouiller de clés sur cet appareil (il lui manque l'extension PRF), Pitrus le dit : choisissez **Utiliser
   plutôt une phrase de passe**, tapez deux fois une phrase de passe d'au moins 12 caractères, et cliquez sur
   **Protéger mes clés avec cette phrase de passe**. Pitrus ne peut pas retrouver une phrase de passe perdue.
3. **Conserver la clé maîtresse.** Chaque copie est chiffrée pour la clé maîtresse. La page montre sa **Clé
   publique**, qui n'est pas secrète et n'a pas besoin d'être conservée. Cliquez sur **Télécharger la clé
   maîtresse** : le fichier s'appelle `pitrus-master-key-<address>-<fingerprint>.txt`. Rangez-le dans votre endroit
   sûr, loin du serveur, puis cochez **J'ai rangé la clé maîtresse hors de ce serveur**.
4. **Pour restaurer**, choisissez comment la clé maîtresse sera fournie plus tard :
   - **Pitrus la garde scellée** (recommandé) : une restauration ne demande que
     votre passkey. Le serveur garde la clé scellée pour chaque administrateur et ne peut pas l'ouvrir.
   - **Je fournis le fichier à chaque restauration** : rien sur le serveur ne peut ouvrir
     les copies, mais chaque restauration et chaque nouvel agent demandent le fichier. Pitrus vous demande de fournir
     le fichier une fois dès maintenant, pour montrer que vous l'avez gardé.
5. Cliquez sur **Terminer**. Pitrus certifie cette installation pour ses sauvegardes de l'outil avec la clé maîtresse,
   et ouvre la **Vue d'ensemble**.

> [!CAUTION]
> La clé maîtresse n'existe que dans cette page jusqu'à ce que vous cliquiez sur **Terminer**. Si vous quittez la page
> avant, Pitrus crée une nouvelle clé, et le fichier que vous avez rangé n'ouvre plus rien. Sans le fichier de la clé
> en service, aucune copie ne peut être lue, ni par vous ni par personne.

La **Vue d'ensemble** liste ce qui reste à faire, sous **Pour finir l'installation** : l'accès à Dokploy, le stockage
et un canal d'alerte. Chacun est une section des **Réglages**.

## 4. Choisir comment Pitrus joint Dokploy {#4-choose-how-pitrus-reaches-dokploy}

Protéger une base, la restaurer et installer un agent sont des gestes sur Dokploy. Les sauvegardes et la surveillance
n'ont besoin d'aucune clé. Dans **Réglages**, **Accès à Dokploy**, choisissez un mode :

- **Clé scellée** : la clé d'API du compte de Pitrus sur Dokploy, scellée dans votre navigateur pour chaque
  administrateur, et déverrouillée par une passkey le temps d'un geste. Le mode le plus simple.
- **Clé jetable** : une clé que vous créez sur ce compte, avec une expiration, pour un seul geste, et que vous collez
  à ce moment. Pitrus ne la garde jamais.
- **À la main** : aucune clé. Pitrus montre chaque étape d'un geste, vous l'appliquez dans Dokploy, et Pitrus suit
  l'avancement par le bucket. Les écrans de chaque geste donnent les consignes, dans les mots de Dokploy.

Avec une clé, Pitrus a d'abord besoin de son propre compte sur Dokploy, un **membre dédié** aux droits limités (l'aide
du mode dans **Accès à Dokploy** dit la même chose) :

1. Dans Dokploy, invitez un nouveau membre, réservé à Pitrus, et créez son compte à partir de l'invitation.
2. Donnez-lui ces permissions, et aucune autre : **Access to API/CLI**, **Create Services**, **Delete Services**, et
   l'accès aux projets et environnements qui contiennent les bases à protéger (ou à ces seules bases). Il n'a besoin
   d'aucun accès à Docker, aux fichiers de Traefik, aux clés SSH ni aux fournisseurs Git, et d'aucun droit sur vos
   applications. Un membre ne peut pas se donner de droits lui-même : une base créée plus tard doit lui être donnée de
   la même façon avant que Pitrus la voie. Les bases que Pitrus crée (les copies restaurées) lui sont données
   aussitôt.
3. Connecté en tant que ce membre, créez une clé d'API, avec **Enable Rate Limiting** désactivé et **Total Request
   Limit** vide : une clé limitée en nombre d'appels arrête un geste en cours de route. Pour le mode jetable, donnez
   plutôt une expiration à chaque clé, et créez-la quand un geste la demande.

Puis, dans **Accès à Dokploy** :

1. Choisissez le mode.
2. **Adresse du panneau de Dokploy** : si Pitrus tourne sur le serveur de Dokploy lui-même (c'est le cas quand il est
   installé à partir du modèle sans choisir d'autre serveur), utilisez l'adresse du panneau dans le réseau de Dokploy,
   que montre l'aide du champ :

   ```text
   http://dokploy:3000
   ```

   Sinon, l'adresse https du panneau.

3. Cliquez sur **Enregistrer l'accès**.
4. Pour une clé scellée : collez la clé du membre dans **Clé d'API**, et cliquez sur **Sceller cette clé**. Votre
   passkey le confirme. Pitrus n'appelle pas Dokploy à ce moment : une clé erronée se révèle au premier geste qui
   s'en sert.

Un geste demande la clé quand il en a besoin : Pitrus déverrouille la clé scellée dans votre navigateur et la remet au
serveur (**Déverrouiller et remettre**), ou prend la clé jetable que vous collez (**Remettre cette clé**). Le serveur
la garde en mémoire 15 minutes au plus, pour votre session seulement, et **L'oublier maintenant** l'efface plus tôt.

## 5. Saisir le stockage des copies {#5-enter-the-storage-of-the-backups}

Dans **Réglages**, **Stockage** (chaque changement des **Réglages** demande votre passkey) :

- **Adresse du service** (avec son protocole, par exemple `https://s3.example.com`), **Région**, **Bucket du
  stockage** : ceux de votre bucket compatible S3.
- **Préfixe de cette installation** : le dossier du bucket où Pitrus écrit, pour qu'un même bucket puisse accueillir
  plusieurs installations, par exemple `pitrus` ou `pitrus/production` : des lettres minuscules, des chiffres et des
  traits d'union, en parties séparées par des barres obliques, sans barre oblique au début ni à la fin.
- **Nommer le bucket dans le chemin** (coché par défaut) : laissez-le coché pour la plupart des stockages auto-hébergés
  (Garage, SeaweedFS, MinIO) ; décochez-le pour un fournisseur cloud qui nomme le bucket dans l'hôte
  (`<bucket>.<endpoint>`), comme AWS S3 et la plupart des fournisseurs. En cas de doute, la documentation du fournisseur
  dit s'il accepte les requêtes de style chemin (path-style) ; si l'enregistrement n'arrive pas à joindre le bucket,
  essayez l'autre façon.
- **Identifiant de la clé d'accès** et **Clé d'accès secrète** : la clé de l'interface. Le secret ne s'affiche plus
  jamais.

Cliquez sur **Enregistrer le stockage**. Pitrus vérifie la clé et le bucket. S'il refuse ce que vous avez saisi, son
message nomme le champ : relisez-le, le plus souvent le préfixe (pas de barre oblique au début ni à la fin) ou le nom
du bucket.

Puis, dans **Suppression des anciennes copies**, choisissez qui supprime les copies au-delà de la **Durée gardée** (en
jours, la période pendant laquelle une restauration à n'importe quelle minute reste possible ; le champ disparaît avec
**Rien n'est supprimé**) :

- **Règles d'expiration du bucket** (recommandé) : donnez à Pitrus des clés qui ne peuvent qu'écrire. Une clé volée ne
  peut alors pas supprimer une copie, mais elle peut écrire par-dessus : le bucket garde la version précédente sept
  jours avec les règles que donne Pitrus, plus longtemps avec le verrouillage d'objets. Pitrus montre les règles
  d'expiration à poser dans le bucket, au format de `put-bucket-lifecycle-configuration`, et la politique d'accès de la
  clé ; il ne peut pas les poser lui-même.
- **Pitrus les supprime** : Pitrus a besoin d'une clé qui peut supprimer, et qui la vole peut effacer l'historique.
  Chaque page le rappelle.
- **Rien n'est supprimé** : le bucket grandit sans fin.

Cliquez sur **Enregistrer ce choix**. Quand **Pitrus les supprime** supprimerait des copies que le choix enregistré
garde, Pitrus montre d'abord ce qu'il supprimerait, base par base, et vous demande de taper le nom de chaque base qui
perdrait des copies ; avant d'avoir lu le bucket, il demande à la place le chemin de l'installation dans le bucket
(`<bucket>/<prefix>`). Rien n'est supprimé dans les 24 heures qui suivent un changement.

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

## 6. Saisir un canal d'alerte {#6-enter-an-alert-channel}

Cette étape est facultative : Pitrus fonctionne sans elle, et **Pour finir l'installation** la liste tant qu'elle n'est
pas faite. Sans elle, les échecs ne s'affichent que dans la **Vue d'ensemble**.

Dans **Réglages**, **Canal d'alerte**, choisissez le **Format du message** (Discord, Slack ou JSON), collez l'**Adresse
du webhook**, et cliquez sur **Enregistrer le canal d'alerte**. L'adresse est un secret : Pitrus ne l'affiche plus
jamais.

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

## Ensuite {#next}

- **Réglages**, **Clé maîtresse** : choisissez plus tard si Pitrus garde la clé maîtresse scellée (**Ne plus la
  garder**, **La garder scellée**) ; chacun demande le fichier de la clé maîtresse.
- [Protéger une base](protect.md).
- Invitez d'autres administrateurs depuis **Administrateurs**, **Créer un lien d'invitation**, puis partagez vos clés
  avec chacun d'eux une fois que vous avez vérifié ensemble l'empreinte de sa clé de compte, de vive voix ou en
  personne.
- Lisez le [modèle de sécurité](security-model.md).

## Variables d'environnement du service {#environment-variables-of-the-service}

Pitrus lit ces variables au démarrage. Changez-en une dans l'onglet **Environment** du service `pitrus`, puis déployez
de nouveau le service. Une valeur que Pitrus ne sait pas lire l'arrête : sa page, **Pitrus ne peut pas démarrer**,
nomme le réglage, et les journaux du service disent quoi changer.

| Variable             | Ce qu'elle fait                                                                                                                                                                                                         | Par défaut                                                               |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `PITRUS_ORIGIN`      | L'adresse qu'on ouvre : un protocole et un hôte, et un port s'il le faut, sans chemin. Elle doit être `https://` suivi d'un nom de domaine, jamais une adresse IP ; le HTTP en clair ne fonctionne que sur `localhost`. | Aucune : obligatoire. Le modèle règle `http://` suivi du domaine généré. |
| `PITRUS_SETUP_TOKEN` | Demandé pour créer le premier compte, ou pour remettre Pitrus en place depuis ses sauvegardes de l'outil. Au moins 32 caractères.                                                                                       | Aucune. Le modèle génère 64 caractères hexadécimaux aléatoires.          |
| `PITRUS_TRUST_PROXY` | Les proxys qui peuvent indiquer l'adresse d'un client : des adresses IP, des sous-réseaux, les mots `loopback`, `linklocal` et `uniquelocal`, ou des noms d'hôte, séparés par des virgules.                             | `loopback`. Le modèle règle `dokploy-traefik`, dans le fichier compose.  |
| `PITRUS_RP_ID`       | Le domaine auquel les passkeys sont liées : l'hôte de `PITRUS_ORIGIN`, ou un domaine dont il fait partie. Gardez-le : une passkey ne répond que sur son domaine.                                                        | L'hôte de `PITRUS_ORIGIN`.                                               |
| `PITRUS_DATABASE`    | Le fichier des données de l'outil, la base propre de Pitrus. Gardez-le dans le volume que le modèle monte sur `/var/lib/pitrus`.                                                                                        | `/var/lib/pitrus/pitrus.sqlite`, réglé par l'image.                      |
| `PITRUS_AGENT_IMAGE` | L'image des agents que Pitrus installe, avec son étiquette. Sans elle, Pitrus n'installe aucun agent.                                                                                                                   | L'agent de la même version, réglé à la construction de l'image.          |
| `PITRUS_HOST`        | L'adresse sur laquelle le serveur écoute.                                                                                                                                                                               | `0.0.0.0`                                                                |
| `PITRUS_PORT`        | Le port sur lequel le serveur écoute. Le domaine du service est routé vers ce port : changez les deux ensemble.                                                                                                         | `3000`                                                                   |
| `PITRUS_WEB_ROOT`    | Le dossier de l'interface web construite. Laissez-le tel que l'image le règle.                                                                                                                                          | `/app/web`, réglé par l'image.                                           |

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
