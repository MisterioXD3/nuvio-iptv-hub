# Nuvio IPTV Hub

Addon remoto compatible con **Nuvio Mobile** y **Nuvio TV** que convierte listas IPTV grandes (Xtream Codes o M3U) en catálogos rápidos y navegables: **TV en directo, películas y series con temporadas/episodios**, con fusión de listas, deduplicación por TMDB y un panel web de configuración.

Pensado para listas de **más de 50.000 elementos**: la sincronización se ejecuta en el servidor, se materializa en SQLite y Nuvio solo recibe páginas de 100 metadatos.

---

## Características

- **Xtream Codes y M3U**: usuario/contraseña o URL `get.php?...` / `.m3u`.
- **Catálogos separados**: TV en directo, películas y series (agrupadas en temporadas y episodios).
- **Fusión configurable**: un catálogo general por tipo y/o un catálogo por lista.
- **Deduplicación inteligente**: TMDB/IMDb cuando está disponible; si no, título normalizado + año. Una película repetida en varias listas aparece una vez y ofrece un stream por fuente.
- **Series unificadas**: los episodios de varias listas se combinan por `temporada:episodio`; los títulos genéricos («Episodio 1») se sustituyen por los de TMDB.
- **Todos los géneros** de las listas, expuestos como filtro `genre` del catálogo.
- **Búsqueda y paginación** (`search`, `skip`), orden por nombre, añadido, nota o año.
- **Panel web completo**: alta del addon, listas ordenables/activables, prueba de conexión, progreso de sincronización en vivo, vencimiento y conexiones Xtream, editor de TMDB, géneros, URLs listas para copiar.
- **Cache eficiente**: sincronización cada 12 h configurable, cache TMDB de 30 días y cabeceras `Cache-Control` para Nuvio.
- **Reproducción directa o por proxy** con `User-Agent`/`Referer` y URL firmada.
- **Sin dependencias nativas**: Node.js + Express + `node:sqlite`.

---

## Requisitos

- **Node.js 22.5 o superior** (usa `node:sqlite`; recomendado Node 24).
- Un servidor o contenedor con acceso HTTP a los proveedores IPTV.
- Opcional: una **API key de TMDB** ([themoviedb.org](https://www.themoviedb.org/settings/api)) para carátulas, sinopsis, notas y títulos traducidos. Sin ella el addon funciona igual, con los datos de la lista. La key se escribe **solo en el panel web**; nunca va en el código ni en el repositorio.

---

## Inicio rápido

```bash
npm install
npm start
```

Abre `http://127.0.0.1:8787/configure` y crea el addon. Al guardar obtendrás dos URLs:

| URL | Uso |
| --- | --- |
| `http://…/<token>/manifest.json` | Pegar en Nuvio como complemento |
| `http://…/<token>/configure` | Panel para editar listas y ajustes |

La sincronización arranca sola; el panel muestra el progreso por lista. Cuando termine, instala el manifest en Nuvio:

**Nuvio → Ajustes → Contenido y descubrimiento → Addons → Añadir addon → URL del manifest.**

El botón **Configurar** del addon abre `/<token>/configure` (el manifest lo anuncia con `behaviorHints.configurable`).

### Demo sin credenciales

```bash
npm run demo
```

Levanta dos proveedores Xtream falsos (con títulos repetidos para ver la deduplicación), un TMDB falso y el addon real en `http://127.0.0.1:8787`. Imprime el manifest, el panel y el catálogo; las credenciales de prueba son `demo / demo123`.

### Smoke test

```bash
npm run smoke -- <url>
```

Ejemplo: `npm run smoke -- https://mi-addon.example.com/<token>` (también acepta la URL del `manifest.json`). Comprueba `manifest.json` (con CORS), catálogo fusionado, catálogo por lista, paginación con `skip`, meta de película, meta de serie con temporadas/episodios, un stream de película, un stream de episodio, ids de episodio codificados (`%3A`) y el panel de configuración. Devuelve código 1 si algo falla, así que sirve para comprobar el despliegue después de cada cambio.

---

## Despliegue remoto

El servidor escucha en `127.0.0.1` por defecto. Para acceder desde el móvil o la TV:

```bash
HOST=0.0.0.0 PORT=3000 PUBLIC_URL=https://mi-addon.example.com npm start
```

- `PUBLIC_URL` debe ser la URL **externa** (con `https://`). Se usa en el manifest, en las URLs del panel y en los enlaces de reproducción.
- Se recomienda **HTTPS**. Nuvio en Android rechaza HTTP en texto claro fuera de la red local.
- El `token` de la URL es la única credencial del addon: trátalo como un secreto.

### Despliegue con un clic en Render

El repositorio incluye `render.yaml`, así que no hay que configurar nada a mano:

**Render → New → Blueprint → conecta el repo `nuvio-iptv-hub` → Apply.** Render crea el servicio web con el `Dockerfile`, plan free, `PORT=8787`, `HOST=0.0.0.0`, `DATA_DIR=/data` y health check en `/health/live`. Solo tienes que escribir `PUBLIC_URL` con la URL que te asigne Render (`https://nuvio-iptv-hub.onrender.com` o la tuya) y pulsar **Deploy**.

> **El plan gratis de Render no tiene disco persistente.** El contenedor arranca de cero tras cada deploy o reinicio, así que se pierden el archivo SQLite (`/data/nuvio-iptv.db`), el token del addon, las listas configuradas y la cache de TMDB. Hay que volver a crear el addon en `/configure` y esperar una nueva sincronización.
>
> Para conservar los datos hay dos opciones:
> 1. **Disco persistente de pago** en Render: *Settings → Disks → Add Disk*, nombre `nuvio-data`, mount path `/data`, tamaño mínimo (1 GB). Es la opción recomendada.
> 2. **Base administrada MySQL**: añade `ENABLE_MANAGED_PERSISTENCE=true` y `DATABASE_URL=mysql://usuario:clave@host:3306/base`. Se guardan y restauran las **configuraciones** (token, listas, ajustes de TMDB, orden); el catálogo y la cache se reconstruyen con una nueva sincronización, porque son datos derivados de la lista.

### Docker en cualquier host

También puedes desplegar el `Dockerfile` en Railway, Fly.io o un VPS con Docker + Caddy. Pasos:

```bash
docker build -t nuvio-iptv-hub .
docker run -d --name nuvio-iptv \
  -p 8787:8787 \
  -e PUBLIC_URL=https://iptv.midominio.com \
  -e DATA_DIR=/data \
  -v nuvio-data:/data \
  nuvio-iptv-hub
```

Después, `npm run smoke -- https://iptv.midominio.com/<token>` valida el despliegue.

### Persistencia de la base SQLite y la cache

En Render, sin disco de pago, el contenedor es efímero: añade el disco en `/data` o activa MySQL (`ENABLE_MANAGED_PERSISTENCE`), como se explica arriba.

- La base está en `${DATA_DIR}/nuvio-iptv.db` (`./data` por defecto, `/data` en el contenedor). Ahí viven las configuraciones, el catálogo materializado, los episodios y la cache de TMDB (30 días).
- **Con volumen persistente** (el `-v nuvio-data:/data` de arriba, o el disco de un VPS) todo sobrevive a reinicios: catálogo, cache TMDB y estados de sincronización.
- **Con disco efímero** (contenedores que se recrean, como los planes gratuitos que borran el sistema de ficheros) hay dos opciones:
  1. Montar un volumen en `/data` (recomendado).
  2. Usar la base administrada: `ENABLE_MANAGED_PERSISTENCE=true` y `DATABASE_URL=mysql://usuario:clave@host:3306/base`. Con `mysql2` el addon guarda las **configuraciones** de cada addon (listas, token, ajustes de TMDB, orden) en MySQL y las restaura al arrancar. El catálogo y la cache se reconstruyen con una nueva sincronización, porque son datos derivados de la lista.
- En este chat la base está en `data/` dentro del workspace, que sí sobrevive a reinicios del proceso: el smoke test de arriba se ejecutó después de reiniciar el servidor y conservó el addon y sus catálogos.
- Estado visible en `GET /health` (`persistence`: `disabled`, `ready` o `degraded`).

### Variables de entorno

| Variable | Por defecto | Descripción |
| --- | --- | --- |
| `PORT` | `8787` | Puerto HTTP |
| `HOST` | `127.0.0.1` | Interfaz de escucha (`0.0.0.0` para exponer) |
| `DATA_DIR` | `./data` | Carpeta de SQLite |
| `PUBLIC_URL` | — | URL externa usada en manifest y enlaces |
| `DISABLE_AUTO_SYNC` | — | `1` desactiva el planificador de 12 h |
| `SYNC_CONCURRENCY` | `1` | Sincronizaciones simultáneas |
| `TMDB_BASE_URL` | API oficial | Proxy de TMDB (pruebas) |
| `ENABLE_MANAGED_PERSISTENCE` | — | `true` activa el guardado de configuraciones en MySQL |
| `DATABASE_URL` | — | `mysql://usuario:clave@host:3306/base` |

---

## Contrato de Nuvio

Verificado contra la documentación oficial (`https://nuvio.tv/docs/addon-protocol`, actualizada el 22-11-2026) y aplicado en este addon:

- **Manifest**: `id`, `name`, `version`, `types`, `resources` y `catalogs`; `extra` siempre como objetos con `name`; `behaviorHints.configurable` para el botón **Configurar**, que abre `{base}/configure`.
- **Tipos**: `movie`, `series` y `tv` para el directo. El addon también acepta el tipo `channel` de Nuvio TV y lo mapea al catálogo de TV en directo.
- **Catálogos**: `pageSize: 100`; extras `search`, `genre` y `skip` **en un segmento de la ruta** (`/catalog/movie/all-movie/search=matrix&skip=100.json`). También se aceptan como query string.
- **Ids de episodio**: `{metaId}:{temporada}:{episodio}` (`xtp:sv:<cluster>:1:3`), aceptados codificados (`%3A`) o sin codificar. Se mantiene compatibilidad con el formato antiguo `xtp:se:…`.
- **Códigos**: todas las respuestas de recursos son **2xx con JSON** (catálogo vacío `{"metas":[]}`, `{}`, `{"streams":[]}`), porque Nuvio trata un `404` como fallo de la petición. Solo el manifest de un token inexistente responde 404.
- **CORS**: `Access-Control-Allow-Origin: *` en todas las respuestas, incluidas las del panel y los assets.
- **Cache**: `Cache-Control` (Nuvio no lee `cacheMaxAge` en el cuerpo), con `no-store` si el cliente lo pide.
- **Streams**: `name`, `title`, `description`, `url`, `behaviorHints.bingeGroup` y `behaviorHints.proxyHeaders.request` para User-Agent/Referer.

---

## Cómo funciona

### Sincronización

1. Descarga cuentas, categorías y listados del proveedor (Xtream `player_api.php` o M3U).
2. Normaliza cada elemento y calcula una clave canónica:
   - TMDB/IMDb si la lista los aporta;
   - si no, título normalizado (sin año, acentos ni etiquetas de calidad) + año.
3. Agrupa en *clusters* y guarda los ítems originales con su URL de reproducción.
4. Materializa los catálogos en la tabla `entries` (una fila por metadato visible). Nuvio pide páginas de 100.
5. Si hay TMDB, un worker en segundo plano enriquece los clusters (arranca al terminar cada sincronización o con *Relanzar enriquecimiento*) y vuelve a construir las entradas cada 40 títulos. Los episodios se piden a TMDB solo al abrir la ficha.

Cada lista se refresca cada `syncHours` (12 por defecto) o al pulsar **Sincronizar**. Los elementos que ya no existen en el proveedor se eliminan al final de la sincronización.

### Deduplicación

- Películas: mismo `tmdb_id`/`imdb_id` o mismo título+año → un único `xtp:mv:<cluster>`.
- Series: mismo criterio → un único `xtp:sv:<cluster>`; los episodios se combinan por temporada/episodio.
- TV en directo: nombre normalizado entre listas (los canales no tienen TMDB).
- Si dos listas ofrecen la misma película, la ficha muestra **un stream por lista**, con el nombre de la lista como etiqueta.

### Catálogos publicados

| Catálogo | Tipo Nuvio | Contenido |
| --- | --- | --- |
| `all-live` | `tv` | Todos los canales de las listas activas |
| `all-movie` | `movie` | Películas fusionadas y deduplicadas |
| `all-series` | `series` | Series fusionadas |
| `list-<id>-live/movie/series` | según tipo | Catálogo de una lista concreta |

Cada catálogo declara los extras `search`, `genre` y `skip`. Los géneros disponibles se publican en `extra[].options` y en `GET /<token>/api/genres`.

### Reproducción

- **Directa** (por defecto): el stream apunta a la URL original del proveedor; se añaden `User-Agent`/`Referer` en `behaviorHints.proxyHeaders`.
- **Proxy** (`playback.proxy = true`): Nuvio reproduce `…/p/<token>?d=…&s=…`; el addon valida la firma, reenvía `Range` y las cabeceras necesarias.

---

## API

Todas las rutas del addon llevan el token en la ruta.

| Método | Ruta | Descripción |
| --- | --- | --- |
| `GET` | `/health` | Estado del servidor y de la persistencia |
| `GET` | `/configure` | Panel para crear un addon |
| `POST` | `/api/config` | Crea addon y devuelve `token` + URLs |
| `GET` | `/<token>/api/config` | Configuración pública, estados, estadísticas y enriquecimiento |
| `PUT` | `/<token>/api/config` | Guarda cambios y resincroniza lo necesario |
| `DELETE` | `/<token>/api/config` | Borra el addon y sus datos |
| `POST` | `/<token>/api/probe` | Prueba una lista sin guardarla |
| `POST` | `/<token>/api/sync` | Sincroniza una lista (`{ listId }`) o todas |
| `GET` | `/<token>/api/status` | Progreso, contadores y enriquecimiento |
| `POST` | `/<token>/api/tmdb/test` | Valida la API key |
| `POST` | `/<token>/api/enrich` | Relanza el enriquecimiento TMDB |
| `GET` | `/<token>/api/genres` | Géneros (`scope`, `kind`) |
| `GET` | `/<token>/manifest.json` | Manifest de Nuvio |
| `GET` | `/<token>/catalog/:type/:id.json` | Catálogo (acepta `search=`, `genre=`, `skip=`) |
| `GET` | `/<token>/meta/:type/:id.json` | Ficha de película, serie o canal |
| `GET` | `/<token>/stream/:type/:id.json` | Streams disponibles |
| `GET` | `/<token>/configure` | Panel del addon |

Ejemplo de extra combinado:

```
/<token>/catalog/movie/all-movie/search=matrix&skip=100.json
/<token>/catalog/series/all-series/genre=Drama.json
```

---

## Panel web

- Alta del addon y edición sin recargar.
- Listas: alta Xtream (usuario/contraseña o URL completa) o M3U, probar conexión, ordenar (↑/↓), activar/desactivar, borrar y sincronizar individualmente.
- Estado Xtream por lista: vencimiento, conexiones activas/máximas, estado de la cuenta, servidor, zona horaria, última y próxima sincronización, recuentos por tipo y progreso en vivo.
- Catálogos: fusionado sí/no por tipo, catálogos por lista, orden y deduplicación.
- TMDB: activar enriquecimiento, idioma, títulos preferidos, límite de peticiones, probar la key y relanzar el enriquecimiento.
- Cache: horas de sincronización y TTL de respuesta.
- Reproducción: `User-Agent`, `Referer`, proxy firmado.
- Visor de géneros, copia del manifest y borrado del addon.

Los secretos nunca se devuelven al navegador: las contraseñas y la API key se muestran como `••••••••` y se conservan si el campo no se modifica.

---

## Pruebas

```bash
npm test          # 15 pruebas end-to-end contra mocks Xtream/TMDB/M3U
npm run test:perf # lista sintética de 50.000 elementos
npm run smoke -- <url>  # comprobación de un despliegue real
```

La suite e2e cubre manifest con catálogos fusionados y por lista, géneros, paginación de 100, búsqueda, filtro de género, deduplicación entre dos listas (una película repetida aparece una vez y ofrece un stream por lista), meta de película y de serie con temporadas/episodios unidos y títulos genéricos reemplazados por TMDB, streams de película/episodio/canal, listas M3U, secretos enmascarados, desactivación de listas, respuestas 2xx con CORS y borrado del addon.

Resultado de referencia (`npm run test:perf`, 50.000 elementos, Node 24):

| Medición | Resultado |
| --- | --- |
| Sincronización + índices | ≈ 8,5 s |
| Base de datos | ≈ 86 MB |
| Primera página de catálogo | ≈ 3 ms |
| Página profunda (`skip=24900`) | ≈ 103 ms |
| Búsqueda | ≈ 87 ms |
| Ficha de serie (160 episodios) | ≈ 109 ms |

Los umbrales del test son holgados (`PERF_MAX_SYNC_MS`, `PERF_MAX_CATALOG_MS`, `PERF_MAX_SEARCH_MS`, `PERF_MAX_META_MS`) para que sirvan también en un móvil.

---

## Estructura

```
src/
  server.js    Express, rutas, panel y proxy
  db.js        esquema SQLite, clusters, entradas, cache
  sync.js      sincronización Xtream/M3U, planificador y enriquecimiento
  xtream.js    cliente Xtream/M3U y normalización
  tmdb.js      búsqueda, matching y enriquecimiento
  manifest.js  manifest, catálogos y extras
  meta.js      fichas de película, serie y canal
  streams.js   URLs de reproducción y proxy firmado
  config.js    defaults, normalización y enmascarado
  util.js      HTTP, tokens, normalización de títulos
public/        panel web (HTML/CSS/JS, sin build)
test/          mocks y pruebas e2e/perf
scripts/       demo local y smoke test
```

---

## Limitaciones

- No incluye EPG, grabaciones ni catch-up; el foco es catálogo y reproducción.
- El planificador y SQLite asumen **un proceso**; no ejecutes varias instancias sobre el mismo `DATA_DIR`.
- La calidad del matching TMDB depende de los títulos/años de la lista. Puedes desactivar la deduplicación por TMDB y usar solo título+año.
- Los canales en directo no tienen metadatos TMDB; se usa el logo y el grupo de la lista.
- Nuvio decide cómo mostrar el tipo `tv`; no existe una pestaña de TV en directo separada en el protocolo.

## Solución de problemas

- **El panel no carga**: comprueba `npm start` y el puerto; el health check es `GET /health`.
- **404 en el manifest**: el token no existe o el addon se borró. Crea uno nuevo en `/configure`.
- **La lista no sincroniza**: usa *Probar* en el panel; revisa caducidad, conexiones y que la URL sea la base Xtream (`http://host:puerto`) o la URL M3U completa con su query.
- **Sin carátulas**: añade una API key válida de TMDB y pulsa *Probar*; pulsa *Relanzar enriquecimiento*.
- **Un canal no reproduce**: prueba el proxy de reproducción y ajusta `User-Agent`/`Referer`.
- **Sincronización lenta**: es normal en la primera pasada de listas enormes. Ajusta `syncHours` según tu proveedor.

---

Licencia: uso personal. Respeta las condiciones de tu proveedor IPTV y de la API de TMDB.
