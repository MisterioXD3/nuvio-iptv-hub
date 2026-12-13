# Entregables

## Sitio web HTTPS

- [x] El addon se sirve como aplicación Node.js/Express con URL HTTPS.
- [x] El proceso escucha en `PORT` y en `0.0.0.0`.
- [x] El servicio responde en `/health` sin autenticación (incluye el estado de persistencia).
- [x] Repositorio público en GitHub y despliegue con un clic en Render (`render.yaml`, health check `/health/live`).
- [ ] URL permanente: falta pulsar **Deploy** en Render y escribir `PUBLIC_URL` con el dominio asignado.

## Contrato de Nuvio

- [x] Manifest verificado contra la documentación oficial (22-11-2026).
- [x] CORS `Access-Control-Allow-Origin: *` en todas las respuestas.
- [x] Recursos con respuesta 2xx y JSON válido (Nuvio trata los `404` como fallo).
- [x] Extras `search`, `genre`, `skip` en el segmento de ruta y como query.
- [x] IDs de episodio `{metaId}:{temporada}:{episodio}`, con `%3A` y compatibilidad con el formato anterior.
- [x] Tipo `channel` de Nuvio TV mapeado al catálogo de TV en directo.
- [x] `behaviorHints.configurable` para el botón **Configurar**.

## Panel y configuración IPTV

- [x] Panel público y panel de configuración disponibles en escritorio y móvil.
- [x] Listas Xtream y M3U, prueba de conexión, orden, activación y borrado.
- [x] Información Xtream: vencimiento, conexiones activas/máximas, estado, servidor y última sincronización.
- [x] API key de TMDB solo desde el panel, enmascarada en las respuestas.
- [x] Géneros de las listas como filtros del catálogo.

## Pruebas

- [x] `npm test`: 15 pruebas end-to-end en verde.
- [x] `npm run test:perf`: 50.000 elementos, primera página en 3 ms.
- [x] `npm run demo` con proveedores Xtream falsos y TMDB falso.
- [x] `npm run smoke -- <url>`: 10/10 comprobaciones contra la URL pública.

## Pendiente del usuario

- [ ] Pulsar **Deploy** en Render y escribir `PUBLIC_URL`.
- [ ] Lista Xtream real (URL, usuario y contraseña) y API key de TMDB para la prueba final en Nuvio Mobile y Nuvio TV.
- [ ] Disco de pago en Render en `/data` (o MySQL) si quiere conservar los datos entre reinicios.
