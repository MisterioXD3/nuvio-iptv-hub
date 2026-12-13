import {
  countClusterProgress,
  countItems,
  findClustersToEnrich,
  getConfig,
  getAllListStates,
  getCluster,
  getClusterSources,
  getListState,
  getVodCache,
  initDb,
  listConfigTokens,
  markClusterEnrichFailure,
  markClusterEnrichedEmpty,
  rebuildEntries,
  removeMissingItems,
  saveConfig,
  saveSeriesCache,
  replaceEpisodes,
  saveTmdbCluster,
  saveVodCache,
  setKv,
  setListState,
  upsertItemsBatch,
} from './db.js';
import {
  buildM3uStreamUrl,
  getAccountInfo,
  getCategories,
  getSeriesInfo,
  getStreams,
  getVodInfo,
  m3uSeriesInfo,
  normalizeM3uInput,
  normalizeXtreamItems,
  parseM3u,
  parseSeriesInfo,
  probeXtream,
} from './xtream.js';
import { enabledLists } from './config.js';
import { enrichClusterWithTmdb, getTmdbClient, tmdbAvailable } from './tmdb.js';
import {
  fetchText,
  newToken,
  nowSec,
  sleep,
  truncate,
} from './util.js';

const activeSyncs = new Map();
const activeEnrich = new Map();
let autoTimer = null;
let manager = null;
let syncRunning = 0;
const syncWaiters = [];
const MAX_SYNC_CONCURRENCY = Math.max(1, Number(process.env.SYNC_CONCURRENCY || 1));

async function withSyncSlot(task) {
  if (syncRunning >= MAX_SYNC_CONCURRENCY) {
    await new Promise((resolve) => syncWaiters.push(resolve));
  }
  syncRunning += 1;
  try {
    return await task();
  } finally {
    syncRunning -= 1;
    syncWaiters.shift()?.();
  }
}

function keyOf(token, listId) {
  return `${token}|${listId}`;
}

function runIdFor() {
  return `r${newToken(8)}`;
}

function setProgress(token, listId, patch) {
  const state = getListState(token, listId);
  setListState(token, listId, {
    ...state,
    progress: { ...(state?.progress || {}), ...patch, updated_at: nowSec() },
  });
}

async function syncXtream({ token, list, config, runId }) {
  const counts = { live: 0, movie: 0, series: 0 };
  const categoryCounts = { live: 0, movie: 0, series: 0 };
  const kinds = ['live', 'movie', 'series'].filter((kind) => list.catalogs?.[kind]);

  setProgress(token, list.id, { stage: 'account', done: 0, total: 0, pct: 2, message: 'Conectando con el servidor Xtream…' });
  const account = await getAccountInfo(list, config);
  setListState(token, list.id, { info: account });

  let totalFetched = 0;
  for (const kind of kinds) {
    setProgress(token, list.id, {
      stage: kind,
      done: totalFetched,
      pct: Math.min(95, 5 + totalFetched / 1000),
      message: `Descargando ${kind === 'live' ? 'canales' : kind === 'movie' ? 'películas' : 'series'}…`,
    });
    const categories = await getCategories(list, kind, config).catch(() => []);
    categoryCounts[kind] = categories.length;
    const raws = await getStreams(list, kind, config);
    const limited = raws.slice(0, list.maxItems || 200_000);
    for (let index = 0; index < limited.length; index += 1000) {
      const chunk = limited.slice(index, index + 1000);
      const items = normalizeXtreamItems({ list, kind, raws: chunk, categories, config });
      upsertItemsBatch(token, list.id, runId, items);
      totalFetched += chunk.length;
      counts[kind] = index + chunk.length;
      setProgress(token, list.id, {
        stage: kind,
        done: totalFetched,
        current: counts[kind],
        total: limited.length,
        pct: Math.min(94, 5 + (totalFetched / Math.max(1, limited.length)) * 30),
        message: `${counts[kind].toLocaleString('es')} ${kind === 'live' ? 'canales' : kind === 'movie' ? 'películas' : 'series'} procesados…`,
      });
      // Give the event loop room so catalog requests stay responsive during big syncs.
      await sleep(0);
    }
    counts[kind] = limited.length;
  }

  removeMissingItems(token, list.id, runId);
  return { counts, categoryCounts, info: account };
}

async function syncM3u({ token, list, config, runId }) {
  setProgress(token, list.id, { stage: 'download', done: 0, pct: 3, message: 'Descargando lista M3U…' });
  const headers = {};
  const ua = list.userAgent || config.playback?.userAgent;
  if (ua) headers['User-Agent'] = ua;
  if (list.referer || config.playback?.referer) headers.Referer = list.referer || config.playback.referer;
  const text = await fetchText(list.url, { timeoutMs: 180_000, headers });
  setProgress(token, list.id, { stage: 'parse', done: 0, pct: 15, message: 'Analizando canales, películas y series…' });
  const parsed = parseM3u(text, { list, config });
  const limited = parsed.items.slice(0, list.maxItems || 200_000);
  const counts = { live: 0, movie: 0, series: 0 };
  for (let index = 0; index < limited.length; index += 1000) {
    const chunk = limited.slice(index, index + 1000);
    upsertItemsBatch(token, list.id, runId, chunk);
    for (const item of chunk) {
      counts[item.kind] = (counts[item.kind] || 0) + 1;
      if (item.kind === 'series' && parsed.episodesBySeries.has(item.item_id)) {
        const episodes = parsed.episodesBySeries.get(item.item_id);
        replaceEpisodes(token, list.id, item.item_id, episodes);
        saveSeriesCache(token, list.id, item.item_id, m3uSeriesInfo({
          seriesId: item.item_id,
          episodes,
          info: item,
        }));
      }
    }
    setProgress(token, list.id, {
      stage: 'parse',
      done: index + chunk.length,
      total: limited.length,
      pct: Math.min(95, 15 + ((index + chunk.length) / Math.max(1, limited.length)) * 75),
      message: `${index + chunk.length} entradas procesadas…`,
    });
    await sleep(0);
  }
  removeMissingItems(token, list.id, runId);
  const groups = new Set(limited.map((item) => item.cat_name).filter(Boolean));
  return {
    counts,
    categoryCounts: { live: groups.size, movie: groups.size, series: groups.size },
    info: {
      source: 'm3u',
      entries: limited.length,
      groups: groups.size,
      fetchedAt: nowSec(),
    },
  };
}

export async function dryRunProbe(list, config) {
  if (list.kind === 'm3u') {
    const normalized = normalizeM3uInput(list);
    const headers = {};
    if (list.userAgent || config.playback?.userAgent) headers['User-Agent'] = list.userAgent || config.playback.userAgent;
    const text = await fetchText(normalized.url, { timeoutMs: 60_000, headers });
    const parsed = parseM3u(text, { list: normalized, config });
    return {
      ok: true,
      kind: 'm3u',
      entries: parsed.items.length,
      counts: {
        live: parsed.items.filter((item) => item.kind === 'live').length,
        movie: parsed.items.filter((item) => item.kind === 'movie').length,
        series: parsed.items.filter((item) => item.kind === 'series').length,
      },
      categories: new Set(parsed.items.map((item) => item.cat_name).filter(Boolean)).size,
    };
  }
  return probeXtream(list, config);
}

async function runSync(token, listId, { force = false } = {}) {
  const key = keyOf(token, listId);
  if (activeSyncs.has(key)) return activeSyncs.get(key);
  const promise = withSyncSlot(async () => {
    const config = getConfig(token);
    if (!config) throw new Error('Configuración no encontrada');
    const list = config.lists.find((entry) => entry.id === listId);
    if (!list) throw new Error('Lista no encontrada');
    if (!list.url) throw new Error('La lista no tiene URL');
    if (!list.enabled && !force) return { skipped: true };
    const state = getListState(token, listId);
    if (!force && state?.status === 'running') return { skipped: true };

    const runId = runIdFor();
    setListState(token, listId, {
      status: 'running',
      started_at: nowSec(),
      finished_at: null,
      error: null,
      run_id: runId,
      progress: { stage: 'starting', done: 0, total: 0, pct: 0, message: 'Iniciando sincronización…' },
    });
    try {
      const result = list.kind === 'm3u'
        ? await syncM3u({ token, list, config, runId })
        : await syncXtream({ token, list, config, runId });

      const total = Object.values(result.counts).reduce((sum, n) => sum + n, 0);
      const allLists = enabledLists(config).map((entry) => entry.id);
      setProgress(token, listId, { stage: 'index', done: total, total, pct: 97, message: 'Construyendo catálogos e índices…' });
      rebuildEntries(token, { listIds: allLists.length ? allLists : [listId] });
      setListState(token, listId, {
        status: 'idle',
        error: null,
        last_sync: nowSec(),
        next_sync: nowSec() + (list.syncHours || config.cache.syncHours || 12) * 3600,
        finished_at: nowSec(),
        counts: result.counts,
        info: result.info,
        progress: {
          stage: 'done',
          done: total,
          total,
          pct: 100,
          message: `${total.toLocaleString('es')} entradas sincronizadas`,
          categoryCounts: result.categoryCounts,
          updated_at: nowSec(),
        },
      });
      setKv(token, 'last_sync', { at: nowSec(), listId, total });
      if (tmdbAvailable(config)) enrichConfig(token).catch(() => {});
      return { ok: true, counts: result.counts, total };
    } catch (error) {
      const message = truncate(error?.message || String(error), 400);
      const previous = getListState(token, listId);
      setListState(token, listId, {
        status: 'error',
        error: message,
        finished_at: nowSec(),
        next_sync: nowSec() + 900,
        counts: previous?.counts || {},
        info: previous?.info || {},
        progress: {
          ...(previous?.progress || {}),
          stage: 'error',
          message,
          updated_at: nowSec(),
        },
      });
      throw error;
    }
  }).finally(() => {
    activeSyncs.delete(key);
  });
  activeSyncs.set(key, promise);
  return promise;
}

export function syncList(token, listId, options = {}) {
  return runSync(token, listId, options);
}

export function isSyncing(token, listId) {
  return activeSyncs.has(keyOf(token, listId));
}

export function syncStates(token) {
  return getAllListStates(token);
}

export async function syncAll(token, { force = false } = {}) {
  const config = getConfig(token);
  if (!config) return [];
  const results = [];
  for (const list of enabledLists(config)) {
    try {
      results.push({ listId: list.id, ...(await runSync(token, list.id, { force })) });
    } catch (error) {
      results.push({ listId: list.id, error: error.message });
    }
  }
  return results;
}

export function ensureFresh(token, config, listId) {
  const list = config.lists.find((entry) => entry.id === listId);
  if (!list || !list.enabled) return;
  const state = getListState(token, listId);
  if (state?.status === 'running') return;
  const due = !state?.last_sync || (state.next_sync && state.next_sync <= nowSec());
  if (due) {
    runSync(token, listId).catch(() => {});
  }
}

export function ensureAllFresh(token, config) {
  for (const list of enabledLists(config)) ensureFresh(token, config, list.id);
}

/* --------------------------------------------------------------- enrichment */

export function enrichState(token) {
  return {
    progress: countClusterProgress(token),
    running: activeEnrich.has(token),
  };
}

export async function enrichConfig(token) {
  if (activeEnrich.has(token)) return activeEnrich.get(token);
  const config = getConfig(token);
  if (!config || !tmdbAvailable(config)) return null;
  const client = getTmdbClient(config);
  if (!client) return null;

  const promise = (async () => {
    setKv(token, 'enrich_state', { status: 'running', started_at: nowSec() });
    try {
      let processed = 0;
      while (true) {
        const clusters = findClustersToEnrich(token, 25);
        if (!clusters.length) break;
        for (const cluster of clusters) {
          try {
            const sources = getClusterSources(token, cluster.id);
            const fallback = sources[0] || null;
            const data = await enrichClusterWithTmdb({ client, cluster, fallbackItem: fallback });
            if (data) {
              saveTmdbCluster(token, cluster.id, data);
            } else {
              markClusterEnrichedEmpty(token, cluster.id);
            }
          } catch (error) {
            markClusterEnrichFailure(token, cluster.id, error.message);
          }
          processed += 1;
          const progress = countClusterProgress(token);
          setKv(token, 'enrich_state', {
            status: 'running',
            processed,
            ...progress,
            updated_at: nowSec(),
          });
          if (processed % 40 === 0) {
            const freshConfig = getConfig(token);
            if (freshConfig) {
              const lists = enabledLists(freshConfig).map((list) => list.id);
              if (lists.length) rebuildEntries(token, { listIds: lists });
            }
          }
          if (activeEnrich.get(token)?.cancelled) break;
        }
        const remaining = findClustersToEnrich(token, 1);
        if (!remaining.length) break;
        await sleep(150);
      }
      const freshConfig = getConfig(token);
      if (freshConfig) {
        const lists = enabledLists(freshConfig).map((list) => list.id);
        if (lists.length) rebuildEntries(token, { listIds: lists });
      }
      const progress = countClusterProgress(token);
      setKv(token, 'enrich_state', {
        status: 'done',
        processed,
        ...progress,
        updated_at: nowSec(),
      });
    } catch (error) {
      setKv(token, 'enrich_state', {
        status: 'error',
        error: truncate(error.message, 400),
        updated_at: nowSec(),
      });
    }
  })().finally(() => {
    activeEnrich.delete(token);
  });
  activeEnrich.set(token, promise);
  return promise;
}

export function stopEnrichment(token) {
  const entry = activeEnrich.get(token);
  if (entry) entry.cancelled = true;
}

/* ------------------------------------------------------------ auto scheduler */

async function checkDueConfigs() {
  const now = nowSec();
  for (const token of listConfigTokens()) {
    const config = getConfig(token);
    if (!config) continue;
    for (const list of enabledLists(config)) {
      const state = getListState(token, list.id);
      if (state?.status === 'running') continue;
      if (!state?.last_sync || !state.next_sync || state.next_sync <= now) {
        runSync(token, list.id).catch(() => {});
      }
    }
  }
}

export function startScheduler(intervalMs = 60_000) {
  if (autoTimer) return;
  if (process.env.DISABLE_AUTO_SYNC === '1') return;
  autoTimer = setInterval(() => {
    checkDueConfigs().catch(() => {});
  }, intervalMs);
  autoTimer.unref?.();
  setTimeout(() => checkDueConfigs().catch(() => {}), 3_000).unref?.();
}

export function stopScheduler() {
  if (autoTimer) clearInterval(autoTimer);
  autoTimer = null;
}

export function createSyncManager() {
  if (manager) return manager;
  manager = {
    syncList,
    syncAll,
    ensureFresh,
    ensureAllFresh,
    enrichConfig,
    enrichState,
    isSyncing,
    syncStates,
    startScheduler,
    stopScheduler,
    dryRunProbe,
  };
  return manager;
}

export { getVodCache, getSeriesInfo, getVodInfo, saveVodCache, saveSeriesCache, parseSeriesInfo, initDb };
