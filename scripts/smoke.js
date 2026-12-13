#!/usr/bin/env node
/*
 * Smoke test contra una URL desplegada.
 *
 *   npm run smoke -- https://mi-addon.example.com/<token>
 *   npm run smoke -- https://mi-addon.example.com/<token>/manifest.json
 *
 * Comprueba manifest, catálogo fusionado, catálogo por lista, meta de película,
 * meta de serie con temporadas/episodios, un stream y el panel de configuración.
 * Sale con código 1 si alguna comprobación falla.
 */

const input = process.argv[2];
if (!input) {
  console.error('Uso: npm run smoke -- <url-del-addon>');
  process.exit(2);
}

const addonBase = input.replace(/\/+$/, '').replace(/\/manifest\.json$/i, '');
const results = [];

function ok(name, detail = '') {
  results.push({ name, pass: true, detail });
  console.log(`PASS  ${name}${detail ? ` · ${detail}` : ''}`);
}

function fail(name, detail) {
  results.push({ name, pass: false, detail });
  console.log(`FAIL  ${name} · ${detail}`);
}

async function fetchJson(url, { allowEmpty = false } = {}) {
  const response = await fetch(url, { headers: { Accept: 'application/json' } });
  const text = await response.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    throw new Error(`respuesta no JSON (${response.status}): ${text.slice(0, 120)}`);
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (!allowEmpty && !body) throw new Error('cuerpo vacío');
  return { body, headers: response.headers, status: response.status };
}

async function step(name, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    ok(name, detail ? `${detail} (${Date.now() - started} ms)` : `${Date.now() - started} ms`);
    return true;
  } catch (error) {
    fail(name, error.message);
    return false;
  }
}

async function main() {
  console.log(`Smoke test · ${addonBase}`);
  console.log('-----------------------------------------------------------');
  let manifest = null;

  await step('manifest.json', async () => {
    const { body, headers } = await fetchJson(`${addonBase}/manifest.json`);
    if (!body.id || !body.name || !body.version) throw new Error('faltan id/name/version');
    if (!Array.isArray(body.types) || !body.types.length) throw new Error('faltan types');
    if (!Array.isArray(body.catalogs) || !body.catalogs.length) throw new Error('sin catálogos');
    if (headers.get('access-control-allow-origin') !== '*') throw new Error('falta Access-Control-Allow-Origin: *');
    manifest = body;
    return `${body.catalogs.length} catálogos`;
  });

  if (!manifest) {
    summarize();
    return;
  }

  const catalogId = (kind, scope = 'all') => manifest.catalogs
    .find((catalog) => catalog.type === kind && (scope === 'all' ? catalog.id === `all-${kind}` : catalog.id !== `all-${kind}`));

  let firstMovie = null;
  await step('catálogo fusionado (películas)', async () => {
    const catalog = catalogId('movie');
    if (!catalog) throw new Error('el manifest no publica all-movie');
    const { body } = await fetchJson(`${addonBase}/catalog/movie/${catalog.id}.json`);
    if (!Array.isArray(body.metas)) throw new Error('respuesta sin metas');
    if (!body.metas.length) throw new Error('catálogo vacío (¿sincronización en curso?)');
    const item = body.metas[0];
    if (!item.id || !item.type || !item.name) throw new Error('item sin id/type/name');
    firstMovie = item;
    return `${body.metas.length} metas · primero: ${item.name}`;
  });

  await step('catálogo por lista', async () => {
    const catalog = catalogId('movie', 'list');
    if (!catalog) throw new Error('el manifest no publica catálogos por lista');
    const { body } = await fetchJson(`${addonBase}/catalog/movie/${catalog.id}.json`);
    if (!Array.isArray(body.metas)) throw new Error('respuesta sin metas');
    return `${catalog.id} · ${body.metas.length} metas`;
  });

  await step('paginación con skip', async () => {
    const catalog = catalogId('movie');
    const { body } = await fetchJson(`${addonBase}/catalog/movie/${catalog.id}/skip=100.json`);
    if (!Array.isArray(body.metas)) throw new Error('respuesta sin metas');
    return `${body.metas.length} metas en la página 2`;
  });

  await step('meta de película', async () => {
    if (!firstMovie) throw new Error('no hay película de prueba');
    const { body } = await fetchJson(`${addonBase}/meta/movie/${encodeURIComponent(firstMovie.id)}.json`);
    if (!body.meta || body.meta.id !== firstMovie.id) throw new Error('meta ausente o con id distinto');
    if (!body.meta.name) throw new Error('meta sin nombre');
    return body.meta.name;
  });

  await step('stream de película', async () => {
    if (!firstMovie) throw new Error('no hay película de prueba');
    const { body } = await fetchJson(`${addonBase}/stream/movie/${encodeURIComponent(firstMovie.id)}.json`);
    if (!Array.isArray(body.streams) || !body.streams.length) throw new Error('sin streams');
    if (!body.streams[0].url) throw new Error('stream sin url');
    return `${body.streams.length} fuentes`;
  });

  let seriesMeta = null;
  await step('meta de serie con temporadas y episodios', async () => {
    const catalog = catalogId('series');
    if (!catalog) throw new Error('el manifest no publica all-series');
    const { body } = await fetchJson(`${addonBase}/catalog/series/${catalog.id}.json`);
    if (!body.metas?.length) throw new Error('catálogo de series vacío');
    const series = body.metas[0];
    const metaResponse = await fetchJson(`${addonBase}/meta/series/${encodeURIComponent(series.id)}.json`);
    const meta = metaResponse.body.meta;
    if (!meta) throw new Error('meta de serie ausente');
    const videos = meta.videos || [];
    if (!videos.length) throw new Error('la serie no tiene episodios');
    const seasons = new Set(videos.map((video) => video.season));
    const first = videos[0];
    if (!first.id || !first.title || first.season == null || first.episode == null) {
      throw new Error('episodio sin id/title/season/episode');
    }
    if (!`${first.id}`.includes(':')) throw new Error('id de episodio sin formato metaId:temporada:episodio');
    seriesMeta = { meta, episode: first };
    return `${videos.length} episodios · ${seasons.size} temporadas`;
  });

  await step('stream de episodio', async () => {
    if (!seriesMeta) throw new Error('sin serie de prueba');
    const { meta, episode } = seriesMeta;
    const videoId = episode.id.includes(':') ? episode.id : `${meta.id}:${episode.season}:${episode.episode}`;
    const { body } = await fetchJson(`${addonBase}/stream/series/${encodeURIComponent(videoId)}.json`);
    if (!Array.isArray(body.streams) || !body.streams.length) throw new Error('sin streams para el episodio');
    if (!body.streams[0].url) throw new Error('stream sin url');
    return `${body.streams.length} fuentes · ${body.streams[0].name || ''}`.trim();
  });

  await step('metadatos de serie con id codificado', async () => {
    if (!seriesMeta) throw new Error('sin serie de prueba');
    const encoded = encodeURIComponent(`${seriesMeta.meta.id}:${seriesMeta.episode.season}:${seriesMeta.episode.episode}`);
    const response = await fetch(`${addonBase}/meta/series/${encoded}.json`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return 'acepta %3A en los ids';
  });

  await step('panel de configuración', async () => {
    const response = await fetch(`${addonBase}/configure`, { headers: { Accept: 'text/html' } });
    const html = await response.text();
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (!/Nuvio IPTV Hub/i.test(html)) throw new Error('la página no parece el panel');
    if (response.headers.get('access-control-allow-origin') !== '*') throw new Error('falta CORS');
    return `${html.length} bytes`;
  });

  summarize();
}

function summarize() {
  const failed = results.filter((item) => !item.pass);
  console.log('-----------------------------------------------------------');
  console.log(`${results.length - failed.length}/${results.length} comprobaciones OK`);
  if (failed.length) {
    console.log('Fallos:');
    for (const item of failed) console.log(` - ${item.name}: ${item.detail}`);
    process.exit(1);
  }
  process.exit(0);
}

main().catch((error) => {
  console.error('Smoke test abortado:', error.message);
  process.exit(1);
});
