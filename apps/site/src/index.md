---
layout: home
title: PostgreSQL point-in-time recovery for Dokploy
description: Pitrus restores the PostgreSQL databases of Dokploy to a precise minute, next to the original, from backups encrypted in your bucket. No image to build, no SSH.
hero:
  text: Restore a database to the minute
  tagline: Point-in-time recovery for the PostgreSQL databases of Dokploy. Nothing to build into the image, no SSH, and backups the server cannot open on its own.
---

## Restore in four steps

<RestoreCarousel />

## Why Pitrus

Dokploy's **Backups** tab takes a dump on a schedule, and a restore brings the database back to one of them: what was
written since is lost, with a nightly dump up to a day of orders or sign-ups. Pitrus keeps every change as it is
written, and restores the database as it was at the minute you choose.

<WhyPitrus />

## How it works

<HowItWorks />

[How Pitrus works](/how-it-works) follows a database from its protection to its restore.

## In figures

<HomeNumbers />

## What it does not do

- **No switchover on its own.** You check the restored database, then confirm by typing the original's name.
- **No restore of a single table.** A restore brings back the whole database, next to the original: copy the rows you
  need from it, or copy it all back, which replaces every database the original holds.
- **To the minute, not the second.** A restore reaches a whole minute: not a precise second, nor a transaction.
- **No restore after the loss of the database's server, in this version.** The backups stay whole in your bucket,
  but the interface restores a database next to its original:
  [when the server is gone](/guides/recover-the-tool#when-the-tool-was-on-the-same-server-as-the-databases).
- **No high availability.** A restore takes minutes, not seconds: it brings data back, it does not take over.
- **PostgreSQL 15 to 19, checked on Dokploy v0.31.13.** On another release of Dokploy, the backups go on, but a
  procedure, a restore included, may fail midway; with a Dokploy key, Pitrus warns of it.
- **One copy, in your bucket.** Losing the bucket or its account loses the backups: a second copy elsewhere, such as
  the dumps of Dokploy's **Backups** tab, guards against it.

The [comparison](/comparison) says when another tool fits better.

## Install

1. Create the service from the **Pitrus** template, from Dokploy's catalog once it lists it, or imported by hand, and
   serve it over HTTPS: Pitrus refuses plain HTTP.
2. Create the first account, with a passkey or a password, then enter the bucket of the backups and the key of Dokploy.
   Each step says what it is for.
3. Keep the rescue file away from the server. Then protect a database.

<BeforeRelease />

<HeroActions align="start" />

Pitrus is free software, under the Apache License 2.0. You can fund its maintenance: see [Support](/support).
