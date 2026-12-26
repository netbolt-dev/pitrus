---
sourceHash: 43f242e962cc066d
---

# Recuperar Pitrus desde sus copias de seguridad de la herramienta {#recover-pitrus-from-its-tool-backups}

Cuando se pierde el servidor de la interfaz, las copias de las bases de datos se quedan en el bucket, y también las
copias de seguridad de la herramienta: copias de los datos propios de la interfaz, hechas cada día, después de cada
cambio y antes de cada actualización
([ADR 0032](../adr/0032-back-up-the-tool-data-signed-by-a-certified-interface-key.md)). Una nueva instalación lo
recupera todo con solo dos cosas: el archivo de rescate y el bucket.

Lo que contiene una copia de seguridad de la herramienta: las cuentas, sus llaves de acceso, sus contraseñas (nunca en
claro) y sus códigos de recuperación, las claves de cuenta y sus copias selladas, la clave maestra, la clave de la
plataforma y las claves de firma de los agentes selladas para los administradores, los ajustes (almacenamiento, canal de
alertas, acceso a la plataforma), el inventario de agentes y de bases de datos protegidas con la dirección de señal de
vida de cada agente, las operaciones y el punto en que está cada una, lo que la supervisión conserva entre dos rondas, y
el registro de auditoría.

Esta página cubre tres casos: un servidor perdido sin que nadie lo haya leído (un disco averiado, un servidor
eliminado), un servidor que otra persona puede haber leído (una intrusión), y la reversión de una actualización. Si el
servidor funciona y solo usted se ha quedado fuera, empiece por la sección siguiente: no hay que restaurar nada.

## Ya no puede iniciar sesión {#you-cannot-sign-in-any-more}

En la página de inicio de sesión, haga clic en **No consigo iniciar sesión**. Indica lo que pide cada pérdida:

| Ha perdido                                  | Necesita                                                               |
| ------------------------------------------- | ---------------------------------------------------------------------- |
| Su teléfono o su ordenador                  | Otro dispositivo que tenga su llave de acceso, o el archivo de rescate |
| Su contraseña                               | El archivo de rescate                                                  |
| El archivo de rescate                       | Su inicio de sesión habitual: cree un nuevo archivo en **Seguridad**   |
| Su inicio de sesión y el archivo de rescate | Otro administrador, que elimina su cuenta y vuelve a invitarle         |

Con el archivo de rescate:

1. Haga clic en **Usar mi archivo de rescate** y entregue el archivo. Se lee en su navegador: solo sus códigos van a
   Pitrus, nunca su clave. El primer código aún válido inicia su sesión, y queda usado.
2. **Elija su nuevo inicio de sesión**, en un plazo de 15 minutos: una llave de acceso o una contraseña. Mientras tanto,
   Pitrus no vuelve a pedir nada. La clave del archivo vuelve a abrir sus copias con él, y devuelve las claves de firma
   de los agentes.
3. **Ha recuperado el acceso** enumera lo que queda por hacer: quite la forma de entrar que perdió, ya que una llave de
   acceso sigue abriendo Pitrus a quien desbloquee el dispositivo; vuelva a crear la clave de API de Dokploy, que no
   está en el archivo; y cree un nuevo archivo de rescate si alguien pudo ver este.

Las copias nunca se detuvieron mientras tanto. Si solo tiene códigos, o un archivo impreso, haga clic en **Solo tengo
mis códigos, o un archivo impreso**: inician su sesión, y otro administrador, o la clave del archivo, vuelve a abrir las
copias.

## Antes de empezar: ¿alguien leyó el servidor perdido? {#before-you-start-was-the-lost-server-read}

Si otra persona puede haber leído el disco del servidor perdido, puede tener lo que sus datos de la herramienta
guardan en claro: la clave de acceso al almacenamiento, la dirección del canal de alertas y la clave con la que la
interfaz firma sus copias de seguridad. En ese caso, antes de la restauración:

1. **Cree una nueva clave de acceso al almacenamiento** en el proveedor, para el mismo bucket y el mismo prefijo, y
   **elimine la antigua**. La clave antigua puede escribir y eliminar en el bucket: mientras funcione, quien la tenga
   puede borrar lo que la restauración escribe allí, incluida la retirada de la interfaz perdida (consulte el paso 5).
2. **Cree una nueva dirección para el canal de alertas** (un nuevo webhook del chat, o una nueva dirección para las
   alertas JSON), y elimine la antigua: quien la tenga puede publicar alertas falsas, o leer lo que dicen las alertas
   si la dirección es suya.

La restauración recupera los ajustes de la copia de seguridad, y con ellos la clave antigua y la dirección antigua:
usted indica las nuevas una vez iniciada la sesión (consulte «Después de la restauración»).

## Nunca restaurar con el bucket de un servidor que sigue en marcha {#never-restore-against-the-bucket-of-a-server-still-running}

> [!CAUTION]
> Una restauración retira el servidor cuya copia de seguridad restaura, incluso uno que sigue en marcha: las copias de
> seguridad de la herramienta de ese servidor se detienen hasta que su nueva clave se certifique con la clave maestra.
> Detenga antes ese servidor, o restaure desde una copia de las copias de seguridad de la herramienta.

Una restauración retira la interfaz que hizo la copia de seguridad que restaura, tanto si ese servidor se perdió como si
no: el bucket no puede saberlo. Restaurar una copia de seguridad de un servidor que sigue en servicio, para ensayar este
procedimiento con el bucket real, o para trasladar Pitrus sin detener antes el servidor antiguo, retira ese servidor. Su
siguiente copia de seguridad encuentra la retirada: se crea una nueva clave de interfaz y sus copias de seguridad se
detienen, como cuando su clave nunca fue certificada, y se emite una alerta al cabo de quince minutos. Su vista general
ofrece entonces certificar la nueva clave con la clave maestra, lo que reanuda sus copias de seguridad.

- Para ensayar, duplique las copias de seguridad de la herramienta en otro prefijo, o en otro bucket, y restaure desde
  el duplicado.
- Para trasladar Pitrus, detenga el servidor antiguo en Dokploy antes de la restauración, y no lo vuelva a arrancar.

## Lo que necesita {#what-you-need}

- **El archivo de rescate**, `pitrus-rescue-<address>-<fingerprint>.txt`, descargado en la primera visita: contiene la
  clave maestra. Una instalación hecha con una versión anterior dio un archivo de la clave maestra,
  `pitrus-master-key-<address>-<fingerprint>.txt`, que sirve de la misma manera. Una clave maestra que Pitrus guardaba
  sellada está en los datos de la herramienta que se perdieron: sus copias selladas solo vuelven una vez hecha la
  restauración, así que se necesita el propio archivo para empezar.
- **El almacenamiento de las copias**: la dirección del servicio, la región, el bucket y el prefijo de la instalación,
  y una clave de acceso que pueda leer y enumerar ese prefijo, y escribir en él. Tras una intrusión, la nueva clave;
  si no, la clave de la instalación perdida, si sigue siendo válida.
- **Pitrus en la misma versión que el perdido, o en una posterior.** Una copia de seguridad de la herramienta hecha
  por una versión posterior se rechaza, y la pantalla lo indica; una versión posterior migra una copia de seguridad
  más antigua.
- **La misma dirección para la interfaz, si es posible**: el mismo `PITRUS_ORIGIN` (la dirección que abre el
  navegador) y el mismo `PITRUS_RP_ID` (el dominio al que están ligadas las llaves de acceso). Con la misma dirección,
  todos inician sesión como antes; con otra, las contraseñas siguen funcionando, y hay que volver a registrar cada llave
  de acceso (consulte más abajo).

## Los pasos {#the-steps}

1. **Instale Pitrus** desde su plantilla, como en [la instalación](install.md) (pasos 1 y 2), en un nuevo servidor o
   en un nuevo proyecto: sus datos en un volumen nuevo y vacío (`PITRUS_DATABASE` indica el archivo de los datos de la
   herramienta, en el volumen que monta la plantilla), el mismo `PITRUS_ORIGIN` y el mismo `PITRUS_RP_ID` que el
   perdido si es posible, y el nuevo token de instalación que genera la plantilla (`PITRUS_SETUP_TOKEN`). Las
   [variables de entorno](install.md#environment-variables-of-the-service) describen cada una. No cree la primera
   cuenta.
2. **Ábralo.** En una instalación sin cuenta, la primera página de la visita también ofrece recuperar un Pitrus que ya
   tenía: haga clic en **Ya tenía Pitrus, quiero recuperarlo**.
3. **Indique el token de instalación, el almacenamiento y la clave maestra.** La página deriva la clave de
   certificación de la clave maestra y envía al servidor solo esa clave pública; el servidor enumera las copias de
   seguridad de la herramienta que certificó la clave maestra. La clave maestra nunca sale de la página.
4. **Elija la copia de seguridad.** Se ofrecen las más recientes, de la más nueva a la más antigua, con la hora en que
   se hicieron, en la hora de su dispositivo, y la interfaz que las hizo: después de una primera restauración, el
   bucket contiene las copias de seguridad de varias. Una copia de seguridad hecha por una versión posterior de Pitrus aparece marcada, y la más reciente que esta versión puede leer se elige primero; las más antiguas están en **Una copia de seguridad más antigua**. Elija la más reciente, salvo que necesite el estado de un día anterior; tras una intrusión, elija
   la más reciente hecha antes de que se pudiera leer el servidor. Si la página indica que se
   rechazaron objetos, algunos objetos del bucket no superaron la verificación: nunca se ofrecen.
5. **Restaure.** La página abre la clave de esa copia de seguridad con la clave maestra, certifica la nueva clave de
   interfaz y firma la retirada de la interfaz que hizo la copia de seguridad, con la hora de esa copia. El servidor
   comprueba las tres cosas, descarga la copia de seguridad, comprueba su tamaño y su huella, la descifra, rechaza una
   de otra instalación o una que no pueda leer entera, lleva una más antigua a su propia versión y guarda la retirada en
   el bucket; luego reemplaza sus datos de la herramienta de una sola vez, conservando su propio registro de auditoría a
   continuación del de la copia de seguridad. Si algo de esto falla, no cambia nada. A partir de entonces, ninguna copia
   de seguridad que la interfaz antigua haga después de esa hora se ofrece para una restauración: la clave del servidor
   perdido puede estar en otras manos. Si ese servidor sigue en marcha, lo nota en su siguiente copia de seguridad y
   espera a que se certifique su nueva clave (consulte más arriba).
6. **Vuelva a iniciar sesión.** Se cerraron todas las sesiones.

## Después de la restauración {#after-the-restore}

- **Tras una intrusión, indique los nuevos secretos** de inmediato, en los ajustes: la nueva clave de acceso al
  almacenamiento y la nueva dirección del canal de alertas. Los ajustes volvieron con los antiguos, que ya no
  funcionan, o ya no deberían funcionar.
- **Tras una intrusión, cambie las contraseñas** y vuelva a configurar cada TOTP, en **Seguridad**: el disco perdido
  contiene lo que permite adivinar una contraseña, y la clave de cada TOTP. Las llaves de acceso no necesitan nada.
- **Ajustes.** El almacenamiento, el canal de alertas y el acceso a la plataforma vienen de la copia de seguridad, no
  de lo que usted escribió para encontrarla. Si el nuevo servidor llega al almacenamiento por otra dirección, cámbiela
  en los ajustes.
- **Copias de seguridad de la herramienta.** Continúan de inmediato, con una nueva clave de interfaz, junto a las
  copias de seguridad de la instalación perdida, que siguen siendo legibles hasta la copia de seguridad restaurada. La
  vista general muestra cuándo toca la siguiente.
- **Agentes y bases de datos.** El inventario vuelve con la copia de seguridad: la vista general muestra de nuevo los
  agentes y las bases de datos protegidas y, tras su primera comprobación del bucket, la ventana de restauración de cada
  base de datos, que el bucket conserva pase lo que pase con los servidores.
- **Operaciones.** Una operación que estaba en curso, en limpieza o esperando su acción en la copia de seguridad se
  muestra interrumpida, como tras un reinicio del servidor: ninguna ejecución del nuevo servidor la continúa. Su
  página ofrece reanudarla, con la clave de la plataforma y la clave de firma del agente entregadas de nuevo, o
  limpiarla; una que se estaba limpiando solo se puede limpiar. Cada paso comprueba primero lo que ya está hecho en la
  plataforma, así que una operación que avanzó más después de la copia de seguridad se reanuda a partir de lo que
  encuentra. Hasta que esté terminada o limpiada, no se planifica ninguna otra operación en su agente.

## Cuando la herramienta estaba en el mismo servidor que las bases de datos {#when-the-tool-was-on-the-same-server-as-the-databases}

La [arquitectura](../architecture.md) (sección 7) advierte de este caso: si el servidor de la interfaz era también el
servidor de las bases de datos, las bases de datos y sus agentes se perdieron con él. Después de la restauración:

- la vista general muestra sus agentes silenciosos, y alerta de ello, ya que ningún agente escribe ya;
- las ventanas de restauración de sus bases de datos siguen siendo legibles desde el bucket: sus copias están allí,
  hasta el último segmento que enviaron los agentes.

Recuperar esas bases de datos en otro servidor es una restauración de las propias bases de datos, no de la
herramienta, y este procedimiento no la cubre. La interfaz restaura una base de datos junto a su original, en el
servidor de la original ([restaurar una base de datos](restore.md)): sin ese servidor, no hay original junto a la que
restaurar. Las copias de una base de datos perdida se quedan íntegras en el bucket, legibles con la clave maestra.

## Revertir una actualización {#rolling-back-an-upgrade}

Antes de que una actualización cambie los datos de la herramienta, la nueva versión los conserva tal como estaban y
los guarda como una copia de seguridad de la herramienta con el esquema anterior, antes que ninguna otra. Para volver a
la versión anterior:

1. **Detenga Pitrus**, en Dokploy, y vuelva a poner su imagen en la versión anterior, en el archivo compose de su
   servicio: el mismo que cambia una [actualización desde la interfaz](install.md#update-pitrus).
2. **Dele unos datos de la herramienta vacíos**: una restauración solo se ejecuta en una instalación sin cuenta. En los
   ajustes del servicio en Dokploy, monte un volumen nuevo y vacío en la ruta a la que apunta `PITRUS_DATABASE`, y
   conserve el volumen antiguo hasta que termine la reversión.
3. **Arranque la versión anterior** y restaure, como se indica más arriba, la copia de seguridad hecha justo antes de
   la actualización: la más reciente hecha por la versión anterior, que la pantalla no marca como hecha por una versión
   posterior. Sin intrusión, no hay ningún secreto que cambiar.

Lo que se hizo entre la actualización y la reversión no está en esa copia de seguridad, como tras cualquier
restauración.

Los agentes no se tocan, y la versión anterior de Pitrus nunca ofrece devolver uno a una versión anterior. Un agente
[actualizado](install.md#update-the-agents) entretanto sigue en su versión nueva, hasta la próxima operación que cambie
sus bases de datos: la copia de seguridad indica su imagen anterior, que esa operación vuelve a desplegar.

> [!WARNING]
> Las versiones hasta la 1.1.0 solo conocen las llaves de acceso. Tras una reversión a una de ellas, las cuentas y las
> contraseñas creadas desde la actualización ya no están, porque la copia de seguridad es anterior a ellas: cada
> administrador inicia sesión con la llave de acceso que tenía antes. Antes de actualizar desde una de esas versiones,
> conserve esa llave de acceso hasta que sepa que no va a volver atrás.

## Lo que no vuelve tal como estaba {#what-does-not-come-back-as-it-was}

- **Sesiones**: todas cerradas. Todos vuelven a iniciar sesión.
- **Llaves de acceso, en otra dirección.** Una llave de acceso solo responde en el dominio para el que se registró
  (`PITRUS_RP_ID`). Si la interfaz responde ahora en otro, cada administrador:
  1. inicia sesión con su contraseña si tiene una, o recupera el acceso con el archivo de rescate o con sus códigos de
     recuperación, como se indica [más arriba](#you-cannot-sign-in-any-more);
  2. registra una nueva llave de acceso, y quita la anterior;
  3. si solo tiene códigos de recuperación, pide a otro administrador que vuelva a abrirle las copias, o entrega el
     archivo de rescate.
- **Lo que cambió después de la copia de seguridad.** Cada cambio va seguido de una copia de seguridad en un minuto
  aproximadamente, así que se pierde poco, pero lo que se hizo después de la copia de seguridad elegida no está: una
  contraseña cambiada desde entonces no abre nada (la anterior sí), un administrador invitado desde entonces tiene que
  ser invitado de nuevo, y un código de recuperación usado desde entonces vuelve a funcionar una vez.
- **Agentes instalados y bases de datos protegidas después de la copia de seguridad.** El inventario no los conoce, y la
  clave de firma de un agente así, sellada después de la copia de seguridad, se ha perdido: ningún administrador puede
  volver a desplegarlo. Sigue en marcha y escribiendo sus cadenas, que se quedan en el bucket, pero la interfaz ni lo
  muestra ni actúa sobre él. Elimine usted mismo su servicio en Dokploy (Pitrus nunca elimina lo que su inventario no
  conoce), y luego vuelva a proteger sus bases de datos desde la interfaz, que instala un nuevo agente en ese servidor.
- **Una operación que terminó después de la copia de seguridad** vuelve tal como estaba en la copia de seguridad:
  interrumpida, o aún sin ejecutar. Reanúdela: cada paso encuentra su trabajo hecho y pasa al siguiente.
- **Lo que solo existía en memoria**: la clave de API de la plataforma y las claves de firma entregadas para una
  operación, el paso del modo manual que esperaba su acción, y las confirmaciones de su inicio de sesión. Vuelva a
  entregar las claves para reanudar una operación.

## Leer una copia de seguridad de la herramienta a mano {#reading-a-tool-backup-by-hand}

Toda copia de seguridad de la herramienta se puede abrir sin Pitrus, con [age](https://age-encryption.org) 1.3 o
posterior y el archivo de rescate, que age lee tal como está, para inspeccionarla:

```sh
age --decrypt -i pitrus-rescue-<address>-<fingerprint>.txt -o backup-key.txt interface/<interface>/<backup>/key
age --decrypt -i backup-key.txt -o pitrus.sqlite interface/<interface>/<backup>/data
```

El resultado es el archivo SQLite de los datos de la herramienta, que cualquier SQLite puede leer. Contiene en claro la
clave secreta del almacenamiento y la dirección de las alertas: guárdelo donde se guardarían los propios datos de la
herramienta, y elimínelo después. Este método no comprueba ninguna firma: solo la restauración de Pitrus comprueba que
la copia de seguridad la hizo una interfaz certificada por la clave maestra, y no retirada antes de hacerla.

## Probado {#tested}

`pnpm --filter @pitrus/server test:integration` ejecuta toda la recuperación contra Garage en Docker: una instalación
hace la copia de seguridad de sus datos de la herramienta, la cadena de un agente se escribe en el bucket, se elimina
la carpeta de la instalación, y una nueva instalación en una carpeta vacía la restaura solo con la clave maestra y el
bucket, retira la interfaz antigua, inicia sesión con la misma llave de acceso, abre las mismas claves, vuelve a
encontrar la ventana de restauración de la cadena y vuelve a hacer copias de seguridad.
