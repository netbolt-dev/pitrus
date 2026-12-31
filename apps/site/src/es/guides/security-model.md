---
sourceHash: 850cf07179dbddc3
---

# Modelo de seguridad {#security-model}

Pitrus puede leer todos los datos de las bases de datos que protege, y reemplazarlos: trátelo como el servicio más
sensible que ejecuta. Esta página indica qué claves existen, quién tiene cada una, qué protege las copias y contra qué
no protege Pitrus. La [arquitectura](../architecture.md), sección 6, expone todas las reglas en detalle, y los
[registros de decisiones de arquitectura](../adr), sus motivos.

## Las claves, y quién las tiene {#the-keys-and-who-holds-them}

| Clave                             | Lo que hace                                                                                                   | Quién la tiene                                                                                                                                                                                                                |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Clave maestra**                 | Cualquier copia se puede leer con su clave privada, y con nada más.                                           | Usted: el archivo de rescate descargado en la primera visita, guardado lejos del servidor. Pitrus la guarda sellada para cada administrador (por defecto), o no la guarda en absoluto. Los agentes tienen su clave pública.   |
| **Claves de cadena**              | Un par de claves por cadena de copias: las copias y el registro de la cadena se cifran para su clave pública. | El agente la crea, sella su clave privada para la clave maestra, la guarda en el bucket con la cadena y la olvida.                                                                                                            |
| **Clave de firma del agente**     | El agente firma con ella el índice de cada cadena.                                                            | El agente. Creada en su navegador, certificada con la clave maestra, sellada para cada administrador y para la clave maestra.                                                                                                 |
| **Clave de cuenta**               | La clave de cada administrador, que abre las claves selladas para esa persona.                                | Sellada por una llave de acceso que admite PRF, por su contraseña o por la contraseña de las copias de seguridad. Ninguno de estos secretos llega al servidor. En el nivel simple, su navegador también la recuerda, cerrada. |
| **Clave de API de la plataforma** | Permite a Pitrus ejecutar operaciones en Dokploy: proteger, instalar un agente, restaurar, descartar.         | Sellada para los administradores, o desechable, o ninguna en modo manual. El servidor la guarda solo en memoria, 15 minutos como máximo, para una sola sesión.                                                                |
| **Clave de firma de la interfaz** | Firma las copias de seguridad de la herramienta.                                                              | La interfaz, certificada una vez por la clave maestra.                                                                                                                                                                        |
| **Clave de almacenamiento**       | Escribe las copias en el bucket.                                                                              | La interfaz, en sus datos de la herramienta, y los agentes. Un agente puede tener una clave propia, limitada a su carpeta (**Agentes**, **Clave de almacenamiento**).                                                         |

La clave maestra solo se abre en su navegador, tanto en el nivel simple como en el estricto. Nunca llega al servidor, a
un agente ni a un trabajo: el navegador la crea, la desella, certifica los agentes con ella y abre solo las claves de
cadena que necesita una restauración.

## La forma en que inicia sesión {#the-way-you-sign-in}

Cada administrador elige cómo inicia sesión, y puede conservar varias formas: llaves de acceso, y una contraseña.

| Lo que ocurre                                       | Llave de acceso                      | Contraseña + TOTP                                                 | Solo contraseña   |
| --------------------------------------------------- | ------------------------------------ | ----------------------------------------------------------------- | ----------------- |
| Le roban o adivinan su contraseña                   | No hay ninguna                       | El código lo impide                                               | La cuenta se abre |
| Un sitio falso imita a Pitrus                       | No obtiene nada                      | Inicia sesión, si usa el código al instante                       | Lo obtiene todo   |
| Alguien copia el disco del servidor                 | Ninguna clave                        | La contraseña se puede adivinar en él, y entonces abre las copias | Lo mismo          |
| Cambia la dirección de Pitrus                       | Las llaves de acceso ya no responden | Nada cambia                                                       | Nada cambia       |
| Alguien toma el control del servidor de la interfaz | Las claves, cuando usted vuelva      | Lo mismo, y la contraseña                                         | Lo mismo          |

- **Una cuenta vale lo que la menos protegida de sus formas de entrar**, y como cada administrador puede hacerlo todo,
  Pitrus vale lo que su cuenta menos protegida. **Administradores** muestra la protección de cada una.
- **Su contraseña nunca sale de su navegador.** Abre ahí sus claves, y firma un desafío del servidor: ni el servidor, ni
  un proxy, ni un log la ven. Pitrus no puede restablecerla.
- **El TOTP protege el inicio de sesión, no las copias**: ningún código interviene en el cifrado. Contra una copia del
  disco del servidor, solo protege la contraseña. Argon2id ralentiza cada intento de adivinarla, y la longitud de su
  contraseña hace el resto.
- **Las contraseñas incorrectas se frenan.** Tras cinco fallos seguidos con un nombre, el siguiente intento espera 30
  segundos, y luego el doble con cada fallo, 15 minutos como máximo. Una llave de acceso y el archivo de rescate siguen
  funcionando mientras tanto.
- **Una llave de acceso que no puede abrir claves** (sin la extensión PRF) va acompañada de una contraseña de las copias
  de seguridad, que las abre y no inicia la sesión de nadie. Una copia del disco del servidor también permite adivinar
  esa contraseña.

## Simple o estricto {#simple-or-strict}

Usted elige con qué frecuencia pide Pitrus su inicio de sesión, en la **Seguridad** de su cuenta, en **¿Cuándo volver a
pedir su inicio de sesión?**, para todos los administradores. En el nivel **estricto** (**En cada restauración y en cada
protección**), sus claves se cierran después de cada operación, y su inicio de sesión las abre cada vez. En el nivel
**simple** (**Una vez, al abrir Pitrus**), iniciar sesión las abre, y su navegador las recuerda durante el tiempo que
usted eligió, 30 días como máximo.

Lo que puede hacer un ladrón con lo que se llevó:

| Lo que tiene el ladrón                                   | En el nivel estricto                                 | En el nivel simple                                                 |
| -------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------ |
| Una copia del disco del servidor                         | Ninguna clave, pero se puede adivinar una contraseña | Lo mismo                                                           |
| La cookie de su sesión, en el ordenador del ladrón       | Lee las listas, durante horas                        | Lee las listas, durante el tiempo que usted eligió. No inicia nada |
| El control del servidor de la interfaz                   | Las claves, cuando usted haga su próxima operación   | Las claves, la próxima vez que usted abra una página de Pitrus     |
| El ordenador de usted, desbloqueado y con Pitrus abierto | Lee las listas; cualquier operación se rechaza       | Restaura y protege bases de datos, y puede copiar sus claves       |
| Su archivo de rescate                                    | Inicia sesión con un código, lee todas las copias    | Inicia sesión con un código, lee todas las copias                  |

La cuarta línea es el precio del nivel simple. Una duración corta lo reduce, y también bloquear su pantalla y **Bloquear
y cerrar sesión**, que olvida las claves de inmediato.

**Su inicio de sesión se pide en ambos niveles** antes de lo que no se puede deshacer o cambia quién tiene las claves:
descartar una base de datos restaurada, confirmar una conmutación, desactivar una base de datos, cada ajuste, cada
cambio de una clave, de una forma de entrar o del archivo de rescate, los administradores, y el propio nivel. Solo la
primera visita guarda sus pasos sin volver a pedirlo, mientras complete lo que estaba vacío.

**Lo que recuerda el navegador.** Conserva su clave de cuenta cifrada, con una clave que ningún script puede exportar y
con una mitad que solo tiene el servidor. Una copia de los archivos del navegador no abre nada sin su sesión; una copia
del servidor no abre nada sin su navegador. El navegador firma cada solicitud que cambia algo: la cookie de una sesión
copiada en otro lugar no cambia nada.

Dos límites del nivel simple:

- Una operación que dura más de 15 minutos vuelve a recibir las claves del navegador, así que solo continúa por sí sola
  mientras una de sus páginas esté abierta. Si no, espera, y continúa cuando usted vuelve; una operación que
  elimina o reemplaza datos espera a que usted haga clic en **Reanudar**.
- Safari borra lo que guarda un sitio después de siete días sin visitas: usted vuelve entonces a iniciar sesión. En una
  ventana privada, o cuando el navegador se niega a guardar nada, Pitrus pide su inicio de sesión cada vez, como en el
  nivel estricto.

Una instalación actualizada desde una versión en la que nadie hizo esta elección está en el nivel estricto, y sigue así
hasta que alguien lo cambie.

## Lo que el agente nunca tiene {#what-the-agent-never-holds}

- Una clave de API de Dokploy: funciona de forma autónoma y no abre ningún puerto. Pitrus le da sus ajustes mediante las
  variables de su servicio y un despliegue, el único canal.
- La contraseña principal de una base de datos: se conecta con una cuenta limitada a la replicación, que aun así lee
  cada cambio. Su contraseña es la barrera: la base de datos acepta esa cuenta desde todas las redes en las que está su
  contenedor, y desde fuera cuando su puerto está publicado.
- Una clave privada de la clave maestra: cifra solo con claves públicas.

Un agente comprometido puede leer sus bases de datos en directo, pero no el historial de copias: están cifradas para
claves de cadena que el agente olvidó.

## Cifrado y firma {#encryption-and-signing}

- **Cifrado antes de salir del servidor.** El agente cifra las copias y el registro con
  [age](https://age-encryption.org), con claves híbridas poscuánticas (ML-KEM y X25519): las copias se conservan mucho
  tiempo, y un cifrado capturado hoy podría romperse más adelante. Pitrus rechaza cualquier otra clave.
- **Firmado.** age no autentica quién cifró, y la clave pública maestra no es ningún secreto: cualquiera que pueda
  escribir en el bucket podría dejar allí una cadena falsa. El agente firma el índice de cada cadena, el tamaño y la
  huella de cada objeto, con su clave de firma certificada. Pitrus rechaza cualquier objeto que el índice no enumere, o
  cuyo tamaño o huella difiera, y trata un flujo como no fiable hasta haberlo leído hasta el final.
- **Ningún comando procedente de una copia.** Una restauración nunca ejecuta un comando que traiga una copia, ni
  siquiera de un agente comprometido que pueda firmar: los ajustes que ejecutan comandos se neutralizan en la base de
  datos restaurada, que toma sus ajustes de arranque solo de la plataforma.
- **Claves de cadena durante una restauración.** Su navegador abre las claves de cadena que necesita la restauración y
  las entrega al servidor, que las guarda solo en memoria, 15 minutos como máximo, y las olvida una vez leídas las
  copias. Pasan por la propia base de datos de Dokploy y por las variables del trabajo mientras este se ejecuta:
  quien pueda leer ese servicio en Dokploy en ese momento, o una copia de la base de datos de Dokploy hecha en ese
  momento, puede verlas.

## El archivo de rescate y las sesiones {#the-rescue-file-and-sessions}

- **El archivo de rescate lo devuelve todo**: sus códigos de recuperación inician su sesión, cada uno una vez, y su
  clave maestra vuelve a abrir las copias y las claves de firma de los agentes. Quien lo encuentre puede hacer lo mismo:
  guárdelo lejos del servidor y del almacenamiento. Un administrador invitado solo recibe códigos de recuperación, que
  abren su cuenta y no las copias. La clave de API de Dokploy no está en el archivo: usted crea otra.
- **Un nuevo archivo de rescate** inutiliza los códigos del antiguo, pero el archivo antiguo sigue leyendo las copias,
  para quien llegue al almacenamiento: destrúyalo.
- **Una sesión robada no cambia las claves.** Todo cambio de las claves o de un ajuste secreto, el reemplazo de los
  códigos de recuperación y la creación de una invitación vuelven a pedir su inicio de sesión, aunque tenga la sesión
  iniciada.
- **Las nuevas claves de cuenta se comprueban.** Una clave de cuenta creada o reemplazada queda pendiente de
  confirmación hasta que otro administrador compruebe su huella con su propietario, de viva voz o en persona, antes de
  compartir las claves con esa persona.
- **Un administrador se va**: otro elimina su cuenta (escribiendo su nombre). Lo que esa persona podía abrir, puede
  haberlo conservado: la página indica entonces qué reemplazar. La clave de Dokploy se puede reemplazar; la clave
  maestra no se puede revocar, y las copias hechas hasta entonces siguen siendo legibles con ella.

## Los datos propios de la interfaz {#the-interfaces-own-data}

- La clave secreta del almacenamiento y la dirección de las alertas se guardan en claro en los datos de la
  herramienta, un archivo que solo lee el proceso de Pitrus, y son de solo escritura desde la interfaz: nunca se
  vuelven a mostrar una vez guardadas.
- Las copias de seguridad de la herramienta se cifran para la clave maestra y se firman con la clave de firma de la
  interfaz: una falsificada se rechaza en una restauración.
- Los secretos nunca llegan a un log ni al registro de auditoría: claves, contraseñas, tokens, URL prefirmadas,
  direcciones de webhook.
- Cada dirección a la que llama el servidor (el panel de Dokploy, el almacenamiento, el canal de alertas) se comprueba
  al guardarla y en cada conexión: nunca una dirección de loopback, de enlace local o de metadatos, `http:` sin cifrar
  solo hacia direcciones privadas, y sin seguir ninguna redirección.
- El servidor busca sus versiones nuevas en el registro público de su imagen, sin cuenta, y no envía nada sobre su
  instalación. `PITRUS_CHECK_UPDATES=false` impide que lo haga por sí solo.
- Una actualización desde la interfaz instala la imagen que nombra ese registro, fijada por su huella: usted confía en
  quien publica Pitrus, como cuando lo instaló. Nada se instala sin el clic de un administrador.

## El proxy delante de Pitrus {#the-proxy-in-front-of-pitrus}

El registro de auditoría guarda la dirección desde la que llegó cada inicio de sesión. Pitrus la toma de
`X-Forwarded-For` solo cuando la solicitud pasa por el proxy de Dokploy, designado por
`PITRUS_TRUST_PROXY=dokploy-traefik` en la plantilla, y cuyo nombre se resuelve en la red de Dokploy. Cualquier otro
remitente, incluido un cliente que ponga él mismo la cabecera, se registra con su propia dirección. Conserve ese ajuste
tal como lo escribe la plantilla.

## Sus elecciones que cambian la protección {#your-choices-that-change-the-protection}

- **Quién elimina las copias antiguas.** Con reglas de ciclo de vida del bucket, las claves que usted da a Pitrus solo
  necesitan escribir: una clave robada no puede eliminar una copia, pero sí sobrescribirla, y el bucket conserva la
  versión anterior siete días con las reglas que indica Pitrus, más tiempo con el bloqueo de objetos. Si Pitrus elimina,
  su clave puede eliminar, y todas las páginas advierten de que el historial no está protegido. Active el versionado en
  el bucket: sin él, una clave que solo puede escribir borra una copia escribiendo encima. **Protección del historial**,
  en **Ajustes**, muestra lo que puede hacer la clave de almacenamiento.
- **Cuánto tiempo sigue un dato borrado en las copias de seguridad.** Más que la duración conservada: Pitrus indica el
  plazo al lado. Consulte
  [cuánto tarda en desaparecer de verdad un dato borrado](protect.md#after-how-long-deleted-data-is-really-gone).
- **La forma en que inicia sesión**: consulte [más arriba](#the-way-you-sign-in). Prefiera una llave de acceso.
- **Con qué frecuencia pide Pitrus su inicio de sesión**: consulte [simple o estricto](#simple-or-strict).
- **Quién guarda la clave maestra.** Si Pitrus la guarda sellada, una restauración no pide ningún archivo. Si no la
  guarda, nada en el servidor puede abrir las copias, pero cada restauración y cada nuevo agente piden el archivo.
- **El modo de acceso.** El modo manual no da a Pitrus ninguna clave de Dokploy, pero usted mismo aplica cada paso:
  relea lo que pega en Dokploy, ya que una interfaz comprometida podría darle un archivo compose dañino.
- **Exposición.** Nada exige que la interfaz sea accesible desde Internet: los agentes nunca se conectan a ella.
  Póngala detrás de un proxy de acceso o de una VPN que la siga sirviendo por HTTPS en su dominio. Incluso puede
  detener su servicio en Dokploy cuando no la use: las copias continúan sin ella, y la dirección de señal de vida de
  cada agente asume su supervisión.

## Operaciones destructivas {#destructive-procedures}

Descartar una base de datos restaurada, conmutar y eliminar a un administrador le piden que escriba un nombre, y luego
su inicio de sesión. Una restauración siempre va junto a la original. Pitrus nunca elimina copias como efecto secundario
de un cambio de ajustes, y nunca elimina un bucket ni desactiva su versionado.

## Contra qué no protege Pitrus {#what-pitrus-does-not-protect-against}

- **Quien controle el servidor de la interfaz** puede cambiar la página que sirve, y tomar las claves la próxima vez que
  un administrador las abra: en su próxima operación en el nivel estricto, en su próxima visita en el simple.
- **Una clave de Dokploy que puede crear un servicio equivale al control del servidor**: Dokploy despliega un archivo
  compose sin comprobar su contenido. Mantenga limitado el miembro de Pitrus, prefiera las claves desechables o el modo
  manual si eso le importa, y sepa que el miembro dedicado sigue viendo el nombre y el estado de cada contenedor del
  servidor.
- **Un agente comprometido** lee sus bases de datos en directo.
- **Las claves de cadena durante una restauración** las puede leer quien lea el trabajo de la restauración en Dokploy
  en ese momento.
- **Su navegador**: una extensión o un programa malicioso en él puede leer lo que abre la página. En el nivel simple, no
  necesita esperar a una operación.
- **Un administrador que se fue** conserva lo que vio: la clave maestra no se puede revocar.
- **Una clave maestra perdida** sin ninguna copia sellada restante: nadie puede leer las copias, ni siquiera usted.
- **El mismo servidor para todo**: si el servidor de la interfaz es también el servidor de las bases de datos, perderlo
  supone perder ambos. Las copias y las copias de seguridad de la herramienta se quedan en el bucket: consulte
  [recuperar Pitrus](recover-the-tool.md).

¿Ha encontrado una vulnerabilidad? Comuníquela en privado, como explica [SECURITY.md](../../SECURITY.md).
