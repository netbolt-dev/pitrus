---
sourceHash: 54a66bc0c3654c58
---

# Conmutar a una base de datos restaurada {#switch-over-to-a-restored-database}

Una [restauración](restore.md) deja intacta la original, con sus aplicaciones conectadas a ella. Conmutar hace que el
estado restaurado sea el que usan sus aplicaciones. Es siempre un paso deliberado, nunca automático, y hay dos maneras:

- **Traspasar** (la manera por defecto, y la más segura): el contenido de la base de datos restaurada reemplaza al de
  la original. La original conserva su nombre, su volumen y sus copias: sus aplicaciones no tienen que cambiar nada.
- **Redirigir**: sus aplicaciones se redirigen a la base de datos restaurada, que pasa a ser la **base de datos de
  trabajo** que Pitrus protege. Ya no se hacen copias de la original; sus copias se quedan en el bucket.

Ambas empiezan en la fila de la base de datos restaurada, en **Bases de datos**, en **Restauradas**: abra su menú
**Conmutar** y elija **Traspasar** o **Redirigir**. La página de una restauración terminada tiene el mismo menú,
**Conmutar**, con **Traspasar a …** y **Redirigir las aplicaciones…**. Ambas se hacen en un ordenador: un teléfono no
las ofrece.

Pitrus nunca toca sus aplicaciones. Cada paso que las afecta (detenerlas, volver a arrancarlas, redirigirlas a otro
sitio) le corresponde a usted: la operación los pide uno a uno, muestra **Qué hacer** y espera a que usted haga clic en
**Está hecho**. En todos los modos, con una clave o a mano.

Cada página de operación se abre en **Lista**, y nada se ejecuta hasta que usted hace clic en su botón: **Comenzar**, o
el que indique la página (**Comenzar la comprobación**, **Ver lo que hace el traspaso**, **Ver lo que hace la
redirección**). Después de una conformidad, una confirmación o una interrupción, el botón es **Reanudar**. La página
sigue entonces el avance por sí sola.

> [!WARNING]
> Todo lo escrito en la original después del minuto restaurado se pierde con una conmutación, y también lo que las
> aplicaciones escriban hasta que se detengan. Detenga las aplicaciones que escriben en la base de datos antes de
> confirmar, si puede.

## Traspasar {#copy-back}

### 1. Comprobar {#1-check}

**Traspasar** ejecuta primero una comprobación, **Comprobación de un traspaso**: un trabajo lee ambas bases de datos
y no cambia nada (no pide ninguna confirmación). Su página muestra entonces **Lo que encontró la comprobación**:

- **Bases de datos traspasadas**: cada base de datos de la original, con su tamaño en la base de datos restaurada y en
  la original ahora. El traspaso reemplaza el contenido de todas las bases de datos de la instancia de la original.
- Los objetos de la original que la base de datos restaurada no tiene, que el traspaso elimina: probablemente creados
  después del minuto restaurado.
- Los clientes conectados a la original en este momento: el traspaso no empieza mientras quede alguno.
- El espacio libre donde la original guarda sus datos, frente al que necesita el traspaso.

Si un traspaso no es posible tal como están las cosas, la página indica por qué, con la solución:

- las dos no tienen las mismas bases de datos: créelas o elimínelas a mano primero en la original, o redirija en su
  lugar;
- espacio libre insuficiente donde la original guarda sus datos;
- la tabla de bloqueos de la original es demasiado pequeña para su base de datos más grande: auméntela en sus ajustes
  de arranque y reiníciela;
- los objetos restaurados hacen referencia a roles que la original no tiene: créelos antes en la original;
- la imagen de la original contiene un `pg_dump` anterior a 15.14, 16.10 o 17.6, al que una base de datos restaurada
  podría hacerle ejecutar comandos: ponga a la original una imagen más reciente de la misma versión principal;
- TimescaleDB no está en la versión que crea la imagen de la original, en la base de datos restaurada o en la original:
  actualícelo en cada base de datos que lo contenga, en los dos lados ([TimescaleDB](#timescaledb)).

Corríjalo y luego haga clic en **Comprobar de nuevo**. En modo manual, pegue los logs de la tarea de comprobación del
trabajo cuando la página los pida.

### 2. Confirmar {#2-confirm}

Haga clic en **Ver lo que hace el traspaso**. **Antes de confirmar** enumera las advertencias, en tres grupos (**Lo
que se pierde**, **Lo que hace el traspaso**, **Lo que se queda**): lo que se pierde, los objetos eliminados, los
clientes aún conectados, el tamaño escrito en la original, que las bases de datos se reemplazan una tras otra (un
traspaso interrumpido deja algunas reemplazadas hasta que usted lo reanude) y, cuando el traspaso escribe más registro
del que la original conserva para el agente, el hueco en la protección hasta que termine la copia completa que le
sigue.

Haga clic en **Traspasar a …**, escriba el nombre de la **original** para confirmar, haga clic en **Traspasar** y
confirme que es usted, con su inicio de sesión habitual.

### 3. Seguir el traspaso {#3-follow-the-copy-back}

La operación, **Traspaso de una base de datos restaurada**, ejecuta sus pasos:

1. **Ambas bases de datos comprobadas**: la comprobación se ejecuta de nuevo.
2. **Aplicaciones detenidas**: detenga las aplicaciones que escriben en la original y luego haga clic en **Está
   hecho**. La página enumera los clientes que la comprobación encontró conectados a ella.
3. **Contenido restaurado traspasado a la original**: un trabajo reemplaza el contenido de cada base de datos de la
   original por el de la restaurada, una base de datos cada vez, cada una en su propia transacción.
4. **Aplicaciones arrancadas de nuevo**: arránquelas y luego haga clic en **Está hecho**.
5. **Copia completa de la original pedida al agente**: los ajustes del agente se actualizan y se vuelve a desplegar;
   hace una copia completa, que inicia una nueva cadena.

En Dokploy, el traspaso ejecuta trabajos junto a la original y vuelve a desplegar el agente; no cambia nada más del
servicio de la original.

Si un traspaso se detiene a medio camino, la siguiente comprobación muestra las bases de datos que ya reemplazó, y el
siguiente traspaso las deja como están, con lo que se haya escrito en ellas desde entonces, salvo que usted marque
**Traspasar también las bases de datos que un traspaso ya reemplazó**.

La base de datos restaurada se queda hasta que usted la descarte.

### TimescaleDB {#timescaledb}

TimescaleDB solo carga sus datos en la versión que los escribió, y el traspaso lo crea en la versión que crea la imagen
de la original. Cada base de datos que contiene TimescaleDB debe estar en esa versión, en la base de datos restaurada y,
si TimescaleDB también está allí, en la original. La comprobación nombra las que no lo están, con las versiones de cada
lado.

`postgres` suele ser una de ellas: la imagen crea TimescaleDB allí también, no solo en la base de datos de su
aplicación. Para actualizarlo en todas partes:

1. Ponga a la original y a la base de datos restaurada la misma imagen, la más reciente de las dos, y despliéguelas. Las
   imágenes de TimescaleDB contienen además un `pg_dump` que el traspaso acepta a partir de 2.21.4 en PostgreSQL 16 y
   17, y de 2.28.3 en PostgreSQL 15.
2. En cada base de datos que contiene TimescaleDB, incluida `postgres`, en la original y en la base de datos
   restaurada, ejecute `ALTER EXTENSION timescaledb UPDATE;` como primera instrucción de una sesión nueva.
3. Haga clic en **Comprobar de nuevo**.

Tras el traspaso, TimescaleDB ejecuta enseguida cada tarea programada de la base de datos, y después según su
calendario: el traspaso devuelve las tareas, no cuándo se ejecutaron por última vez.

## Redirigir {#repoint}

### 1. Elegir {#1-choose}

**Redirigir** abre **Redirigir las aplicaciones a …**. Elija si quiere detener la original una vez que el agente la
suelte (**Detener … una vez soltada por el agente**, con el nombre de la original, marcado por defecto): sus datos se
quedan en su volumen. Déjela en marcha solo si algo distinto de sus aplicaciones la sigue necesitando: lo que la
redirección devuelve a la copia restaurada, como las tareas programadas y el archivado, se ejecutaría entonces dos
veces, en la original y en la base de datos de trabajo.

### 2. Confirmar {#2-confirm-1}

Haga clic en **Ver lo que hace la redirección**. **Antes de confirmar** enumera las advertencias, en tres grupos
(**Lo que se pierde**, **Lo que cambia para …**, **En qué se convierte la base de datos restaurada**): lo que se
pierde, que ya no se hacen copias de la original, los ajustes que la base de datos restaurada recupera de la original
(archivado, replicación, tareas programadas), los que se quedan fuera de forma definitiva, cada uno con su solución, y
que la base de datos restaurada no se puede restaurar a un minuto hasta que termine su primera copia completa.

Haga clic en **Redirigir las aplicaciones…**, escriba el nombre de la **original** para confirmar, haga clic en
**Redirigir** y confirme que es usted, con su inicio de sesión habitual.

### 3. Seguir la redirección {#3-follow-the-repoint}

La operación, **Redirección de las aplicaciones a una base de datos restaurada**, ejecuta sus pasos:

1. **Base de datos restaurada comprobada, sus ajustes escritos**: un trabajo comprueba la base de datos restaurada y
   vuelve a escribir los ajustes que la restauración había desactivado.
2. **Agente instado a soltar la original**: el agente deja de hacer copias de la original.
3. **Aplicaciones detenidas**: detenga las aplicaciones que usan la original y luego haga clic en **Está hecho**.
4. **Original detenida**, si usted lo eligió: Pitrus detiene el servicio de la original en Dokploy, sin eliminarlo.
5. **Ajustes de arranque de la original dados a la base de datos restaurada**, y luego **Base de datos restaurada
   reiniciada**.
6. **Aplicaciones redirigidas a la base de datos restaurada**: la página da su nombre de host y su puerto en la red de
   Dokploy. Cambie los ajustes de conexión de sus aplicaciones en Dokploy, arránquelas y luego haga clic en **Está
   hecho**.
7. **Agente instado a hacer copias de la base de datos restaurada**: inicia una nueva cadena con una copia completa.

Hasta **Agente instado a soltar la original**, **Limpiar** quita los trabajos de la redirección y nada más; después,
la redirección continúa hasta el final.

La base de datos restaurada es entonces la **Base de datos de trabajo** en **Bases de datos**. Descartarla más adelante
elimina los datos de sus aplicaciones: su confirmación lo indica, y el agente la suelta primero.
