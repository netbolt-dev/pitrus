---
sourceHash: 4e00fba9a65d4b70
---

# Proteger una base de datos {#protect-a-database}

Esta guía protege una base de datos PostgreSQL de Dokploy: Pitrus instala el agente de su servidor si no hay ninguno,
prepara la base de datos para las copias continuas, y el agente empieza su primera copia completa. Supone que Pitrus
está [instalado](install.md), con el acceso a Dokploy, el almacenamiento y la clave maestra configurados.

Pitrus admite PostgreSQL 15 a 19. Restaura una base de datos que ejecuta una de cuatro imágenes de Docker Hub: la imagen
oficial de PostgreSQL, `postgres`, o una de las tres construidas sobre ella que conservan su punto de entrada,
`postgis/postgis`, `pgvector/pgvector` y `timescale/timescaledb`. Las pruebas restauran PostGIS, pgvector y TimescaleDB
sobre PostgreSQL 17: sus extensiones y sus índices, y las hipertablas de TimescaleDB, comprimidas o no, sus agregados
continuos y sus tareas programadas. Pitrus hace copias de una base de datos sobre cualquier otra imagen, incluida una
propia construida sobre la imagen oficial, pero se niega a restaurarla: la página **Proteger** lo advierte (paso 2). No
se instala nada en la imagen de la base de datos.

## Lo que hace la protección en Dokploy {#what-protecting-does-on-dokploy}

| Paso                                      | Lo que hace Pitrus en Dokploy                                                                                                                                                                                                                                             |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Instalar el agente (una vez por servidor) | Crea el servicio compose del agente en el servidor de la base de datos y lo despliega.                                                                                                                                                                                    |
| Escribir los ajustes de arranque          | Monta un archivo de reglas de conexión en el servicio de la base de datos, en lugar de su propio `pg_hba.conf`: las reglas del agente, y luego las de la imagen oficial de PostgreSQL. Define sus argumentos de arranque, para que se la pueda seguir como a una réplica. |
| Reiniciar la base de datos                | Vuelve a desplegar la base de datos, como usted aceptó: sus conexiones se cortan un momento.                                                                                                                                                                              |
| Crear la cuenta de replicación            | Ejecuta un trabajo, un servicio compose efímero junto a la base de datos, que crea la cuenta con la que se conecta el agente; luego elimina el trabajo.                                                                                                                   |
| Hacer que el agente la siga               | Añade la base de datos a las variables del agente y vuelve a desplegar el agente. El agente transmite entonces el registro de la base de datos, hace la primera copia completa y envía ambos, cifrados.                                                                   |

Pitrus nunca toca sus aplicaciones: conservan sus cadenas de conexión, y solo se nota el reinicio. Todos los servicios
que crea Pitrus tienen un nombre `pitrus-…`.

## 1. Asignar la base de datos al miembro de Pitrus {#1-give-the-database-to-pitruss-member}

Con una clave, Pitrus ve las bases de datos que se asignaron a su miembro dedicado en Dokploy, y solo esas. Para una
base de datos creada después del miembro: asígnela primero al miembro, en Dokploy, en los permisos del miembro. En modo
manual, Pitrus no lee nada de Dokploy: usted indica lo que Dokploy muestra de la base de datos (paso 2).

## 2. Abrir la base de datos {#2-open-the-database}

1. En Pitrus, abra **Bases de datos**. En **Por proteger en Dokploy**, Pitrus enumera las bases de datos que ve su
   clave, de un motor que admite, que todavía no están protegidas. Para enumerarlas, el servidor necesita la clave de
   Dokploy para su sesión. En el nivel simple, el navegador entrega por sí solo la clave sellada. Si no, la página la
   pide: abra allí sus claves o, con una clave desechable, haga clic en **Ajustes del acceso** y péguela.
2. Haga clic en **Proteger** en la fila de la base de datos. **Ubicación** da su proyecto y su entorno en Dokploy: es lo
   que distingue dos bases de datos con el mismo nombre, aquí y en cada página que las nombra.

En modo manual, haga clic en su lugar en **Proteger una base de datos a mano**, indique lo que muestran las pantallas
de la base de datos en Dokploy y luego haga clic en **Comprobar la base de datos**. Un campo que la comprobación
necesita y que se deja vacío se marca **Por rellenar.**

La página **Proteger** avanza en tres pasos, **La base de datos**, **Agente del servidor** y **Antes de proteger**, cada
uno marcado como hecho, en curso o por venir. El primero muestra la base de datos, su imagen, su servidor y su
ubicación. Solo advierte de los problemas que encuentra:

- El agente no puede llegar a una base de datos que no está en la red de Dokploy: Pitrus lo indica.
- No se puede proteger una base de datos cuya contraseña principal Dokploy no proporciona: Pitrus la necesita para
  crear la cuenta de replicación.
- Cualquiera de los dos detiene la página en su primer paso: no se instala ningún agente para una base de datos que
  no se ha podido proteger.
- Si Pitrus no puede leer cómo arranca la base de datos, se harán copias, pero no será posible restaurarla hasta que
  su comando de arranque se pase en sus argumentos.
- Si la base de datos usa una imagen que Pitrus no restaura (véase más arriba), se harán copias, pero no será posible
  restaurarla hasta que use una de las cuatro imágenes, sea cual sea su arranque: Pitrus advierte entonces de la
  imagen, no del arranque.
- Para continuar pese a cualquiera de las dos advertencias, marque **Entiendo que una restauración no es posible tal
  como están las cosas**.

## 3. Ver el agente del servidor {#3-look-at-the-agent-of-the-server}

Un agente sirve a todas las bases de datos de su servidor. Si todavía no se ejecuta ninguno allí, la sección **Agente
del servidor** indica que Pitrus lo instala con la protección: no hay nada que hacer.

**Opciones del agente** contiene un solo ajuste opcional, la **Dirección de señal de vida**: una dirección https de un
servicio de supervisión (del tipo Healthchecks). El agente la llama a intervalos regulares, y ese servicio le avisa
cuando las llamadas se detienen, aunque todo el servidor haya caído junto con Pitrus. Es un secreto: Pitrus nunca la
vuelve a mostrar. Puede configurarla más adelante en **Agentes**.

La clave de firma del agente se crea en su navegador, se certifica con la clave maestra y se sella para cada
administrador, y para la clave maestra, para que el archivo de rescate la devuelva: el servidor nunca la ve en claro.

## 4. Proteger la base de datos {#4-protect-the-database}

1. **Versión del motor**: se lee de la etiqueta de la imagen cuando la indica. Corríjala si hace falta: el primer
   trabajo la comprueba.
2. Haga clic en **Proteger la base de datos**. Mientras la casilla de arriba no esté marcada, cuando la página la pide,
   el botón no está disponible y muestra el motivo al lado.
3. La confirmación indica todo lo que ocurre: el agente se instala primero si no hay ninguno, y **la base de datos se
   reinicia una vez**: sus conexiones se cortan un momento. Elija el momento oportuno y luego haga clic en **Proteger**.
   Si Pitrus no guarda la clave maestra, proporcione ahí el archivo de rescate: certifica la clave del agente.

Ese clic lo inicia todo. La página **Instalación de un agente** sigue sus pasos, **Certificado del agente escrito**,
**Agente desplegado**, **Primer estado del agente leído**, y luego la página **Protección de una base de datos** sigue
los suyos: **Base de datos comprobada**, **Ajustes de arranque escritos**, **Base de datos reiniciada**, **Ajustes
comprobados tras el reinicio**, **Cuenta de replicación creada**, **Ajustes del agente actualizados**, **El agente sigue
la base de datos**. En el nivel simple, una sigue a la otra por sí sola. En el nivel estricto (consulte
[con qué frecuencia pide Pitrus su inicio de sesión](install.md#choose-how-often-pitrus-asks-for-your-sign-in)), haga
clic en **Proteger la base de datos** entre las dos, y su inicio de sesión lo confirma. El reinicio que usted aceptó no
se vuelve a pedir, salvo que haya salido de la página: la operación espera entonces, en **Esperando su conformidad**, a
que usted marque **Acepto** y haga clic en **Reanudar**.

Mientras el agente arranca, o la base de datos se reinicia, la página indica **Esperando al agente**. El agente da
noticias una vez por minuto: cuente entre uno y dos minutos. La página se actualiza sola, y no hace falta tocar
**Reanudar** ni **Limpiar**. Pasados cinco minutos, lea los logs del agente en Dokploy.

El servidor guarda la clave de firma del agente y la clave de Dokploy durante 15 minutos como máximo. Si ya no tiene una
de ellas cuando la operación la necesita, en el nivel simple el navegador vuelve a dársela por sí solo, mientras la
página esté abierta. En el nivel estricto, la página la pide: haga clic en **Entregar la clave del agente**, o vuelva a
entregar la clave de Dokploy, y la operación continúa.

Cada paso comprueba primero lo que ya está hecho. Si una operación se detiene (un error, un reinicio de Pitrus, una
clave que caducó tras sus 15 minutos), su página indica por qué y ofrece **Reanudar**, que continúa desde donde estaba,
o **Limpiar**, que quita lo que esa operación creó en Dokploy y nada más.

En modo manual, primero se instala el agente, con **Instalar el agente**, y luego la base de datos se protege desde la
misma página. Cada paso es una instrucción para Dokploy (el archivo compose que pegar, los ajustes que copiar), con
**Está hecho** una vez que usted la haya aplicado. Siga las instrucciones que da la página.

## 5. Seguir la primera copia {#5-watch-the-first-backup}

La **Vista general** enumera las bases de datos protegidas en **Bases de datos protegidas**. La **Ventana de
restauración** de una base de datos indica **Ninguna por ahora** hasta que termina su primera copia completa; después
muestra los minutos a los que se puede restaurar, desde el final de esa copia hasta el último cambio que demuestra el
registro enviado, al segundo. La vista general también muestra la última copia completa, el retraso de envío y el
registro que retiene el agente, y señala los que superan el umbral de alerta del agente.

> [!IMPORTANT]
> Mientras el agente no recoge el registro de una base de datos (el agente está detenido, o sus envíos fallan), la base
> de datos le guarda el registro, hasta 2 GiB (`max_slot_wal_keep_size`, que la protección define). A partir de 1 GiB,
> el agente alerta; un agente detenido no puede hacerlo, y Pitrus alerta en su lugar de que está silencioso. Pasados
> 2 GiB, la base de datos descarta el registro: los minutos desde ese momento hasta la siguiente copia completa, que el
> agente hace entonces, no se pueden restaurar. Consulte [responder a una alerta](alerts.md#log-retained).

Pitrus comprueba el bucket cada minuto. **Comprobar ahora** lo comprueba de inmediato. La ventana aparece en la primera
comprobación tras el final de la copia completa, así que **Copia completa** puede mostrar su hora hasta un minuto
antes de que aparezca la ventana. Una restauración solo alcanza minutos enteros: la página **Restaurar** muestra la
misma ventana a partir del primer minuto entero que contiene.

En una base de datos con poca actividad, el final de la ventana es el último cambio escrito, no el último envío: si no
se escribe nada, se queda donde está mientras el retraso de **Envíos** sigue cerca de cero. Es lo esperado.

Cuando la operación de protección está **Terminada**, **Volver a las bases de datos** regresa a **Bases de datos**; la
ventana está en la **Vista general**.

## Renombrar una base de datos {#rename-a-database}

Dokploy propone el mismo nombre, `database`, para cada base de datos nueva. Para dar uno propio a una de ellas, abra el
menú **Más acciones** (los tres puntos) en su fila de **Bases de datos**, elija **Renombrar**, escriba el nombre y haga
clic en **Renombrar la base de datos**. Dokploy también muestra el nombre nuevo. La base de datos no se reinicia, y sus
aplicaciones se conectan a ella como antes: el nombre interno que usan no cambia.

También puede renombrarla en Dokploy: Pitrus toma el nombre nuevo la próxima vez que lee Dokploy, por ejemplo cuando
usted abre **Bases de datos**. En modo manual, donde Pitrus no accede a Dokploy, una base de datos protegida conserva el
nombre que usted escribió.

- Un nombre no puede empezar por `pitrus-`: con esos nombres Pitrus encuentra lo que crea.
- Una base de datos que Pitrus restauró no se puede renombrar, por la misma razón, y tampoco debe renombrarse en
  Dokploy: Pitrus ya no la encontraría para descartarla.
- Las alertas que envía el propio agente conservan el nombre anterior hasta que se vuelven a escribir sus ajustes, por
  ejemplo cuando se protege o se desactiva una base de datos de su servidor.

## Desactivar una base de datos {#deactivate-a-database}

En **Bases de datos**, abra el menú **Más acciones** (los tres puntos) de una base de datos protegida y elija
**Desactivar**. El agente deja de hacer sus copias y libera lo que guardaba para ella; las copias hechas hasta
entonces se quedan en el bucket. Marque **Quitar también los ajustes de arranque que añadió Pitrus** para retirar sus
argumentos y sus reglas de conexión, lo que reinicia la base de datos; si no, se quedan, inofensivos, listos para una
nueva protección. Haga clic en **Desactivar la base de datos** para confirmar.

## En un teléfono {#on-a-phone}

Proteger una base de datos instala un agente y pide claves: en un teléfono, la página indica que se hace en un
ordenador. Renombrarla también. La lista de bases de datos sigue siendo legible en él.
