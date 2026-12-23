---
sourceHash: 1695310dd17a33fd
aside: false
pageClass: wide-page
description: Pitrus junto a las copias de Dokploy, Databasus, pgBackRest, WAL-G y Barman, para las bases de datos PostgreSQL de Dokploy, cada respuesta con su fuente.
---

# Pitrus frente a otras herramientas {#pitrus-compared}

Cómo se compara Pitrus con las copias del propio Dokploy y con las herramientas de copia de PostgreSQL, en una base de
datos de Dokploy.

## De un vistazo {#at-a-glance}

<ComparisonTable />

## Cuál elegir {#which-one-to-choose}

### Pitrus {#pitrus}

**Elíjalo** para restaurar una base de datos PostgreSQL de Dokploy a un minuto, desde una interfaz, sin imagen que
construir y sin SSH.

**Sus límites**, hoy:

- Aún sin versión publicada: sin años de uso en producción.
- Sin copia ni restauración en paralelo, ni reanudación: una base de datos muy grande tarda más.
- Sin restauración en el mismo lugar: restaura junto a la original y luego traspasa.
- Sin restauración de una sola tabla: una restauración devuelve la base de datos entera.
- Al minuto: sin restauración a un segundo preciso, ni a una transacción.
- Sin restauración una vez perdido el servidor de la base de datos: las copias siguen íntegras en el bucket, pero
  esta versión restaura junto a la original, en su servidor.
- Solo PostgreSQL 15 a 19, sobre la imagen oficial de PostgreSQL o las imágenes PostGIS, pgvector y TimescaleDB
  construidas sobre ella.
- Las reglas de conexión propias de la base de datos (`pg_hba.conf`) dan paso a las de la imagen oficial de
  PostgreSQL.
- Solo Dokploy: cada versión de Pitrus se comprueba en [versiones de Dokploy](/guides/dokploy-versions) concretas; con
  una clave de Dokploy, advierte en cualquier otra.

### La pestaña Backups de Dokploy {#dokploys-backups-tab}

**Elíjala** cuando sea aceptable perder lo escrito desde el último volcado, o para MySQL, MariaDB o MongoDB. Está
integrada, y un volcado también se carga en una versión posterior de PostgreSQL. Consérvela junto a Pitrus: es una buena
segunda copia. ([backups](https://docs.dokploy.com/docs/core/databases/backups),
[restore](https://docs.dokploy.com/docs/core/databases/restore))

### Databasus {#databasus}

**Elíjala** para varios motores, para restauraciones de prueba regulares de sus copias, o fuera de Dokploy. Está en
el catálogo de Dokploy, y hace copias sin tocar la imagen. Su restauración a un momento preciso necesita PostgreSQL 17
o posterior, y se hace con un script que usted lanza en el servidor, siguiendo las instrucciones de su interfaz. Su
cifrado usa una sola clave, que tiene el servicio de copias.
([FAQ](https://databasus.com/faq/), [restore verification](https://databasus.com/restore-verification),
[encryption](https://github.com/databasus/databasus/blob/main/openspec/specs/backup-encryption/spec.md))

### pgBackRest {#pgbackrest}

**Elíjala** para bases de datos muy grandes, donde las restauraciones en paralelo y delta acortan la espera, o fuera de
Dokploy. ([user guide](https://pgbackrest.org/user-guide.html))

En Dokploy, hay que integrarla en la imagen de la base de datos, que Pitrus deja tal como está:

<SetupCompared />

Las plataformas de alojamiento que usan pgBackRest o WAL-G construyen sus propias imágenes. En Dokploy, la imagen es
suya.

### WAL-G {#wal-g}

**Elíjala** para varios motores, o a gran escala, desde la línea de comandos. También puede transmitir el registro
desde fuera de la base de datos.
([PostgreSQL](https://github.com/wal-g/wal-g/blob/master/docs/PostgreSQL.md))

### Barman {#barman}

**Elíjala** para un único servidor de copias al servicio de muchos servidores PostgreSQL. Su modo streaming sigue la
base de datos como una réplica, como hace Pitrus; una restauración escribe los archivos de una base de datos que usted
arranca después.
([architectures](https://docs.pgbarman.org/release/3.21.0/user_guide/architectures.html),
[recovery](https://docs.pgbarman.org/release/3.21.0/user_guide/recovery.html))
