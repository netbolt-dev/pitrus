---
sourceHash: d3e596a2cd7d04b1
description: Comment Pitrus protège les sauvegardes de vos bases PostgreSQL, ce contre quoi il ne protège pas, comment signaler une vulnérabilité et vérifier une version.
---

# Sécurité {#security}

Pitrus peut lire chaque base qu'il protège, et la remplacer : traitez-le comme le service le plus sensible que vous
faites tourner. Cette page résume comment il protège les copies, et comment signaler une vulnérabilité. Le
[modèle de sécurité](/guides/security-model) donne chaque clé, qui la détient, et ce contre quoi Pitrus ne protège
pas.

## Comment les copies sont protégées {#how-the-backups-are-protected}

- **Chiffrées avant de quitter le serveur**, avec [age](https://age-encryption.org) et des clés hybrides
  post-quantiques, pour des clés que seule votre clé maîtresse ouvre.
- **Signées** : l'agent signe l'index de chaque chaîne. Pitrus refuse un objet que l'index ne liste pas, ou dont la
  taille ou l'empreinte diffère.
- **La clé maîtresse reste dans votre navigateur.** Elle n'atteint jamais le serveur, un agent ni un travail ponctuel.
  Vous la gardez dans votre fichier de secours, loin du serveur ; Pitrus la garde scellée pour chaque administrateur, ou pas du tout.
- **L'agent ne détient aucune clé Dokploy ni aucun mot de passe principal.** Il se connecte avec un compte limité à la
  réplication, qui lit pourtant chaque changement, et n'ouvre aucun port. C'est son mot de passe qui fait barrière : la
  base accepte ce compte depuis chaque réseau où se trouve son conteneur, et depuis l'extérieur quand son port est
  publié.
- **Une copie ne peut pas lancer de commande.** Une restauration ne lance jamais une commande qu'apporte une copie : la
  base restaurée ne prend ses réglages de démarrage que de Dokploy.
- **La connexion que vous choisissez**, en HTTPS : une passkey, que Pitrus conseille, ou un mot de passe, avec ou sans
  code TOTP. Chaque choix montre de quoi il protège. Votre mot de passe ne quitte jamais votre navigateur. Tout
  changement des clés ou d'un réglage secret redemande votre connexion, même pendant une session ouverte.
- **Un seul fichier de secours** vous reconnecte et rouvre vos copies si vous perdez tout le reste : gardez-le loin du
  serveur.
- **Simple ou strict, à votre choix.** Au niveau simple, se connecter ouvre vos clés, et votre navigateur s'en souvient
  un temps. Au niveau strict, votre connexion est redemandée à chaque restauration et à chaque protection. Le [modèle de
  sécurité](/guides/security-model#simple-or-strict) dit ce qu'un voleur pourrait faire à chacun.
- **L'historique dans le bucket.** Laissez des règles d'expiration du bucket supprimer les anciennes copies, et
  donnez à Pitrus des clés qui ne peuvent pas supprimer : Pitrus donne les règles et la politique d'accès des clés,
  vérifie ce que peut faire la clé du stockage de l'interface, et prévient sur chaque page tant que cette clé peut
  supprimer ou que le bucket ne garde pas de versions ; la clé propre à un agent n'est pas vérifiée. Une clé volée
  peut encore écrire par-dessus une copie : avec le versioning activé, le bucket garde la version précédente sept jours
  avec les règles que donne Pitrus, plus longtemps avec le verrouillage d'objets.
- **Rien n'est envoyé au projet.** Aucune télémétrie : Pitrus ne parle qu'à Dokploy, à vos bases, à votre bucket, à
  vos canaux d'alerte, à l'adresse du signe de vie et au registre public de son image. Il y cherche ses nouvelles
  versions, et n'envoie rien sur votre installation. `PITRUS_CHECK_UPDATES=false` l'empêche de le faire tout seul.

## Ce contre quoi Pitrus ne protège pas {#what-pitrus-does-not-protect-against}

Quiconque contrôle le serveur de l'interface, une clé Dokploy qui peut créer des services, un agent compromis, votre
propre navigateur, une clé maîtresse perdue : le
[modèle de sécurité](/guides/security-model#what-pitrus-does-not-protect-against) dit ce que chacun peut faire, et ce
qui le limite.

## Signaler une vulnérabilité {#report-a-vulnerability}

Signalez-la en privé, par le signalement privé de vulnérabilités de GitHub : le bouton **Report a vulnerability** de
l'onglet **Security** du [dépôt](repo:SECURITY.md). N'ouvrez pas d'issue, de pull request ni de discussion publique à
son sujet. Indiquez ce qu'un attaquant peut faire, les versions et les composants touchés, et les étapes pour la
reproduire.

Les vulnérabilités de Dokploy ou de PostgreSQL eux-mêmes se signalent à ces projets.

## Vérifier une version {#verify-a-release}

Les images de Pitrus sont construites par son workflow de publication seulement, signées avec cosign sous l'identité
de ce workflow, et accompagnées d'un SBOM et d'une attestation de provenance de build. La
[politique de sécurité](repo:SECURITY.md) donne les commandes qui vérifient une image avant de la lancer.
