---
sourceHash: 0640d6159e184807
---

# Instalar Pitrus {#install-pitrus}

Esta guía instala Pitrus en Dokploy y lo prepara para proteger bases de datos: la interfaz, su primera cuenta, el
archivo de rescate, y luego una sola página de ajustes: el acceso a Dokploy, el almacenamiento de las copias, el canal
de alertas y la frecuencia con la que Pitrus pide sus claves. Después, [proteja una base de datos](protect.md).

Pitrus instala solo la interfaz. El agente de cada servidor se instala más adelante, desde la interfaz, cuando usted
protege la primera base de datos de ese servidor. Pitrus nunca toca sus aplicaciones y no instala nada a mano en un
servidor: todo lo que crea es un servicio de Dokploy, con un nombre `pitrus-…`, que usted puede ver en Dokploy.

## De un vistazo {#at-a-glance}

Necesita Dokploy en una versión compatible, un nombre de dominio servido por HTTPS, un bucket compatible con S3 con el
versionado activado, un dispositivo con una llave de acceso y un lugar seguro para el archivo de rescate: consulte [lo
que necesita](#what-you-need). Después:

1. [Cree el servicio](#1-create-the-service-from-the-template) a partir de la plantilla **Pitrus**, y despliéguelo.
2. [Sírvalo por HTTPS](#2-serve-it-over-https) en su dominio, y defina `PITRUS_ORIGIN` con esa dirección.
3. [Cree la primera cuenta](#3-create-the-first-account) con una llave de acceso, y conserve el archivo de rescate.
4. En la página **Sus ajustes**, indique [la clave de Dokploy](#4-choose-how-pitrus-reaches-dokploy),
   [el almacenamiento de las copias](#5-enter-the-storage-of-the-backups) y
   [un canal de alertas](#6-enter-an-alert-channel) si tiene uno, y elija
   [con qué frecuencia pide Pitrus sus claves](#7-choose-how-often-pitrus-asks-for-your-keys). Una sola llave de acceso
   lo guarda todo.
5. [Proteja una base de datos](protect.md).

Las [variables de entorno](#environment-variables-of-the-service) del servicio se enumeran al final.

## Lo que necesita {#what-you-need}

- **Dokploy**, en una versión que Pitrus admita: consulte las [versiones de Dokploy compatibles](dokploy-versions.md).
- **Un nombre de dominio** para la interfaz, que apunte al servidor de Dokploy y se sirva por HTTPS. Usted inicia
  sesión en Pitrus con llaves de acceso, que solo funcionan por HTTPS y con un nombre de dominio, nunca con una
  dirección IP. Conserve esa dirección después: las llaves de acceso están ligadas a ella.
- **Un bucket compatible con S3** para las copias, con el versionado activado, y una clave de acceso para él (consulte
  [el almacenamiento](#5-enter-the-storage-of-the-backups)). Mantenga el bucket lejos de los servidores cuyas bases de
  datos protege Pitrus.
- **Un dispositivo con una llave de acceso**: un teléfono, una llave de seguridad o un gestor de contraseñas que
  guarde llaves de acceso.
- **Un lugar seguro para el archivo de rescate**, lejos del servidor de Dokploy: un gestor de contraseñas, un disco sin
  conexión o una copia impresa en una caja fuerte. Contiene la clave maestra, sin la cual nadie puede leer ninguna copia
  una vez perdido el servidor, ni siquiera usted.

## 1. Crear el servicio desde la plantilla {#1-create-the-service-from-the-template}

En Dokploy, en el proyecto y el entorno que usted elija, cree un servicio a partir de la plantilla **Pitrus** del
catálogo y despliéguelo.

La plantilla crea un servicio compose, `pitrus`, con:

- la imagen de la interfaz, en la versión de la plantilla;
- un volumen con nombre, `pitrus-data`, montado en `/var/lib/pitrus`: los datos de la herramienta, la base de datos
  propia de Pitrus (cuentas, claves selladas, ajustes, el inventario de agentes y bases de datos, el registro de
  auditoría);
- un dominio generado por Dokploy, en `sslip.io`, dirigido al puerto 3000;
- dos variables en su pestaña **Environment**: `PITRUS_ORIGIN`, la dirección que abren los usuarios (con el valor del
  dominio generado, en HTTP), y un token de instalación aleatorio, `PITRUS_SETUP_TOKEN`;
- en el propio archivo compose, `PITRUS_TRUST_PROXY=dokploy-traefik`, para que solo el proxy de Dokploy pueda indicar
  la dirección de un cliente. Déjelo como está.

Las [variables de entorno](#environment-variables-of-the-service), al final de esta guía, describen cada una de ellas.

Mientras el catálogo no la incluya, o sin el catálogo, la misma plantilla se puede importar a mano, desde los archivos
de [`catalog/dokploy/blueprints/pitrus`](../../catalog/dokploy/blueprints/pitrus):

1. Cree un servicio compose vacío (de tipo Docker Compose) en el proyecto y el entorno que usted elija.
2. Importe en él la plantilla, mediante la ruta `compose.import` de la API de Dokploy. La ruta recibe dos campos:
   `composeId`, el identificador del servicio, con el que termina la dirección de su página en Dokploy
   (`…/services/compose/<composeId>`), y `base64`, el Base64 de este objeto JSON, con los dos archivos tal como están:

   ```json
   {
     "compose": "<the text of docker-compose.yml>",
     "config": "<the text of template.toml>"
   }
   ```

   Por ejemplo, con `jq` y `curl`, desde la carpeta de la plantilla, con una clave de API de su cuenta de Dokploy en
   `DOKPLOY_API_KEY`, el identificador del servicio y la dirección de su panel:

   ```sh
   jq --null-input --rawfile compose docker-compose.yml --rawfile config template.toml \
     '{compose: $compose, config: $config}' | base64 | tr -d '\n' > template.b64
   jq --null-input --arg composeId "<the composeId of the service>" --rawfile base64 template.b64 \
     '{composeId: $composeId, base64: $base64}' |
     curl --fail --request POST --header "x-api-key: $DOKPLOY_API_KEY" \
       --header "content-type: application/json" --data @- \
       https://dokploy.example.com/api/compose.import
   ```

   La importación escribe el archivo compose y el entorno del servicio, genera el token de instalación y añade el
   dominio.

3. Despliegue el servicio. El despliegue tarda uno o dos minutos; ha terminado cuando la pestaña **Deployments** del
   servicio muestra el último despliegue completado y el dominio responde.

## 2. Servirlo por HTTPS {#2-serve-it-over-https}

Abra el dominio generado. Pitrus no arranca en él, y su página, **Pitrus no puede arrancar**, explica por qué: las
llaves de acceso necesitan HTTPS, y el dominio generado se sirve por HTTP sin cifrar. Haga lo que indica la página.

> [!WARNING]
> Las llaves de acceso que cree a continuación están ligadas al nombre de dominio en el que se sirve Pitrus. Elija ese
> nombre ahora, y consérvelo: cambiarlo más adelante obliga a iniciar sesión con códigos de recuperación y a registrar
> de nuevo cada llave de acceso.

1. En la pestaña **Domains** del servicio `pitrus`, añada su nombre de dominio, con HTTPS activado y un certificado
   (Let's Encrypt, o el suyo propio), y que siga dirigido al puerto 3000. Sin un dominio propio, edite en su lugar el
   dominio generado: HTTPS activado y un certificado. Con el tipo de certificado **None**, el proxy de Dokploy sirve su
   propio certificado por defecto, sobre el que los navegadores advierten: basta para una prueba, no para el uso diario.
2. En su pestaña **Environment**, defina `PITRUS_ORIGIN` como `https://` seguido de ese dominio: un esquema y un host,
   sin ruta. Por ejemplo:

   ```sh
   PITRUS_ORIGIN=https://pitrus.example.com
   ```

3. Vuelva a desplegar el servicio.

La página da paso entonces a Pitrus. Si sigue negándose a arrancar, indica el ajuste incorrecto, y los logs del servicio
dicen qué cambiar.

## 3. Crear la primera cuenta {#3-create-the-first-account}

Abra la dirección HTTPS. Pitrus muestra **Crear la primera cuenta**:

1. **Token de instalación**: copie el valor de `PITRUS_SETUP_TOKEN` de la pestaña **Environment** del servicio.
2. **Su nombre**: se muestra en el registro de auditoría y en su llave de acceso.
3. Haga clic en **Crear la cuenta con una llave de acceso** y deje que su dispositivo cree la llave de acceso.

Si su llave de acceso no puede abrir claves en este dispositivo (le falta la extensión PRF), la propia página pide una
frase de contraseña: escriba dos veces una de al menos 12 caracteres y haga clic en **Proteger mis claves con esta frase
de contraseña**. Abre sus claves donde la llave de acceso no puede. Pitrus no puede recuperar una frase de contraseña
perdida.

Después, **Conserve su archivo de rescate**: un solo archivo, para el día en que se pierda algo. Contiene:

- sus **códigos de recuperación**: cada uno inicia su sesión una vez, si pierde su llave de acceso o si cambia la
  dirección de Pitrus;
- la **clave maestra**: cada copia se cifra para ella, y con ella se leen si se pierde el servidor.

1. Haga clic en **Descargar el archivo de rescate**. El archivo es `pitrus-rescue-<address>-<fingerprint>.txt`. Póngalo
   en su lugar seguro, lejos del servidor.
2. Marque **He guardado este archivo fuera de este servidor** y luego haga clic en **Continuar**. Pitrus certifica esta
   instalación con la clave maestra para sus copias de seguridad de la herramienta.

> [!CAUTION]
> Quien encuentre el archivo de rescate puede iniciar sesión y leer sus copias. No lo guarde en el servidor, ni en un
> lugar que otras personas puedan leer. Si sale de la página antes de hacer clic en **Continuar**, el archivo no abre
> nada: Pitrus crea una nueva clave maestra, y la página da un nuevo archivo, con nuevos códigos de recuperación.
> Deseche el primero.

**Opciones avanzadas**, en esa página, muestra la clave pública de la clave maestra, que no es secreta, y le permite
elegir quién guarda la clave maestra:

- **Pitrus la guarda sellada** (recomendado): una restauración no pide ningún archivo. El servidor guarda la clave
  sellada para cada administrador y no puede abrirla.
- **Aporto el archivo en cada restauración**: nada en el servidor puede abrir las copias, pero cada restauración y cada
  nuevo agente piden el archivo de rescate. Pitrus le pide que proporcione el archivo una vez ahora, para demostrar que
  lo ha guardado.

La última página, **Sus ajustes**, pide todo lo que describen las cuatro secciones siguientes, y lo guarda todo a la vez
con **Terminar la instalación** y una sola llave de acceso. **Más tarde** la omite: la **Vista general** enumera
entonces lo que queda pendiente, bajo **Para terminar la instalación**. Cada parte es también una sección de
**Ajustes**, donde puede cambiarla.

## 4. Elegir cómo accede Pitrus a Dokploy {#4-choose-how-pitrus-reaches-dokploy}

Proteger una base de datos, restaurarla e instalar un agente son operaciones en Dokploy. Las copias y la supervisión no
necesitan ninguna clave. **Sus ajustes** propone la clave sellada; los demás modos están en **Otras formas de dar
acceso**, y en **Ajustes**, **Acceso a Dokploy**:

- **Clave sellada**: la clave de API de la cuenta de Pitrus en Dokploy, sellada en su navegador para cada
  administrador y abierta con sus claves durante una operación. El modo más sencillo.
- **Clave desechable**: una clave que usted crea en esa cuenta, con una caducidad, para una sola operación, y que pega
  en ese momento. Pitrus nunca la guarda.
- **A mano**: ninguna clave. Pitrus muestra cada paso de una operación, usted lo aplica en Dokploy y Pitrus sigue el
  avance a través del bucket. Las pantallas de cada operación dan las instrucciones, con los términos de Dokploy.

Con una clave, Pitrus necesita primero una cuenta propia en Dokploy, un **miembro dedicado** con permisos limitados (la
indicación del modo en **Acceso a Dokploy** dice lo mismo):

1. En Dokploy, invite a un nuevo miembro, solo para Pitrus, y cree su cuenta desde la invitación.
2. Concédale estos permisos y ningún otro: **Access to API/CLI**, **Create Services**, **Delete Services**, y el
   acceso a los proyectos y entornos que contienen las bases de datos que proteger (o solo a esas bases de datos). No
   necesita acceso a Docker, a los archivos de Traefik, a las claves SSH ni a los proveedores de Git, ni ningún permiso
   sobre sus aplicaciones. Un miembro no puede concederse permisos a sí mismo: una base de datos creada más adelante
   debe asignársele de la misma manera para que Pitrus la vea. Las bases de datos que crea Pitrus (las copias
   restauradas) se le asignan de inmediato.
3. Con la sesión iniciada como ese miembro, cree una clave de API, con **Enable Rate Limiting** desactivado y **Total
   Request Limit** vacío: una clave limitada en número de solicitudes detiene una operación a medio camino. Para el
   modo desechable, dé en cambio una caducidad a cada clave, y créela cuando una operación la pida.

Después, en **Sus ajustes**:

1. **Dirección del panel de Dokploy**: si Pitrus se ejecuta en el propio servidor de Dokploy (es el caso si se instaló
   desde la plantilla sin elegir otro servidor), use la dirección del panel dentro de la red de Dokploy, que muestra la
   indicación del campo:

   ```text
   http://dokploy:3000
   ```

   Si no, la dirección https del panel.

2. **Clave de API**: pegue la clave del miembro. Se sella en su navegador: el servidor la guarda sin poder leerla.
   Pitrus no llama a Dokploy en ese momento: una clave incorrecta se detecta en la primera operación que la usa.

En **Ajustes**, **Acceso a Dokploy**, la dirección y la clave se guardan por separado: **Guardar el acceso**, y luego
**Sellar esta clave**. Cambiar la dirección o el modo borra la clave sellada, y la página lo indica antes de guardar:
una clave nunca se envía a una dirección que nadie ha confirmado. Si es el mismo Dokploy en otra dirección, marque
**Conservar la misma clave para esta dirección**, y su llave de acceso vuelve a sellarla para la nueva.

Una operación necesita la clave mientras se ejecuta: su navegador abre la clave sellada y la entrega al servidor (por sí
solo en el nivel simple, o una vez que su llave de acceso lo ha confirmado: consulte
[con qué frecuencia pide Pitrus sus claves](#7-choose-how-often-pitrus-asks-for-your-keys)), o usted pega una clave
desechable y hace clic en **Entregar esta clave**. El servidor la guarda en memoria durante 15 minutos como máximo, solo
para su sesión, y **Olvidarla ahora** la descarta antes.

## 5. Configurar el almacenamiento de las copias {#5-enter-the-storage-of-the-backups}

En **Sus ajustes**, o más adelante en **Ajustes**, **Almacenamiento** (cada cambio en **Ajustes** pide su llave de
acceso):

- **Dirección del servicio** (con su esquema, por ejemplo `https://s3.example.com`), **Región**, **Nombre del
  bucket**: los de su bucket compatible con S3.
- **Prefijo de esta instalación**: la carpeta del bucket en la que escribe Pitrus, para que un mismo bucket pueda
  alojar varias instalaciones, por ejemplo `pitrus` o `pitrus/production`: letras minúsculas, cifras y guiones, en
  partes separadas por barras, sin barra al principio ni al final. En la página **Sus ajustes**, es `pitrus` salvo que
  usted lo cambie, en **Opciones del almacenamiento**, donde también está el ajuste siguiente.
- **Nombrar el bucket en la ruta** (marcado por defecto): déjelo marcado para la mayoría de los almacenamientos
  autoalojados (Garage, SeaweedFS, MinIO); desmárquelo para un proveedor en la nube que pone el nombre del bucket en
  el host (`<bucket>.<endpoint>`), como hacen AWS S3 y la mayoría de los proveedores. En caso de duda, la
  documentación del proveedor indica si acepta solicitudes con el bucket en la ruta; si al guardar no se llega al
  bucket, pruebe la otra opción.
- **ID de la clave de acceso** y **Clave de acceso secreta**: la clave de la interfaz. El secreto no se vuelve a
  mostrar nunca.

Cuando usted guarda, Pitrus comprueba la clave y el bucket. Si rechaza lo que usted escribió, su mensaje indica el
campo: revíselo; suele ser el prefijo (sin barra al principio ni al final) o el nombre del bucket.

Las reglas de ciclo de vida del bucket eliminan las copias antiguas, pasados 30 días, mientras usted no elija otra cosa.
En **Ajustes**, **Eliminación de las copias antiguas**, elija quién elimina las copias que superan la **Duración
conservada** (en días, el periodo durante el cual sigue siendo posible restaurar a cualquier minuto; el campo desaparece
con **No se elimina nada**):

- **Reglas de ciclo de vida del bucket** (recomendado): dé a Pitrus claves que solo puedan escribir. Una clave robada
  no puede entonces eliminar una copia, pero sí sobrescribirla: el bucket conserva la versión anterior siete días con
  las reglas que indica Pitrus, más tiempo con el bloqueo de objetos. Pitrus muestra las reglas de ciclo de vida que hay
  que configurar en el bucket, en el formato de `put-bucket-lifecycle-configuration`, y la política de acceso de la
  clave; no puede configurarlas él mismo.
- **Pitrus las elimina**: Pitrus necesita una clave que pueda eliminar, y quien la robe puede borrar el historial.
  Todas las páginas lo advierten.
- **No se elimina nada**: el bucket crece sin fin.

Haga clic en **Guardar esta elección**. Cuando **Pitrus las elimina** eliminaría copias que la elección guardada
conserva, Pitrus muestra primero lo que eliminaría, base de datos por base de datos, y le pide que escriba el nombre de
cada base de datos que perdería copias; antes de haber leído el bucket, pide en su lugar la ruta de la instalación en el
bucket (`<bucket>/<prefix>`). No se elimina nada en las 24 horas que siguen a un cambio.

**Protección del historial** muestra entonces lo que puede hacer la clave de almacenamiento, según la comprobación de
Pitrus: si elimina, si puede borrar versiones, el versionado del bucket, el bloqueo de objetos y las reglas de ciclo
de vida, y qué corregir. Active el versionado: sin él, una clave que solo puede escribir sigue pudiendo borrar una
copia escribiendo encima. Pitrus nunca desactiva el versionado y nunca elimina el bucket.

Mientras la clave pueda borrar el historial (puede eliminar, o el bucket no conserva versiones, o ninguna comprobación
ha demostrado aún lo contrario), todas las páginas muestran un aviso que lo indica, y **Para terminar la instalación**
incluye **Protección del historial**. Para que desaparezca, dé a la interfaz una clave que solo pueda escribir, como
describe la política de acceso que muestra esa sección (escrita para AWS IAM: con otro proveedor, dé a la clave los
mismos permisos, lectura, listado y escritura en el prefijo, lectura del versionado y de las reglas de ciclo de vida del
bucket, y ninguna eliminación), con el versionado activado en el bucket, y luego **Comprobar ahora**. Pitrus funciona
igual mientras se muestra el aviso: indica lo que podría hacer una clave robada, no que las copias fallen.

La interfaz empieza sus **copias de seguridad de la herramienta** en cuanto el almacenamiento está configurado: una
copia de sus propios datos, cifrada para la clave maestra y guardada junto a las copias, cada día, después de cada
cambio y antes de cada actualización. Son lo que necesita [la recuperación de Pitrus](recover-the-tool.md).

## 6. Configurar un canal de alertas {#6-enter-an-alert-channel}

Este paso es opcional: Pitrus funciona sin él, y **Para terminar la instalación** lo incluye hasta que esté hecho. Sin
él, los fallos solo se muestran en la **Vista general**.

En **Sus ajustes**, o más adelante en **Ajustes**, **Canal de alertas**, elija el **Formato** (Discord, Slack o JSON) y
pegue la **Dirección del webhook**. La dirección es un secreto: Pitrus nunca la vuelve a mostrar.

Pitrus solo alerta de los fallos, nunca envía un mensaje cuando todo va bien: una copia completa que falla o se
atrasa, registro que espera a enviarse, una base de datos inaccesible, un agente silencioso, objetos del bucket
rechazados o ausentes, copias de seguridad de la herramienta que fallan. Una alerta se envía una vez, y luego como
máximo cada seis horas mientras dure el fallo. [Responder a una alerta](alerts.md) explica lo que significa cada
alerta y qué hacer.

Configure el canal antes de proteger la primera base de datos. Un agente recibe el canal cuando Pitrus lo despliega: en
su instalación, y luego en cada operación que cambia lo que sigue, como proteger o desactivar una base de datos de su
servidor. Un agente instalado antes de que se guardara el canal no envía sus alertas a ninguna parte hasta entonces.

Los agentes también pueden llamar a una dirección de señal de vida, que le avisa cuando todo el servidor está caído, y
Pitrus con él: consulte [la señal de vida](alerts.md#the-heartbeat).

## 7. Elegir con qué frecuencia pide Pitrus sus claves {#7-choose-how-often-pitrus-asks-for-your-keys}

Sus claves abren las copias y el acceso a Dokploy. **Apertura de las claves**, en **Sus ajustes** y en **Ajustes**,
indica con qué frecuencia las pide Pitrus. La elección vale para todos los administradores, y cambiarla siempre pide una
llave de acceso.

- **Simple** (recomendado): iniciar sesión abre sus claves, y este navegador las recuerda. Proteger y restaurar ya no
  piden nada.
- **Estricto**: sus claves se cierran después de cada operación, y su llave de acceso se pide cada vez, con su frase de
  contraseña si su llave de acceso no puede abrir claves.

En el nivel simple, elija cuánto tiempo recuerda el navegador sus claves: 1 hora, 8 horas, 24 horas, o hasta que cierre
la sesión, 30 días como máximo. Una duración más corta se aplica de inmediato en todas partes; una más larga, a partir del
siguiente inicio de sesión. **Bloquear y cerrar sesión** las olvida de inmediato.

> [!WARNING]
> En el nivel simple, quien use su ordenador abierto mientras usted tiene la sesión iniciada puede restaurar sus bases
> de datos, y copiar sus claves si sabe cómo. Bloquee su pantalla cuando se vaya, o elija una duración corta.

En ambos niveles, su llave de acceso se sigue pidiendo para descartar una base de datos restaurada, conmutar, desactivar
una base de datos, cambiar una clave, un ajuste o sus códigos de recuperación, e invitar o eliminar a un administrador.
El [modelo de seguridad](security-model.md#simple-or-strict) indica lo que podría hacer un ladrón en cada uno.

Una instalación hecha antes de que Pitrus ofreciera esta elección está en el nivel estricto, y sigue así hasta que
alguien lo cambie en **Ajustes**.

## A continuación {#next}

- **Ajustes**, **Clave maestra**: cambie más adelante si Pitrus guarda sellada la clave maestra (**Dejar de
  guardarla**, **Guardarla sellada**); cada opción pide el archivo de rescate.
- [Proteger una base de datos](protect.md).
- Invite a otros administradores desde **Administradores**, **Crear un enlace de invitación**, y luego comparta sus
  claves con cada uno una vez que hayan comprobado juntos la huella de su clave de cuenta, de viva voz o en persona.
- Lea el [modelo de seguridad](security-model.md).

## Variables de entorno del servicio {#environment-variables-of-the-service}

Pitrus lee estas variables al arrancar. Cambie una en la pestaña **Environment** del servicio `pitrus`, y luego vuelva a
desplegar el servicio. Un valor que Pitrus no puede leer lo detiene: su página, **Pitrus no puede arrancar**, indica el
ajuste, y los logs del servicio dicen qué cambiar.

| Variable             | Qué hace                                                                                                                                                                                                             | Valor por defecto                                                        |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `PITRUS_ORIGIN`      | La dirección que abren los usuarios: un esquema y un host, y un puerto si hace falta, sin ruta. Debe ser `https://` y un nombre de dominio, nunca una dirección IP; el HTTP sin cifrar solo funciona en `localhost`. | Ninguno: obligatoria. La plantilla pone `http://` y el dominio generado. |
| `PITRUS_SETUP_TOKEN` | Se pide para crear la primera cuenta, o para restaurar Pitrus desde sus copias de seguridad de la herramienta. Al menos 32 caracteres.                                                                               | Ninguno. La plantilla genera 64 caracteres hexadecimales aleatorios.     |
| `PITRUS_TRUST_PROXY` | Los proxies que pueden indicar la dirección de un cliente: direcciones IP, subredes, las palabras `loopback`, `linklocal` y `uniquelocal`, o nombres de host, separados por comas.                                   | `loopback`. La plantilla pone `dokploy-traefik`, en el archivo compose.  |
| `PITRUS_RP_ID`       | El dominio al que están ligadas las llaves de acceso: el host de `PITRUS_ORIGIN`, o un dominio del que forma parte. Consérvelo: una llave de acceso solo responde en su dominio.                                     | El host de `PITRUS_ORIGIN`.                                              |
| `PITRUS_DATABASE`    | El archivo de los datos de la herramienta, la base de datos propia de Pitrus. Manténgalo en el volumen que la plantilla monta en `/var/lib/pitrus`.                                                                  | `/var/lib/pitrus/pitrus.sqlite`, definido por la imagen.                 |
| `PITRUS_AGENT_IMAGE` | La imagen de los agentes que instala Pitrus, con su etiqueta. Sin ella, Pitrus no instala ningún agente.                                                                                                             | El agente de la misma versión, definido al construir la imagen.          |
| `PITRUS_HOST`        | La dirección en la que escucha el servidor.                                                                                                                                                                          | `0.0.0.0`                                                                |
| `PITRUS_PORT`        | El puerto en el que escucha el servidor. El dominio del servicio se dirige a este puerto: cambie ambos a la vez.                                                                                                     | `3000`                                                                   |
| `PITRUS_WEB_ROOT`    | La carpeta de la interfaz web construida. Déjela como la define la imagen.                                                                                                                                           | `/app/web`, definido por la imagen.                                      |

Tres plazos de la supervisión también son ajustes. Cada uno es una duración, como `90s`, `5m` o `1h`, dentro de unos
límites; un valor fuera de sus límites detiene a Pitrus, que indica cuáles son.

| Variable                     | Qué hace                                                                                                                                           | Valor por defecto | Límites          |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | ---------------- |
| `PITRUS_DELAY_MONITOR_ROUND` | Cada cuánto comprueba Pitrus el bucket.                                                                                                            | `1m`              | de 10 s a 1 min  |
| `PITRUS_DELAY_AGENT_SILENT`  | Cuánto tiempo puede quedar sin cambios el estado de un agente antes de que Pitrus alerte de que el agente está silencioso.                         | `15m`             | de 2 min a 1 h   |
| `PITRUS_DELAY_UPLOAD_LAG`    | Pasado este retraso de los envíos de una base de datos, las pantallas avisan. Los agentes alertan a partir de 15 minutos, sea cual sea este valor. | `15m`             | de 1 min a 1 día |

Solo para el desarrollo, nunca en un servidor en uso: `PITRUS_ALLOW_LOOPBACK_ADDRESSES` (`true` permite al servidor
llamar a las direcciones de su propia máquina; `false` por defecto) y `PITRUS_ALLOW_CLEAR_OUTBOUND_HOSTS` (los hosts a
los que el servidor puede llamar por HTTP sin cifrar; vacío por defecto, y la interfaz avisa en cada página mientras
está definida).
