---
sourceHash: f364eb584e3566cb
---

# Responder a una alerta {#respond-to-an-alert}

Pitrus solo alerta de los fallos: nunca envía un mensaje cuando todo va bien, ni un mensaje que anuncie el fin de un
fallo. Sus alertas van al canal de alertas de **Ajustes**
([instalación, paso 7](install.md#7-enter-an-alert-channel)).

Las envían dos partes, cada una sobre lo que ve. Cada agente alerta sobre sus bases de datos: su registro, sus copias y
sus envíos. La interfaz alerta sobre los agentes que ya no oye, sobre el bucket, sobre cómo ejecuta Dokploy las bases de
datos protegidas, y sobre sus propias copias de seguridad de la herramienta. Una tercera salvaguarda, la
[señal de vida](#the-heartbeat), le avisa cuando todo el servidor está caído, y Pitrus con él.

## Las alertas de un vistazo {#the-alerts-at-a-glance}

| Alerta                                          | Qué significa                                                                          | Lo primero que hacer                                                    |
| ----------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| [`database-unreachable`](#database-unreachable) | La base de datos no responde al agente.                                                | Compruebe que la base de datos se ejecuta en Dokploy.                   |
| [`capture-failing`](#capture-failing)           | El agente no puede seguir el registro de la base de datos.                             | Lea el log del agente en Dokploy.                                       |
| [`log-gap`](#log-gap)                           | El registro tiene un hueco: algunos minutos no se pueden restaurar.                    | Nada que reparar: el agente hace una copia completa.                    |
| [`log-lost`](#log-lost)                         | La base de datos descartó registro que guardaba para el agente.                        | Averigüe por qué el agente se retrasó.                                  |
| [`log-retained`](#log-retained)                 | La base de datos guarda más de 1 GiB de registro para el agente.                       | Compruebe los envíos, antes del límite de 2 GiB.                        |
| [`backup-failing`](#backup-failing)             | Una copia de la base de datos sigue fallando.                                          | Lea el log del agente en Dokploy.                                       |
| [`backup-overdue`](#backup-overdue)             | Ninguna copia completa ha terminado en el plazo que permite la planificación.          | Busque `backup-failing` y lea el log del agente.                        |
| [`upload-failing`](#upload-failing)             | Los envíos al almacenamiento siguen fallando.                                          | Compruebe el almacenamiento y la clave de almacenamiento del agente.    |
| [`upload-lag`](#upload-lag)                     | El registro lleva más de 15 minutos esperando a enviarse.                              | Compruebe el almacenamiento y el log del agente.                        |
| [`release-failing`](#release-failing)           | El agente no puede liberar una base de datos que ya no protege.                        | Compruebe que la base de datos se ejecuta y responde.                   |
| [`agent-silent`](#agent-silent)                 | Un agente lleva 15 minutos sin escribir su estado.                                     | Compruebe el servidor del agente y su servicio en Dokploy.              |
| [`repository-damaged`](#repository-damaged)     | La comprobación del bucket encontró objetos rechazados, ausentes o revertidos.         | Compruebe las reglas del bucket y quién puede escribir en él.           |
| [`restore-refused`](#restore-refused)           | Una restauración de la base de datos se rechazaría, tal como Dokploy la ejecuta ahora. | Deshaga el cambio de su imagen, de su arranque o de su red.             |
| [`tool-backup-failing`](#tool-backup-failing)   | Las copias de seguridad de los datos propios de Pitrus siguen fallando.                | Abra **Copias de seguridad de la herramienta** en la **Vista general**. |
| [`retention-mismatch`](#retention-mismatch)     | El bucket no conserva una base de datos durante la duración configurada para ella.     | Configure las reglas que da Pitrus, o lea por qué se detuvo.            |
| [Señal de vida](#the-heartbeat)                 | El agente dejó de llamar a su dirección de señal de vida.                              | Compruebe el servidor, en Dokploy o en su proveedor de alojamiento.     |

## Leer una alerta {#read-an-alert}

En Discord o en Slack, una alerta tiene tres líneas, en inglés sea cual sea el idioma de la interfaz: una frase que dice
qué falla, la que esta guía cita bajo cada alerta; dónde falla, una base de datos y su agente, un agente, la interfaz o
el repositorio; y luego el tipo de la alerta y su hora, en UTC. Por ejemplo:

```text
Pitrus: The database does not answer.
On database orders (<database>), of agent <agent>.
database-unreachable, 2026-12-23T08:15:00.000Z
```

Una alerta que envía el propio Pitrus también dice dónde está la base de datos en Dokploy, su proyecto y su entorno, una
vez que los ha leído: `On database orders (<database>), in Storefront / production, of agent <agent>.` Un agente no lo
sabe: cuando dos bases de datos tienen el mismo nombre, el identificador que da su alerta (`<database>`) es el que
muestra la dirección de la página **Restaurar** de la base de datos.

En JSON, lo mismo llega en campos: `kind`, `agent`, `database`, `databaseName`, `databasePlace`, `message` y `time`. El tipo nombra una
sección de esta guía. Una alerta nunca lleva un mensaje de error: el log del agente, o el de Pitrus, da más detalles.

Una alerta se envía una vez, y luego como mucho cada seis horas mientras dure su fallo. Un fallo que termina y vuelve a
producirse genera una nueva alerta. Un agente vuelve a enviar una alerta hasta que el canal la acepta, y guarda lo que
envió en su volumen: un reinicio ni repite una alerta ni la pierde.

> [!NOTE]
> Ningún mensaje dice que un fallo ha terminado. La **Vista general** muestra el estado actual: los fallos que
> encuentra la interfaz, en **Fallos**, y lo que publica el estado de cada agente (la ventana de restauración, la
> última copia completa, los envíos y el registro retenido), señalado cuando supera los umbrales del agente. Los
> fallos que encuentra un agente solo van al canal.

## Alertas del agente {#alerts-of-the-agent}

El agente alerta cuando un fallo ha durado cinco minutos. Alerta de inmediato para `log-gap`, `log-lost`,
`log-retained`, `upload-lag` y `backup-overdue`. Su log está en Dokploy, en el servicio del agente en el servidor de la
base de datos, con un nombre `pitrus-…`.

### `database-unreachable` {#database-unreachable}

«The database does not answer.» (La base de datos no responde.) El agente no puede conectarse a la base de datos.
Cuando el agente arranca, como tras un reinicio del servidor, primero espera diez minutos a sus bases de datos antes
de alertar.

- **Mientras tanto**: el agente no recoge el registro ni hace copias de la base de datos. Sigue intentándolo.
- **Compruebe**: en Dokploy, que el servicio de la base de datos se ejecuta, y lo que dicen sus logs. Compruebe que la
  base de datos sigue en la red de Dokploy: el agente llega a ella allí.
- **Termina**: cuando el agente vuelve a llegar a la base de datos.

### `capture-failing` {#capture-failing}

«The capture of the database's log keeps failing.» (La captura del registro de la base de datos sigue fallando.) La
base de datos responde, pero el agente no puede seguir su registro.

- **Mientras tanto**: la base de datos guarda su registro para el agente, hasta 2 GiB (consulte
  [`log-retained`](#log-retained)). La ventana de restauración se detiene en el último registro enviado.
- **Compruebe**: el log del agente, que dice qué falla. Compruebe que la base de datos sigue ejecutándose con los
  ajustes de arranque y las reglas de conexión que Pitrus añadió al protegerla (consulte
  [lo que hace la protección](protect.md#what-protecting-does-on-dokploy)).
- **Termina**: cuando la captura vuelve a funcionar.

### `log-gap` {#log-gap}

«The database's log has a gap: a restore cannot reach every moment until the next full backup.» (El registro de la base
de datos tiene un hueco: una restauración no puede alcanzar todos los momentos hasta la siguiente copia completa.) Una
parte del registro no enlaza con la parte anterior.

- **Mientras tanto**: el agente hace de inmediato una copia completa, que inicia una nueva cadena. La página
  **Restaurar** muestra el hueco: un minuto dentro de él no se puede restaurar.
- **Haga**: nada repara el hueco. Examine lo que le ocurrió a la base de datos en ese momento.
- **Termina**: cuando termina la copia completa.

### `log-lost` {#log-lost}

«The database dropped log it held for the agent: the chain is broken until the next full backup.» (La base de datos
descartó registro que guardaba para el agente: la cadena está rota hasta la siguiente copia completa.) La base de datos
guardó para el agente más registro del que permite su límite, 2 GiB, y descartó el excedente.

- **Mientras tanto**: el agente envía lo que aún tiene, vuelve a seguir el registro a partir de lo que la base de datos
  tiene ahora, y hace una copia completa. Los minutos intermedios no se pueden restaurar.
- **Haga**: averigüe por qué el agente se retrasó: estaba detenido ([`agent-silent`](#agent-silent)), sus envíos
  fallaron ([`upload-failing`](#upload-failing)), o la base de datos escribió registro más deprisa de lo que el agente
  lo enviaba.
- **Termina**: cuando termina la copia completa.

### `log-retained` {#log-retained}

«The database holds a large amount of log for the agent, close to its limit.» (La base de datos guarda mucho
registro para el agente, cerca de su límite.) La base de datos guarda más de 1 GiB de registro para el agente. La
**Vista general** también señala su **Registro retenido**.

> [!WARNING]
> La base de datos guarda como máximo 2 GiB de registro para el agente (`max_slot_wal_keep_size`, que la protección
> define). Pasado ese límite, la base de datos descarta el registro, y los minutos desde ese momento hasta la siguiente
> copia completa no se pueden restaurar ([`log-lost`](#log-lost)). Actúe antes.

- **Mientras tanto**: el registro ocupa espacio en disco en el servidor de la base de datos.
- **Compruebe**: los envíos del agente ([`upload-failing`](#upload-failing), [`upload-lag`](#upload-lag)), el
  almacenamiento y el log del agente. Una escritura grande, como un [traspaso](switch-over.md#copy-back), lo hace
  subir durante un tiempo.
- **Termina**: cuando la base de datos guarda menos de 1 GiB para el agente.

### `backup-failing` {#backup-failing}

«A backup of the database keeps failing.» (Una copia de la base de datos sigue fallando.) Una copia completa o
incremental falla una y otra vez.

- **Mientras tanto**: el agente lo vuelve a intentar. Si las copias completas siguen fallando, se produce
  [`backup-overdue`](#backup-overdue).
- **Compruebe**: el log del agente, que dice qué falla.
- **Termina**: cuando una copia tiene éxito.

### `backup-overdue` {#backup-overdue}

«No full backup of the database ended for longer than its schedule allows.» (Ninguna copia completa de la base de datos
ha terminado en el plazo que permite su planificación.) El agente hace una copia completa cada 7 días, y una copia
incremental cada día. Alerta cuando una copia completa lleva un día pendiente y ninguna ha terminado: 8 días después de
la última. La **Vista general** marca la **Copia completa** como atrasada.

- **Mientras tanto**: el registro se sigue enviando, y la ventana de restauración avanza. Una restauración tarda más:
  reproduce todo el registro escrito desde la última copia.
- **Compruebe**: busque alertas [`backup-failing`](#backup-failing) y lea el log del agente.
- **Termina**: cuando termina una copia completa.

### `upload-failing` {#upload-failing}

«Uploads to the storage keep failing: the backups fall behind.» (Los envíos al almacenamiento siguen fallando: las
copias se retrasan.) El agente no puede escribir en el bucket.

- **Mientras tanto**: el agente guarda en su volumen el registro que recibió, hasta 1 GiB, y luego deja de recibir más.
  La base de datos guarda el resto, hasta 2 GiB (consulte [`log-retained`](#log-retained)). La ventana de restauración
  se detiene en el último envío.
- **Compruebe**: que el almacenamiento responde desde el servidor de la base de datos, y que la clave del agente sigue
  funcionando en el proveedor. **Agentes** muestra qué **Clave de almacenamiento** usa cada agente: **La suya**, o
  **La de la interfaz**. Una nueva clave llega al agente en su siguiente operación, como indica la pantalla. Si Pitrus
  tampoco puede leer el almacenamiento, lo indica la parte superior de la **Vista general**.
- **Termina**: cuando los envíos tienen éxito.

### `upload-lag` {#upload-lag}

«The database's log waits too long to be uploaded: the restore window falls behind.» (El registro de la base de datos
espera demasiado para enviarse: la ventana de restauración se retrasa.) La parte más antigua del registro aún no
enviada lleva esperando más de 15 minutos. La **Vista general** muestra el retraso en **Envíos**, señalado con
**Envíos con retraso**. Una base de datos que espera su primera copia completa no la provoca.

- **Mientras tanto**: la ventana de restauración va por detrás de la base de datos.
- **Compruebe**: las alertas [`upload-failing`](#upload-failing), el almacenamiento y el log del agente.
- **Termina**: cuando el retraso baja de 15 minutos.

### `release-failing` {#release-failing}

«The agent cannot release what the abandoned database holds for it.» (El agente no puede liberar lo que la base de
datos abandonada guarda para él.) Una base de datos se desactivó, o se dejó tras una
[redirección](switch-over.md#repoint). El agente cerró sus cadenas, y ahora no consigue liberar lo que la base de
datos guarda para él: su registro, a través de un slot de replicación.

- **Mientras tanto**: el agente lo sigue intentando. La base de datos guarda su registro para el agente, hasta 2 GiB,
  y la operación que la dejó espera la liberación.
- **Compruebe**: en Dokploy, que la base de datos se ejecuta y responde.
- **Termina**: cuando el agente ha liberado la base de datos.

## Alertas de la interfaz {#alerts-of-the-interface}

La interfaz comprueba el bucket cada minuto (**Comprobar ahora** comprueba de inmediato), y envía ella misma sus
alertas. Necesitan que la interfaz esté en marcha: cuando su servidor está caído, solo avisa la
[señal de vida](#the-heartbeat).

### `agent-silent` {#agent-silent}

«The agent has not written its state for too long: it, its server or the storage may be down.» (El agente no ha
escrito su estado desde hace demasiado tiempo: él, su servidor o el almacenamiento pueden estar caídos.) El agente
escribe su estado cada minuto; Pitrus lo ha visto sin cambios durante 15 minutos, según su propio reloj. La **Vista
general** muestra el agente silencioso en **Fallos**, y la ventana de restauración de sus bases de datos se detiene.

- **Mientras tanto**: un agente detenido no recoge el registro ni hace copias. Sus bases de datos le guardan su
  registro, hasta 2 GiB cada una.
- **Compruebe**: en Dokploy, el servidor del agente, y luego el servicio del agente: si se ejecuta, y lo que dice su
  log. Un agente que se ejecuta pero no puede llegar al almacenamiento también está silencioso. Cuando el almacenamiento
  rechaza su estado, su log dice `The state could not be written`, y luego lo que respondió el proveedor. Un agente de
  una versión anterior a la de Pitrus puede haber escrito su estado sobre un único objeto, que un almacenamiento que
  limita las versiones de un objeto acaba rechazando: [actualícelo](install.md#update-the-agents). Si se acaba de
  [actualizar](install.md#update-the-agents), vuelva a su versión anterior desde la página de la actualización.
- **Termina**: cuando Pitrus lee un nuevo estado del agente.

### `repository-damaged` {#repository-damaged}

«The verification of the backups found objects refused, missing or rolled back.» (La verificación de las copias
encontró objetos rechazados, ausentes o revertidos.) Un objeto del bucket falta, no supera la verificación, o es una
versión más antigua de lo que Pitrus leyó antes.

- **Mientras tanto**: la ventana de restauración solo cuenta las cadenas cuyos objetos están todos presentes.
- **Compruebe**: el log de Pitrus en Dokploy, que nombra cada objeto y lo que le pasa, después de
  `The verification found:`. Luego, en **Ajustes**, **Almacenamiento**, **Protección del historial**: lo que puede hacer
  la clave de almacenamiento, el versionado del bucket, y **Lo que rompen las reglas del bucket** (una regla de ciclo de
  vida que elimina demasiado pronto, por ejemplo). Con el versionado activado, y una clave que no puede borrar
  versiones, un objeto eliminado se queda en el proveedor como versión anterior.
- **Haga**: si ni una regla ni una persona de su equipo lo explica, puede que otra persona tenga una clave de
  almacenamiento. Reemplace las claves en el proveedor, como tras una intrusión (consulte
  [recuperar Pitrus](recover-the-tool.md#before-you-start-was-the-lost-server-read)).
- **Termina**: cuando la comprobación ya no lo encuentra. El log indica entonces `No longer found:`, y el objeto.

### `restore-refused` {#restore-refused}

«The way the platform starts or runs the database would make a restore of it refuse.» (La forma en que la plataforma
arranca o ejecuta la base de datos haría que se rechazara su restauración.) Pitrus ya no puede leer cómo arranca
Dokploy la base de datos (su imagen, su comando de arranque, sus argumentos), o la base de datos ya no está en la red
de Dokploy. La **Vista general** muestra esa base de datos como **Restauración rechazada**, con el motivo.

Pitrus solo lo comprueba con una clave de Dokploy: al final de cada operación ejecutada, para cada base de datos
protegida. En modo manual, nunca lo comprueba.

- **Mientras tanto**: las copias continúan. Una restauración de esa base de datos se rechazaría.
- **Haga**: deshaga el cambio hecho en Dokploy. Ejecute la base de datos sobre una imagen que Pitrus restaure
  (consulte [proteger una base de datos](protect.md)), devuélvale su comando y sus argumentos de arranque, o vuelva a
  ponerla en la red de Dokploy.
- **Termina**: en la siguiente comprobación que encuentre posible una restauración, tras la siguiente operación
  ejecutada con una clave.

### `tool-backup-failing` {#tool-backup-failing}

«The backups of the interface's own data keep failing: it could not be set up again from them.» (Las copias de
seguridad de los datos propios de la interfaz siguen fallando: no se podría volver a instalar a partir de ellas.) Las
copias de seguridad de la herramienta llevan 15 minutos fallando, o esta instalación no está certificada por la clave
maestra. La alerta no nombra ninguna base de datos: indica «On the interface» (en la interfaz).

- **Mientras tanto**: las bases de datos siguen protegidas. Pero [recuperar Pitrus](recover-the-tool.md) partiría de
  una copia de seguridad de la herramienta más antigua.
- **Compruebe**: en la **Vista general**, **Copias de seguridad de la herramienta** dice por qué: no se puede llegar
  al almacenamiento, el almacenamiento rechazó la copia (compruebe los permisos de la clave de acceso), o la
  instalación no está certificada (**Certificar con la clave maestra**). **Hacer una copia ahora** lo vuelve a
  intentar de inmediato.
- **Termina**: cuando una copia de seguridad de la herramienta tiene éxito.

### `retention-mismatch` {#retention-mismatch}

«The storage does not keep the database's backups for the duration set for it: its rules, or a deletion, need
attention.» (El almacenamiento no conserva las copias de la base de datos durante la duración configurada para ella: sus
reglas, o una eliminación, requieren su atención.) Solo afecta a una base de datos con
[una duración conservada propia](protect.md#keep-a-database-for-less), 24 horas después de que empiece la diferencia.

- **Mientras tanto**: las copias continúan. Pero lo que se borra de la base de datos puede seguir en sus copias de
  seguridad más tiempo del que dice Pitrus o, con reglas demasiado cortas, se pueden restaurar menos minutos.
- **Compruebe**: **Ajustes**, **Protección del historial** dice qué ocurre. Reglas ausentes, demasiado largas o demasiado
  cortas: abra **Reglas de ciclo de vida que configurar en el bucket** y vuelva a configurarlas todas en el proveedor.
  Copias más antiguas de lo que permiten las reglas: mire su etiqueta `pitrus-place` en el bucket, ya que una regla por
  etiqueta nunca elimina un objeto que no la tiene. Una eliminación de Pitrus que se detuvo: la misma sección dice por
  qué.
- **Termina**: Pitrus vuelve a leer las reglas en la hora siguiente, o de inmediato con **Comprobar ahora**.

## La señal de vida {#the-heartbeat}

Cada alerta anterior necesita un programa en marcha: el agente, o la interfaz. Cuando todo el servidor se detiene, y la
interfaz con él, nadie envía nada. La señal de vida cubre ese caso.

> [!IMPORTANT]
> Dé a cada agente una dirección de señal de vida. Es el único aviso cuando el servidor de la interfaz está caído.

La dirección de señal de vida es una dirección https de un servicio de supervisión, del tipo Healthchecks. El agente la
llama después de cada estado que escribe, una vez por minuto. El servicio le avisa cuando las llamadas se detienen,
incluso cuando el servidor está caído.

1. En el servicio de supervisión, cree una comprobación que espere una llamada cada minuto, con un periodo de gracia de
   unos minutos, para que un nuevo despliegue del agente no provoque un aviso.
2. En Pitrus, indique su dirección en **Dirección de señal de vida**: en **Opciones del agente** al proteger la primera base de datos de un servidor (consulte
   [proteger una base de datos](protect.md#3-look-at-the-agent-of-the-server)), o más adelante en **Agentes**, en el
   menú **Más acciones** del agente. La dirección es un secreto: Pitrus nunca la vuelve a mostrar.
3. El agente recibe la dirección en su siguiente operación, como indica la pantalla, por ejemplo la siguiente protección
   de una base de datos de su servidor.

Cada agente tiene su propia dirección, para que un agente silencioso no quede oculto por otro que sigue llamando.

Cuando el servicio avise, compruebe el servidor en Dokploy, o en su proveedor de alojamiento si Dokploy no responde,
y luego el servicio del agente.
