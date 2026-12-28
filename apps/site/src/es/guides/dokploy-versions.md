---
sourceHash: 29948d8c415a787e
---

# Versiones de Dokploy compatibles {#supported-dokploy-versions}

La API de Dokploy no tiene versión propia: una versión de Dokploy puede renombrar una ruta, cambiar lo que recibe o
cambiar cómo despliega un servicio, y Pitrus lo controla todo a través de esa API. Por eso Pitrus admite las versiones
de Dokploy con las que se comprobó, y solo esas.

| Pitrus | Dokploy  |
| ------ | -------- |
| 1.3.0  | v0.31.13 |
| 1.2.0  | v0.31.13 |
| 1.1.0  | v0.31.13 |
| 1.0.1  | v0.31.13 |
| 1.0.0  | v0.31.13 |

La lista está en el código: `SUPPORTED_DOKPLOY_RELEASES` en
[`packages/platform-dokploy/src/version.ts`](../../packages/platform-dokploy/src/version.ts), que incluye la versión a
partir de la cual se generó el cliente de la API de Dokploy (`GENERATED_FROM` en
`packages/platform-dokploy/src/generated/routes.ts`).

## Lo que comprueba Pitrus {#what-pitrus-checks}

Pitrus lee la versión del panel (la ruta `settings.getDokployVersion`, que cualquier clave puede leer) antes de la
primera llamada de cada sesión a Dokploy, y la compara con esa lista. Una versión fuera de la lista no se rechaza, ya
que bien puede funcionar. Mientras la sesión tiene la clave de Dokploy, la parte superior de **Bases de datos**, donde
empiezan las operaciones, indica cuándo la versión está fuera de la lista: **La plataforma está en la versión …, con
la que esta versión de Pitrus no se ha verificado**. No se rechaza nada, pero una operación puede fallar a medio
camino: antes de actualizar Dokploy, consulte esta página.

En modo manual, Pitrus no llama a ninguna ruta de Dokploy: las instrucciones siguen las pantallas de la versión
compatible.

## Antes de actualizar Dokploy {#before-you-upgrade-dokploy}

Actualice Dokploy a una versión que esta página incluya, o espere a una versión de Pitrus que incluya la que desea. La
protección en sí no depende de Dokploy: los agentes siguen haciendo copias mientras Dokploy está caído o en
actualización, ya que no llaman a ninguna de sus rutas. Lo que puede fallar en una versión no compatible son las
operaciones: proteger una base de datos, instalar un agente, restaurar y descartar.

## Lo que requiere admitir una nueva versión {#what-supporting-a-new-release-takes}

Para quienes contribuyen, los pasos para admitir una versión de Dokploy:

1. Generar el cliente a partir del `openapi.json` de esa versión:
   `pnpm --filter @pitrus/platform-dokploy generate:client <release tag>`, y luego `pnpm check`.
2. Ejecutar las comprobaciones del contrato del adaptador contra un Dokploy de esa versión, con la clave de un miembro
   dedicado: `pnpm --filter @pitrus/platform-dokploy live`. Llama a cada ruta que usan las operaciones y comprueba
   aquello en lo que se apoya el adaptador: los permisos de un miembro, la creación de servicios de uno en uno, los logs
   de un trabajo, la eliminación de un servicio y de sus volúmenes.
3. Ejecutar en esa versión los ensayos de las operaciones, que `AGENTS.md` enumera bajo `pnpm --filter @pitrus/live`: al
   menos `s22` (instalar desde la plantilla del catálogo, proteger, restaurar a un minuto y descartar, desde la
   interfaz) y `long-chain` (una restauración a un minuto tardío de una cadena larga, que falló una vez por la forma en
   que Dokploy despliega un servicio compose grande), en el panel y en un servidor remoto (`PITRUS_LIVE_SERVER`).
4. Anotar la versión en la tabla anterior. `SUPPORTED_DOKPLOY_RELEASES` toma la versión a partir de la que se generó
   el cliente: la versión anterior sale de la lista, salvo que se añada a mano y sus ensayos sigan pasando.

## En qué se apoya el adaptador en Dokploy {#what-the-adapter-relies-on-in-dokploy}

Estos comportamientos de Dokploy v0.31.13 dan forma al adaptador, y son los primeros que comprobar en una nueva
versión:

- **Los permisos de un miembro.** Un miembro está limitado a los proyectos, entornos y servicios que se le asignaron,
  y no puede concederse más. Dokploy asigna a un miembro los servicios que crea reescribiendo su lista de servicios:
  dos creaciones simultáneas pueden dejar fuera una de ellas, así que el adaptador crea los servicios de uno en uno y
  vuelve a leer cada uno.
- **El tamaño de un servicio compose.** Dokploy escribe el archivo y el entorno de un servicio compose en el servidor
  mediante comandos de shell que llevan cada uno, codificado en base64, como un único argumento, que Linux limita: a
  partir de unos 95 KB, el despliegue falla sin una sola línea de log. El adaptador rechaza un servicio cuyo archivo y
  cuyo entorno pesan juntos más de 80 000 bytes.
- **La carpeta de datos de una base de datos.** Dokploy elige dónde se monta el volumen de datos de una base de datos
  según su imagen, una sola vez, cuando crea la base de datos: `/var/lib/postgresql/<version>/docker` a partir de
  PostgreSQL 18, `/var/lib/postgresql/data` antes. Desde v0.31.13, lo hace también para PostGIS, pgvector y
  TimescaleDB, que v0.31.12 montaba en `/var/lib/postgresql/data` en cualquier versión. Una base de datos restaurada
  es una base de datos nueva: recibe la carpeta de la versión que la crea, mientras que la restauración espera la del
  original. En una de estas tres imágenes a partir de PostgreSQL 18, una base de datos creada antes de v0.31.13 cuyo
  `PGDATA` está en `/var/lib/postgresql/data` recibe una base de datos restaurada montada en otro lugar, que la
  restauración rechaza en su última comprobación.
- **El entorno de una base de datos.** Dokploy lo lee con dotenv 16.4.5. El adaptador lo lee de la misma manera, y
  rechaza lo que no puede leer igual.
- **Eliminar en un servidor remoto inaccesible.** `compose.delete` ignora el fallo al quitar la carpeta del servicio
  en ese servidor; la interfaz lo indica cuando ocurre.
- **Un panel lento.** Las lecturas y las actualizaciones se reintentan unas cuantas veces ante un tiempo de espera
  agotado o un 502, 503 o 504. Las creaciones se buscan por nombre, nunca se reintentan a ciegas; los despliegues,
  las detenciones y las eliminaciones no se reintentan.

La [arquitectura](../architecture.md), secciones 5 y 7, y el
[ADR 0014](../adr/0014-dokploy-adapter.md) dan la lista completa, con lo que se verificó en un Dokploy de prueba.
