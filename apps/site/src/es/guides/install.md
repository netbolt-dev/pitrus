---
sourceHash: ee8a613e2c8cb1b6
---

# Instalar Pitrus {#install-pitrus}

Esta guía instala Pitrus en Dokploy y lo prepara para proteger bases de datos: la interfaz, y luego la primera visita,
en cinco pasos: su cuenta, el almacenamiento de las copias, el acceso a Dokploy, el archivo de rescate y las alertas.
Después, [proteja una base de datos](protect.md).

Pitrus instala solo la interfaz. El agente de cada servidor se instala más adelante, desde la interfaz, cuando usted
protege la primera base de datos de ese servidor. Pitrus nunca toca sus aplicaciones y no instala nada a mano en un
servidor: todo lo que crea es un servicio de Dokploy, con un nombre `pitrus-…`, que usted puede ver en Dokploy.

## De un vistazo {#at-a-glance}

Necesita Dokploy en una versión compatible, un nombre de dominio servido por HTTPS, un bucket compatible con S3 con el
versionado activado y un lugar seguro para el archivo de rescate: consulte [lo que necesita](#what-you-need). Después:

1. [Cree el servicio](#1-create-the-service-from-the-template) a partir de la plantilla **Pitrus**, y despliéguelo.
2. [Sírvalo por HTTPS](#2-serve-it-over-https) en su dominio, y defina `PITRUS_ORIGIN` con esa dirección.
3. [Cree la primera cuenta](#3-create-the-first-account), con el inicio de sesión que quiera: una llave de acceso o una
   contraseña.
4. Siga los demás pasos de la visita: [el almacenamiento de las copias](#4-enter-the-storage-of-the-backups),
   [Dokploy](#5-choose-how-pitrus-reaches-dokploy), [el archivo de rescate](#6-keep-the-rescue-file) y luego
   [un canal de alertas](#7-enter-an-alert-channel) si tiene uno. Cada paso se guarda al terminarlo: cierre la página
   cuando quiera, Pitrus continúa desde ahí.
5. [Proteja una base de datos](protect.md).

Las [variables de entorno](#environment-variables-of-the-service) del servicio se enumeran al final.

## Lo que necesita {#what-you-need}

- **Dokploy**, en una versión que Pitrus admita: consulte las [versiones de Dokploy compatibles](dokploy-versions.md).
- **Un nombre de dominio** para la interfaz, que apunte al servidor de Dokploy y se sirva por HTTPS: lo que abre sus
  copias se maneja en su navegador, que solo lo permite por HTTPS, y las llaves de acceso nunca funcionan con una
  dirección IP. Conserve esa dirección después: las llaves de acceso están ligadas a ella.
- **Un bucket compatible con S3** para las copias, con el versionado activado, y una clave de acceso para él (consulte
  [el almacenamiento](#4-enter-the-storage-of-the-backups)). Mantenga el bucket lejos de los servidores cuyas bases de
  datos protege Pitrus.
- **Una forma de iniciar sesión**. Se recomienda una llave de acceso: la guarda su teléfono, su ordenador, una llave de
  seguridad o un gestor de contraseñas. Si no, una contraseña, con una aplicación TOTP (Google Authenticator, Aegis o su
  gestor de contraseñas).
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

Abra el dominio generado. Pitrus no arranca en él, y su página, **Pitrus no puede arrancar**, explica por qué: el inicio
de sesión necesita HTTPS, y el dominio generado se sirve por HTTP sin cifrar. Haga lo que indica la página.

> [!WARNING]
> Las llaves de acceso que cree a continuación están ligadas al nombre de dominio en el que se sirve Pitrus. Elija ese
> nombre ahora, y consérvelo: cambiarlo más adelante obliga a recuperar el acceso con el archivo de rescate y a
> registrar de nuevo cada llave de acceso.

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

Abra la dirección HTTPS. **Esto es lo que va a poner en marcha** muestra los cinco pasos, cuáles son obligatorios y lo
que conviene tener a mano. Haga clic en **Empezar**.

En el primer paso, **Cree su cuenta**:

1. **Token de instalación**: copie el valor de `PITRUS_SETUP_TOKEN` de la pestaña **Environment** del servicio.
2. **Su nombre**: se muestra en el registro de auditoría. Con una contraseña, también le sirve para iniciar sesión.
3. **¿Cómo quiere iniciar sesión?** Cada opción muestra contra qué protege:

   | Su elección                       | Protección | Para quién                                                                                                    |
   | --------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------- |
   | **Llave de acceso** (recomendada) | Muy fuerte | Cualquiera que tenga un dispositivo reciente o un gestor de contraseñas. No hay ninguna contraseña que robar. |
   | **Contraseña + TOTP**             | Fuerte     | Quien no quiera una llave de acceso: una contraseña, y luego un código de seis cifras.                        |
   | **Solo contraseña**               | Débil      | Una prueba, o un Pitrus cerrado a Internet: quien tenga la contraseña entra, y puede leer sus copias.         |

4. Haga clic en **Crear mi llave de acceso** y siga lo que pide su dispositivo. O elija una contraseña de al menos 12
   caracteres y haga clic en **Activar el TOTP**; luego escanee el código QR con su aplicación y escriba las seis cifras
   que muestra. Con solo una contraseña, haga clic en cambio en **Crear mi cuenta**.

El mismo inicio de sesión abre sus copias: no hay otra clave que recordar. Su contraseña nunca sale de su navegador, así
que Pitrus no la conoce y no puede restablecerla: el archivo de rescate sirve para eso. Puede cambiar de opinión más
adelante, o añadir una segunda forma de entrar, en [los ajustes de seguridad](#sign-in-another-way-or-in-two-ways).

Si su llave de acceso inicia su sesión pero no puede abrir sus copias donde está guardada (le falta la extensión PRF),
aparece después la página **Añada una contraseña para sus copias de seguridad**: elija una de al menos 12 caracteres,
que se pide para proteger o restaurar una base de datos, nunca para iniciar sesión. O haga clic en **Cree la llave de
acceso en otro lugar**, por ejemplo en el gestor de su teléfono.

## 4. Configurar el almacenamiento de las copias {#4-enter-the-storage-of-the-backups}

En el segundo paso, **¿Dónde guardar sus copias de seguridad?**:

- **Dirección del almacenamiento** (con su esquema, por ejemplo `https://s3.example.com`) y **Nombre del bucket**: los
  de su bucket compatible con S3.
- **ID de la clave** y **Clave secreta**: la clave de acceso de la interfaz. El secreto no se vuelve a mostrar nunca.
- **Ajustes avanzados** contiene tres valores que puede dejar como están: la **Región**, que Pitrus lee en la dirección
  de la mayoría de los proveedores; la **Carpeta en el bucket**, `pitrus` por defecto, para que un mismo bucket pueda
  alojar varias instalaciones (letras minúsculas, cifras y guiones, en partes separadas por barras, por ejemplo
  `pitrus/production`); y la **Duración conservada**, 30 días por defecto, el periodo durante el cual sigue siendo
  posible restaurar a cualquier minuto.

Haga clic en **Comprobar y continuar**: Pitrus escribe un pequeño archivo de prueba en la carpeta, lo vuelve a leer y
luego guarda. Si lo rechaza, su mensaje indica el campo, o dice lo que respondió el almacenamiento.

Más adelante, **Ajustes**, **Almacenamiento** contiene los mismos valores, y uno más, **Nombrar el bucket en la ruta**:
déjelo marcado para la mayoría de los almacenamientos autoalojados (Garage, SeaweedFS, MinIO), y para los proveedores
que aceptan solicitudes con el bucket en la ruta; desmárquelo para uno que solo pone el nombre del bucket en el host
(`<bucket>.<endpoint>`).

Las reglas de ciclo de vida del bucket eliminan las copias antiguas, pasada la duración conservada, mientras usted no
elija otra cosa. En **Ajustes**, **Eliminación de las copias antiguas**, elija quién elimina las copias que superan la
**Duración conservada** (el campo desaparece con **No se elimina nada**):

- **Reglas de ciclo de vida del bucket** (recomendado): dé a Pitrus claves que solo puedan escribir. Una clave robada
  no puede entonces eliminar una copia, pero sí sobrescribirla: el bucket conserva la versión anterior siete días con
  las reglas que indica Pitrus, más tiempo con el bloqueo de objetos. Pitrus muestra las reglas de ciclo de vida que hay
  que configurar en el bucket, en el formato de `put-bucket-lifecycle-configuration`, y la política de acceso de la
  clave; no puede configurarlas él mismo. Una de ellas, `pitrus-state`, hace expirar los estados de los agentes que
  otros más recientes han sustituido: si configuró las reglas con una versión anterior de Pitrus, añádala, ya que
  **Lo que rompen las reglas del bucket** cuenta los estados de los agentes entre los lugares conservados para siempre
  mientras falte. Las reglas están plegadas bajo **Reglas de ciclo de vida que configurar en el bucket**: haga clic ahí
  para leerlas y copiarlas.
- **Pitrus las elimina**: Pitrus necesita una clave que pueda eliminar, y quien la robe puede borrar el historial.
  Todas las páginas lo advierten. Cuando el bucket guarda versiones, lo que Pitrus elimina se queda allí como versión
  antigua hasta que una regla la elimina: el mismo lugar da entonces esa regla.
- **No se elimina nada**: el bucket crece sin fin.

Haga clic en **Guardar esta elección**. Cuando **Pitrus las elimina** eliminaría copias que la elección guardada
conserva, Pitrus muestra primero lo que eliminaría, base de datos por base de datos, y le pide que escriba el nombre de
cada base de datos que perdería copias; antes de haber leído el bucket, pide en su lugar la ruta de la instalación en el
bucket (`<bucket>/<prefix>`). No se elimina nada en las 24 horas que siguen a un cambio.

Bajo la **Duración conservada**, Pitrus indica tras cuántos días como máximo lo que se borra de una base de datos ha
salido de sus copias de seguridad: más que la duración conservada, 48 días para 30 días conservados en PostgreSQL 17 y
posteriores, 54 días en 15 y 16. Consulte [cuánto tarda en desaparecer de verdad un dato
borrado](protect.md#after-how-long-deleted-data-is-really-gone). Una base de datos también se puede [conservar menos
tiempo que las demás](protect.md#keep-a-database-for-less).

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

## 5. Elegir el acceso a Dokploy {#5-choose-how-pitrus-reaches-dokploy}

Proteger una base de datos, restaurarla e instalar un agente son operaciones en Dokploy. Las copias y la supervisión no
necesitan ninguna clave. El tercer paso, **Conecte Pitrus con Dokploy**, pregunta cómo actúa Pitrus ahí; **Ajustes**,
**Acceso a Dokploy**, lo cambia más adelante:

- **Con una clave que guarda** (**Clave sellada** en los ajustes): la clave de API de la cuenta de Pitrus en Dokploy,
  sellada en su navegador para cada administrador y abierta por su inicio de sesión durante una operación. Lo más
  sencillo.
- **Con una clave de un solo uso** (**Clave desechable**): una clave que usted crea en esa cuenta, con una caducidad,
  para una sola operación, y que pega en ese momento. Pitrus nunca la guarda.
- **Sin clave, a mano** (**A mano**): Pitrus muestra cada paso de una operación, usted lo aplica en Dokploy y Pitrus
  sigue el avance a través del bucket. Las pantallas de cada operación dan las instrucciones, con los términos de
  Dokploy.

Con una clave, Pitrus necesita primero una cuenta propia en Dokploy, un **miembro dedicado** con permisos limitados:

1. En Dokploy, invite a un nuevo miembro, solo para Pitrus, y cree su cuenta desde la invitación.
2. Concédale estos permisos y ningún otro: **Access to API/CLI**, **Create Services**, **Delete Services**, y el
   acceso a los proyectos y entornos que contienen las bases de datos que proteger (o solo a esas bases de datos). No
   necesita acceso a Docker, a los archivos de Traefik, a las claves SSH ni a los proveedores de Git, ni ningún permiso
   sobre sus aplicaciones. Un miembro no puede concederse permisos a sí mismo: una base de datos creada más adelante
   debe asignársele de la misma manera para que Pitrus la vea. Las bases de datos que crea Pitrus (las copias
   restauradas) se le asignan de inmediato. Asígnele también el servicio del propio Pitrus: es lo que permite a Pitrus
   [actualizarse](#update-pitrus).
3. Con la sesión iniciada como ese miembro, cree una clave de API, con **Enable Rate Limiting** desactivado y **Total
   Request Limit** vacío: una clave limitada en número de solicitudes detiene una operación a medio camino. Para el
   modo desechable, dé en cambio una caducidad a cada clave, y créela cuando una operación la pida.

Después, en el tercer paso:

1. **Dirección de Dokploy**: si Pitrus se ejecuta en el propio servidor de Dokploy (es el caso si se instaló desde la
   plantilla sin elegir otro servidor), use la dirección del panel dentro de la red de Dokploy, que muestra la
   indicación del campo:

   ```text
   http://dokploy:3000
   ```

   Si no, la dirección https del panel.

2. **Clave de API de Dokploy**: pegue la clave del miembro. Pitrus la prueba en Dokploy, y luego la guarda sellada: el
   servidor no puede leerla después.
3. Haga clic en **Comprobar y continuar**.

En **Ajustes**, **Acceso a Dokploy**, la dirección y la clave se guardan por separado: **Guardar el acceso**, y luego
**Sellar esta clave**. Cambiar la dirección o el modo borra la clave sellada, y la página lo indica antes de guardar:
una clave nunca se envía a una dirección que nadie ha confirmado. Si es el mismo Dokploy en otra dirección, marque
**Conservar la misma clave para esta dirección**: Pitrus vuelve a sellarla para la nueva.

Una operación necesita la clave mientras se ejecuta: su navegador abre la clave sellada y la entrega al servidor (por sí
solo, o una vez que usted ha vuelto a iniciar sesión: consulte
[con qué frecuencia pide Pitrus su inicio de sesión](#choose-how-often-pitrus-asks-for-your-sign-in)), o usted pega una
clave desechable y hace clic en **Entregar esta clave**. El servidor la guarda en memoria durante 15 minutos como
máximo, solo para su sesión, y **Olvidarla ahora** la descarta antes.

## 6. Guardar el archivo de rescate {#6-keep-the-rescue-file}

El cuarto paso, **Guarde su archivo de rescate**, da un solo archivo, para el día en que pierda su inicio de sesión o su
servidor. Contiene:

- sus **códigos de recuperación**: cada uno inicia su sesión una vez, cuando perdió su inicio de sesión o cuando cambió
  la dirección de Pitrus;
- la **clave maestra**: cada copia se cifra para ella, y con ella se leen si se pierde el servidor.

1. Haga clic en **Descargar el archivo de rescate**. El archivo es `pitrus-rescue-<address>-<fingerprint>.txt`. Póngalo
   en su gestor de contraseñas, en una memoria USB en casa, o impreso en una caja fuerte.
2. Marque **He guardado este archivo fuera de este servidor** y luego haga clic en **Continuar**.

> [!CAUTION]
> Quien encuentre el archivo de rescate puede iniciar sesión y leer sus copias. No lo guarde en el servidor, ni en el
> almacenamiento junto a las copias, ni en un correo o una carpeta compartida. Si la página se cierra antes de que haga
> clic en **Continuar**, la siguiente da un nuevo archivo, que lo sustituye: tire el primero.

En el día a día, basta su inicio de sesión: el archivo sirve
[cuando ya no puede iniciar sesión](recover-the-tool.md#you-cannot-sign-in-any-more), o cuando
[se pierde el servidor](recover-the-tool.md).

Pitrus guarda la clave maestra sellada para cada administrador, para que una restauración no pida ningún archivo; el
servidor no puede abrirla. Si prefiere que nada en el servidor pueda abrir las copias, haga clic en **Dejar de
guardarla** en **Ajustes**, **Clave maestra**: cada restauración y cada nuevo agente piden entonces el archivo de
rescate.

## 7. Configurar un canal de alertas {#7-enter-an-alert-channel}

El quinto paso, **Recibir un aviso si falla una copia de seguridad**, es opcional: Pitrus funciona sin él, y **Para
terminar la instalación**, en la **Vista general**, lo incluye hasta que esté hecho. Sin él, los fallos solo se muestran
en la **Vista general**. **Omitir este paso** continúa sin él, y **Ajustes**, **Canal de alertas**, lo configura más
adelante.

Elija **Discord**, **Slack** u **Otro** (JSON), y pegue la **Dirección del webhook**. La dirección es un secreto: Pitrus
nunca la vuelve a mostrar. **Enviar un mensaje de prueba** comprueba que llega; luego haga clic en **Guardar y
terminar**.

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

## Después de la visita {#after-the-visit}

**Pitrus está listo** cierra la visita: haga clic en **Proteger mi primera base de datos**. Lo que sigue puede esperar,
y se encuentra en **Ajustes**, **Seguridad**, **Abrir la seguridad**; su nombre, en la parte inferior del menú, también
lleva ahí.

### Iniciar sesión de otra forma, o de dos formas {#sign-in-another-way-or-in-two-ways}

- **Una segunda forma de entrar** le evita necesitar el archivo de rescate cuando pierde la primera. Haga clic en
  **Añadir**: la llave de acceso de otro dispositivo o de otro gestor de contraseñas, o una contraseña. Pitrus prueba la
  nueva antes de dejarle quitar la anterior.
- **Cambiar**, junto a su inicio de sesión, enumera **Sus formas de entrar**, donde usted cambia la contraseña, activa
  el TOTP o cambia el teléfono que lo contiene. La última forma de entrar no se puede quitar.

Su cuenta vale lo que la menos protegida de sus formas de entrar: la página lo indica antes de que añada una más débil.
Cada administrador puede hacerlo todo, así que **Administradores** muestra cómo inicia sesión cada uno.

### Elegir cuándo se pide su inicio de sesión {#choose-how-often-pitrus-asks-for-your-sign-in}

**¿Cuándo volver a pedir su inicio de sesión?** vale para todos los administradores:

- **Una vez, al abrir Pitrus** (recomendado, y la opción de una nueva instalación): proteger y restaurar ya no piden
  nada, porque este navegador recuerda sus claves. Esta guía lo llama el nivel simple.
- **En cada restauración y en cada protección**: sus claves se cierran después de cada operación, y su inicio de sesión
  se pide cada vez. Para un ordenador compartido, o si gestiona las bases de datos de sus clientes. Esta guía lo llama
  el nivel estricto.

En el nivel simple, elija cuánto tiempo recuerda el navegador sus claves: 1 hora, 8 horas, 24 horas, o hasta que cierre
la sesión, 30 días como máximo, como hace una nueva instalación. Una duración más corta se aplica de inmediato en todas
partes; una más larga, a partir del siguiente inicio de sesión. **Bloquear ahora** y **Bloquear y cerrar sesión** las
olvidan de inmediato.

> [!WARNING]
> En el nivel simple, quien use su ordenador abierto mientras usted tiene la sesión iniciada puede restaurar sus bases
> de datos, y copiar sus claves si sabe cómo. Bloquee su pantalla cuando se vaya, o elija una duración corta.

En ambos niveles, su inicio de sesión se sigue pidiendo para descartar una base de datos restaurada, conmutar,
desactivar una base de datos, cambiar una clave, un ajuste o su forma de iniciar sesión, e invitar o eliminar a un
administrador. Con un TOTP, cada confirmación pide un código nuevo: si hace dos seguidas, puede tener que esperar al
código siguiente, medio minuto como máximo. El [modelo de seguridad](security-model.md#simple-or-strict) indica lo que
podría hacer un ladrón en cada nivel.

Una instalación actualizada desde una versión en la que nadie hizo esta elección está en el nivel estricto, y sigue así
hasta que alguien lo cambie.

### Actualizar Pitrus {#update-pitrus}

Pitrus busca sus versiones nuevas cuatro veces al día. Cuando hay una, **Actualización disponible** aparece al pie del
menú, en todas las páginas. Ese enlace lleva a **Versión de Pitrus**, que también está en **Ajustes**, **Versión**:

1. Lea **Qué cambia esta versión**: una versión puede pedirle que haga algo antes.
2. Haga clic en **Actualizar a** la versión nueva. Pitrus cambia la imagen de su propio servicio en Dokploy, y nada más
   de ese servicio, y lo despliega. Pide su inicio de sesión igual que una restauración.
3. Espere en la página: Pitrus no responde durante un minuto aproximadamente; después, la página se vuelve a abrir sola,
   en la versión nueva.

Sus bases de datos, sus copias de seguridad y sus ajustes siguen en su sitio, y las copias de seguridad continúan
mientras tanto. Si Dokploy no puede desplegar la versión nueva, la anterior sigue en marcha y la página lo dice. Para
volver atrás después de una actualización, consulte
[revertir una actualización](recover-the-tool.md#rolling-back-an-upgrade).

- **La primera vez**, Pitrus puede decir que su clave no ve el servicio en el que funciona: en Dokploy, abra los permisos
  de su miembro y dele acceso al servicio de Pitrus. Se hace una sola vez.
- **A mano**, o si la imagen del servicio no viene de su archivo compose en Dokploy, la página da la línea que hay que
  poner en ese archivo.
- **Los agentes ya instalados conservan su versión**: después [actualice cada uno de ellos](#update-the-agents).
- Una actualización se rechaza mientras haya una operación en curso, y se hace en un ordenador.

### Actualizar los agentes {#update-the-agents}

Después de una actualización de Pitrus, la **Vista general** dice cuántos agentes usan una versión anterior. En
**Agentes**, cada uno de ellos muestra la versión disponible:

1. Haga clic en **Actualizar** junto al agente. Si tiene varios, empiece por el servidor menos importante.
2. Lea lo que hace la actualización, y lo que hace preferible otro momento: una base de datos que ya guarda mucho
   registro para el agente, o una primera copia completa aún sin terminar. Luego haga clic en **Actualizar el agente**.
3. Espere en la página de la operación: Pitrus vuelve a desplegar el servicio del agente en Dokploy con la imagen nueva,
   y luego espera a que la versión nueva siga todas las bases de datos que seguía el agente. Cuente entre uno y dos
   minutos.

Sus bases de datos siguen en marcha: ninguna se reinicia. Guardan su registro para el agente mientras está detenido, así
que no falta ningún minuto en la ventana de restauración. Una copia completa en curso vuelve a empezar desde el principio.

- **Si Dokploy no puede desplegar la versión nueva**, la anterior sigue en marcha, y la operación se detiene y lo dice.
- **Si la versión nueva no toma el relevo**, haga clic en **Volver a la versión** seguido del número de la anterior.
  Pitrus destaca este botón pasados cinco minutos, y nunca vuelve atrás por sí solo. No deje un agente detenido: una base
  de datos guarda como máximo 2 GiB de registro para él ([`log-retained`](alerts.md#log-retained)).
- **A mano**, la página da el archivo compose y el entorno que hay que poner en el servicio del agente. Modifique el
  servicio que ya existe: su volumen contiene lo que el agente aún no ha enviado.
- Se actualiza un agente cada vez, en un ordenador. Mientras dura su actualización, ninguna base de datos de ese agente se
  puede proteger ni desactivar.

## A continuación {#next}

- [Proteger una base de datos](protect.md).
- Invite a otro administrador desde **Administradores**, **Crear un enlace de invitación**. Esa persona elige su propia
  forma de iniciar sesión y descarga sus propios códigos de recuperación. Luego haga clic en **Verificar**: pídale que
  le lea la huella de su cuenta, de viva voz o en persona, compárela y haga clic en **Abrirle las copias de seguridad**.
  Podrá restaurar en lugar de usted, y devolverle el acceso si usted lo pierde todo.
- Lea el [modelo de seguridad](security-model.md).

## Variables de entorno del servicio {#environment-variables-of-the-service}

Pitrus lee estas variables al arrancar. Cambie una en la pestaña **Environment** del servicio `pitrus`, y luego vuelva a
desplegar el servicio. Un valor que Pitrus no puede leer lo detiene: su página, **Pitrus no puede arrancar**, indica el
ajuste, y los logs del servicio dicen qué cambiar.

| Variable               | Qué hace                                                                                                                                                                                                             | Valor por defecto                                                        |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `PITRUS_ORIGIN`        | La dirección que abren los usuarios: un esquema y un host, y un puerto si hace falta, sin ruta. Debe ser `https://` y un nombre de dominio, nunca una dirección IP; el HTTP sin cifrar solo funciona en `localhost`. | Ninguno: obligatoria. La plantilla pone `http://` y el dominio generado. |
| `PITRUS_SETUP_TOKEN`   | Se pide para crear la primera cuenta, o para restaurar Pitrus desde sus copias de seguridad de la herramienta. Al menos 32 caracteres.                                                                               | Ninguno. La plantilla genera 64 caracteres hexadecimales aleatorios.     |
| `PITRUS_TRUST_PROXY`   | Los proxies que pueden indicar la dirección de un cliente: direcciones IP, subredes, las palabras `loopback`, `linklocal` y `uniquelocal`, o nombres de host, separados por comas.                                   | `loopback`. La plantilla pone `dokploy-traefik`, en el archivo compose.  |
| `PITRUS_RP_ID`         | El dominio al que están ligadas las llaves de acceso: el host de `PITRUS_ORIGIN`, o un dominio del que forma parte. Consérvelo: una llave de acceso solo responde en su dominio.                                     | El host de `PITRUS_ORIGIN`.                                              |
| `PITRUS_DATABASE`      | El archivo de los datos de la herramienta, la base de datos propia de Pitrus. Manténgalo en el volumen que la plantilla monta en `/var/lib/pitrus`.                                                                  | `/var/lib/pitrus/pitrus.sqlite`, definido por la imagen.                 |
| `PITRUS_AGENT_IMAGE`   | La imagen de los agentes que instala Pitrus, con su etiqueta. Sin ella, Pitrus no instala ningún agente.                                                                                                             | El agente de la misma versión, definido al construir la imagen.          |
| `PITRUS_CHECK_UPDATES` | `false` impide que Pitrus busque por sí solo sus versiones nuevas. **Comprobar ahora**, en la página de la versión, sigue haciéndolo.                                                                                | `true`                                                                   |
| `PITRUS_HOST`          | La dirección en la que escucha el servidor.                                                                                                                                                                          | `0.0.0.0`                                                                |
| `PITRUS_PORT`          | El puerto en el que escucha el servidor. El dominio del servicio se dirige a este puerto: cambie ambos a la vez.                                                                                                     | `3000`                                                                   |
| `PITRUS_WEB_ROOT`      | La carpeta de la interfaz web construida. Déjela como la define la imagen.                                                                                                                                           | `/app/web`, definido por la imagen.                                      |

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
