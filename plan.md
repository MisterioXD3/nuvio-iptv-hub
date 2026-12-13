# Plan: Nuvio IPTV Hub permanente

## Alcance

Convertir el addon Node.js/Express en un servicio accesible por HTTPS para el panel y para el manifest que consume Nuvio. Se conserva la lógica de listas Xtream/M3U, catálogos, metadatos, streams directos o proxy y resolución por IDs IMDb/TMDB externos.

## Diseño y experiencia

### Estilos considerados

- **Panel operativo oscuro** (0.06): consola técnica compacta, con contraste alto y énfasis en estados y acciones.
- **Dashboard editorial** (0.08): superficies claras, tarjetas de contenido y foco en descubrimiento.
- **Minimalismo de infraestructura** (0.07): interfaz sobria, tipografía grande y jerarquía orientada a configuración.

Se conserva el estilo existente de **Panel operativo oscuro**, porque ya forma parte del producto y está optimizado para configurar un servicio desde móvil.

### Dirección elegida

- **Movimiento:** consola operativa de streaming con superficies oscuras, bordes suaves y acentos cian.
- **Principios:** lectura rápida del estado, acciones reversibles, formularios tolerantes a móvil y mensajes de error concretos.
- **Color:** fondo oscuro para reducir fatiga durante la configuración; cian para enlaces y acciones primarias; verde/ámbar/rojo para estados operativos.
- **Layout:** paneles apilados con bloques de configuración y una cabecera de estado; se prioriza el flujo vertical sobre una cuadrícula rígida.
- **Voz:** clara, breve y accionable. Ejemplos: «Copia esta URL en Nuvio» y «Prueba la conexión antes de guardar».

## Implementación

1. Servir la aplicación Express en el puerto de entorno (`PORT`, 3000 en el despliegue de este chat) y escuchar en `0.0.0.0`.
2. Declarar un Dockerfile autocontenido que instale desde `package-lock.json` y ejecute `npm start`.
3. Conservar las rutas públicas `/`, `/configure`, `/:token/configure`, `/health`, `/:token/manifest.json`, catálogos, metadatos y streams.
4. Mantener los recursos `stream` para IDs propios `xtp` y externos `tt`/`tmdb`, con el nombre de la lista IPTV como etiqueta.
5. Publicar con HTTPS mediante un túnel hacia el proceso Node y, para uso permanente, mediante contenedor con volumen persistente.
6. Cumplir el contrato oficial de Nuvio: CORS en todas las respuestas, respuestas 2xx en los recursos, extras en el segmento de ruta, ids de episodio `{metaId}:{temporada}:{episodio}`.
7. Mantener la interfaz responsive existente (español, panel oscuro con acentos cian).

## Estructura

- `src/server.js`: servidor Express y rutas del addon.
- `src/db.js`: SQLite local para configuraciones, índices, cache y catálogos.
- `src/sync.js`, `src/xtream.js`, `src/tmdb.js`: sincronización, normalización y enriquecimiento por API key.
- `src/meta.js`, `src/streams.js`, `src/manifest.js`: contrato de Nuvio.
- `public/`: panel web, estilos y assets.
- `scripts/demo.js`: demo local con proveedores falsos.
- `scripts/smoke.js`: comprobación de un despliegue real.
- `Dockerfile`: instalación y arranque de producción con volumen `/data`.
