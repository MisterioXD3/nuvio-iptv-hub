#!/usr/bin/env node
/*
 * Prueba de rendimiento con una lista sintética de más de 50.000 elementos.
 *
 *   npm run test:perf
 *
 * Mide la sincronización completa, la primera página del catálogo, una página
 * profunda, la búsqueda y una ficha de serie con muchos episodios.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuvio-perf-'));
process.env.TMDB_BASE_URL = 'http://127.0.0.1:1/3';
process.env.DISABLE_AUTO_SYNC = '1';

const LIMITS = {
  sync: Number(process.env.PERF_MAX_SYNC_MS || 90_000),
  catalog: Number(process.env.PERF_MAX_CATALOG_MS || 2_000),
  search: Number(process.env.PERF_MAX_SEARCH_MS || 5_000),
  meta: Number(process.env.PERF_MAX_META_MS || 5_000),
};

const LIVE = 20_000;
const MOVIES = 25_000;
const SERIES = 5_000;
const EPISODES = 20;

function movie(i) {
  return {
    kind: 'movie',
    item_id: String(100_000 + i),
    cat_id: String(i % 10),
    cat_name: i % 3 === 0 ? 'Películas | Acción' : 'Películas | Drama',
    name: `Película ${i} (${1990 + (i % 34)})`,
    year: 1990 + (i % 34),
    added: 1_700_000_000 + i,
    rating: 5 + (i % 45) / 10,
    poster: null,
    background: null,
    description: `Sinopsis de la película ${i}.`,
    genres: i % 3 === 0 ? ['Acción'] : ['Drama'],
    container_ext: 'mp4',
    direct_url: null,
    tmdb_id: null,
    imdb_id: null,
    canonical_key: `t:pelicula ${i}|${1990 + (i % 34)}`,
    payload: { container_extension: 'mp4' },
  };
}

function series(i) {
  return {
    kind: 'series',
    item_id: String(500_000 + i),
    cat_id: '30',
    cat_name: 'Series | Drama',
    name: `Serie ${i}`,
    year: 2000 + (i % 20),
    added: 1_700_000_000 + i,
    rating: 7,
    poster: null,
    background: null,
    description: '',
    genres: ['Drama'],
    container_ext: null,
    direct_url: null,
    tmdb_id: null,
    imdb_id: null,
    canonical_key: `t:serie ${i}|${2000 + (i % 20)}`,
    payload: {},
  };
}

function live(i) {
  return {
    kind: 'live',
    item_id: String(700_000 + i),
    cat_id: '40',
    cat_name: 'TV | Deportes',
    name: `Canal ${i} HD`,
    year: null,
    added: 1_700_000_000,
    rating: null,
    poster: null,
    background: null,
    description: '',
    genres: ['Deportes'],
    container_ext: 'm3u8',
    direct_url: null,
    tmdb_id: null,
    imdb_id: null,
    canonical_key: null,
    payload: {},
  };
}

function ms(started) {
  return Math.round(Number(process.hrtime.bigint() - started) / 1e6);
}

async function main() {
  const { initDb, saveConfig, upsertItemsBatch, rebuildEntries, replaceEpisodes, getCatalog, getClusterSources } = await import('../src/db.js');
  const { defaultConfig } = await import('../src/config.js');
  const { buildMeta } = await import('../src/meta.js');

  initDb(dataDir);
  const token = 'perf0000000000000000000000000000abcd';
  const config = defaultConfig();
  config.name = 'Perf';
  config.tmdb.enabled = false;
  config.tmdb.apiKey = '';
  config.lists = [{
    ...defaultConfig().lists?.[0],
    id: 'lperf000001',
    name: 'Perf',
    kind: 'xtream',
    url: 'http://127.0.0.1:1',
    username: 'u',
    password: 'p',
    enabled: true,
    order: 0,
    catalogs: { live: true, movie: true, series: true },
    syncHours: 12,
    liveExt: 'm3u8',
    userAgent: '',
    referer: '',
    maxItems: 200_000,
  }];
  saveConfig(token, config);

  console.log(`[perf] ${LIVE + MOVIES + SERIES} elementos (${MOVIES} películas, ${SERIES} series, ${LIVE} canales)`);

  let started = process.hrtime.bigint();
  const runId = 'run1';
  let batch = [];
  const flush = () => {
    if (!batch.length) return;
    upsertItemsBatch(token, 'lperf000001', runId, batch);
    batch = [];
  };
  for (let i = 0; i < LIVE; i += 1) {
    batch.push(live(i));
    if (batch.length >= 1000) flush();
  }
  flush();
  for (let i = 0; i < MOVIES; i += 1) {
    batch.push(movie(i));
    if (batch.length >= 1000) flush();
  }
  flush();
  for (let i = 0; i < SERIES; i += 1) {
    batch.push(series(i));
    if (batch.length >= 1000) flush();
  }
  flush();

  rebuildEntries(token, { listIds: ['lperf000001'] });
  const syncMs = ms(started);
  console.log(`[perf] sincronización + índices: ${syncMs} ms`);

  started = process.hrtime.bigint();
  const page1 = getCatalog({ token, scope: 'all', kind: 'movie', skip: 0, limit: 100, sort: 'name_asc' });
  const page1Ms = ms(started);

  started = process.hrtime.bigint();
  const deep = getCatalog({ token, scope: 'all', kind: 'movie', skip: Math.min(44_700, MOVIES - 100), limit: 100, sort: 'name_asc' });
  const deepMs = ms(started);

  started = process.hrtime.bigint();
  const search = getCatalog({ token, scope: 'all', kind: 'movie', search: 'Película 1234', skip: 0, limit: 100, sort: 'name_asc' });
  const searchMs = ms(started);

  // Serie con muchos episodios: se insertan directamente para medir la ficha.
  const seriesRow = getCatalog({ token, scope: 'all', kind: 'series', skip: 0, limit: 1, sort: 'name_asc' })[0];
  const episodes = Array.from({ length: EPISODES * 8 }, (_, index) => ({
    season: Math.floor(index / EPISODES) + 1,
    episode: (index % EPISODES) + 1,
    episode_id: `ep${index}`,
    direct_url: null,
    title: `Episodio ${(index % EPISODES) + 1}`,
    container_ext: 'mp4',
    description: '',
    duration: '00:45:00',
    image: null,
    rating: null,
    air_date: null,
  }));
  replaceEpisodes(token, 'lperf000001', '500000', episodes);

  started = process.hrtime.bigint();
  await buildMeta({ token, type: 'series', id: seriesRow.entry_id, config });
  const metaMs = ms(started);

  const dbPath = path.join(dataDir, 'nuvio-iptv.db');
  const size = fs.statSync(dbPath).size;
  console.log(`[perf] base de datos: ${(size / 1024 / 1024).toFixed(0)} MB`);
  console.log(`[perf] primera página: ${page1Ms} ms (${page1.length} metas)`);
  console.log(`[perf] página profunda: ${deepMs} ms (skip=${Math.min(44_700, MOVIES - 100)})`);
  console.log(`[perf] búsqueda: ${searchMs} ms (${search.length} metas)`);
  console.log(`[perf] ficha de serie (${EPISODES * 8} episodios): ${metaMs} ms`);

  const failures = [];
  if (syncMs > LIMITS.sync) failures.push(`sincronización ${syncMs} ms > ${LIMITS.sync} ms`);
  if (page1Ms > LIMITS.catalog) failures.push(`primera página ${page1Ms} ms > ${LIMITS.catalog} ms`);
  if (searchMs > LIMITS.search) failures.push(`búsqueda ${searchMs} ms > ${LIMITS.search} ms`);
  if (metaMs > LIMITS.meta) failures.push(`ficha ${metaMs} ms > ${LIMITS.meta} ms`);
  if (!page1.length || !deep.length) failures.push('paginación vacía');

  fs.rmSync(dataDir, { recursive: true, force: true });
  if (failures.length) {
    console.error(`[perf] FALLOS: ${failures.join('; ')}`);
    process.exit(1);
  }
  console.log('[perf] OK');
}

main().catch((error) => {
  console.error('[perf] error:', error);
  process.exit(1);
});
