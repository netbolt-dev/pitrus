---
sourceHash: 5a5682ab1e7d1a0b
---

# Restaurar una base de datos a un minuto {#restore-a-database-to-a-minute}

Esta guía restaura una base de datos protegida tal como estaba en un minuto que usted elige, en una **nueva base de
datos junto a la original**: en el mismo servidor, en el mismo entorno, con la misma imagen. La original no se toca, y
sus aplicaciones siguen usándola. Una vez comprobada la base de datos restaurada, puede [conmutar](switch-over.md) a
ella, o descartarla.

## Lo que hace una restauración en Dokploy {#what-a-restore-does-on-dokploy}

| Paso                                                              | Lo que hace Pitrus en Dokploy                                                                                                                                                                                      |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Entradas de la restauración escritas en el repositorio**        | Nada en Dokploy: la lista de lo que lee la restauración (copias, registro, claves de cadena que abrir) se escribe en el bucket, y queda fija, para que una restauración reanudada lea los mismos objetos.          |
| **Base de datos restaurada creada**                               | Crea una nueva base de datos PostgreSQL junto a la original, con un nombre `pitrus-restore-…`, con la imagen, el arranque y la contraseña principal de la original. No se arranca.                                 |
| **Copias descargadas y descifradas**                              | Ejecuta un trabajo, un servicio compose efímero en ese servidor, que descarga las copias y el registro, comprueba sus firmas, los descifra y llena el volumen de la nueva base de datos; luego elimina el trabajo. |
| **Entradas de la restauración quitadas del repositorio**          | Quita la lista del bucket.                                                                                                                                                                                         |
| **Base de datos restaurada arrancada, reproduciendo el registro** | Arranca la nueva base de datos, que reproduce el registro hasta el minuto elegido.                                                                                                                                 |
| **Registro reproducido hasta el minuto, base de datos abierta**   | Ejecuta un trabajo que abre la base de datos una vez alcanzado el minuto, y lee lo que contiene para el resumen.                                                                                                   |

La base de datos restaurada se ejecuta con el archivado y las tareas programadas desactivados, sea cual sea el ajuste de
la original: no archiva nada y no arranca ninguna tarea propia. Sus suscripciones están desactivadas. Pitrus nunca toca
sus aplicaciones.

## 1. Elegir la base de datos {#1-choose-the-database}

En Pitrus, abra **Bases de datos** y haga clic en **Restaurar** en la fila de la base de datos protegida. Se abre la
página **Restaurar**.

Con una clave, Pitrus necesita la clave de Dokploy para restaurar: si no la tiene, la página lo indica, y la operación
la pide.

## 2. Elegir el minuto {#2-choose-the-minute}

**Ventana de restauración**, junto a la elección, muestra los minutos a los que Pitrus puede restaurar, en la hora de su
dispositivo, leídos del bucket en ese momento: **Restaurable desde el …**, cada tramo y cada hueco que ninguna copia
cubre. La ventana empieza al final de la primera copia completa y termina en el último cambio que demuestra el registro
enviado: en una base de datos con mucha actividad, con menos de un minuto de retraso; en una con poca actividad, el
último minuto en que se escribió algo. Cada tramo empieza en el minuto siguiente al final de su copia. La ventana se lee
al abrir la página: recargue la página para ver los últimos minutos.

1. **Minuto al que restaurar**: elija el **Día** y la **Hora**, en la hora de su dispositivo. La página propone el
   último minuto de la ventana: cámbielo por el minuto que desee, escribiéndolo, en el calendario y las columnas de
   horas y minutos, o con un atajo (**ayer, a la misma hora** entre ellos). El calendario atenúa en gris los días que
   ninguna copia cubre, y marca con un punto un día con un hueco. Un minuto dentro de un hueco se rechaza: la página
   ofrece el minuto anterior y el minuto siguiente. El día en que se atrasa el reloj, una hora que se repite le pide
   elegir cuál de las dos; una hora que el reloj se salta no existe.
2. Si Pitrus no guarda la clave maestra, proporcione el archivo de la clave maestra: abre las claves de cadena y se
   queda en su navegador.
3. En modo manual, escriba la **Contraseña principal** de la original: la base de datos restaurada la recibe, y Pitrus
   la guarda solo para esta sesión.
4. **Opciones avanzadas**, **Imagen de la base de datos restaurada**: opcional. La de la original por defecto; indique
   otra imagen de la misma versión mayor, con su etiqueta, solo cuando la comprobación de la restauración rechace la de
   la original (por ejemplo, una original que ejecuta una versión menor anterior a la que escribió las copias). Debe ser
   una de las imágenes que Pitrus restaura, listadas en [Proteger una base de datos](protect.md).
5. Haga clic en **Restaurar a este minuto**.

La confirmación muestra el minuto en la hora de su dispositivo y el mismo minuto en UTC. Compruebe ambos y luego haga
clic en **Restaurar**.

## 3. Seguir la restauración {#3-follow-the-restore}

Cuando hace clic en **Restaurar**, su navegador abre con la clave maestra (desbloqueada por su llave de acceso, o desde
el archivo que proporcionó) las claves de cadena que necesita la restauración, y las entrega al servidor, que las
guarda en memoria durante 15 minutos como máximo y las olvida, en todas las sesiones, en cuanto se han leído las copias
o se ha limpiado la restauración.

La página de la operación, **Restauración de una base de datos**, se abre en **Lista**, con los pasos anteriores: haga
clic en **Comenzar**, y la página sigue el avance por sí sola. Una vez **Terminada**, muestra también la base de datos
restaurada, la original y el minuto en UTC.

Si el servidor ya no tiene las claves de cadena cuando hay que leer las copias (pasaron los 15 minutos, o el servidor
se reinició), la página muestra **Abrir las claves de cadena**: haga clic en ese botón y luego en **Reanudar**.

Si un trabajo falla, la página lo indica, y sus logs en Dokploy dicen por qué. **Limpiar** quita lo que creó la
restauración, y luego puede empezar una nueva (con otra imagen en las opciones avanzadas, si la imagen se rechazó). Si
la contraseña principal de la original cambió después de empezar la restauración, la base de datos restaurada ya no
se abre con ella: limpie y empiece una nueva restauración.

En modo manual, cada paso es una instrucción para Dokploy: siga las instrucciones que da la página y, al final, pegue
los logs de la tarea del resumen.

## 4. Comprobar la base de datos restaurada {#4-check-the-restored-database}

Cuando la restauración está **Terminada**, la página muestra **Lo que contiene la base de datos restaurada**: cada
tabla, con su número de filas, los ajustes sin los que se ejecuta, y las variables y suscripciones dejadas fuera.
Compruébela antes de usarla: abra su terminal o lea sus logs en Dokploy, donde se ejecuta junto a la original, y busque
en ella lo que motivó la restauración. Usa el usuario, la contraseña y el nombre de base de datos de la original, que
muestra la página de la original en Dokploy: en su terminal, `psql -U <user> -d <database>`, y luego una consulta
propia, por ejemplo las filas más recientes de una tabla que registra cuándo se escribió cada fila, que deberían
detenerse en el minuto que usted eligió. Sus aplicaciones siguen usando la original.

La base de datos restaurada se ejecuta con la imagen, el usuario principal y la contraseña de la original, y con los
ajustes de arranque que Pitrus añadió a la original para sus copias; no se hacen copias de ella.

El resumen enumera como máximo mil tablas, las más grandes primero, y cien suscripciones, y cuenta las demás. Si una
parte no se pudo leer, la página indica que el resumen está incompleto: mire la base de datos restaurada en Dokploy.

## 5. Conservarla o descartarla {#5-keep-or-discard-it}

**Bases de datos** enumera cada base de datos restaurada en **Restauradas**, con la base de datos y el minuto desde
los que se restauró (**Restaurada desde … · a las …**), y la fecha hasta la que Pitrus propone conservarla
(**Conservada hasta el …**, una semana después de la restauración). No se elimina nada en esa fecha: una fecha pasada
solo se señala. Su menú **Más acciones** (los tres puntos) ofrece **Ver la restauración**, que vuelve a abrir la
página de su restauración y su resumen, y **Conservar 7 días más**, que aplaza la fecha. Una base de datos restaurada
es una base de datos de la plataforma como cualquier otra: también aparece en **Por proteger en Dokploy**, con
**Proteger**. Protéjala solo si la conserva de forma definitiva.

Para descartar una base de datos restaurada, elija **Descartar** en su menú **Más acciones**. Esto elimina de Dokploy
esta base de datos restaurada y sus datos; la original y sus copias no se tocan. Escriba el nombre de la base de datos
restaurada para confirmar, haga clic en **Descartar la base de datos restaurada** y confirme con su llave de acceso.

> [!CAUTION]
> Un descarte no se puede deshacer. Tras una [redirección](switch-over.md#repoint), la base de datos restaurada es la
> **Base de datos de trabajo** de sus aplicaciones: descartarla elimina sus datos. Su confirmación lo indica.

La página de la operación, **Descarte de una base de datos restaurada**, se abre en **Lista**: haga clic en
**Comenzar**. Su único paso, **Base de datos restaurada eliminada con sus datos**, abarca lo que sigue.

En Dokploy, un descarte detiene la base de datos restaurada, vacía su volumen con un trabajo, elimina el trabajo y
luego elimina la base de datos. Un descarte ya empezado no se puede limpiar: se reanuda hasta que termina.

## Practicar una restauración {#practise-a-restore}

Una restauración que usted ha practicado es una restauración con la que puede contar. Un ensayo pone a prueba todo el
camino: las copias en el bucket, la clave maestra (desbloqueada por su llave de acceso, o el archivo que usted guarda),
el acceso a Dokploy, y la versión de Dokploy que usa. Un fallo aparece entonces en un día tranquilo, no en plena
emergencia.

Practique con regularidad, por ejemplo cada mes, y después de cada actualización de Pitrus o de Dokploy: una versión de
Dokploy puede cambiar aquello en lo que se apoyan las operaciones (consulte las
[versiones de Dokploy compatibles](dokploy-versions.md)).

1. En **Bases de datos**, haga clic en **Restaurar** en una base de datos protegida. Conserve el minuto que propone la
   página, el último de la ventana, o elija otro minuto reciente.
2. Haga clic en **Restaurar a este minuto**, compruebe el minuto, haga clic en **Restaurar** y luego en **Comenzar**.
   Siga la restauración hasta que esté **Terminada**, como en el [paso 3](#3-follow-the-restore).
3. Compruebe la base de datos restaurada, como en el [paso 4](#4-check-the-restored-database): las tablas y sus filas
   en **Lo que contiene la base de datos restaurada**, y luego una consulta propia en su terminal. Las filas más
   recientes deberían detenerse en el minuto que usted eligió.
4. Descártela, como en el [paso 5](#5-keep-or-discard-it): en **Bases de datos**, en **Restauradas**, su menú **Más
   acciones**, y luego **Descartar**. No proteja una copia que restauró para practicar.

> [!NOTE]
> La copia se ejecuta junto a la original, en el mismo servidor, y ocupa espacio en disco allí hasta que usted la
> descarta. Pitrus no elimina nada en la fecha **Conservada hasta**: descarte la copia una vez que la haya comprobado.

Si el ensayo falla, la página de la restauración indica en qué paso, y los logs de su trabajo en Dokploy indican por
qué. **Limpiar** quita lo que creó la restauración. Después de cada operación ejecutada con una clave, ensayos
incluidos, Pitrus también vuelve a comprobar si cada base de datos protegida se puede seguir restaurando, y alerta si
no es así (consulte [responder a una alerta](alerts.md#restore-refused)).

## En un teléfono {#on-a-phone}

En un teléfono, el día se elige en una franja de los días de la ventana y la hora en dos ruedas, sin los minutos de
un hueco; **Restaurar a este minuto** se queda en la parte inferior de la pantalla. Una restauración en modo manual, o
cuando Pitrus no guarda la clave maestra, se hace en un ordenador: la página lo indica. Descartar una base de datos
restaurada también se hace en un ordenador.

## A continuación {#next}

Para que el estado restaurado sea el que usan sus aplicaciones, [conmute](switch-over.md).
