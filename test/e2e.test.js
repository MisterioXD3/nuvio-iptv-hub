import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

let instance = null;
let base = '';
let token = '';
const servers = [];
const MASK = '••••••••';

function json(res, body, status = 200) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}

const CATEGORIES = [
  { category_id: '10', category_name: 'Películas | Acción' },
  { category_id: '20', category_name: 'Películas | Drama' },
  { category_id: '30', category_name: 'Series | Drama' },
  { category_id: '40', category_name: 'TV | Deportes' },
];

function seriesInfo(isFirst) {
  const offset = isFirst ? 0 : 500;
  return {
    seasons: [{ season_number: 1 }, { season_number: 2 }],
    info: { name: 'Serie Demo', plot: 'Serie de prueba.', genre: 'Drama', releaseDate: '2022-01-10' },
    episodes: {
      1: [
        { id: 8001 + offset, episode_num: 1, title: 'Episodio 1', container_extension: 'mp4', info: { duration: '00:55:00' } },
        { id: 8002 + offset, episode_num: 2, title: 'Capítulo propio', container_extension: 'mp4', info: { duration: '00:50:00' } },
      ],
      2: [
        { id: 8003 + offset, episode_num: 1, title: 'Episodio 1', container_extension: 'mp4', info: { duration: '00:48:00' } },
      ],
    },
  };
}

function startXtream(port, isFirst) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    if (!url.pathname.endsWith('player_api.php')) {
      res.writeHead(200, { 'Content-Type': 'video/mp4' });
      return res.end('stream');
    }
    if (url.searchParams.get('username') !== 'demo' || url.searchParams.get('password') !== 'demo123') {
      return json(res, { user_info: { auth: 0 } });
    }
    const action = url.searchParams.get('action') || '';
    if (action.endsWith('categories')) return json(res, CATEGORIES);
    if (action === 'get_live_streams') {
      return json(res, [
        { stream_id: isFirst ? 1001 : 1002, name: 'Canal Uno HD', category_id: '40', added: '1700000000' },
        ...(isFirst ? [{ stream_id: 1003, name: 'Canal Dos FHD', category_id: '40', added: '1700000000' }] : []),
      ]);
    }
    if (action === 'get_vod_streams') {
      return json(res, [
        { stream_id: isFirst ? 2001 : 2101, name: 'The Matrix (1999)', tmdb_id: '603', container_extension: 'mp4', category_id: '10', added: '1700000000', rating: 8 },
        ...(isFirst
          ? [{ stream_id: 2002, name: 'Solo Proveedor A (2020)', container_extension: 'mkv', category_id: '20', added: '1700000000' }]
          : [{ stream_id: 2102, name: 'Solo Proveedor B (2018)', container_extension: 'mp4', category_id: '10', added: '1700000001' }]),
      ]);
    }
    if (action === 'get_series') {
      return json(res, [{ series_id: isFirst ? 3001 : 3101, name: 'Serie Demo', category_id: '30', genre: 'Drama', added: '1700000000' }]);
    }
    if (action === 'get_series_info') return json(res, seriesInfo(isFirst));
    if (action === 'get_vod_info') {
      return json(res, { info: { plot: 'Sinopsis del proveedor.', duration: '02:00:00', genre: 'Acción' } });
    }
    return json(res, {
      user_info: {
        username: 'demo',
        auth: 1,
        status: 'Active',
        exp_date: String(Math.floor(Date.now() / 1000) + 30 * 86400),
        active_cons: '1',
        max_connections: isFirst ? '2' : '5',
      },
      server_info: { url: '127.0.0.1', port: String(port), timezone: 'Europe/Madrid' },
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

function startM3u(port) {
  const body = [
    '#EXTM3U',
    '#EXTINF:-1 tvg-id="uno" group-title="TV | Deportes",Canal M3U HD',
    `http://127.0.0.1:${port}/live/uno.m3u8`,
    '#EXTINF:-1 group-title="Películas | Drama",Peli M3U (2019)',
    `http://127.0.0.1:${port}/movie/peli.mp4`,
    '#EXTINF:-1 group-title="Series | Drama",Serie M3U S01E01 Piloto',
    `http://127.0.0.1:${port}/series/piloto.mp4`,
    '#EXTINF:-1 group-title="Series | Drama",Serie M3U S01E02 Segundo',
    `http://127.0.0.1:${port}/series/segundo.mp4`,
  ].join('\n');
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/playlist.m3u')) {
      res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' });
      return res.end(body);
    }
    res.writeHead(200, { 'Content-Type': 'video/mp4' });
    return res.end('stream');
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

function startTmdb(port) {
  const movie = {
    id: 603,
    title: 'Matrix',
    original_title: 'The Matrix',
    release_date: '1999-03-31',
    overview: 'Un hacker descubre la verdad.',
    vote_average: 8.2,
    vote_count: 20000,
    runtime: 136,
    status: 'Released',
    genres: [{ id: 28, name: 'Acción' }],
    external_ids: { imdb_id: 'tt0133093' },
    credits: { cast: [{ name: 'Keanu Reeves', character: 'Neo', id: 1 }], crew: [{ name: 'Lana Wachowski', job: 'Director', id: 2 }] },
  };
  const tv = {
    id: 9001,
    name: 'Serie Demo',
    first_air_date: '2022-01-10',
    overview: 'Serie de prueba.',
    vote_average: 7.4,
    episode_run_time: [50],
    status: 'Returning Series',
    genres: [{ id: 18, name: 'Drama' }],
    external_ids: { imdb_id: 'tt9001001' },
    credits: { cast: [], crew: [] },
  };
  const server = http.createServer((req, res) => {
    const p = new URL(req.url, `http://127.0.0.1:${port}`).pathname.replace(/^\/3/, '');
    if (p === '/configuration') return json(res, { images: { secure_base_url: 'https://image.tmdb.org/t/p/' } });
    if (p.startsWith('/search/movie')) return json(res, { results: [{ id: 603, title: 'Matrix', release_date: '1999-03-31', popularity: 60 }] });
    if (p.startsWith('/search/tv')) return json(res, { results: [{ id: 9001, name: 'Serie Demo', first_air_date: '2022-01-10', popularity: 40 }] });
    if (p === '/movie/603') return json(res, movie);
    if (p === '/tv/9001') return json(res, tv);
    if (p.startsWith('/tv/9001/season/')) {
      const season = Number(p.split('/').pop());
      return json(res, {
        episodes: [
          { episode_number: 1, name: season === 1 ? 'El inicio' : 'La vuelta', overview: 'De TMDB.', air_date: '2022-01-10', runtime: 50 },
          { episode_number: 2, name: 'El nudo', overview: 'De TMDB.', air_date: '2022-01-17', runtime: 48 },
        ],
      });
    }
    if (p.startsWith('/find/')) return json(res, { movie_results: [movie], tv_results: [tv] });
    return json(res, { success: false }, 404);
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

async function get(url) {
  const response = await fetch(url);
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: response.status, headers: response.headers, body };
}

async function call(pathname, options = {}) {
  const response = await fetch(`${base}${pathname}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: response.status, headers: response.headers, body };
}

async function waitForSync(listCount = 3, timeoutMs = 25_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const { body } = await call(`/${token}/api/status`);
    const states = body?.states || [];
    const done = states.filter((state) => state.status !== 'running' && state.last_sync);
    if (done.length >= listCount) return states;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('La sincronización no terminó a tiempo');
}

before(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuvio-e2e-'));
  process.env.TMDB_BASE_URL = 'http://127.0.0.1:8193/3';
  process.env.DISABLE_AUTO_SYNC = '1';
  process.env.PUBLIC_URL = 'http://127.0.0.1:8990';

  servers.push(await startXtream(8191, true));
  servers.push(await startXtream(8192, false));
  servers.push(await startM3u(8194));
  servers.push(await startTmdb(8193));

  const { startServer } = await import('../src/server.js');
  instance = startServer({ port: 8990, host: '127.0.0.1', dataDir });
  await instance.ready;
  base = 'http://127.0.0.1:8990';

  const created = await call('/api/config', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Test',
      tmdb: { enabled: true, apiKey: 'test-key', language: 'es-ES', ratePerSecond: 20 },
      lists: [
        { name: 'Proveedor A', kind: 'xtream', url: 'http://127.0.0.1:8191', username: 'demo', password: 'demo123' },
        { name: 'Proveedor B', kind: 'xtream', url: 'http://127.0.0.1:8192', username: 'demo', password: 'demo123' },
        { name: 'Lista M3U', kind: 'm3u', url: 'http://127.0.0.1:8194/playlist.m3u' },
      ],
    }),
  });
  assert.equal(created.status, 201);
  token = created.body.token;
  await waitForSync(3);
});

after(async () => {
  if (instance) await instance.close();
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
});

test('1. manifest declara catálogos fusionados y por lista', async () => {
  const { status, headers, body } = await get(`${base}/${token}/manifest.json`);
  assert.equal(status, 200);
  assert.equal(headers.get('access-control-allow-origin'), '*');
  assert.ok(body.id && body.name && body.version);
  assert.ok(Array.isArray(body.types) && body.types.includes('movie') && body.types.includes('series'));
  const ids = body.catalogs.map((catalog) => catalog.id);
  assert.ok(ids.includes('all-movie'));
  assert.ok(ids.includes('all-series'));
  assert.ok(ids.includes('all-live'));
  assert.ok(ids.some((id) => /^list-l[a-z0-9]+-movie$/.test(id)));
  const movieCatalog = body.catalogs.find((catalog) => catalog.id === 'all-movie');
  assert.equal(movieCatalog.pageSize, 100);
  assert.ok(movieCatalog.extra.every((extra) => typeof extra === 'object' && extra.name));
  assert.ok(movieCatalog.extra.some((extra) => extra.name === 'skip'));
  assert.ok(movieCatalog.extra.some((extra) => extra.name === 'search'));
  assert.equal(body.behaviorHints.configurable, true);
});

test('2. todos los géneros de las listas aparecen como filtros', async () => {
  const { body } = await get(`${base}/${token}/manifest.json`);
  const catalog = body.catalogs.find((entry) => entry.id === 'all-movie');
  const genres = catalog.extra.find((extra) => extra.name === 'genre')?.options || [];
  assert.ok(genres.includes('Acción'), `géneros: ${genres.join(', ')}`);
  assert.ok(genres.includes('Drama'));
  const api = await call(`/${token}/api/genres?scope=all&kind=movie`);
  assert.deepEqual([...api.body.genres].sort(), [...genres].sort());
});

test('3. catálogo fusionado pagina de 100 en 100', async () => {
  const first = await get(`${base}/${token}/catalog/movie/all-movie.json`);
  assert.equal(first.status, 200);
  assert.ok(Array.isArray(first.body.metas));
  assert.ok(first.body.metas.length <= 100);
  const item = first.body.metas[0];
  assert.ok(item.id && item.type === 'movie' && item.name);
  const second = await get(`${base}/${token}/catalog/movie/all-movie/skip=100.json`);
  assert.equal(second.status, 200);
  assert.ok(Array.isArray(second.body.metas));
});

test('4. catálogo por lista', async () => {
  const { body: configBody } = await call(`/${token}/api/config`);
  const listId = configBody.config.lists.find((list) => list.name === 'Proveedor A').id;
  const catalog = await get(`${base}/${token}/catalog/movie/list-${listId}-movie.json`);
  assert.equal(catalog.status, 200);
  assert.ok(catalog.body.metas.length >= 2);
  const manifest = await get(`${base}/${token}/manifest.json`);
  assert.ok(manifest.body.catalogs.some((entry) => entry.id === `list-${listId}-movie`));
});

test('5. búsqueda por extra en la ruta', async () => {
  const { body } = await get(`${base}/${token}/catalog/movie/all-movie/search=matrix.json`);
  assert.ok(body.metas.length >= 1);
  assert.ok(body.metas.every((meta) => /matrix/i.test(meta.name)));
});

test('6. filtro por género', async () => {
  const { body } = await get(`${base}/${token}/catalog/movie/all-movie/genre=Acci%C3%B3n.json`);
  assert.ok(body.metas.length >= 1);
  assert.ok(body.metas.every((meta) => meta.genres.includes('Acción')));
});

test('7. deduplicación: una película repetida aparece una vez', async () => {
  const { body } = await get(`${base}/${token}/catalog/movie/all-movie/search=matrix.json`);
  const matrix = body.metas.filter((meta) => /matrix/i.test(meta.name));
  assert.equal(matrix.length, 1);
  const streams = await get(`${base}/${token}/stream/movie/${encodeURIComponent(matrix[0].id)}.json`);
  assert.equal(streams.body.streams.length, 2, 'un stream por lista');
  const names = streams.body.streams.map((stream) => stream.name);
  assert.ok(names.some((name) => name.includes('Proveedor A')));
  assert.ok(names.some((name) => name.includes('Proveedor B')));
});

test('8. meta de película con datos de TMDB', async () => {
  const list = await get(`${base}/${token}/catalog/movie/all-movie/search=matrix.json`);
  const id = list.body.metas[0].id;
  const { status, body } = await get(`${base}/${token}/meta/movie/${encodeURIComponent(id)}.json`);
  assert.equal(status, 200);
  assert.equal(body.meta.id, id);
  assert.equal(body.meta.type, 'movie');
  assert.ok(body.meta.name);
  assert.ok(body.meta.description);
  assert.ok(Array.isArray(body.meta.genres) && body.meta.genres.includes('Acción'));
});

test('9. meta de serie con temporadas y episodios unidos', async () => {
  const catalog = await get(`${base}/${token}/catalog/series/all-series.json`);
  const series = catalog.body.metas.find((meta) => /serie demo/i.test(meta.name));
  assert.ok(series, 'la serie debe existir en el catálogo fusionado');
  const { body } = await get(`${base}/${token}/meta/series/${encodeURIComponent(series.id)}.json`);
  assert.equal(body.meta.type, 'series');
  const seasons = [...new Set(body.meta.videos.map((video) => video.season))].sort();
  assert.deepEqual(seasons, [1, 2]);
  const s1e1 = body.meta.videos.find((video) => video.season === 1 && video.episode === 1);
  assert.ok(s1e1, 'existe S01E01');
  assert.equal(s1e1.sourceCount, 2, 'dos listas aportan el mismo episodio');
  assert.equal(s1e1.id, `${series.id}:1:1`);
  assert.notEqual(s1e1.title, 'Episodio 1', 'el título genérico se sustituye por el de TMDB');
  assert.equal(s1e1.title, 'El inicio');
});

test('10. stream de episodio', async () => {
  const catalog = await get(`${base}/${token}/catalog/series/all-series.json`);
  const series = catalog.body.metas[0];
  const videoId = `${series.id}:1:1`;
  const { status, body } = await get(`${base}/${token}/stream/series/${encodeURIComponent(videoId)}.json`);
  assert.equal(status, 200);
  assert.equal(body.streams.length, 2);
  assert.ok(body.streams.every((stream) => stream.url));
});

test('11. TV en directo: catálogo, meta y stream', async () => {
  const catalog = await get(`${base}/${token}/catalog/tv/all-live.json`);
  assert.equal(catalog.status, 200);
  assert.ok(catalog.body.metas.length >= 2);
  const channel = catalog.body.metas[0];
  const meta = await get(`${base}/${token}/meta/tv/${encodeURIComponent(channel.id)}.json`);
  assert.equal(meta.body.meta.type, 'tv');
  const streams = await get(`${base}/${token}/stream/tv/${encodeURIComponent(channel.id)}.json`);
  assert.equal(streams.body.streams.length, 1);
  assert.ok(streams.body.streams[0].url.includes('/live/'));
});

test('12. lista M3U: canales, películas y series', async () => {
  const { body: configBody } = await call(`/${token}/api/config`);
  const listId = configBody.config.lists.find((list) => list.name === 'Lista M3U').id;
  const movies = await get(`${base}/${token}/catalog/movie/list-${listId}-movie.json`);
  assert.equal(movies.status, 200);
  assert.ok(movies.body.metas.some((meta) => /Peli M3U/.test(meta.name)));
  const series = await get(`${base}/${token}/catalog/series/list-${listId}-series.json`);
  assert.ok(series.body.metas.some((meta) => /Serie M3U/.test(meta.name)));
  const meta = await get(`${base}/${token}/meta/series/${encodeURIComponent(series.body.metas[0].id)}.json`);
  assert.equal(meta.body.meta.videos.length, 2);
  const live = await get(`${base}/${token}/catalog/tv/list-${listId}-live.json`);
  assert.ok(live.body.metas.some((meta) => /Canal M3U/.test(meta.name)));
});

test('13. los secretos nunca se devuelven al navegador', async () => {
  const { body } = await call(`/${token}/api/config`);
  assert.equal(body.config.tmdb.apiKey, MASK);
  for (const list of body.config.lists) {
    if (list.kind === 'xtream') assert.equal(list.password, MASK);
    assert.equal(list.hasPassword, list.kind === 'xtream');
  }
  assert.ok(!JSON.stringify(body).includes('demo123'));
  assert.ok(!JSON.stringify(body).includes('test-key'));
});

test('14. desactivar una lista la quita del catálogo', async () => {
  const { body: before } = await call(`/${token}/api/config`);
  const config = before.config;
  const list = config.lists.find((entry) => entry.name === 'Proveedor B');
  const payload = {
    ...config,
    lists: config.lists.map((entry) => (entry.id === list.id ? { ...entry, enabled: false } : entry)),
  };
  const saved = await call(`/${token}/api/config`, { method: 'PUT', body: JSON.stringify(payload) });
  assert.equal(saved.status, 200);
  const manifest = await get(`${base}/${token}/manifest.json`);
  assert.ok(!manifest.body.catalogs.some((entry) => entry.id === `list-${list.id}-movie`));
  const streams = await get(`${base}/${token}/catalog/movie/all-movie/search=matrix.json`);
  const id = streams.body.metas[0].id;
  const streamList = await get(`${base}/${token}/stream/movie/${encodeURIComponent(id)}.json`);
  assert.equal(streamList.body.streams.length, 1);
  const restored = {
    ...saved.body.config,
    lists: saved.body.config.lists.map((entry) => (entry.id === list.id ? { ...entry, enabled: true } : entry)),
  };
  await call(`/${token}/api/config`, { method: 'PUT', body: JSON.stringify(restored) });
});

test('15. respuestas 2xx y borrado del addon', async () => {
  const unknown = await get(`${base}/${token}/catalog/movie/no-existe.json`);
  assert.equal(unknown.status, 200);
  assert.deepEqual(unknown.body.metas, []);
  const missingMeta = await get(`${base}/${token}/meta/movie/xtp%3Amv%3A999999.json`);
  assert.equal(missingMeta.status, 200);
  const panel = await call(`/${token}/configure`);
  assert.equal(panel.status, 200);
  const removed = await call(`/${token}/api/config`, { method: 'DELETE' });
  assert.equal(removed.body.ok, true);
  const manifest = await get(`${base}/${token}/manifest.json`);
  assert.equal(manifest.status, 404);
});
