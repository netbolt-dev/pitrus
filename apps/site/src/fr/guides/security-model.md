---
sourceHash: 850cf07179dbddc3
---

# Modèle de sécurité {#security-model}

Pitrus peut lire toutes les données des bases qu'il protège, et les remplacer : traitez-le comme le service le plus
sensible que vous faites tourner. Cette page dit quelles clés existent, qui détient chacune, ce qui protège les copies,
et ce contre quoi Pitrus ne protège pas. L'[architecture](../architecture.md), section 6, donne toutes les règles en
détail, et les [décisions d'architecture](../adr) leurs raisons.

## Les clés, et qui les détient {#the-keys-and-who-holds-them}

| Clé                                 | Ce qu'elle fait                                                                                                    | Qui la détient                                                                                                                                                                                                              |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Clé maîtresse**                   | Toute copie se lit avec sa clé privée, et avec rien d'autre.                                                       | Vous : le fichier de secours téléchargé à la première visite, gardé loin du serveur. Pitrus la garde scellée pour chaque administrateur (par défaut), ou pas du tout. Les agents détiennent sa clé publique.                |
| **Clés de chaîne**                  | Une paire de clés par chaîne de copies : les copies et le journal de la chaîne sont chiffrés pour sa clé publique. | L'agent crée la paire, scelle sa clé privée pour la clé maîtresse, la range dans le bucket avec la chaîne, et l'oublie.                                                                                                     |
| **Clé de signature de l'agent**     | L'agent signe avec elle l'index de chaque chaîne.                                                                  | L'agent. Créée dans votre navigateur, certifiée avec la clé maîtresse, scellée pour chaque administrateur et pour la clé maîtresse.                                                                                         |
| **Clé de compte**                   | La clé de chaque administrateur, qui ouvre les clés scellées à son intention.                                      | Scellée par une passkey qui prend en charge PRF, par votre mot de passe, ou par le mot de passe des sauvegardes. Aucun de ces secrets n'atteint le serveur. Au niveau simple, votre navigateur s'en souvient aussi, fermée. |
| **Clé d'API de Dokploy**            | Permet à Pitrus de mener des gestes sur Dokploy : protéger, installer un agent, restaurer, ranger.                 | Scellée pour les administrateurs, ou jetable, ou aucune en mode à la main. Le serveur ne la garde qu'en mémoire, 15 minutes au plus, pour une seule session.                                                                |
| **Clé de signature de l'interface** | Signe les sauvegardes de l'outil.                                                                                  | L'interface, certifiée une fois par la clé maîtresse.                                                                                                                                                                       |
| **Clé du stockage**                 | Écrit les copies dans le bucket.                                                                                   | L'interface, dans ses données de l'outil, et les agents. Un agent peut avoir sa propre clé, limitée à son dossier (**Agents**, **Clé du stockage**).                                                                        |

La clé maîtresse ne s'ouvre que dans votre navigateur, au niveau simple comme au niveau strict. Elle n'atteint jamais le
serveur, un agent ni un travail : le navigateur la crée, la descelle, certifie les agents avec elle, et n'ouvre que les
clés de chaîne dont une restauration a besoin.

## Votre façon de vous connecter {#the-way-you-sign-in}

Chaque administrateur choisit comment il se connecte, et peut garder plusieurs moyens d'entrer : des passkeys, et un mot
de passe.

| Ce qui arrive                         | Passkey                        | Mot de passe + TOTP                                       | Mot de passe seul |
| ------------------------------------- | ------------------------------ | --------------------------------------------------------- | ----------------- |
| Votre mot de passe est volé ou deviné | Il n'y en a pas                | Le code l'arrête                                          | Le compte s'ouvre |
| Un faux site imite Pitrus             | Il n'obtient rien              | Il se connecte, s'il se sert du code aussitôt             | Il obtient tout   |
| Le disque du serveur est copié        | Aucune clé                     | Le mot de passe peut y être deviné, puis ouvre les copies | Pareil            |
| L'adresse de Pitrus change            | Les passkeys ne répondent plus | Rien                                                      | Rien              |
| Le serveur de l'interface est pris    | Les clés, quand vous revenez   | Pareil, et le mot de passe                                | Pareil            |

- **Un compte vaut le moins protégé de ses moyens d'entrer**, et comme chaque administrateur peut tout faire, Pitrus
  vaut le moins protégé de ses comptes. **Administrateurs** montre la protection de chacun.
- **Votre mot de passe ne quitte jamais votre navigateur.** Il y ouvre vos clés, et signe un défi du serveur : ni le
  serveur, ni un proxy, ni un journal ne le voit. Pitrus ne peut pas le réinitialiser.
- **Le TOTP protège la connexion, pas les copies** : aucun code ne prend part au chiffrement. Face à une copie du disque
  du serveur, le mot de passe est seul. Argon2id ralentit chaque essai, et la longueur de votre mot de passe fait le
  reste.
- **Les mots de passe faux sont ralentis.** Après cinq échecs de suite sur un nom, l'essai suivant attend 30 secondes,
  puis deux fois plus à chaque échec, 15 minutes au plus. Une passkey et le fichier de secours marchent toujours pendant
  ce temps.
- **Une passkey qui ne sait pas ouvrir de clés** (sans l'extension PRF) s'accompagne d'un mot de passe des sauvegardes,
  qui les ouvre et ne connecte personne. Une copie du disque du serveur permet aussi de deviner ce mot de passe.

## Simple ou strict {#simple-or-strict}

Vous choisissez à quelle fréquence Pitrus redemande votre connexion, dans la **Sécurité** de votre compte, sous **Quand
redemander votre connexion ?**, pour tous les administrateurs. Au niveau **strict** (**À chaque restauration et à chaque
protection**), vos clés se referment après chaque geste, et votre connexion les ouvre à chaque fois. Au niveau
**simple** (**Une fois, en ouvrant Pitrus**), se connecter les ouvre, et votre navigateur s'en souvient pendant la durée
choisie, 30 jours au plus.

Ce qu'un voleur peut faire avec ce qu'il a pris :

| Ce que le voleur a                            | Au niveau strict                                  | Au niveau simple                                               |
| --------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------- |
| Une copie du disque du serveur                | Aucune clé, mais un mot de passe peut être deviné | Pareil                                                         |
| Le cookie de votre session, chez lui          | Lit les listes, pendant des heures                | Lit les listes, pendant la durée choisie. Ne lance rien        |
| Le contrôle du serveur de l'interface         | Les clés, à votre prochain geste                  | Les clés, la prochaine fois que vous ouvrez une page de Pitrus |
| Votre ordinateur, déverrouillé, Pitrus ouvert | Lit les listes ; un geste est refusé              | Restaure et protège des bases, et peut copier vos clés         |
| Votre fichier de secours                      | Se connecte avec un code, lit toutes les copies   | Se connecte avec un code, lit toutes les copies                |

La quatrième ligne est le prix du niveau simple. Une durée courte le réduit, comme verrouiller votre écran et
**Verrouiller et se déconnecter**, qui oublie les clés aussitôt.

**Votre connexion est redemandée aux deux niveaux** avant ce qui est irréversible ou change qui détient les clés :
ranger une base restaurée, confirmer une bascule, désactiver une base, chaque réglage, chaque changement d'une clé, d'un
moyen d'entrer ou du fichier de secours, les administrateurs, et le niveau lui-même. Seule la première visite enregistre
ses étapes sans la redemander, tant qu'elle remplit ce qui était vide.

**Ce dont le navigateur se souvient.** Il garde votre clé de compte chiffrée, avec une clé qu'aucun script ne peut
exporter et avec une moitié que seul le serveur détient. Une copie des fichiers du navigateur n'ouvre rien sans votre
session ; une copie du serveur n'ouvre rien sans votre navigateur. Chaque requête qui change quelque chose est signée par
le navigateur : le cookie d'une session copié ailleurs ne change rien.

Deux limites du niveau simple :

- Un geste qui dure plus de 15 minutes reçoit de nouveau les clés du navigateur : il ne continue donc de lui-même que
  tant qu'une de ses pages est ouverte. Sinon il attend, et continue quand vous revenez ; un geste qui supprime ou
  remplace des données attend que vous cliquiez sur **Reprendre**.
- Safari efface ce qu'un site garde après sept jours sans visite : vous vous reconnectez alors. Dans une fenêtre privée,
  ou quand le navigateur refuse de garder quoi que ce soit, Pitrus redemande votre connexion à chaque fois, comme au
  niveau strict.

Une installation mise à jour depuis une version où personne n'a fait ce choix est stricte, et le reste tant que personne
ne le change.

## Ce que l'agent ne détient jamais {#what-the-agent-never-holds}

- Une clé d'API de Dokploy : il tourne seul, et n'ouvre aucun port. Pitrus lui donne ses réglages par les variables de
  son service et un déploiement, le seul canal.
- Le mot de passe principal d'une base : il se connecte avec un compte limité à la réplication, qui lit pourtant chaque
  changement. C'est son mot de passe qui fait barrière : la base accepte ce compte depuis chaque réseau où se trouve son
  conteneur, et depuis l'extérieur quand son port est publié.
- Une clé privée de la clé maîtresse : il ne chiffre qu'avec des clés publiques.

Un agent compromis peut lire ses bases en direct, mais pas l'historique des copies : celles-ci sont chiffrées pour des
clés de chaîne qu'il a oubliées.

## Chiffrement et signature {#encryption-and-signing}

- **Chiffré avant de quitter le serveur.** L'agent chiffre les copies et le journal avec
  [age](https://age-encryption.org), avec des clés hybrides post-quantiques (ML-KEM et X25519) : les copies vivent
  longtemps, et un chiffrement enregistré aujourd'hui pourrait être cassé plus tard. Pitrus refuse toute autre clé.
- **Signé.** age n'authentifie pas qui a chiffré, et la clé publique maîtresse n'a rien de secret : quiconque peut
  écrire dans le bucket pourrait y déposer une fausse chaîne. L'agent signe l'index de chaque chaîne, la taille et
  l'empreinte de chaque objet, avec sa clé de signature certifiée. Pitrus refuse tout objet que l'index ne liste pas, ou
  dont la taille ou l'empreinte diffère, et tient un flux pour non fiable tant qu'il n'est pas lu jusqu'au bout.
- **Aucune commande venue d'une copie.** Une restauration ne lance jamais une commande qu'apporte une copie, même
  venue d'un agent compromis capable de signer : les réglages qui lancent des commandes sont neutralisés dans la base
  restaurée, qui ne prend ses réglages de démarrage que de la plateforme.
- **Les clés de chaîne pendant une restauration.** Votre navigateur ouvre les clés de chaîne dont la restauration a
  besoin, et les remet au serveur, qui ne les garde qu'en mémoire, 15 minutes au plus, et les oublie une fois les copies
  lues. Elles passent par la base de données de Dokploy lui-même et par les variables du travail pendant qu'il tourne :
  quiconque peut lire ce service dans Dokploy à ce moment-là, ou une sauvegarde de la base de Dokploy faite à ce
  moment-là, peut les voir.

## Le fichier de secours et les sessions {#the-rescue-file-and-sessions}

- **Le fichier de secours rend tout** : ses codes de secours vous connectent, chacun une fois, et sa clé maîtresse
  rouvre les copies et les clés de signature des agents. Qui le trouve peut en faire autant : gardez-le loin du serveur
  et du stockage. Un administrateur invité ne reçoit que des codes de secours, qui ouvrent son compte et pas les copies.
  La clé d'API de Dokploy n'est pas dans le fichier : vous en créez une autre.
- **Un nouveau fichier de secours** rend inutiles les codes de l'ancien, mais l'ancien fichier lit toujours les copies,
  pour qui atteint le stockage : détruisez-le.
- **Une session volée ne change pas les clés.** Chaque changement des clés ou d'un réglage secret, le remplacement des
  codes de secours et la création d'une invitation redemandent votre connexion, même en cours de session.
- **Les nouvelles clés de compte sont vérifiées.** Une clé de compte créée ou remplacée reste à confirmer jusqu'à ce
  qu'un autre administrateur vérifie son empreinte avec la personne à qui elle appartient, de vive voix ou en
  personne, avant de lui partager les clés.
- **Un administrateur s'en va** : un autre retire son compte (en tapant son nom). Ce que cette personne
  pouvait ouvrir, elle a pu le garder : la page dit alors quoi remplacer. La clé Dokploy peut être remplacée ; la
  clé maîtresse ne peut pas être révoquée, et les copies faites jusque-là restent lisibles avec elle.

## Les données propres de l'interface {#the-interfaces-own-data}

- La clé secrète du stockage et l'adresse d'alerte sont gardées en clair dans les données de l'outil, un fichier que
  seul le processus de Pitrus lit, et sont en écriture seule depuis l'interface : jamais affichées de nouveau une fois
  enregistrées.
- Les sauvegardes de l'outil sont chiffrées pour la clé maîtresse et signées par la clé de signature de l'interface :
  une sauvegarde contrefaite est refusée à la restauration.
- Les secrets n'atteignent jamais un journal ni le journal des actions : clés, mots de passe, jetons, URL présignées,
  adresses de webhook.
- Chaque adresse que joint le serveur (le panneau de Dokploy, le stockage, le canal d'alerte) est vérifiée à son
  enregistrement et à chaque connexion : jamais une adresse de bouclage, locale au lien ou de métadonnées, `http:`
  en clair seulement vers des adresses privées, et aucune redirection suivie.
- Le serveur cherche ses nouvelles versions dans le registre public de son image, sans compte, et n'envoie rien sur votre
  installation. `PITRUS_CHECK_UPDATES=false` l'empêche de le faire tout seul.
- Une mise à jour depuis l'interface installe l'image que ce registre nomme, fixée par son empreinte : vous faites
  confiance à l'éditeur de Pitrus, comme lors de l'installation. Rien ne s'installe sans le clic d'un administrateur.

## Le proxy devant Pitrus {#the-proxy-in-front-of-pitrus}

Le journal des actions enregistre l'adresse d'où vient chaque connexion. Pitrus la prend dans `X-Forwarded-For`
seulement quand la requête passe par le proxy de Dokploy, nommé par `PITRUS_TRUST_PROXY=dokploy-traefik` dans le
modèle, et résolu sur le réseau de Dokploy. Tout autre expéditeur, y compris un client qui pose l'en-tête lui-même, est
enregistré sous sa propre adresse. Gardez ce réglage tel que le modèle l'écrit.

## Vos choix qui changent la protection {#your-choices-that-change-the-protection}

- **Qui supprime les anciennes copies.** Avec les règles d'expiration du bucket, les clés que vous donnez à Pitrus
  n'ont besoin que d'écrire : une clé volée ne peut pas supprimer une copie, mais elle peut écrire par-dessus, et le
  bucket garde la version précédente sept jours avec les règles que donne Pitrus, plus longtemps avec le verrouillage
  d'objets. Si c'est Pitrus qui supprime, sa clé peut supprimer, et chaque page prévient que l'historique n'est pas
  protégé. Activez le versioning dans le bucket : sans lui, une clé qui ne peut qu'écrire efface une copie en écrivant
  par-dessus. **Protection de l'historique**, dans **Réglages**, montre ce que peut faire la clé du stockage.
- **Combien de temps une donnée effacée reste dans les sauvegardes.** Plus longtemps que la durée gardée : Pitrus indique
  le délai à côté. Voir
  [au bout de combien de temps une donnée effacée disparaît vraiment](protect.md#after-how-long-deleted-data-is-really-gone).
- **Votre façon de vous connecter** : voir [plus haut](#the-way-you-sign-in). Préférez une passkey.
- **À quelle fréquence Pitrus redemande votre connexion** : voir [simple ou strict](#simple-or-strict).
- **Qui garde la clé maîtresse.** Si Pitrus la garde scellée, une restauration ne demande aucun fichier. S'il ne la
  garde pas, rien sur le serveur ne peut ouvrir les copies, mais chaque restauration et chaque nouvel agent demandent
  le fichier.
- **Le mode d'accès.** Le mode à la main ne donne à Pitrus aucune clé Dokploy, mais vous appliquez vous-même chaque
  étape : relisez ce que vous collez dans Dokploy, car une interface compromise pourrait vous remettre un fichier
  compose malveillant.
- **L'exposition.** Rien n'exige que l'interface soit joignable depuis Internet : les agents ne s'y connectent jamais.
  Placez-la derrière un proxy d'accès ou un VPN qui la sert toujours en HTTPS sur son domaine. Vous pouvez même arrêter
  son service dans Dokploy quand vous ne vous en servez pas : les sauvegardes continuent sans elle, et l'adresse du
  signe de vie de chaque agent prend le relais de sa surveillance.

## Gestes destructeurs {#destructive-procedures}

Ranger une base restaurée, basculer et retirer un administrateur vous demandent de taper un nom, puis redemandent votre
connexion. Une restauration se fait toujours à côté de l'originale. Pitrus ne supprime jamais de copies par effet de
bord d'un changement de réglages, et ne supprime jamais un bucket ni ne désactive son versioning.

## Ce contre quoi Pitrus ne protège pas {#what-pitrus-does-not-protect-against}

- **Qui contrôle le serveur de l'interface** peut changer la page qu'il sert, et prendre les clés la prochaine fois
  qu'un administrateur les ouvre : à son prochain geste au niveau strict, à sa prochaine visite au niveau simple.
- **Une clé Dokploy qui peut créer un service vaut le contrôle du serveur** : Dokploy déploie un fichier compose sans
  en vérifier le contenu. Gardez le membre de Pitrus limité, préférez les clés jetables ou le mode à la main si cela
  compte pour vous, et sachez que le membre dédié voit tout de même le nom et l'état de chaque conteneur du serveur.
- **Un agent compromis** lit ses bases en direct.
- **Les clés de chaîne pendant une restauration** peuvent être lues par quiconque lit le travail de la restauration
  dans Dokploy à ce moment-là.
- **Votre navigateur** : une extension ou un logiciel malveillant qui s'y trouve peut lire ce que la page ouvre. Au niveau
  simple, il n'a pas à attendre un geste.
- **Un administrateur parti** garde ce qu'il a vu : la clé maîtresse ne peut pas être révoquée.
- **Une clé maîtresse perdue** sans copie scellée restante : personne ne peut lire les copies, pas même vous.
- **Le même serveur pour tout** : si le serveur de l'interface est aussi celui des bases, le perdre fait perdre les
  deux. Les copies et les sauvegardes de l'outil restent dans le bucket : voir
  [remettre Pitrus en place](recover-the-tool.md).

Vous avez trouvé une vulnérabilité ? Signalez-la en privé, comme l'explique [SECURITY.md](../../SECURITY.md).
