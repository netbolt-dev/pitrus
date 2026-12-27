---
sourceHash: a3477521af14cf6e
description: Cómo Pitrus protege una base de datos PostgreSQL de Dokploy, la copia en su bucket, la restaura a un minuto junto a la original, y lo que cuesta a su servidor.
outline: 2
---

# Cómo funciona Pitrus {#how-pitrus-works}

Pitrus sigue cada base de datos como una réplica, guarda sus cambios cifrados en su bucket y la restaura a un minuto
junto a la original. La [arquitectura](repo:docs/architecture.md) da cada regla, y los
[registros de decisiones](repo:docs/adr), sus motivos.

<HowItWorks />

## Las piezas {#the-pieces}

| Pieza        | Qué es                                                                | Qué guarda                                                                                          |
| ------------ | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| La interfaz  | La aplicación web, instalada desde su plantilla                       | Cuentas, claves selladas, la clave del bucket, ajustes, registro de auditoría                       |
| El agente    | Un servicio de Dokploy por servidor con bases de datos protegidas     | Claves públicas, su clave de firma, una clave del bucket, una cuenta de replicación. Ningún puerto. |
| Los trabajos | Servicios efímeros de Dokploy, una tarea cada uno, y luego eliminados | Lo que su tarea necesita, mientras dura                                                             |
| Su bucket    | Cualquier bucket compatible con S3, con el versionado activado        | Las copias y el registro, cifrados; sus índices firmados, en claro                                  |

Pitrus controla Dokploy a través de su API, de una de las tres maneras que usted elige en sus ajustes:

- **Clave sellada**: la clave de API de una cuenta propia de Pitrus en Dokploy, sellada en su navegador y abierta con
  sus claves durante una operación.
- **Clave desechable**: una clave que usted crea con una caducidad para una operación, y que pega en ese momento.
  Pitrus nunca la guarda.
- **A mano**: ninguna clave. Pitrus muestra cada paso, usted lo aplica en Dokploy, y Pitrus sigue el avance.

Las copias y la supervisión no necesitan ninguna clave: solo la necesitan las operaciones que modifican Dokploy, como
proteger una base de datos, restaurarla, conmutar y descartar una base de datos restaurada.

## Proteger una base de datos {#protecting-a-database}

PostgreSQL ya transmite sus cambios a las réplicas. Pitrus se sirve de ello, así que la imagen se queda tal como está:
la imagen oficial de PostgreSQL, o la imagen PostGIS, pgvector o TimescaleDB de Docker Hub, construida sobre ella. Las
pruebas restauran PostGIS, pgvector y TimescaleDB sobre PostgreSQL 17: sus extensiones y sus índices, y las hipertablas
de TimescaleDB, comprimidas o no, sus agregados continuos y sus tareas programadas. Pitrus hace copias de una base de
datos sobre cualquier otra imagen, incluida una propia construida sobre la imagen oficial, pero advierte de que no puede
restaurarla: la [guía](/guides/protect) enumera las imágenes.

A través de la API de Dokploy, Pitrus:

1. instala el agente del servidor, si aún no hay ninguno;
2. permite seguir la base de datos como una réplica: argumentos de arranque, y un archivo de reglas de conexión que
   reemplaza las propias de la base de datos por las de la imagen oficial de PostgreSQL;
3. reinicia la base de datos, una vez que usted lo acepta;
4. crea una cuenta limitada a la replicación;
5. añade la base de datos al agente.

<InterfaceScreen name="protect" />

Sus aplicaciones conservan sus cadenas de conexión. Una base de datos con reglas de conexión propias (`pg_hba.conf`)
las pierde: revíselas antes de protegerla.

## Copias continuas {#continuous-backups}

- **El registro**: cada cambio, transmitido con `pg_receivewal` a través de un slot de replicación. Mientras el agente
  está detenido o retrasado, la base de datos le guarda el registro, hasta 2 GiB (`max_slot_wal_keep_size`); Pitrus
  [alerta](/guides/alerts#log-retained) a partir de 1 GiB. Pasado el límite, la base de datos descarta el registro: los
  minutos desde ese momento hasta la siguiente copia completa, que el agente hace entonces, no se pueden restaurar.
- **Copias completas**: `pg_basebackup` una vez por semana, con una copia incremental cada día a partir de
  PostgreSQL 17.

Cada copia completa inicia una **cadena**: la copia, y luego el registro y las copias incrementales que la siguen. El
agente cifra cada objeto con [age](https://age-encryption.org) antes de que salga del servidor, y luego firma el índice
de cada cadena: el tamaño y la huella de cada objeto. Pitrus rechaza todo objeto que el índice no incluya o que no
coincida con él.

La **ventana de restauración** va desde la primera copia completa hasta el último cambio enviado, con alrededor de un
minuto de retraso respecto a la base de datos mientras esta escribe.

## Restaurar {#restoring}

<RestoreSteps />

Por dentro:

1. Su navegador abre, con la clave maestra, las claves que necesita la restauración, solo durante la restauración.
2. Pitrus crea una nueva base de datos en Dokploy: en el servidor de la original, con su imagen, todavía sin arrancar.
3. Un trabajo descarga las copias y el registro, comprueba cada uno con el índice firmado, los descifra y llena el
   volumen.
4. PostgreSQL reproduce el registro hasta su minuto, y luego se abre.

<InterfaceScreen name="procedure" />

## Conmutar {#switching-over}

Nunca automática, siempre tras una confirmación escrita:

- **Traspasar a la original** (la opción predeterminada). Pitrus muestra primero lo que el traspaso eliminaría, y los
  clientes conectados a la original. Usted los detiene, Pitrus traspasa, usted los vuelve a arrancar. El traspaso
  reemplaza todas las bases de datos de la instancia de la original.
- **Redirigir sus aplicaciones a la base de datos restaurada.** Usted cambia sus ajustes en Dokploy; Pitrus protege la
  base de datos restaurada a partir de entonces.

<InterfaceScreen name="check" />

Pitrus nunca toca sus aplicaciones: le indica cuándo detenerlas, modificarlas y volver a arrancarlas.

## Supervisión {#monitoring}

Pitrus solo alerta de los fallos: una copia completa que falla o se atrasa, registro en espera de envío, una base de
datos inaccesible, un agente silencioso, objetos que faltan o se rechazan. Cada alerta se envía una vez, y luego como
mucho cada seis horas, a Discord, a Slack o a un webhook propio. Los agentes también pueden llamar a una dirección de
señal de vida, en un servicio de supervisión suyo, que le avisa cuando las llamadas se detienen: incluso si todo el
servidor está caído, y Pitrus con él. [Responder a una alerta](/guides/alerts) explica lo que significa cada una y qué
hacer.

## Lo que pasa por Dokploy {#what-goes-through-dokploy}

Todo lo que crea Pitrus es un servicio de Dokploy, con el nombre `pitrus-…`: el agente, los trabajos, las bases de
datos restauradas. Sin SSH, sin `docker.sock`, nada puesto a mano en el servidor. El agente informa a través del
bucket, así que sigue haciendo copias mientras la interfaz está detenida.

## Antes de confiar en él {#before-you-trust-it}

### ¿Cuántos datos puedo perder? {#how-much-data-can-i-lose}

Lo escrito en los últimos uno o dos minutos, mientras el agente lo envía. Si los envíos se detienen, la ventana se
detiene en el último envío, y Pitrus alerta a partir de 15 minutos de retraso; entretanto, el agente guarda alrededor
de 1 GiB de registro por base de datos, y luego la base de datos hasta 2 GiB más. Si se pierde el servidor de la base de
datos, lo que no se envió se pierde con él.

### ¿Y si se pierde el servidor de la base de datos? {#what-if-the-databases-server-is-lost}

Las copias siguen íntegras en su bucket, hasta el último cambio que el agente envió. Pero esta versión restaura una
base de datos junto a su original, en el servidor de la original: no reconstruye en otro lugar las bases de datos de
un servidor perdido, y ninguna guía lo hace todavía a mano.
[Cuando el servidor ya no existe](/guides/recover-the-tool#when-the-tool-was-on-the-same-server-as-the-databases)
indica lo que sigue en el bucket.

### ¿Puedo leer mis copias sin Pitrus? {#can-i-read-my-backups-without-pitrus}

Sí, a mano. Las copias son archivos age: una persona que tenga la clave maestra abre la clave de cada cadena solo con la
herramienta [age](https://age-encryption.org), versión 1.3 o posterior, y luego los objetos de la cadena con esa
clave. La organización del bucket y de los índices está descrita en el
[formato del repositorio](repo:docs/adr/0008-repository-format.md). Ninguna guía explica todavía cómo restaurar a
mano a partir de ellos: requiere conocer bien la recuperación propia de PostgreSQL.

### ¿Cuánto tarda una restauración y cuánto disco ocupa? {#how-long-does-a-restore-take-and-how-much-disk}

Depende del tamaño de la base de datos y del registro que reproducir desde la última copia: hasta un día de registro a
partir de PostgreSQL 17, hasta una semana en las versiones 15 y 16. En los ensayos, una base de datos pequeña se
restauró en 60 a 74 segundos, y una de 10,8 GB, restaurada a un minuto, en 10 a 20 minutos, más cuanto más registro
había que reproducir; el disco usado creció unos 15 GB durante la restauración. La base de datos restaurada es una
copia completa, una segunda instancia en el servidor de la original: prevea el disco y la memoria para ella.

Una restauración deja sus aplicaciones en marcha; conmutar las detiene. Un traspaso de esa base de datos de 10,8 GB
tardó de 14 a 24 minutos con ellas detenidas; una redirección las detiene mientras la base de datos restaurada se
reinicia y usted cambia sus ajustes.

### ¿Qué le cuesta a mi base de datos? {#what-does-it-cost-my-database}

- Un reinicio, cuando usted la protege.
- Dos conexiones de replicación (`max_wal_senders`, 10 por defecto), tres durante una copia completa, y un slot, que
  guarda el registro mientras el agente está retrasado, hasta 2 GiB.
- Una copia completa por semana lee toda la base de datos; a partir de PostgreSQL 17, una copia incremental cada día lee
  menos. Esta versión no permite ajustar la planificación.
- El agente cifra en el servidor: en un servidor de prueba de cuatro núcleos, unos 11 segundos de procesador por GiB, a
  unos 100 MB/s.
- Alrededor de 1 GiB de registro por base de datos en el volumen del agente, mientras sus envíos fallan.

### ¿Cómo sé que una copia se podrá restaurar? {#how-do-i-know-a-backup-will-restore}

Mientras la interfaz está en marcha, Pitrus comprueba cada minuto que cada objeto que enumeran los índices firmados
sigue en su bucket, y alerta si falta alguno o si un índice se ha revertido. Un objeto modificado solo se detecta cuando
una restauración lo lee, y entonces lo rechaza. Pitrus no restaura sus copias por sí solo para probarlas: restaure una
de vez en cuando, junto a la original, y descártela ([practicar una restauración](/guides/restore#practise-a-restore)).

### ¿Qué proveedores S3 funcionan? {#which-s3-providers-work}

Cualquier bucket compatible con S3 con el versionado activado. Para que el bucket elimine las copias antiguas, la
opción recomendada, sus reglas de ciclo de vida deben seleccionar los objetos por etiqueta. Las pruebas del adaptador
se ejecutan contra Garage y SeaweedFS en Docker (los ajustes del bucket solo contra SeaweedFS: Garage no tiene
versionado), y los ensayos contra un servicio S3 alojado.

### ¿Envía Pitrus algo a su proyecto? {#does-pitrus-send-anything-to-its-project}

No. Sin telemetría: la interfaz se comunica con Dokploy, con su bucket, con sus canales de alertas y con el registro
público de su imagen, y el agente con sus bases de datos, con su bucket, con sus canales de alertas y con la dirección
de la señal de vida. La interfaz busca sus versiones nuevas en ese registro, y no envía nada sobre su instalación.
`PITRUS_CHECK_UPDATES=false` impide que lo haga por sí sola.

### ¿Cómo se prueba una versión? {#how-is-a-release-tested}

Antes de una publicación que cambia aquello por lo que pasa una copia o una restauración, un ensayo ejecuta los
recorridos del usuario en un Dokploy de prueba: Pitrus instalado desde su plantilla, las cinco versiones de PostgreSQL
protegidas, cada una restaurada a un minuto y con sus filas contadas. Las conmutaciones, una alerta y la vuelta con el
archivo de rescate se ensayan cuando una publicación las cambia
([ADR 0041](repo:docs/adr/0041-prove-each-release-by-the-user-journeys-on-a-test-dokploy.md)). Tres ensayos siguen
pendientes: un reinicio de todo el servidor, con sus bases de datos y su agente; las llaves de acceso fuera de Chromium
(Safari, Firefox, teléfonos); y las reglas de ciclo de vida de la guía, en un bucket alojado.
