---
sourceHash: d3e596a2cd7d04b1
description: Cómo protege Pitrus las copias de sus bases de datos PostgreSQL, contra qué no protege, cómo informar de una vulnerabilidad y cómo verificar una versión.
---

# Seguridad {#security}

Pitrus puede leer cada base de datos que protege, y reemplazarla: trátelo como el servicio más sensible que ejecuta.
Esta página resume cómo protege las copias y cómo informar de una vulnerabilidad. El
[modelo de seguridad](/guides/security-model) detalla cada clave, quién la tiene y contra qué no protege Pitrus.

## Cómo se protegen las copias {#how-the-backups-are-protected}

- **Cifradas antes de salir del servidor**, con [age](https://age-encryption.org) y claves híbridas poscuánticas, con
  destino a claves que solo abre su clave maestra.
- **Firmadas**: el agente firma el índice de cada cadena. Pitrus rechaza un objeto que el índice no incluya, o cuyo
  tamaño o huella difiera.
- **La clave maestra se queda en su navegador.** Nunca llega al servidor, a un agente ni a un trabajo. Usted la guarda
  en su archivo de rescate, fuera del servidor; Pitrus la conserva sellada para cada administrador, o no la conserva en
  absoluto.
- **El agente no tiene ninguna clave de Dokploy ni ninguna contraseña principal.** Se conecta con una cuenta limitada
  a la replicación, que aun así lee cada cambio, y no abre ningún puerto. Su contraseña es la barrera: la base de datos
  acepta esa cuenta desde todas las redes en las que está su contenedor, y desde fuera cuando su puerto está publicado.
- **Una copia no puede ejecutar comandos.** Una restauración nunca ejecuta un comando que traiga una copia: la base de
  datos restaurada toma sus ajustes de arranque solo de Dokploy.
- **El inicio de sesión que usted elige**, por HTTPS: una llave de acceso, que Pitrus recomienda, o una contraseña, con
  o sin código TOTP. Cada opción muestra contra qué protege. Su contraseña nunca sale de su navegador. Todo cambio de
  las claves o de un ajuste secreto vuelve a pedir su inicio de sesión, incluso con la sesión iniciada.
- **Un solo archivo de rescate** vuelve a iniciar su sesión y a abrir sus copias si pierde todo lo demás: guárdelo lejos
  del servidor.
- **Simple o estricto, usted elige.** En el nivel simple, iniciar sesión abre sus claves, y su navegador las recuerda
  durante un tiempo. En el nivel estricto, su inicio de sesión se pide en cada restauración y en cada protección. El
  [modelo de seguridad](/guides/security-model#simple-or-strict) indica lo que podría hacer un ladrón en cada uno.
- **El historial en el bucket.** Deje que las reglas de ciclo de vida del bucket eliminen las copias antiguas, y dé a
  Pitrus claves que no puedan eliminar: Pitrus indica las reglas y la política de las claves, comprueba lo que puede
  hacer la clave de almacenamiento de la interfaz, y lo advierte en cada página mientras esa clave pueda eliminar o el
  bucket no conserve versiones; la clave propia de un agente no se comprueba. Una clave robada aún puede sobrescribir
  una copia: con el versionado activado, el bucket conserva la versión anterior siete días con las reglas que indica
  Pitrus, más tiempo con el bloqueo de objetos.
- **Nada se envía al proyecto.** Sin telemetría: Pitrus solo se comunica con Dokploy, con sus bases de datos, con su
  bucket, con sus canales de alertas, con la dirección de la señal de vida y con el registro público de su imagen. Allí
  busca sus versiones nuevas, y no envía nada sobre su instalación. `PITRUS_CHECK_UPDATES=false` impide que lo haga por
  sí solo.

## Contra qué no protege Pitrus {#what-pitrus-does-not-protect-against}

Quien controla el servidor de la interfaz, una clave de Dokploy que puede crear servicios, un agente comprometido, su
propio navegador, una clave maestra perdida: el
[modelo de seguridad](/guides/security-model#what-pitrus-does-not-protect-against) indica lo que puede hacer cada uno y
lo que lo limita.

## Informar de una vulnerabilidad {#report-a-vulnerability}

Comuníquela en privado, mediante el informe privado de vulnerabilidades de GitHub: el botón **Report a vulnerability**
de la pestaña **Security** del [repositorio](repo:SECURITY.md). No abra ningún issue, pull request ni discusión pública
sobre ella. Incluya lo que puede hacer un atacante, las versiones y los componentes afectados, y los pasos para
reproducirla.

Las vulnerabilidades del propio Dokploy o de PostgreSQL se comunican a esos proyectos.

## Verificar una versión {#verify-a-release}

Las imágenes de Pitrus las construye únicamente su flujo de publicación, están firmadas con cosign bajo la identidad de
ese flujo, e incluyen un SBOM y una atestación de procedencia de la compilación. La
[política de seguridad](repo:SECURITY.md) da los comandos que comprueban una imagen antes de ejecutarla.
