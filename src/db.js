import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import mysql from 'mysql2/promise';
import {
  genresToField,
  mergeGenreFields,
  normalizeTitle,
  nowSec,
  jsonParse,
} from './util.js';

let db = null;
let dbPath = null;
let persistentPool = null;
let persistentReady = false;
let persistentStatus = 'disabled';
let persistentWriteQueue = Promise.resolve();
const statements = new Map();

function stmt(sql) {
  let statement = statements.get(sql);
  if (!statement) {
    statement = db.prepare(sql);
    statements.set(sql, statement);
  }
  return statement;
}

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw error;
  }
}

export function initDb(dataDir) {
  if (db) return db;
  fs.mkdirSync(dataDir, { recursive: true });
  dbPath = path.join(dataDir, 'nuvio-iptv.db');
  db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=NORMAL;
    PRAGMA temp_store=MEMORY;
    PRAGMA busy_timeout=5000;

    CREATE TABLE IF NOT EXISTS configs (
      token TEXT PRIMARY KEY,
      data TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS kv (
      token TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT,
      PRIMARY KEY (token, key)
    ) WITHOUT ROWID;

    CREATE TABLE IF NOT EXISTS list_state (
      token TEXT NOT NULL,
      list_id TEXT NOT NULL,
      status TEXT DEFAULT 'idle',
      last_sync INTEGER,
      next_sync INTEGER,
      started_at INTEGER,
      finished_at INTEGER,
      error TEXT,
      info TEXT,
      counts TEXT,
      progress TEXT,
      run_id TEXT,
      PRIMARY KEY (token, list_id)
    ) WITHOUT ROWID;

    CREATE TABLE IF NOT EXISTS clusters (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token TEXT NOT NULL,
      kind TEXT NOT NULL,
      canonical_key TEXT NOT NULL,
      title TEXT,
      original_title TEXT,
      year INTEGER,
      poster TEXT,
      background TEXT,
      logo TEXT,
      description TEXT,
      rating REAL,
      votes INTEGER,
      genres TEXT,
      runtime INTEGER,
      status TEXT,
      release_date TEXT,
      tmdb_id TEXT,
      imdb_id TEXT,
      cast_json TEXT,
      director_json TEXT,
      enriched INTEGER DEFAULT 0,
      enrich_attempts INTEGER DEFAULT 0,
      enrich_after INTEGER DEFAULT 0,
      updated INTEGER,
      UNIQUE (token, kind, canonical_key)
    );
    CREATE INDEX IF NOT EXISTS idx_clusters_enrich ON clusters(token, enriched, enrich_after);

    CREATE TABLE IF NOT EXISTS cluster_aliases (
      token TEXT NOT NULL,
      old_id INTEGER NOT NULL,
      new_id INTEGER NOT NULL,
      PRIMARY KEY (token, old_id)
    ) WITHOUT ROWID;

    CREATE TABLE IF NOT EXISTS items (
      token TEXT NOT NULL,
      list_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      item_id TEXT NOT NULL,
      cat_id TEXT,
      cat_name TEXT,
      name TEXT,
      sort_name TEXT,
      year INTEGER,
      added INTEGER,
      rating REAL,
      poster TEXT,
      background TEXT,
      description TEXT,
      genres TEXT,
      container_ext TEXT,
      direct_url TEXT,
      tmdb_id TEXT,
      imdb_id TEXT,
      canonical_key TEXT,
      cluster_id INTEGER,
      payload TEXT,
      last_seen TEXT,
      updated INTEGER,
      PRIMARY KEY (token, list_id, kind, item_id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_items_cluster ON items(token, kind, cluster_id);
    CREATE INDEX IF NOT EXISTS idx_items_list_kind ON items(token, list_id, kind);
    CREATE INDEX IF NOT EXISTS idx_items_seen ON items(token, list_id, last_seen);

    CREATE TABLE IF NOT EXISTS entries (
      token TEXT NOT NULL,
      scope TEXT NOT NULL,
      list_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      entry_id TEXT NOT NULL,
      cluster_id INTEGER,
      name TEXT,
      sort_name TEXT,
      year INTEGER,
      added INTEGER,
      rating REAL,
      poster TEXT,
      background TEXT,
      description TEXT,
      genres TEXT,
      cat_name TEXT,
      runtime INTEGER,
      status TEXT,
      updated INTEGER,
      PRIMARY KEY (token, scope, kind, entry_id)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_entries_catalog ON entries(token, scope, kind, sort_name);
    CREATE INDEX IF NOT EXISTS idx_entries_added ON entries(token, scope, kind, added);
    CREATE INDEX IF NOT EXISTS idx_entries_rating ON entries(token, scope, kind, rating);
    CREATE INDEX IF NOT EXISTS idx_entries_list ON entries(token, list_id, kind);

    CREATE TABLE IF NOT EXISTS genre_options (
      token TEXT NOT NULL,
      scope TEXT NOT NULL,
      kind TEXT NOT NULL,
      genre TEXT NOT NULL,
      PRIMARY KEY (token, scope, kind, genre)
    ) WITHOUT ROWID;

    CREATE TABLE IF NOT EXISTS episodes (
      token TEXT NOT NULL,
      list_id TEXT NOT NULL,
      series_id TEXT NOT NULL,
      season INTEGER NOT NULL,
      episode INTEGER NOT NULL,
      episode_id TEXT,
      direct_url TEXT,
      title TEXT,
      container_ext TEXT,
      description TEXT,
      duration TEXT,
      image TEXT,
      rating REAL,
      air_date TEXT,
      tmdb_title TEXT,
      tmdb_overview TEXT,
      tmdb_still TEXT,
      updated INTEGER,
      PRIMARY KEY (token, list_id, series_id, season, episode)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_episodes_series ON episodes(token, list_id, series_id);

    CREATE TABLE IF NOT EXISTS series_cache (
      token TEXT NOT NULL,
      list_id TEXT NOT NULL,
      series_id TEXT NOT NULL,
      fetched_at INTEGER NOT NULL,
      data TEXT,
      PRIMARY KEY (token, list_id, series_id)
    ) WITHOUT ROWID;

    CREATE TABLE IF NOT EXISTS vod_cache (
      token TEXT NOT NULL,
      list_id TEXT NOT NULL,
      vod_id TEXT NOT NULL,
      fetched_at INTEGER NOT NULL,
      data TEXT,
      PRIMARY KEY (token, list_id, vod_id)
    ) WITHOUT ROWID;

    CREATE TABLE IF NOT EXISTS tmdb_cache (
      key TEXT PRIMARY KEY,
      data TEXT,
      fetched_at INTEGER NOT NULL
    );
  `);
  recoverInterruptedSyncs();
  return db;
}

function localSaveConfig(token, config, createdAt = nowSec(), updatedAt = nowSec()) {
  stmt(`
    INSERT INTO configs(token, data, created_at, updated_at) VALUES(?, ?, ?, ?)
    ON CONFLICT(token) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at
  `).run(token, JSON.stringify(config), createdAt, updatedAt);
}

export async function initPersistentConfigStore() {
  if (persistentReady || process.env.ENABLE_MANAGED_PERSISTENCE !== 'true' || !process.env.DATABASE_URL) {
    if (process.env.ENABLE_MANAGED_PERSISTENCE !== 'true' || !process.env.DATABASE_URL) persistentStatus = 'disabled';
    return;
  }
  persistentStatus = 'connecting';
  const url = new URL(process.env.DATABASE_URL);
  persistentPool = mysql.createPool({
    host: url.hostname,
    port: url.port ? Number(url.port) : 3306,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: url.pathname.replace(/^\//, ''),
    waitForConnections: true,
    connectionLimit: 2,
    connectTimeout: 10_000,
    enableKeepAlive: true,
    ssl: { rejectUnauthorized: true },
  });
  try {
    await persistentPool.query(`
      CREATE TABLE IF NOT EXISTS nuvio_iptv_configs (
        token VARCHAR(191) PRIMARY KEY,
        data LONGTEXT NOT NULL,
        created_at BIGINT NOT NULL,
        updated_at BIGINT NOT NULL
      )
    `);
    const [rows] = await persistentPool.query('SELECT token, data, created_at, updated_at FROM nuvio_iptv_configs');
    const remoteTokens = new Set();
    for (const row of rows) {
      const config = jsonParse(row.data, null);
      if (config) {
        remoteTokens.add(row.token);
        localSaveConfig(row.token, config, Number(row.created_at), Number(row.updated_at));
      }
    }
    persistentReady = true;
    persistentStatus = 'ready';
    console.log(`[nuvio-iptv] configuraciones restauradas desde base administrada: ${rows.length}`);
    for (const token of listConfigTokens()) {
      if (!remoteTokens.has(token)) queuePersistConfig(token);
    }
  } catch (error) {
    persistentStatus = 'degraded';
    try { await persistentPool.end(); } catch { /* ignore */ }
    persistentPool = null;
    throw error;
  }
}

function queuePersistConfig(token) {
  const row = stmt('SELECT data, created_at, updated_at FROM configs WHERE token = ?').get(token);
  if (!row) return;
  persistConfig(token, jsonParse(row.data, {}), row.created_at, row.updated_at);
}

function persistConfig(token, config, createdAt, updatedAt) {
  if (!persistentReady || !persistentPool) return;
  persistentWriteQueue = persistentWriteQueue
    .then(() => persistentPool?.execute(`
      INSERT INTO nuvio_iptv_configs(token, data, created_at, updated_at) VALUES(?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE
        data = IF(updated_at <= VALUES(updated_at), VALUES(data), data),
        updated_at = GREATEST(updated_at, VALUES(updated_at))
    `, [token, JSON.stringify(config), createdAt, updatedAt]))
    .catch((error) => console.error('[nuvio-iptv] no se pudo persistir la configuración:', error.message));
}

export function getPersistentStatus() {
  return persistentStatus;
}

export async function closePersistentConfigStore() {
  try { await persistentWriteQueue; } catch { /* queue errors are already logged */ }
  if (persistentPool) {
    try { await persistentPool.end(); } catch { /* ignore */ }
  }
  persistentPool = null;
  persistentReady = false;
  persistentStatus = 'closed';
}

export function getDb() {
  return db;
}

export function getDbPath() {
  return dbPath;
}

export function closeDb() {
  if (db) {
    try { db.close(); } catch { /* ignore */ }
  }
  db = null;
  statements.clear();
}

/* ------------------------------------------------------------------ config */

export function getConfig(token) {
  const row = stmt('SELECT data FROM configs WHERE token = ?').get(token);
  return row ? jsonParse(row.data) : null;
}

export function getConfigUpdatedAt(token) {
  return stmt('SELECT updated_at FROM configs WHERE token = ?').get(token)?.updated_at ?? null;
}

export function saveConfig(token, config) {
  const now = nowSec();
  const existing = stmt('SELECT created_at FROM configs WHERE token = ?').get(token);
  localSaveConfig(token, config, existing?.created_at || now, now);
  persistConfig(token, config, existing?.created_at || now, now);
  return now;
}

export function deleteConfig(token) {
  tx(() => {
    for (const table of ['kv', 'list_state', 'items', 'entries', 'genre_options', 'episodes', 'series_cache', 'vod_cache', 'cluster_aliases']) {
      stmt(`DELETE FROM ${table} WHERE token = ?`).run(token);
    }
    stmt('DELETE FROM clusters WHERE token = ?').run(token);
    stmt('DELETE FROM configs WHERE token = ?').run(token);
  });
  if (persistentReady && persistentPool) {
    persistentWriteQueue = persistentWriteQueue
      .then(() => persistentPool?.execute('DELETE FROM nuvio_iptv_configs WHERE token = ?', [token]))
      .catch((error) => console.error('[nuvio-iptv] no se pudo eliminar la configuración persistida:', error.message));
  }
}

export function getKv(token, key) {
  const row = stmt('SELECT value FROM kv WHERE token = ? AND key = ?').get(token, key);
  return row ? jsonParse(row.value) : null;
}

export function setKv(token, key, value) {
  stmt(`
    INSERT INTO kv(token, key, value) VALUES(?, ?, ?)
    ON CONFLICT(token, key) DO UPDATE SET value = excluded.value
  `).run(token, key, JSON.stringify(value));
}

export function clearMetaCache(token) {
  stmt(`DELETE FROM kv WHERE token = ? AND key LIKE 'meta_cache:%'`).run(token);
}

/* -------------------------------------------------------------- list state */

export function getListState(token, listId) {
  const row = stmt('SELECT * FROM list_state WHERE token = ? AND list_id = ?').get(token, listId);
  if (!row) return null;
  return {
    ...row,
    info: jsonParse(row.info, {}),
    counts: jsonParse(row.counts, {}),
    progress: jsonParse(row.progress, {}),
  };
}

export function getAllListStates(token) {
  return stmt('SELECT * FROM list_state WHERE token = ?').all(token).map((row) => ({
    ...row,
    info: jsonParse(row.info, {}),
    counts: jsonParse(row.counts, {}),
    progress: jsonParse(row.progress, {}),
  }));
}

export function recoverInterruptedSyncs() {
  if (!db) return 0;
  const now = nowSec();
  const result = stmt(`
    UPDATE list_state
    SET status = 'error',
        error = 'Sincronización interrumpida por reinicio',
        finished_at = ?,
        next_sync = ?,
        progress = ?
    WHERE status = 'running'
  `).run(now, now + 60, JSON.stringify({
    stage: 'error',
    message: 'Sincronización interrumpida por reinicio',
    updated_at: now,
  }));
  return Number(result.changes || 0);
}

export function setListState(token, listId, patch) {
  const current = getListState(token, listId) || {};
  const next = { ...current, ...patch };
  stmt(`
    INSERT INTO list_state(token, list_id, status, last_sync, next_sync, started_at, finished_at, error, info, counts, progress, run_id)
    VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(token, list_id) DO UPDATE SET
      status = excluded.status,
      last_sync = excluded.last_sync,
      next_sync = excluded.next_sync,
      started_at = excluded.started_at,
      finished_at = excluded.finished_at,
      error = excluded.error,
      info = excluded.info,
      counts = excluded.counts,
      progress = excluded.progress,
      run_id = excluded.run_id
  `).run(
    token,
    listId,
    next.status || 'idle',
    next.last_sync || null,
    next.next_sync || null,
    next.started_at || null,
    next.finished_at || null,
    next.error || null,
    JSON.stringify(next.info || {}),
    JSON.stringify(next.counts || {}),
    JSON.stringify(next.progress || {}),
    next.run_id || null,
  );
  return next;
}

export function deleteListState(token, listId) {
  stmt('DELETE FROM list_state WHERE token = ? AND list_id = ?').run(token, listId);
}

/* ------------------------------------------------------------------ items */

function clusterForItem(token, item) {
  if (item.kind === 'live') return { clusterId: 0, canonicalKey: null };
  let canonicalKey = item.canonical_key;
  if (!canonicalKey) {
    if (item.tmdb_id) canonicalKey = `tmdb:${item.tmdb_id}`;
    else if (item.imdb_id) canonicalKey = `imdb:${item.imdb_id}`;
    else canonicalKey = `t:${normalizeTitle(item.name || '')}|${item.year || ''}`;
  }
  let row = stmt('SELECT id FROM clusters WHERE token = ? AND kind = ? AND canonical_key = ?').get(token, item.kind, canonicalKey);
  if (!row) {
    const result = stmt(`
      INSERT INTO clusters(token, kind, canonical_key, title, year, poster, background, description, rating, genres, tmdb_id, imdb_id, updated)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      token,
      item.kind,
      canonicalKey,
      item.name || '',
      item.year || null,
      item.poster || null,
      item.background || null,
      item.description || null,
      item.rating || null,
      genresToField(item.genres || []),
      item.tmdb_id || null,
      item.imdb_id || null,
      nowSec(),
    );
    row = { id: Number(result.lastInsertRowid) };
  }
  return { clusterId: row.id, canonicalKey };
}

export function upsertItemsBatch(token, listId, runId, items) {
  if (!items.length) return { inserted: 0 };
  const insert = stmt(`
    INSERT INTO items(
      token, list_id, kind, item_id, cat_id, cat_name, name, sort_name, year, added, rating,
      poster, background, description, genres, container_ext, direct_url, tmdb_id, imdb_id,
      canonical_key, cluster_id, payload, last_seen, updated
    ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(token, list_id, kind, item_id) DO UPDATE SET
      cat_id = excluded.cat_id,
      cat_name = excluded.cat_name,
      name = excluded.name,
      sort_name = excluded.sort_name,
      year = excluded.year,
      added = excluded.added,
      rating = excluded.rating,
      poster = excluded.poster,
      background = excluded.background,
      description = excluded.description,
      genres = excluded.genres,
      container_ext = excluded.container_ext,
      direct_url = excluded.direct_url,
      tmdb_id = COALESCE(excluded.tmdb_id, items.tmdb_id),
      imdb_id = COALESCE(excluded.imdb_id, items.imdb_id),
      canonical_key = COALESCE(excluded.canonical_key, items.canonical_key),
      cluster_id = CASE WHEN excluded.cluster_id > 0 THEN excluded.cluster_id ELSE items.cluster_id END,
      payload = excluded.payload,
      last_seen = excluded.last_seen,
      updated = excluded.updated
  `);
  let count = 0;
  tx(() => {
    for (const item of items) {
      const { clusterId, canonicalKey } = clusterForItem(token, item);
      insert.run(
        token,
        listId,
        item.kind,
        String(item.item_id),
        item.cat_id != null ? String(item.cat_id) : null,
        item.cat_name || null,
        item.name || '',
        normalizeTitle(item.name || ''),
        item.year || null,
        item.added || null,
        Number.isFinite(item.rating) ? item.rating : null,
        item.poster || null,
        item.background || null,
        item.description || null,
        genresToField(item.genres || []),
        item.container_ext || null,
        item.direct_url || null,
        item.tmdb_id ? String(item.tmdb_id) : null,
        item.imdb_id || null,
        canonicalKey,
        clusterId,
        item.payload ? JSON.stringify(item.payload) : null,
        runId,
        nowSec(),
      );
      count += 1;
    }
  });
  return { inserted: count };
}

export function removeMissingItems(token, listId, runId) {
  const rows = stmt(`
    SELECT kind, item_id FROM items
    WHERE token = ? AND list_id = ? AND (last_seen IS NULL OR last_seen <> ?)
  `).all(token, listId, runId);
  if (!rows.length) return 0;
  tx(() => {
    const delEpisodes = stmt('DELETE FROM episodes WHERE token = ? AND list_id = ? AND series_id = ?');
    const delItem = stmt('DELETE FROM items WHERE token = ? AND list_id = ? AND kind = ? AND item_id = ?');
    for (const row of rows) {
      if (row.kind === 'series') delEpisodes.run(token, listId, row.item_id);
      delItem.run(token, listId, row.kind, row.item_id);
    }
  });
  return rows.length;
}

export function countItems(token, listId, kind) {
  const row = stmt('SELECT COUNT(*) AS n FROM items WHERE token = ? AND list_id = ? AND kind = ?').get(token, listId, kind);
  return row?.n || 0;
}

export function countAllItems(token) {
  return stmt('SELECT kind, COUNT(*) AS n FROM items WHERE token = ? GROUP BY kind').all(token);
}

export function getItem(token, listId, kind, itemId) {
  const row = stmt('SELECT * FROM items WHERE token = ? AND list_id = ? AND kind = ? AND item_id = ?').get(
    token, listId, kind, String(itemId),
  );
  return row ? { ...row, payload: jsonParse(row.payload, {}) } : null;
}

export function getItemsForList(token, listId, kind) {
  return stmt(`
    SELECT * FROM items WHERE token = ? AND list_id = ? AND kind = ? ORDER BY sort_name
  `).all(token, listId, kind).map((row) => ({ ...row, payload: jsonParse(row.payload, {}) }));
}

/* --------------------------------------------------------------- clusters */

export function getCluster(token, clusterId) {
  const resolved = resolveClusterId(token, clusterId);
  const row = stmt('SELECT * FROM clusters WHERE token = ? AND id = ?').get(token, resolved);
  if (!row) return null;
  return {
    ...row,
    genres: row.genres ? row.genres.split('|').filter(Boolean) : [],
    cast: jsonParse(row.cast_json, []),
    director: jsonParse(row.director_json, []),
  };
}

export function findClusterByExternalId(token, kind, { imdbIds = [], tmdbIds = [] } = {}) {
  const imdb = [...new Set(imdbIds.map((value) => String(value || '').trim()).filter(Boolean))];
  const tmdb = [...new Set(tmdbIds.map((value) => String(value || '').trim()).filter(Boolean))];
  if (!imdb.length && !tmdb.length) return null;
  const clauses = [];
  const params = [token, kind];
  if (imdb.length) {
    clauses.push(`c.imdb_id IN (${imdb.map(() => '?').join(',')})`);
    params.push(...imdb);
  }
  if (tmdb.length) {
    clauses.push(`c.tmdb_id IN (${tmdb.map(() => '?').join(',')})`);
    params.push(...tmdb);
  }
  const row = stmt(`
    SELECT c.id
    FROM clusters c
    WHERE c.token = ? AND c.kind = ? AND (${clauses.join(' OR ')})
    ORDER BY c.enriched DESC, c.updated DESC, c.id ASC
    LIMIT 1
  `).get(...params);
  if (row) return resolveClusterId(token, row.id);

  const itemClauses = [];
  const itemParams = [token, kind];
  if (imdb.length) {
    itemClauses.push(`i.imdb_id IN (${imdb.map(() => '?').join(',')})`);
    itemParams.push(...imdb);
  }
  if (tmdb.length) {
    itemClauses.push(`i.tmdb_id IN (${tmdb.map(() => '?').join(',')})`);
    itemParams.push(...tmdb);
  }
  const item = stmt(`
    SELECT i.cluster_id
    FROM items i
    WHERE i.token = ? AND i.kind = ? AND i.cluster_id IS NOT NULL AND (${itemClauses.join(' OR ')})
    ORDER BY i.updated DESC
    LIMIT 1
  `).get(...itemParams);
  return item?.cluster_id ? resolveClusterId(token, item.cluster_id) : null;
}

export function resolveClusterId(token, clusterId) {
  let current = Number(clusterId);
  for (let i = 0; i < 6; i += 1) {
    const alias = stmt('SELECT new_id FROM cluster_aliases WHERE token = ? AND old_id = ?').get(token, current);
    if (!alias) return current;
    current = alias.new_id;
  }
  return current;
}

export function getClusterSources(token, clusterId) {
  const resolved = resolveClusterId(token, clusterId);
  return stmt(`
    SELECT * FROM items WHERE token = ? AND cluster_id = ? ORDER BY list_id, added DESC
  `).all(token, resolved).map((row) => ({ ...row, payload: jsonParse(row.payload, {}) }));
}

export function findClustersToEnrich(token, limit = 50) {
  return stmt(`
    SELECT * FROM clusters
    WHERE token = ? AND enriched = 0 AND enrich_attempts < 5 AND (enrich_after IS NULL OR enrich_after <= ?)
    ORDER BY id ASC LIMIT ?
  `).all(token, nowSec(), limit);
}

export function markClusterEnrichFailure(token, clusterId, message) {
  stmt(`
    UPDATE clusters SET enrich_attempts = enrich_attempts + 1,
      enrich_after = ?,
      updated = ?
    WHERE token = ? AND id = ?
  `).run(nowSec() + Math.min(86_400, 900 * 2 ** 2), nowSec(), token, clusterId);
  stmt(`
    INSERT INTO kv(token, key, value) VALUES(?, 'enrich_last_error', ?)
    ON CONFLICT(token, key) DO UPDATE SET value = excluded.value
  `).run(token, JSON.stringify({ at: nowSec(), clusterId, message: String(message).slice(0, 300) }));
}

export function saveTmdbCluster(token, clusterId, data) {
  const resolved = resolveClusterId(token, clusterId);
  const cluster = stmt('SELECT * FROM clusters WHERE token = ? AND id = ?').get(token, resolved);
  if (!cluster) return null;
  const canonicalKey = data.tmdb_id ? `tmdb:${data.tmdb_id}` : cluster.canonical_key;
  const target = stmt('SELECT * FROM clusters WHERE token = ? AND kind = ? AND canonical_key = ?').get(
    token, cluster.kind, canonicalKey,
  );
  let targetId = resolved;

  if (target && target.id !== resolved) {
    targetId = target.id;
    stmt('UPDATE items SET cluster_id = ? WHERE token = ? AND cluster_id = ?').run(targetId, token, resolved);
    stmt(`
      INSERT INTO cluster_aliases(token, old_id, new_id) VALUES(?, ?, ?)
      ON CONFLICT(token, old_id) DO UPDATE SET new_id = excluded.new_id
    `).run(token, resolved, targetId);
    stmt('DELETE FROM clusters WHERE token = ? AND id = ?').run(token, resolved);
  } else if (!target) {
    stmt('UPDATE clusters SET canonical_key = ? WHERE token = ? AND id = ?').run(canonicalKey, token, resolved);
  }

  stmt(`
    UPDATE clusters SET
      title = COALESCE(?, title),
      original_title = COALESCE(?, original_title),
      year = COALESCE(?, year),
      poster = COALESCE(?, poster),
      background = COALESCE(?, background),
      logo = COALESCE(?, logo),
      description = COALESCE(?, description),
      rating = COALESCE(?, rating),
      votes = COALESCE(?, votes),
      genres = COALESCE(?, genres),
      runtime = COALESCE(?, runtime),
      status = COALESCE(?, status),
      release_date = COALESCE(?, release_date),
      tmdb_id = COALESCE(?, tmdb_id),
      imdb_id = COALESCE(?, imdb_id),
      cast_json = COALESCE(?, cast_json),
      director_json = COALESCE(?, director_json),
      enriched = 1,
      enrich_attempts = 0,
      enrich_after = ?,
      updated = ?
    WHERE token = ? AND id = ?
  `).run(
    data.title || null,
    data.original_title || null,
    data.year || null,
    data.poster || null,
    data.background || null,
    data.logo || null,
    data.description || null,
    data.rating ?? null,
    data.votes ?? null,
    data.genres ? genresToField(data.genres) : null,
    data.runtime ?? null,
    data.status || null,
    data.release_date || null,
    data.tmdb_id ? String(data.tmdb_id) : null,
    data.imdb_id || null,
    data.cast ? JSON.stringify(data.cast) : null,
    data.director ? JSON.stringify(data.director) : null,
    nowSec() + 30 * 86_400,
    nowSec(),
    token,
    targetId,
  );
  return targetId;
}

export function markClusterEnrichedEmpty(token, clusterId) {
  stmt('UPDATE clusters SET enriched = 1, enrich_after = ?, updated = ? WHERE token = ? AND id = ?')
    .run(nowSec() + 30 * 86_400, nowSec(), token, clusterId);
}

/* ---------------------------------------------------------------- entries */

function itemEntryId(kind, clusterId, listId, itemId) {
  if (kind === 'movie') return `xtp:mv:${clusterId}`;
  if (kind === 'series') return `xtp:sv:${clusterId}`;
  return `xtp:lv:${listId}:${itemId}`;
}

function pickEntry(row, kind) {
  const enriched = row.c_title && row.enriched;
  return {
    kind,
    entry_id: itemEntryId(kind, row.cluster_id, row.list_id, row.item_id),
    cluster_id: row.cluster_id || 0,
    list_id: row.list_id,
    name: (enriched && row.c_title) || row.name || '',
    sort_name: normalizeTitle((enriched && row.c_title) || row.name || ''),
    year: row.c_year || row.year || null,
    added: row.added || 0,
    rating: row.c_rating ?? row.rating ?? null,
    poster: row.c_poster || row.poster || null,
    background: row.c_background || row.background || null,
    description: row.c_description || row.description || null,
    genres: mergeGenreFields(row.genres, row.c_genres),
    cat_name: row.cat_name || null,
    runtime: row.c_runtime || null,
    status: row.c_status || null,
  };
}

export function rebuildEntries(token, { listIds = [], kinds = null } = {}) {
  const now = nowSec();
  const allLists = listIds;
  const kindFilter = kinds && kinds.length ? new Set(kinds) : null;

  for (const listId of allLists) {
    const listKinds = kindFilter ? [...kindFilter] : ['live', 'movie', 'series'];
    tx(() => {
      stmt('DELETE FROM entries WHERE token = ? AND list_id = ?').run(token, listId);
      stmt('DELETE FROM genre_options WHERE token = ? AND scope = ?').run(token, listId);
    });
    for (const kind of listKinds) {
      const rows = stmt(`
        SELECT i.*, c.title AS c_title, c.year AS c_year, c.poster AS c_poster,
               c.background AS c_background, c.description AS c_description,
               c.rating AS c_rating, c.genres AS c_genres, c.runtime AS c_runtime,
               c.status AS c_status, c.enriched AS enriched
        FROM items i
        LEFT JOIN clusters c ON i.kind <> 'live' AND c.id = i.cluster_id
        WHERE i.token = ? AND i.list_id = ? AND i.kind = ?
        ORDER BY i.cluster_id, i.added DESC, i.name ASC
      `).all(token, listId, kind);
      const dedup = new Map();
      for (const row of rows) {
        const entry = pickEntry(row, kind);
        const entryKey = kind === 'live' ? `live:${entry.sort_name}` : entry.entry_id;
        const current = dedup.get(entryKey);
        if (!current) {
          dedup.set(entryKey, entry);
        } else if (kind !== 'live') {
          current.genres = mergeGenreFields(current.genres, entry.genres);
          if (!current.poster && entry.poster) current.poster = entry.poster;
          if (!current.description && entry.description) current.description = entry.description;
          if (!current.year && entry.year) current.year = entry.year;
        }
      }
      tx(() => {
        const upsert = stmt(`
          INSERT INTO entries(token, scope, list_id, kind, entry_id, cluster_id, name, sort_name, year, added,
            rating, poster, background, description, genres, cat_name, runtime, status, updated)
          VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(token, scope, kind, entry_id) DO UPDATE SET
            name = excluded.name, sort_name = excluded.sort_name, year = excluded.year,
            added = excluded.added, rating = excluded.rating, poster = excluded.poster,
            background = excluded.background, description = excluded.description,
            genres = excluded.genres, cat_name = excluded.cat_name, runtime = excluded.runtime,
            status = excluded.status, updated = excluded.updated
        `);
        const addGenre = stmt('INSERT OR IGNORE INTO genre_options(token, scope, kind, genre) VALUES(?, ?, ?, ?)');
        for (const entry of dedup.values()) {
          upsert.run(
            token, listId, entry.list_id, kind, entry.entry_id, entry.cluster_id, entry.name,
            entry.sort_name, entry.year, entry.added, entry.rating, entry.poster, entry.background,
            entry.description, entry.genres, entry.cat_name, entry.runtime, entry.status, now,
          );
          for (const genre of entry.genres.split('|').filter(Boolean)) {
            addGenre.run(token, listId, kind, genre);
          }
        }
      });
    }
  }

  if (!kindFilter || kindFilter.has('live') || kindFilter.has('movie') || kindFilter.has('series')) {
    tx(() => {
      stmt("DELETE FROM entries WHERE token = ? AND scope = 'all'").run(token);
      stmt("DELETE FROM genre_options WHERE token = ? AND scope = 'all'").run(token);
    });
    const merged = new Map();
    for (const listId of allLists) {
      for (const kind of ['live', 'movie', 'series']) {
        if (kindFilter && !kindFilter.has(kind)) continue;
        const rows = stmt(`
          SELECT i.*, c.title AS c_title, c.year AS c_year, c.poster AS c_poster,
                 c.background AS c_background, c.description AS c_description,
                 c.rating AS c_rating, c.genres AS c_genres, c.runtime AS c_runtime,
                 c.status AS c_status, c.enriched AS enriched
          FROM items i
          LEFT JOIN clusters c ON i.kind <> 'live' AND c.id = i.cluster_id
          WHERE i.token = ? AND i.list_id = ? AND i.kind = ?
          ORDER BY i.cluster_id, i.added DESC, i.name ASC
        `).all(token, listId, kind);
        for (const row of rows) {
          const entry = pickEntry(row, kind);
          const key = kind === 'live' ? `live:${entry.sort_name}` : `${kind}:${entry.entry_id}`;
          const current = merged.get(key);
          if (!current) {
            merged.set(key, entry);
          } else {
            current.genres = mergeGenreFields(current.genres, entry.genres);
            if (!current.poster && entry.poster) current.poster = entry.poster;
            if (!current.description && entry.description) current.description = entry.description;
            if (!current.year && entry.year) current.year = entry.year;
            if (!current.rating && entry.rating) current.rating = entry.rating;
            if (!current.background && entry.background) current.background = entry.background;
          }
        }
      }
    }
    tx(() => {
      const upsert = stmt(`
        INSERT INTO entries(token, scope, list_id, kind, entry_id, cluster_id, name, sort_name, year, added,
          rating, poster, background, description, genres, cat_name, runtime, status, updated)
        VALUES(?, 'all', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(token, scope, kind, entry_id) DO UPDATE SET
          name = excluded.name, sort_name = excluded.sort_name, year = excluded.year,
          added = excluded.added, rating = excluded.rating, poster = excluded.poster,
          background = excluded.background, description = excluded.description,
          genres = excluded.genres, cat_name = excluded.cat_name, runtime = excluded.runtime,
          status = excluded.status, updated = excluded.updated
      `);
      const addGenre = stmt('INSERT OR IGNORE INTO genre_options(token, scope, kind, genre) VALUES(?, ?, ?, ?)');
      for (const entry of merged.values()) {
        upsert.run(
          token, entry.list_id, entry.kind, entry.entry_id, entry.cluster_id, entry.name,
          entry.sort_name, entry.year, entry.added, entry.rating, entry.poster, entry.background,
          entry.description, entry.genres, entry.cat_name, entry.runtime, entry.status, now,
        );
        for (const genre of entry.genres.split('|').filter(Boolean)) {
          addGenre.run(token, 'all', entry.kind, genre);
        }
      }
    });
  }
  setKv(token, 'entries_built_at', now);
}

export function getGenres(token, scope, kind) {
  return stmt('SELECT genre FROM genre_options WHERE token = ? AND scope = ? AND kind = ? ORDER BY genre')
    .all(token, scope, kind).map((row) => row.genre);
}

export function getCatalog({ token, scope, kind, genre = null, search = null, skip = 0, limit = 100, sort = 'name_asc' }) {
  const conditions = ['e.token = ?', 'e.scope = ?', 'e.kind = ?'];
  const params = [token, scope, kind];
  if (genre) {
    conditions.push("e.genres LIKE ? ESCAPE '\\'");
    params.push(`%|${genre.replace(/[\\%_]/g, (m) => `\\${m}`)}|%`);
  }
  if (search) {
    conditions.push('(e.name LIKE ? COLLATE NOCASE OR e.sort_name LIKE ?)');
    params.push(`%${search}%`, `%${normalizeTitle(search)}%`);
  }
  const order = {
    name_asc: 'sort_name ASC, entry_id ASC',
    name_desc: 'sort_name DESC, entry_id ASC',
    added_desc: 'added DESC, sort_name ASC',
    rating_desc: 'rating DESC, sort_name ASC',
    year_desc: 'year DESC, sort_name ASC',
  }[sort] || 'sort_name ASC, entry_id ASC';
  const rows = stmt(`
    SELECT e.*, c.tmdb_id AS tmdb_id, c.imdb_id AS imdb_id
    FROM entries e
    LEFT JOIN clusters c ON c.id = e.cluster_id AND c.token = e.token
    WHERE ${conditions.join(' AND ')}
    ORDER BY ${order}
    LIMIT ? OFFSET ?
  `).all(...params, limit, Math.max(0, skip));
  return rows.map((row) => ({
    ...row,
    tmdb_id: row.tmdb_id || null,
    imdb_id: row.imdb_id || null,
    genres: row.genres ? row.genres.split('|').filter(Boolean) : [],
  }));
}

export function getCatalogCount({ token, scope, kind, genre = null, search = null }) {
  const conditions = ['token = ?', 'scope = ?', 'kind = ?'];
  const params = [token, scope, kind];
  if (genre) {
    conditions.push("genres LIKE ? ESCAPE '\\'");
    params.push(`%|${genre.replace(/[\\%_]/g, (m) => `\\${m}`)}|%`);
  }
  if (search) {
    conditions.push('(name LIKE ? COLLATE NOCASE OR sort_name LIKE ?)');
    params.push(`%${search}%`, `%${normalizeTitle(search)}%`);
  }
  return stmt(`SELECT COUNT(*) AS n FROM entries WHERE ${conditions.join(' AND ')}`).get(...params)?.n || 0;
}

export function getEntry(token, scope, kind, entryId) {
  return stmt('SELECT * FROM entries WHERE token = ? AND scope = ? AND kind = ? AND entry_id = ?')
    .get(token, scope, kind, entryId) || null;
}

/* --------------------------------------------------------------- episodes */

export function getSeriesCache(token, listId, seriesId, maxAge = 12 * 3600) {
  const row = stmt('SELECT * FROM series_cache WHERE token = ? AND list_id = ? AND series_id = ?')
    .get(token, listId, String(seriesId));
  if (!row) return null;
  if (maxAge > 0 && nowSec() - row.fetched_at > maxAge) return null;
  return { ...row, data: jsonParse(row.data, {}) };
}

export function saveSeriesCache(token, listId, seriesId, data) {
  stmt(`
    INSERT INTO series_cache(token, list_id, series_id, fetched_at, data) VALUES(?, ?, ?, ?, ?)
    ON CONFLICT(token, list_id, series_id) DO UPDATE SET fetched_at = excluded.fetched_at, data = excluded.data
  `).run(token, listId, String(seriesId), nowSec(), JSON.stringify(data));
}

export function replaceEpisodes(token, listId, seriesId, episodes) {
  tx(() => {
    stmt('DELETE FROM episodes WHERE token = ? AND list_id = ? AND series_id = ?').run(token, listId, String(seriesId));
    const insert = stmt(`
      INSERT INTO episodes(token, list_id, series_id, season, episode, episode_id, direct_url, title,
        container_ext, description, duration, image, rating, air_date, updated)
      VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const episode of episodes) {
      insert.run(
        token, listId, String(seriesId), episode.season, episode.episode,
        episode.episode_id != null ? String(episode.episode_id) : null,
        episode.direct_url || null,
        episode.title || null,
        episode.container_ext || null,
        episode.description || null,
        episode.duration || null,
        episode.image || null,
        Number.isFinite(episode.rating) ? episode.rating : null,
        episode.air_date || null,
        nowSec(),
      );
    }
  });
}

export function getEpisodesForCluster(token, clusterId) {
  const resolved = resolveClusterId(token, clusterId);
  return stmt(`
    SELECT e.*, i.name AS series_name, i.list_id
    FROM episodes e
    JOIN items i ON i.token = e.token AND i.list_id = e.list_id AND i.kind = 'series' AND i.item_id = e.series_id
    WHERE e.token = ? AND i.cluster_id = ?
    ORDER BY e.season, e.episode, e.list_id
  `).all(token, resolved);
}

export function getEpisodesForSeries(token, listId, seriesId) {
  return stmt('SELECT * FROM episodes WHERE token = ? AND list_id = ? AND series_id = ? ORDER BY season, episode')
    .all(token, listId, String(seriesId));
}

export function getEpisodeSources(token, clusterId, season, episode) {
  const resolved = resolveClusterId(token, clusterId);
  return stmt(`
    SELECT e.*, i.name AS series_name, i.list_id
    FROM episodes e
    JOIN items i ON i.token = e.token AND i.list_id = e.list_id AND i.kind = 'series' AND i.item_id = e.series_id
    WHERE e.token = ? AND i.cluster_id = ? AND e.season = ? AND e.episode = ?
    ORDER BY e.list_id
  `).all(token, resolved, season, episode);
}

export function getVodCache(token, listId, vodId, maxAge = 12 * 3600) {
  const row = stmt('SELECT * FROM vod_cache WHERE token = ? AND list_id = ? AND vod_id = ?')
    .get(token, listId, String(vodId));
  if (!row) return null;
  if (maxAge > 0 && nowSec() - row.fetched_at > maxAge) return null;
  return { ...row, data: jsonParse(row.data, {}) };
}

export function saveVodCache(token, listId, vodId, data) {
  stmt(`
    INSERT INTO vod_cache(token, list_id, vod_id, fetched_at, data) VALUES(?, ?, ?, ?, ?)
    ON CONFLICT(token, list_id, vod_id) DO UPDATE SET fetched_at = excluded.fetched_at, data = excluded.data
  `).run(token, listId, String(vodId), nowSec(), JSON.stringify(data));
}

/* ---------------------------------------------------------------- tmdb cache */

export function getTmdbCache(key, ttl = 30 * 86_400) {
  const row = stmt('SELECT * FROM tmdb_cache WHERE key = ?').get(key);
  if (!row) return null;
  if (ttl > 0 && nowSec() - row.fetched_at > ttl) return null;
  return { ...row, data: jsonParse(row.data, null) };
}

export function setTmdbCache(key, data) {
  stmt(`
    INSERT INTO tmdb_cache(key, data, fetched_at) VALUES(?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET data = excluded.data, fetched_at = excluded.fetched_at
  `).run(key, JSON.stringify(data), nowSec());
}

export function clearTmdbCache(token) {
  stmt('DELETE FROM tmdb_cache').run();
  stmt('UPDATE clusters SET enriched = 0, enrich_attempts = 0, enrich_after = 0 WHERE token = ?').run(token);
}

/* ------------------------------------------------------------------ misc */

export function configStats(token) {
  const kinds = countAllItems(token);
  const byKind = Object.fromEntries(kinds.map((row) => [row.kind, row.n]));
  const clusters = stmt('SELECT kind, COUNT(*) AS n, SUM(enriched) AS enriched FROM clusters WHERE token = ? GROUP BY kind').all(token);
  return {
    items: byKind,
    clusters: Object.fromEntries(clusters.map((row) => [row.kind, { total: row.n, enriched: row.enriched || 0 }])),
    entries: stmt('SELECT COUNT(*) AS n FROM entries WHERE token = ?').get(token)?.n || 0,
  };
}

export function cleanupOrphans(token) {
  tx(() => {
    stmt('DELETE FROM clusters WHERE token = ? AND id NOT IN (SELECT DISTINCT cluster_id FROM items WHERE token = ? AND cluster_id IS NOT NULL)').run(token, token);
    stmt('DELETE FROM entries WHERE token = ? AND cluster_id > 0 AND cluster_id NOT IN (SELECT id FROM clusters WHERE token = ?)').run(token, token);
  });
}

export function listConfigTokens() {
  return stmt('SELECT token FROM configs').all().map((row) => row.token);
}

export function countClustersToEnrich(token) {
  const row = stmt(`
    SELECT COUNT(*) AS n FROM clusters
    WHERE token = ? AND enriched = 0 AND enrich_attempts < 5
  `).get(token);
  return row?.n || 0;
}

export function countClusterProgress(token) {
  const row = stmt(`
    SELECT COUNT(*) AS total, SUM(CASE WHEN enriched = 1 THEN 1 ELSE 0 END) AS enriched,
           SUM(CASE WHEN enriched = 0 AND enrich_attempts >= 5 THEN 1 ELSE 0 END) AS failed
    FROM clusters WHERE token = ?
  `).get(token);
  return {
    total: row?.total || 0,
    enriched: row?.enriched || 0,
    failed: row?.failed || 0,
  };
}

export function clearListData(token, listId) {
  tx(() => {
    stmt('DELETE FROM entries WHERE token = ? AND (list_id = ? OR scope = ?)').run(token, listId, listId);
    stmt('DELETE FROM genre_options WHERE token = ? AND scope = ?').run(token, listId);
    stmt('DELETE FROM episodes WHERE token = ? AND list_id = ?').run(token, listId);
    stmt('DELETE FROM series_cache WHERE token = ? AND list_id = ?').run(token, listId);
    stmt('DELETE FROM vod_cache WHERE token = ? AND list_id = ?').run(token, listId);
    stmt('DELETE FROM items WHERE token = ? AND list_id = ?').run(token, listId);
    stmt('DELETE FROM list_state WHERE token = ? AND list_id = ?').run(token, listId);
  });
  cleanupOrphans(token);
}
