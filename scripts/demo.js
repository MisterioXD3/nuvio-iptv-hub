#!/usr/bin/env node
/*
 * Demo local: dos proveedores Xtream falsos con títulos repetidos, un TMDB
 * falso y el addon real. Sirve para probar el flujo completo sin credenciales.
 *
 *   npm run demo
 *
 * Credenciales de prueba: demo / demo123
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const XTREAM_PORT_A = Number(process.env.DEMO_XTREAM_A || 8091);
const XTREAM_PORT_B = Number(process.env.DEMO_XTREAM_B || 8092);
const TMDB_PORT = Number(process.env.DEMO_TMDB || 8093);
const ADDON_PORT = Number(process.env.DEMO_PORT || 8787);
const DEMO_TOKEN = 'demo0000000000000000000000000000abcd';
const DATA_DIR = process.env.DEMO_DATA_DIR || path.join(process.cwd(), 'data', 'demo');

process.env.TMDB_BASE_URL = `http://127.0.0.1:${TMDB_PORT}/3`;
process.env.PUBLIC_URL = process.env.PUBLIC_URL || `http://127.0.0.1:${ADDON_PORT}`;
process.env.DISABLE_AUTO_SYNC = '1';

function json(res, body, status = 200) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}

const CATEGORIES = [
  { category_id: '10', category_name: 'Películas | Acción', parent_id: 0 },
  { category_id: '20', category_name: 'Películas | Drama', parent_id: 0 },
  { category_id: '30', category_name: 'Series | Drama', parent_id: 0 },
  { category_id: '40', category_name: 'TV | Deportes', parent_id: 0 },
];

function providers() {
  const sharedMovie = {
    name: 'The Matrix (1999) 4K',
    tmdb_id: '603',
    imdb_id: 'tt0133093',
    genre: 'Acción, Ciencia ficción',
    plot: 'Un hacker descubre que el mundo es una simulación.',
    container_extension: 'mp4',
  };
  return [
    {
      key: 'A',
      port: XTREAM_PORT_A,
      user: 'demo',
      pass: 'demo123',
      expDate: Math.floor(Date.now() / 1000) + 45 * 86_400,
      maxConnections: 2,
      activeCons: 1,
      live: [
        { stream_id: 1001, name: 'Canal Uno HD', stream_icon: null, category_id: '40', epg_channel_id: 'uno' },
        { stream_id: 1002, name: 'Canal Dos FHD', stream_icon: null, category_id: '40', epg_channel_id: 'dos' },
        { stream_id: 1003, name: 'Canal Uno HD', stream_icon: null, category_id: '40', epg_channel_id: 'uno' },
      ],
      vod: [
        { stream_id: 2001, ...sharedMovie },
        { stream_id: 2002, name: 'Interestelar (2014)', tmdb_id: '157336', imdb_id: 'tt0816692', container_extension: 'mp4', rating: 8.6, category_id: '20', genre: 'Ciencia ficción' },
        { stream_id: 2003, name: 'Peli Solo Lista A (2020)', container_extension: 'mkv', category_id: '20', genre: 'Drama' },
      ],
      series: [
        { series_id: 3001, name: 'Serie Demo', genre: 'Drama', category_id: '30', plot: 'Serie de prueba.' },
        { series_id: 3002, name: 'Otra Serie (2021)', genre: 'Drama', category_id: '30' },
      ],
    },
    {
      key: 'B',
      port: XTREAM_PORT_B,
      user: 'demo',
      pass: 'demo123',
      expDate: Math.floor(Date.now() / 1000) + 10 * 86_400,
      maxConnections: 5,
      activeCons: 0,
      live: [
        { stream_id: 1004, name: 'Canal Uno HD', stream_icon: null, category_id: '40', epg_channel_id: 'uno' },
        { stream_id: 1005, name: 'Canal Tres 4K', stream_icon: null, category_id: '40', epg_channel_id: 'tres' },
      ],
      vod: [
        { stream_id: 2101, ...sharedMovie },
        { stream_id: 2102, name: 'The Matrix (1999)', tmdb_id: '603', imdb_id: 'tt0133093', container_extension: 'mkv', category_id: '10', genre: 'Acción' },
        { stream_id: 2103, name: 'Peli Solo Lista B (2018)', container_extension: 'mp4', category_id: '10', genre: 'Acción' },
      ],
      series: [
        { series_id: 3101, name: 'Serie Demo', genre: 'Drama', category_id: '30', plot: 'Serie de prueba.' },
      ],
    },
  ];
}

function seriesInfo(provider, seriesId) {
  const isDemo = String(seriesId) === '3001' || String(seriesId) === '3101';
  if (!isDemo) {
    return {
      seasons: [{ season_number: 1, name: 'Temporada 1' }],
      info: { name: 'Otra Serie', plot: 'Otra serie del proveedor.', genre: 'Drama', releaseDate: '2021-04-02' },
      episodes: {
        1: [{ id: 9001, episode_num: 1, title: 'Episodio 1', container_extension: 'mp4', info: { plot: '', duration: '00:42:00' } }],
      },
    };
  }
  const offset = String(seriesId) === '3101' ? 100 : 0;
  return {
    seasons: [{ season_number: 1, name: 'Temporada 1' }, { season_number: 2, name: 'Temporada 2' }],
    info: { name: 'Serie Demo', plot: 'Serie de prueba con dos temporadas.', genre: 'Drama', releaseDate: '2022-01-10' },
    episodes: {
      1: [
        { id: 8001 + offset, episode_num: 1, title: 'Episodio 1', container_extension: 'mp4', info: { plot: '', duration: '00:55:00' } },
        { id: 8002 + offset, episode_num: 2, title: 'Episodio 2', container_extension: 'mp4', info: { plot: '', duration: '00:52:00' } },
      ],
      2: [
        { id: 8003 + offset, episode_num: 1, title: 'Episodio 1', container_extension: 'mp4', info: { plot: '', duration: '00:50:00' } },
        { id: 8004 + offset, episode_num: 2, title: 'Episodio 2', container_extension: 'mp4', info: { plot: '', duration: '00:49:00' } },
      ],
    },
  };
}

function startXtream(provider) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${provider.port}`);
    if (!url.pathname.endsWith('player_api.php')) {
      res.writeHead(200, { 'Content-Type': 'video/mp4' });
      return res.end('demo-stream');
    }
    const username = url.searchParams.get('username');
    const password = url.searchParams.get('password');
    if (username !== provider.user || password !== provider.pass) {
      return json(res, { user_info: { auth: 0, status: 'Disabled' } });
    }
    const action = url.searchParams.get('action') || '';
    if (action === 'get_live_categories' || action === 'get_vod_categories' || action === 'get_series_categories') {
      return json(res, CATEGORIES);
    }
    if (action === 'get_live_streams') {
      return json(res, provider.live.map((entry) => ({ ...entry, stream_type: 'live', added: '1700000000' })));
    }
    if (action === 'get_vod_streams') {
      return json(res, provider.vod.map((entry) => ({ ...entry, stream_type: 'movie', added: '1700000000' })));
    }
    if (action === 'get_series') {
      return json(res, provider.series.map((entry) => ({ ...entry, added: '1700000000' })));
    }
    if (action === 'get_series_info') {
      return json(res, seriesInfo(provider, url.searchParams.get('series_id')));
    }
    if (action === 'get_vod_info') {
      const id = url.searchParams.get('vod_id');
      const entry = provider.vod.find((item) => String(item.stream_id) === String(id)) || {};
      return json(res, {
        info: {
          name: entry.name,
          plot: entry.plot || 'Sinopsis del proveedor para la película.',
          genre: entry.genre || 'Drama',
          cast: 'Actor Uno, Actor Dos',
          director: 'Director Demo',
          duration: '02:10:00',
          releasedate: '1999-03-31',
          tmdb_id: entry.tmdb_id || null,
        },
        movie_data: { stream_id: entry.stream_id },
      });
    }
    return json(res, {
      user_info: {
        username: provider.user,
        password: provider.pass,
        message: 'Bienvenido al proveedor demo',
        auth: 1,
        status: 'Active',
        exp_date: String(provider.expDate),
        is_trial: '0',
        active_cons: String(provider.activeCons),
        max_connections: String(provider.maxConnections),
        created_at: '1690000000',
        allowed_output_formats: ['m3u8', 'ts', 'mp4'],
      },
      server_info: {
        url: '127.0.0.1',
        port: String(provider.port),
        https_port: '443',
        server_protocol: 'http',
        timezone: 'Europe/Madrid',
        timestamp_now: Math.floor(Date.now() / 1000),
      },
    });
  });
  return new Promise((resolve) => server.listen(provider.port, '127.0.0.1', () => resolve(server)));
}

function startFakeTmdb() {
  const movie = {
    id: 603,
    title: 'Matrix',
    original_title: 'The Matrix',
    release_date: '1999-03-31',
    overview: 'Un hacker descubre la verdad sobre su realidad.',
    poster_path: null,
    backdrop_path: null,
    vote_average: 8.2,
    vote_count: 24000,
    runtime: 136,
    status: 'Released',
    genres: [{ id: 28, name: 'Acción' }, { id: 878, name: 'Ciencia ficción' }],
    imdb_id: 'tt0133093',
    external_ids: { imdb_id: 'tt0133093' },
    credits: {
      cast: [{ name: 'Keanu Reeves', character: 'Neo', profile_path: null, id: 1 }],
      crew: [{ name: 'Lana Wachowski', job: 'Director', id: 2 }],
    },
  };

  const searchResults = [
    { id: 603, title: 'Matrix', name: 'Matrix', release_date: '1999-03-31', first_air_date: '1999-03-31', popularity: 60, media_type: 'movie' },
    { id: 157336, title: 'Interstellar', name: 'Interstellar', release_date: '2014-11-05', popularity: 70, media_type: 'movie' },
    { id: 9001, title: 'Serie Demo', name: 'Serie Demo', release_date: '2022-01-10', first_air_date: '2022-01-10', popularity: 30, media_type: 'tv' },
  ];

  const tv = {
    id: 9001,
    name: 'Serie Demo (TMDB)',
    original_name: 'Demo Show',
    first_air_date: '2022-01-10',
    overview: 'Serie de prueba enriquecida con TMDB.',
    poster_path: null,
    backdrop_path: null,
    vote_average: 7.4,
    vote_count: 500,
    episode_run_time: [50],
    status: 'Returning Series',
    genres: [{ id: 18, name: 'Drama' }],
    external_ids: { imdb_id: 'tt9001001' },
    credits: { cast: [], crew: [] },
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${TMDB_PORT}`);
    const p = url.pathname.replace(/^\/3/, '');
    if (p === '/configuration') {
      return json(res, { images: { secure_base_url: 'https://image.tmdb.org/t/p/' } });
    }
    if (p.startsWith('/search/movie')) return json(res, { results: searchResults.filter((r) => r.media_type === 'movie') });
    if (p.startsWith('/search/tv')) return json(res, { results: searchResults.filter((r) => r.media_type === 'tv') });
    if (p === '/movie/603') return json(res, movie);
    if (p === '/movie/157336') {
      return json(res, { ...movie, id: 157336, title: 'Interstellar', release_date: '2014-11-05', runtime: 169, genres: [{ id: 878, name: 'Ciencia ficción' }] });
    }
    if (p === '/tv/9001') return json(res, tv);
    if (p.startsWith('/tv/9001/season/')) {
      const season = Number(p.split('/').pop());
      return json(res, {
        season_number: season,
        episodes: [
          { episode_number: 1, name: season === 1 ? 'El inicio' : 'La vuelta', overview: 'Episodio de TMDB.', still_path: null, air_date: '2022-01-10', runtime: 50, vote_average: 7.1 },
          { episode_number: 2, name: 'El nudo', overview: 'Segundo episodio.', still_path: null, air_date: '2022-01-17', runtime: 48, vote_average: 7.3 },
        ],
      });
    }
    if (p.startsWith('/find/')) return json(res, { movie_results: [movie], tv_results: [tv] });
    return json(res, { status_code: 34, status_message: 'Not found', success: false }, 404);
  });
  return new Promise((resolve) => server.listen(TMDB_PORT, '127.0.0.1', () => resolve(server)));
}

async function main() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const demoList = providers();
  const servers = await Promise.all([
    startXtream(demoList[0]),
    startXtream(demoList[1]),
    startFakeTmdb(),
  ]);

  const { startServer } = await import('../src/server.js');
  const { saveConfig } = await import('../src/db.js');
  const { syncList } = await import('../src/sync.js');
  const { defaultConfig } = await import('../src/config.js');

  const instance = startServer({ port: ADDON_PORT, host: '0.0.0.0', dataDir: DATA_DIR });
  await instance.ready;

  const config = defaultConfig();
  config.name = 'Demo';
  config.tmdb.apiKey = 'demo-tmdb-key';
  config.tmdb.enabled = true;
  config.tmdb.language = 'es-ES';
  config.playback.proxySecret = 'demo-secret';
  config.lists = demoList.map((provider, index) => ({
    ...defaultConfig().lists[0],
    id: `ldemo00000${index + 1}`,
    name: `Proveedor ${provider.key}`,
    kind: 'xtream',
    url: `http://127.0.0.1:${provider.port}`,
    username: provider.user,
    password: provider.pass,
    enabled: true,
    order: index,
    catalogs: { live: true, movie: true, series: true },
    syncHours: 12,
    liveExt: 'm3u8',
    userAgent: '',
    referer: '',
    maxItems: 200000,
  }));
  saveConfig(DEMO_TOKEN, config);

  for (const list of config.lists) {
    await syncList(DEMO_TOKEN, list.id, { force: true }).catch((error) => {
      console.error(`[demo] error sincronizando ${list.name}:`, error.message);
    });
  }

  const base = `http://127.0.0.1:${ADDON_PORT}`;
  console.log('');
  console.log('Nuvio IPTV Hub · demo');
  console.log('-----------------------------------------------------------');
  console.log(`Addon        ${base}/${DEMO_TOKEN}/manifest.json`);
  console.log(`Panel        ${base}/${DEMO_TOKEN}/configure`);
  console.log(`Catálogo     ${base}/${DEMO_TOKEN}/catalog/movie/all-movie.json`);
  console.log(`Proveedor A  http://127.0.0.1:${XTREAM_PORT_A}  (demo / demo123)`);
  console.log(`Proveedor B  http://127.0.0.1:${XTREAM_PORT_B}  (demo / demo123)`);
  console.log(`TMDB falso   http://127.0.0.1:${TMDB_PORT}/3`);
  console.log(`Datos        ${DATA_DIR}`);
  console.log('-----------------------------------------------------------');
  console.log('Pulsa Ctrl+C para parar.');

  const shutdown = () => {
    Promise.all([
      instance.close(),
      ...servers.map((server) => new Promise((resolve) => server.close(resolve))),
    ]).finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  console.error('[demo] error:', error);
  process.exit(1);
});
