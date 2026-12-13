import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import express from 'express';
import compression from 'compression';
import {
  clearListData,
  configStats,
  countItems,
  deleteConfig,
  getCatalog,
  getConfig,
  getGenres,
  getListState,
  getKv,
  clearMetaCache,
  closeDb,
  closePersistentConfigStore,
  getPersistentStatus,
  initDb,
  initPersistentConfigStore,
  rebuildEntries,
  saveConfig,
  setKv,
} from './db.js';
import {
  createEmptyConfig,
  enabledLists,
  normalizeConfig,
  normalizeList,
  publicConfig,
} from './config.js';
import { buildManifest, buildSetupManifest, clearManifestCache, KIND_TO_TYPE, parseCatalogId } from './manifest.js';
import { buildMeta } from './meta.js';
import { buildStreams, verifyProxyRequest } from './streams.js';
import {
  dryRunProbe,
  enrichConfig,
  enrichState,
  ensureAllFresh,
  ensureFresh,
  startScheduler,
  syncList,
  syncStates,
  stopScheduler,
} from './sync.js';
import { getTmdbClient } from './tmdb.js';
import { parseExtraSegment, clampInt, newToken, nowSec, safeDecode } from './util.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const TOKEN_RE = /^[a-f0-9]{24,64}$/;
const PROXY_HEADER_TIMEOUT_MS = 30_000;
const PROXY_IDLE_TIMEOUT_MS = 90_000;
const CATALOG_PAGE_SIZE = 100;

// Nuvio TV maps its live content type to `channel`; the addon also accepts `live`
// and the historical `tv` type so both apps reach the same live catalogs.
const LIVE_TYPE_ALIASES = new Set(['tv', 'channel', 'live']);

function publicBaseUrl(req) {
  const configured = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
  if (configured) return configured;
  const proto = req.get('x-forwarded-proto') || req.protocol;
  return `${proto}://${req.get('host')}`;
}

function tokenOrNull(value) {
  return TOKEN_RE.test(String(value || '')) ? String(value) : null;
}

function stripJson(value) {
  return String(value || '').replace(/\.json$/i, '');
}

function sanitizeSecrets(value) {
  if (Array.isArray(value)) return value.map(sanitizeSecrets);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, entry] of Object.entries(value)) {
    if (/^(password|pass|api[_-]?key|secret|token)$/i.test(key)) {
      out[key] = entry ? '••••••••' : entry;
    } else {
      out[key] = sanitizeSecrets(entry);
    }
  }
  return out;
}

function cacheHeaders(res, seconds, req) {
  if (/no-cache|no-store/i.test(req.get('cache-control') || '')) {
    res.set('Cache-Control', 'no-store');
  } else {
    res.set('Cache-Control', `public, max-age=${Math.max(30, seconds)}`);
  }
}

// Nuvio sends extras in a path segment: /catalog/movie/all-movie/genre=Drama&skip=100.json
// Some clients use a query string instead, so both are accepted.
function extrasFromRequest(req) {
  const raw = req.originalUrl.split('?')[0];
  const marker = '/catalog/';
  const index = raw.indexOf(marker);
  const fromPath = {};
  if (index !== -1) {
    const rest = raw.slice(index + marker.length);
    const parts = rest.split('/');
    if (parts.length >= 3) {
      Object.assign(fromPath, parseExtraSegment(stripJson(parts.slice(2).join('/'))));
    }
  }
  const fromQuery = {};
  for (const [key, value] of Object.entries(req.query || {})) {
    if (typeof value === 'string' && ['genre', 'skip', 'search'].includes(key)) fromQuery[key] = value;
  }
  return { ...fromQuery, ...fromPath };
}

function buildConfigPayload(req, token, config) {
  const stateMap = new Map(syncStates(token).map((state) => [state.list_id, state]));
  const publicPayload = publicConfig(config);
  const lists = publicPayload.lists.map((list) => {
    const state = stateMap.get(list.id) || null;
    return {
      ...list,
      state: state ? {
        ...state,
        info: sanitizeSecrets(state.info || {}),
      } : null,
      items: {
        live: state?.counts?.live ?? 0,
        movie: state?.counts?.movie ?? 0,
        series: state?.counts?.series ?? 0,
      },
    };
  });
  const base = publicBaseUrl(req);
  return {
    token,
    config: { ...publicPayload, lists },
    stats: configStats(token),
    manifestUrl: `${base}/${token}/manifest.json`,
    configureUrl: `${base}/${token}/configure`,
    enrich: enrichState(token),
    enrichState: getKv(token, 'enrich_state'),
    server: {
      now: nowSec(),
      version: '1.0.0',
      uptime: Math.floor(process.uptime()),
      publicUrl: base,
      persistence: getPersistentStatus(),
    },
  };
}

function parseCatalogRequest(req) {
  const rawType = String(req.params.type || '');
  const type = LIVE_TYPE_ALIASES.has(rawType) ? 'tv' : rawType;
  const catalogId = stripJson(req.params.id);
  const parsed = parseCatalogId(catalogId);
  if (!parsed) return null;
  if (KIND_TO_TYPE[parsed.kind] !== type) return null;
  const extra = extrasFromRequest(req);
  return {
    type,
    kind: parsed.kind,
    scope: parsed.scope,
    catalogId,
    genre: extra.genre || null,
    search: extra.search || null,
    skip: clampInt(extra.skip, 0, 1_000_000, 0),
  };
}

async function handleCatalog(req, res, next) {
  try {
    const token = tokenOrNull(req.params.token);
    const config = token ? getConfig(token) : null;
    // Nuvio counts a non-2xx answer as a failure, so unavailable catalogs answer 2xx with no items.
    if (!config) return res.status(200).json({ metas: [] });
    const request = parseCatalogRequest(req);
    if (!request) return res.status(200).json({ metas: [] });

    if (request.scope === 'all') {
      if (!config.catalogs?.merged?.[request.kind]) return res.status(200).json({ metas: [] });
      ensureAllFresh(token, config);
    } else {
      const list = config.lists.find((entry) => entry.id === request.scope);
      if (!list || !list.enabled || !list.catalogs?.[request.kind]) return res.status(200).json({ metas: [] });
      ensureFresh(token, config, list.id);
    }

    const entries = getCatalog({
      token,
      scope: request.scope,
      kind: request.kind,
      genre: request.genre,
      search: request.search,
      skip: request.skip,
      limit: CATALOG_PAGE_SIZE,
      sort: config.catalogs?.sort || 'name_asc',
    });

    const metas = entries.map((entry) => {
      const meta = {
        id: entry.entry_id,
        type: request.type,
        name: entry.name,
      };
      if (entry.poster) meta.poster = entry.poster;
      if (entry.background) meta.background = entry.background;
      if (entry.description) meta.description = entry.description;
      if (entry.year) meta.releaseInfo = String(entry.year);
      else if (entry.cat_name) meta.releaseInfo = entry.cat_name;
      if (entry.rating) meta.imdbRating = String(Math.round(entry.rating * 10) / 10);
      if (entry.genres?.length) meta.genres = entry.genres;
      meta.posterShape = request.kind === 'live' ? 'square' : 'poster';
      if (entry.runtime) meta.runtime = `${entry.runtime} min`;
      if (request.kind === 'live') meta.behaviorHints = { defaultVideoId: entry.entry_id };
      if (entry.tmdb_id) meta.tmdbId = entry.tmdb_id;
      if (entry.imdb_id) meta.imdbId = entry.imdb_id;
      return meta;
    });

    res.set('X-IPTV-Count', String(metas.length));
    res.set('X-IPTV-Scope', request.scope);
    res.set('X-IPTV-Kind', request.kind);
    cacheHeaders(res, config.cache?.requestTtlSeconds || 120, req);
    return res.json({ metas });
  } catch (error) {
    return next(error);
  }
}

async function handleMeta(req, res, next) {
  try {
    const token = tokenOrNull(req.params.token);
    const config = token ? getConfig(token) : null;
    if (!config) return res.status(200).json({});
    const type = String(req.params.type || '');
    const id = stripJson(safeDecode(req.params.id));
    for (const list of enabledLists(config)) ensureFresh(token, config, list.id);
    const cacheKey = `meta_cache:${type}:${id}`;
    const cached = getKv(token, cacheKey);
    if (cached && cached.expiresAt > nowSec()) {
      cacheHeaders(res, Math.max(30, cached.expiresAt - nowSec()), req);
      return res.json(cached.body);
    }
    const result = await buildMeta({ token, type, id, config });
    if (!result) return res.status(200).json({});
    const metaTtl = Math.max(30, result.cacheMaxAge || 300);
    const body = { meta: result.meta };
    setKv(token, cacheKey, { expiresAt: nowSec() + metaTtl, body });
    cacheHeaders(res, metaTtl, req);
    return res.json(body);
  } catch (error) {
    return next(error);
  }
}

function handleStreams(req, res, next) {
  try {
    const token = tokenOrNull(req.params.token);
    const config = token ? getConfig(token) : null;
    if (!config) return res.status(200).json({ streams: [] });
    const type = String(req.params.type || '');
    const id = stripJson(safeDecode(req.params.id));
    const result = buildStreams({ token, type, id, config, baseUrl: publicBaseUrl(req) });
    if (!result) return res.status(200).json({ streams: [] });
    cacheHeaders(res, result.cacheMaxAge || 60, req);
    return res.json({ streams: result.streams });
  } catch (error) {
    return next(error);
  }
}

async function handleProxy(req, res, next) {
  let controller;
  let timer;
  const cleanup = () => {
    if (timer) clearTimeout(timer);
    req.off('aborted', abort);
    res.off('close', abort);
  };
  const abort = () => {
    cleanup();
    controller?.abort();
  };
  const armTimeout = (ms) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(abort, ms);
    timer.unref?.();
  };
  try {
    const token = tokenOrNull(req.params.token);
    const config = token ? getConfig(token) : null;
    if (!config) return res.status(404).end();
    const verified = verifyProxyRequest({
      token,
      data: String(req.query.d || ''),
      signature: String(req.query.s || ''),
      config,
    });
    if (!verified) return res.status(403).end();
    controller = new AbortController();
    req.once('aborted', abort);
    res.once('close', abort);
    armTimeout(PROXY_HEADER_TIMEOUT_MS);
    const upstream = await fetch(verified.url, {
      headers: {
        ...verified.headers,
        ...(req.headers.range ? { Range: req.headers.range } : {}),
      },
      redirect: 'follow',
      signal: controller.signal,
    });
    armTimeout(PROXY_IDLE_TIMEOUT_MS);
    res.status(upstream.status);
    for (const header of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
      const value = upstream.headers.get(header);
      if (value) res.set(header, value);
    }
    res.set('Cache-Control', 'private, max-age=0');
    if (!upstream.body) {
      cleanup();
      return res.end();
    }
    const upstreamStream = Readable.fromWeb(upstream.body);
    upstreamStream.on('data', () => armTimeout(PROXY_IDLE_TIMEOUT_MS));
    await pipeline(upstreamStream, res);
    cleanup();
  } catch (error) {
    cleanup();
    if (req.aborted || error?.name === 'AbortError') return;
    if (res.headersSent) return res.destroy(error);
    return next(error);
  }
}

function requireToken(req, res, next) {
  const token = tokenOrNull(req.params.token);
  if (!token || !getConfig(token)) return res.status(404).json({ error: 'Configuración no encontrada' });
  req.iptvToken = token;
  next();
}

function maskValue(value) {
  return value === '••••••••' ? '' : value;
}

export function createApp() {
  const app = express();
  app.set('trust proxy', true);
  app.disable('x-powered-by');
  app.use(compression({ threshold: 1024 }));
  app.use(express.json({ limit: '4mb' }));

  // Nuvio requires this header on every response.
  app.use((req, res, next) => {
    res.set('Access-Control-Allow-Origin', '*');
    res.set('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
    res.set('Access-Control-Allow-Headers', 'Content-Type, Accept');
    res.set('Access-Control-Expose-Headers', 'X-IPTV-Count, X-IPTV-Scope, X-IPTV-Kind');
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  });
  app.use(optionsFallback);

  app.use('/assets', express.static(path.join(PUBLIC_DIR, 'assets'), {
    maxAge: '1h',
    fallthrough: true,
  }));
  // index.html loads /app.js and /styles.css from the root of public/.
  app.use(express.static(PUBLIC_DIR, { maxAge: '5m', index: false, fallthrough: true }));

  app.get('/health', (req, res) => {
    res.json({
      ok: true,
      name: 'nuvio-iptv-hub',
      version: '1.0.0',
      uptime: Math.floor(process.uptime()),
      now: nowSec(),
      persistence: getPersistentStatus(),
    });
  });

  app.get('/health/live', (req, res) => res.json({ ok: true, uptime: Math.floor(process.uptime()) }));

  app.get('/health/ready', (req, res) => {
    const persistence = getPersistentStatus();
    const ready = persistence === 'ready' || persistence === 'disabled';
    return res.status(ready ? 200 : 503).json({ ok: ready, persistence });
  });

  app.get('/', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));
  app.get('/configure', (req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));

  app.get('/manifest.json', (req, res) => {
    res.json(buildSetupManifest(publicBaseUrl(req)));
  });

  app.post('/api/config', (req, res, next) => {
    try {
      const config = normalizeConfig(req.body || {});
      const token = newToken(18);
      saveConfig(token, config);
      clearManifestCache();
      for (const list of enabledLists(config)) syncList(token, list.id).catch(() => {});
      const base = publicBaseUrl(req);
      res.status(201).json({
        token,
        manifestUrl: `${base}/${token}/manifest.json`,
        configureUrl: `${base}/${token}/configure`,
      });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/probe', async (req, res, next) => {
    try {
      const config = createEmptyConfig();
      const list = normalizeList(req.body || {}, null);
      if (!list.url) return res.status(400).json({ error: 'Falta la URL de la lista' });
      const result = await dryRunProbe(list, config);
      return res.json(sanitizeSecrets(result));
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
  });

  app.post('/api/tmdb/test', async (req, res) => {
    try {
      const apiKey = String(req.body?.apiKey || '').trim();
      if (!apiKey || apiKey === '••••••••') return res.status(400).json({ error: 'Falta la API key de TMDB' });
      const config = {
        tmdb: {
          enabled: true,
          apiKey,
          language: req.body?.language || 'es-ES',
          ratePerSecond: 4,
        },
      };
      const client = getTmdbClient(config);
      const data = await client.request('/configuration');
      return res.json({ ok: true, images: data?.images?.secure_base_url || null });
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
  });

  app.use('/:token/api', requireToken);

  app.get('/:token/api/config', (req, res) => {
    const config = getConfig(req.iptvToken);
    res.json(buildConfigPayload(req, req.iptvToken, config));
  });

  app.put('/:token/api/config', (req, res, next) => {
    try {
      const token = req.iptvToken;
      const existing = getConfig(token);
      const nextConfig = normalizeConfig(req.body || {}, existing);
      const oldById = new Map((existing.lists || []).map((list) => [list.id, list]));
      const newById = new Map((nextConfig.lists || []).map((list) => [list.id, list]));

      for (const oldList of existing.lists || []) {
        if (!newById.has(oldList.id)) clearListData(token, oldList.id);
      }
      for (const list of nextConfig.lists) {
        const old = oldById.get(list.id);
        if (!old) continue;
        if (old.url !== list.url || old.username !== list.username || old.password !== list.password || old.kind !== list.kind) {
          clearListData(token, list.id);
        }
      }

      saveConfig(token, nextConfig);
      clearManifestCache();
      clearMetaCache(token);
      const active = enabledLists(nextConfig).map((list) => list.id);
      rebuildEntries(token, { listIds: active });
      for (const list of enabledLists(nextConfig)) {
        const old = oldById.get(list.id);
        const changed = !old || old.url !== list.url || old.username !== list.username
          || old.password !== list.password || old.kind !== list.kind
          || old.enabled !== list.enabled;
        if (changed) syncList(token, list.id).catch(() => {});
      }
      res.json(buildConfigPayload(req, token, getConfig(token)));
    } catch (error) {
      next(error);
    }
  });

  app.delete('/:token/api/config', (req, res) => {
    deleteConfig(req.iptvToken);
    clearManifestCache();
    res.json({ ok: true });
  });

  app.post('/:token/api/sync', (req, res) => {
    const token = req.iptvToken;
    const listId = req.body?.listId || null;
    const config = getConfig(token);
    if (listId) {
      syncList(token, listId, { force: true }).catch(() => {});
    } else {
      for (const list of enabledLists(config)) syncList(token, list.id, { force: true }).catch(() => {});
    }
    res.json({ ok: true, started: true, listId });
  });

  app.post('/:token/api/enrich', (req, res) => {
    const token = req.iptvToken;
    enrichConfig(token).catch(() => {});
    res.json({ ok: true, started: true, state: enrichState(token) });
  });

  app.post('/:token/api/tmdb/test', async (req, res) => {
    try {
      const body = { ...(req.body || {}) };
      if (body.apiKey === '••••••••' || !body.apiKey) {
        const config = getConfig(req.iptvToken);
        body.apiKey = config?.tmdb?.apiKey || '';
      }
      const apiKey = String(body.apiKey || '').trim();
      if (!apiKey) return res.status(400).json({ error: 'Falta la API key de TMDB' });
      const config = {
        tmdb: {
          enabled: true,
          apiKey,
          language: body.language || 'es-ES',
          ratePerSecond: 4,
        },
      };
      const client = getTmdbClient(config);
      const data = await client.request('/configuration');
      return res.json({ ok: true, images: data?.images?.secure_base_url || null });
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
  });

  app.post('/:token/api/probe', async (req, res) => {
    try {
      const token = req.iptvToken;
      const config = getConfig(token);
      const existing = req.body?.id ? config.lists.find((list) => list.id === req.body.id) : null;
      const body = { ...(req.body || {}) };
      if (body.password === '••••••••' || !body.password) body.password = existing?.password || '';
      const list = normalizeList(body, existing);
      if (!list.url) return res.status(400).json({ error: 'Falta la URL de la lista' });
      const result = await dryRunProbe(list, config);
      return res.json(sanitizeSecrets(result));
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
  });

  app.get('/:token/api/status', (req, res) => {
    const token = req.iptvToken;
    const config = getConfig(token);
    res.json({
      now: nowSec(),
      states: syncStates(token).map((state) => ({ ...state, info: sanitizeSecrets(state.info || {}) })),
      stats: configStats(token),
      enrich: enrichState(token),
      enrichState: getKv(token, 'enrich_state'),
      lists: config.lists.map((list) => ({
        id: list.id,
        name: list.name,
        enabled: list.enabled,
        counts: {
          live: countItems(token, list.id, 'live'),
          movie: countItems(token, list.id, 'movie'),
          series: countItems(token, list.id, 'series'),
        },
      })),
    });
  });

  app.get('/:token/api/genres', (req, res) => {
    const token = req.iptvToken;
    const scope = req.query.scope === 'all' ? 'all' : String(req.query.scope || 'all');
    const kind = String(req.query.kind || 'movie');
    res.json({ scope, kind, genres: getGenres(token, scope, kind) });
  });

  app.get('/:token/manifest.json', (req, res) => {
    const token = tokenOrNull(req.params.token);
    const config = token ? getConfig(token) : null;
    if (!config) return res.status(404).json({ error: 'Configuración no encontrada' });
    cacheHeaders(res, 60, req);
    return res.json(buildManifest({ token, config, baseUrl: publicBaseUrl(req) }));
  });

  app.get('/:token/catalog/:type/:id/:extra', handleCatalog);
  app.get('/:token/catalog/:type/:id', handleCatalog);
  app.get('/:token/meta/:type/:id', handleMeta);
  app.get('/:token/stream/:type/:id', handleStreams);
  app.get('/p/:token', handleProxy);

  app.get('/:token/configure', (req, res) => {
    if (!getConfig(req.params.token)) return res.status(404).send('Configuración no encontrada');
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  app.get('/:token', (req, res) => {
    if (!getConfig(req.params.token)) return res.status(404).send('Configuración no encontrada');
    res.redirect(`/${req.params.token}/configure`);
  });

  app.use((req, res) => {
    res.status(404).json({ error: 'No encontrado' });
  });

  app.use((error, req, res, next) => { // eslint-disable-line no-unused-vars
    const status = error.status || 500;
    if (status >= 500) console.error('[iptv]', error);
    res.status(status).json({ error: error.message || 'Error interno' });
  });

  return app;
}

function optionsFallback(req, res, next) {
  if (req.method === 'OPTIONS') return res.status(204).end();
  return next();
}

export function startServer({ port = Number(process.env.PORT || 8787), host = process.env.HOST || '127.0.0.1', dataDir } = {}) {
  const dir = dataDir || process.env.DATA_DIR || path.join(__dirname, '..', 'data');
  initDb(dir);
  const app = createApp();
  const server = http.createServer(app);
  server.headersTimeout = 30_000;
  server.keepAliveTimeout = 65_000;
  server.requestTimeout = 0;
  let persistenceRetryTimer = null;
  let persistenceAttempt = 0;
  let closing = false;

  const retryPersistentStore = async () => {
    if (closing) return;
    try {
      await initPersistentConfigStore();
      persistenceAttempt = 0;
    } catch (error) {
      if (closing) return;
      const delay = Math.min(60_000, 5_000 * 2 ** Math.min(persistenceAttempt, 4));
      persistenceAttempt += 1;
      console.error(`[nuvio-iptv] persistencia administrada no disponible; reintento en ${Math.ceil(delay / 1000)}s:`, error.message);
      persistenceRetryTimer = setTimeout(() => { void retryPersistentStore(); }, delay);
      persistenceRetryTimer.unref?.();
    }
  };

  const close = async () => {
    if (closing) return;
    closing = true;
    if (persistenceRetryTimer) clearTimeout(persistenceRetryTimer);
    stopScheduler();
    server.closeIdleConnections?.();
    await new Promise((resolve) => {
      if (!server.listening) return resolve();
      const timeout = setTimeout(resolve, 8_000);
      timeout.unref?.();
      server.close(() => {
        clearTimeout(timeout);
        resolve();
      });
    });
    await closePersistentConfigStore();
    closeDb();
  };

  const ready = new Promise((resolve, reject) => {
    server.once('listening', () => resolve(server.address()?.port || port));
    server.once('error', reject);
    server.listen(port, host, () => {
      const address = server.address();
      const actualPort = typeof address === 'object' ? address.port : port;
      console.log(`[nuvio-iptv] escuchando en http://${host}:${actualPort}`);
      console.log(`[nuvio-iptv] datos en ${dir}`);
      if (process.env.PUBLIC_URL) console.log(`[nuvio-iptv] URL pública: ${process.env.PUBLIC_URL}`);
      startScheduler();
      void retryPersistentStore();
    });
  });
  return {
    app,
    server,
    ready,
    get port() {
      const address = server.address();
      return typeof address === 'object' && address ? address.port : port;
    },
    close,
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const instance = startServer();
  const shutdown = () => {
    instance.close().finally(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  instance.ready.catch((error) => {
    console.error('[nuvio-iptv] no se pudo arrancar:', error);
    process.exit(1);
  });
}
