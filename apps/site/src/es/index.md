---
sourceHash: 26e8d8af3240dcf2
layout: home
title: Restauración a un momento dado de PostgreSQL para Dokploy
description: Pitrus restaura las bases PostgreSQL de Dokploy al minuto exacto, junto a la original, desde copias cifradas en su bucket. Sin imagen que construir, sin SSH.
hero:
  text: Restaure una base de datos al minuto exacto
  tagline: Restauración a un momento dado para las bases de datos PostgreSQL de Dokploy. Nada que construir en la imagen, sin SSH, y copias que el servidor no puede abrir por sí solo.
---

## Restaurar en cuatro pasos {#restore-in-four-steps}

<RestoreCarousel />

## Por qué Pitrus {#why-pitrus}

La pestaña **Backups** de Dokploy hace un volcado programado, y una restauración devuelve la base de datos a uno de
ellos: lo escrito después se pierde, y con un volcado nocturno puede ser hasta un día de pedidos o de altas. Pitrus
conserva cada cambio en el momento en que se escribe y restaura la base de datos tal como estaba en el minuto que usted
elija.

<WhyPitrus />

## Cómo funciona {#how-it-works}

<HowItWorks />

[Cómo funciona Pitrus](/how-it-works) sigue una base de datos desde su protección hasta su restauración.

## En cifras {#in-figures}

<HomeNumbers />

## Lo que no hace {#what-it-does-not-do}

- **No conmuta por sí solo.** Usted comprueba la base de datos restaurada y luego confirma escribiendo el nombre de la
  original.
- **No restaura una sola tabla.** Una restauración devuelve la base de datos entera, junto a la original: copie de ella
  las filas que necesite, o traspásela entera, lo que reemplaza todas las bases de datos que contiene la original.
- **Al minuto, no al segundo.** Una restauración llega a un minuto entero: no a un segundo preciso, ni a una
  transacción.
- **No restaura tras la pérdida del servidor de la base de datos, en esta versión.** Las copias siguen íntegras en su
  bucket, pero la interfaz restaura una base de datos junto a su original:
  [cuando el servidor ya no existe](/guides/recover-the-tool#when-the-tool-was-on-the-same-server-as-the-databases).
- **No ofrece alta disponibilidad.** Una restauración tarda minutos, no segundos: devuelve los datos, no toma el relevo.
- **PostgreSQL 15 a 19, comprobado en Dokploy v0.31.13.** En otra versión de Dokploy, las copias continúan, pero una
  operación, restauración incluida, puede fallar a medio camino; con una clave de Dokploy, Pitrus lo advierte.
- **Una sola copia, en su bucket.** Perder el bucket o su cuenta es perder las copias: una segunda copia en otro lugar,
  como los volcados de la pestaña **Backups** de Dokploy, protege contra ello.

La [comparativa](/comparison) indica cuándo conviene más otra herramienta.

## Instalación {#install}

1. Cree el servicio a partir de la plantilla **Pitrus**, desde el catálogo de Dokploy cuando la incluya, o importada a
   mano, y sírvalo por HTTPS: Pitrus rechaza el HTTP sin cifrar.
2. Cree la primera cuenta, con una llave de acceso o una contraseña, y luego indique el bucket de las copias y la clave
   de Dokploy. Cada paso dice para qué sirve.
3. Guarde el archivo de rescate lejos del servidor. Luego, proteja una base de datos.

<BeforeRelease />

<HeroActions align="start" />

Pitrus es software libre, bajo la Licencia Apache 2.0. Puede financiar su mantenimiento: consulte [Soporte](/support).
