---
sourceHash: 876583932edac4fa
---

# Modelo de seguridad {#security-model}

Pitrus puede leer todos los datos de las bases de datos que protege, y reemplazarlos: trátelo como el servicio más
sensible que ejecuta. Esta página indica qué claves existen, quién tiene cada una, qué protege las copias y contra qué
no protege Pitrus. La [arquitectura](../architecture.md), sección 6, expone todas las reglas en detalle, y los
[registros de decisiones de arquitectura](../adr), sus motivos.

## Las claves, y quién las tiene {#the-keys-and-who-holds-them}

| Clave                             | Lo que hace                                                                                                   | Quién la tiene                                                                                                                                                                                                   |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Clave maestra**                 | Cualquier copia se puede leer con su clave privada, y con nada más.                                           | Usted: el archivo descargado en la primera visita, guardado lejos del servidor. Pitrus la guarda sellada para cada administrador (por defecto), o no la guarda en absoluto. Los agentes tienen su clave pública. |
| **Claves de cadena**              | Un par de claves por cadena de copias: las copias y el registro de la cadena se cifran para su clave pública. | El agente la crea, sella su clave privada para la clave maestra, la guarda en el bucket con la cadena y la olvida.                                                                                               |
| **Clave de firma del agente**     | El agente firma con ella el índice de cada cadena.                                                            | El agente. Creada en su navegador, certificada con la clave maestra, sellada para cada administrador.                                                                                                            |
| **Clave de cuenta**               | La clave de cada administrador, que abre las claves selladas para esa persona.                                | Sellada por una llave de acceso que admite PRF, o por una frase de contraseña. Ni el secreto de la llave de acceso ni la frase de contraseña llegan al servidor.                                                 |
| **Clave de API de la plataforma** | Permite a Pitrus ejecutar operaciones en Dokploy: proteger, instalar un agente, restaurar, descartar.         | Sellada para los administradores, o desechable, o ninguna en modo manual. El servidor la guarda solo en memoria, 15 minutos como máximo, para una sola sesión.                                                   |
| **Clave de firma de la interfaz** | Firma las copias de seguridad de la herramienta.                                                              | La interfaz, certificada una vez por la clave maestra.                                                                                                                                                           |
| **Clave de almacenamiento**       | Escribe las copias en el bucket.                                                                              | La interfaz, en sus datos de la herramienta, y los agentes. Un agente puede tener una clave propia, limitada a su carpeta (**Agentes**, **Clave de almacenamiento**).                                            |

La clave maestra solo se abre en su navegador. Nunca llega al servidor, a un agente ni a un trabajo: el navegador la
crea, la desella, certifica los agentes con ella y abre solo las claves de cadena que necesita una restauración.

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

## Llaves de acceso y sesiones {#passkeys-and-sessions}

- Inicio de sesión solo por llave de acceso, por HTTPS, en la dirección de `PITRUS_ORIGIN`. Cada administrador recibe
  códigos de recuperación, cada uno utilizable una vez, para una llave de acceso perdida o un cambio de dirección.
- **Una sesión robada no cambia las claves.** Todo cambio de las claves o de un ajuste secreto, el reemplazo de los
  códigos de recuperación y la creación de una invitación vuelven a pedir su llave de acceso, aunque tenga la sesión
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
- **Quién guarda la clave maestra.** Si Pitrus la guarda sellada, una restauración solo pide una llave de acceso. Si no
  la guarda, nada en el servidor puede abrir las copias, pero cada restauración y cada nuevo agente piden el archivo.
- **El modo de acceso.** El modo manual no da a Pitrus ninguna clave de Dokploy, pero usted mismo aplica cada paso:
  relea lo que pega en Dokploy, ya que una interfaz comprometida podría darle un archivo compose dañino.
- **Exposición.** Nada exige que la interfaz sea accesible desde Internet: los agentes nunca se conectan a ella.
  Póngala detrás de un proxy de acceso o de una VPN que la siga sirviendo por HTTPS en su dominio. Incluso puede
  detener su servicio en Dokploy cuando no la use: las copias continúan sin ella, y la dirección de señal de vida de
  cada agente asume su supervisión.

## Operaciones destructivas {#destructive-procedures}

Descartar una base de datos restaurada, conmutar y eliminar a un administrador piden que usted escriba un nombre y
confirme con su llave de acceso. Una restauración siempre va junto a la original. Pitrus nunca elimina copias como
efecto secundario de un cambio de ajustes, y nunca elimina un bucket ni desactiva su versionado.

## Contra qué no protege Pitrus {#what-pitrus-does-not-protect-against}

- **Quien controle el servidor de la interfaz** puede cambiar la página que sirve, y tomar las claves la próxima vez
  que un administrador las desbloquee.
- **Una clave de Dokploy que puede crear un servicio equivale al control del servidor**: Dokploy despliega un archivo
  compose sin comprobar su contenido. Mantenga limitado el miembro de Pitrus, prefiera las claves desechables o el modo
  manual si eso le importa, y sepa que el miembro dedicado sigue viendo el nombre y el estado de cada contenedor del
  servidor.
- **Un agente comprometido** lee sus bases de datos en directo.
- **Las claves de cadena durante una restauración** las puede leer quien lea el trabajo de la restauración en Dokploy
  en ese momento.
- **Su navegador**: una extensión o un programa malicioso en él puede leer lo que abre la página.
- **Un administrador que se fue** conserva lo que vio: la clave maestra no se puede revocar.
- **Una clave maestra perdida** sin ninguna copia sellada restante: nadie puede leer las copias, ni siquiera usted.
- **El mismo servidor para todo**: si el servidor de la interfaz es también el servidor de las bases de datos, perderlo
  supone perder ambos. Las copias y las copias de seguridad de la herramienta se quedan en el bucket: consulte
  [recuperar Pitrus](recover-the-tool.md).

¿Ha encontrado una vulnerabilidad? Comuníquela en privado, como explica [SECURITY.md](../../SECURITY.md).
