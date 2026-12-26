---
sourceHash: 26e8d8af3240dcf2
layout: home
title: Restauration PostgreSQL à la minute pour Dokploy
description: Pitrus restaure une base PostgreSQL de Dokploy à la minute, à côté de l'originale, depuis des copies chiffrées de votre bucket. Sans image à construire ni SSH.
hero:
  text: Restaurez une base à la minute près
  tagline: La restauration à une minute précise pour les bases PostgreSQL de Dokploy. Rien à construire dans l'image, pas de SSH, et des sauvegardes que le serveur ne peut pas ouvrir seul.
---

## Restaurer en quatre étapes {#restore-in-four-steps}

<RestoreCarousel />

## Pourquoi Pitrus {#why-pitrus}

L'onglet **Backups** de Dokploy prend un dump selon un planning, et une restauration ramène la base à l'un d'eux : ce
qui a été écrit depuis est perdu, jusqu'à une journée de commandes ou d'inscriptions avec un dump chaque nuit. Pitrus
garde chaque changement au moment où il est écrit, et restaure la base telle qu'elle était à la minute que vous
choisissez.

<WhyPitrus />

## Le fonctionnement {#how-it-works}

<HowItWorks />

[Le fonctionnement de Pitrus](/how-it-works) suit une base de sa protection à sa restauration.

## En chiffres {#in-figures}

<HomeNumbers />

## Ce qu'il ne fait pas {#what-it-does-not-do}

- **Pas de bascule sans vous.** Vous vérifiez la base restaurée, puis confirmez en tapant le nom de l'originale.
- **Pas de restauration d'une seule table.** Une restauration ramène toute la base, à côté de l'originale : copiez-en
  les lignes dont vous avez besoin, ou recopiez-la tout entière, ce qui remplace chacune des bases que contient
  l'originale.
- **À la minute, pas à la seconde.** Une restauration atteint une minute entière : pas une seconde précise, ni une
  transaction.
- **Pas de restauration après la perte du serveur de la base, dans cette version.** Les sauvegardes restent entières
  dans votre bucket, mais l'interface restaure une base à côté de son originale :
  [quand le serveur a disparu](/guides/recover-the-tool#when-the-tool-was-on-the-same-server-as-the-databases).
- **Pas de haute disponibilité.** Une restauration prend des minutes, pas des secondes : elle ramène des données,
  elle ne prend pas le relais.
- **PostgreSQL 15 à 19, vérifié sur Dokploy v0.31.13.** Sur une autre version de Dokploy, les sauvegardes continuent,
  mais un geste, une restauration comprise, peut échouer en cours de route ; avec une clé Dokploy, Pitrus le signale.
- **Une seule copie, dans votre bucket.** Perdre le bucket ou son compte, c'est perdre les sauvegardes : une seconde
  copie ailleurs, comme les dumps de l'onglet **Backups** de Dokploy, vous en protège.

La [comparaison](/comparison) dit quand un autre outil convient mieux.

## Installer {#install}

1. Créez le service depuis le modèle **Pitrus**, pris dans le catalogue de Dokploy dès qu'il y figure, ou importé à
   la main, et servez-le en HTTPS : Pitrus refuse le HTTP en clair.
2. Créez le premier compte, avec une passkey ou un mot de passe, puis saisissez le bucket des copies et la clé de
   Dokploy. Chaque étape dit à quoi elle sert.
3. Rangez le fichier de secours loin du serveur. Puis protégez une base.

<BeforeRelease />

<HeroActions align="start" />

Pitrus est un logiciel libre, sous licence Apache 2.0. Vous pouvez financer sa maintenance : voir [Support](/support).
