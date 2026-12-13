import { newToken, normalizeBaseUrl, clampInt, nowSec } from './util.js';

export const DEFAULT_SYNC_HOURS = 12;

export function defaultList(overrides = {}) {
  return {
    id: `l${newToken(6)}`,
    name: 'Mi lista IPTV',
    kind: 'xtream',
    url: '',
    username: '',
    password: '',
    enabled: true,
    order: 0,
    catalogs: { live: true, movie: true, series: true },
    syncHours: DEFAULT_SYNC_HOURS,
    liveExt: 'm3u8',
    userAgent: '',
    referer: '',
    maxItems: 200_000,
    ...overrides,
  };
}

export function defaultConfig() {
  return {
    version: 1,
    name: 'Mi IPTV',
    lists: [],
    catalogs: {
      merged: { live: true, movie: true, series: true },
      perList: true,
      sort: 'name_asc',
    },
    tmdb: {
      enabled: true,
      apiKey: '',
      language: 'es-ES',
      preferTitles: true,
      ratePerSecond: 6,
    },
    dedupe: {
      enabled: true,
      byTmdb: true,
    },
    cache: {
      syncHours: DEFAULT_SYNC_HOURS,
      requestTtlSeconds: 120,
    },
    playback: {
      userAgent: 'VLC/3.0.20 LibVLC/3.0.20',
      referer: '',
      proxy: false,
      proxySecret: '',
    },
    adult: false,
  };
}

const MASK = '••••••••';

function str(value, max = 500) {
  return String(value ?? '').trim().slice(0, max);
}

function bool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

export function normalizeList(input = {}, existing = null) {
  const source = input || {};
  const base = existing || defaultList();
  const kind = source.kind === 'm3u' ? 'm3u' : 'xtream';
  let url = str(source.url ?? base.url, 4000);
  let username = str(source.username ?? base.username, 300);
  let password = str(source.password ?? '', 300);
  if (!password || password === MASK) password = base.password || '';
  if (url && kind === 'm3u') {
    // M3U playlists keep their full URL: get.php?username=…&password=…&type=…
    // Stripping the query string like an Xtream base URL would break the download.
    if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
    try {
      // eslint-disable-next-line no-new
      new URL(url);
    } catch {
      // Keep the raw value so the UI can show a validation error on save/probe.
    }
  } else if (url) {
    try {
      const normalized = normalizeBaseUrl(url, username, password);
      url = normalized.base;
      username = normalized.username || username;
      password = normalized.password || password;
    } catch {
      // Keep the raw value so the UI can show a validation error on save/probe.
    }
  }
  const list = {
    id: str(source.id || base.id, 64) || base.id,
    name: str(source.name || base.name, 120) || 'Lista IPTV',
    kind,
    url,
    username,
    password,
    enabled: bool(source.enabled, base.enabled ?? true),
    order: clampInt(source.order, 0, 9999, base.order ?? 0),
    catalogs: {
      live: bool(source.catalogs?.live, base.catalogs?.live ?? true),
      movie: bool(source.catalogs?.movie, base.catalogs?.movie ?? true),
      series: bool(source.catalogs?.series, base.catalogs?.series ?? true),
    },
    syncHours: clampInt(source.syncHours, 1, 168, base.syncHours || DEFAULT_SYNC_HOURS),
    liveExt: /^(m3u8|ts|mp4)$/i.test(String(source.liveExt || base.liveExt || 'm3u8'))
      ? String(source.liveExt || base.liveExt || 'm3u8').toLowerCase()
      : 'm3u8',
    userAgent: str(source.userAgent ?? base.userAgent, 400),
    referer: str(source.referer ?? base.referer, 800),
    maxItems: clampInt(source.maxItems, 100, 500_000, base.maxItems || 200_000),
  };
  return list;
}

export function normalizeConfig(input = {}, existing = null) {
  const base = existing ? structuredClone(existing) : defaultConfig();
  const source = input || {};
  const config = {
    version: 1,
    name: str(source.name || base.name, 80) || 'Mi IPTV',
    lists: [],
    catalogs: {
      merged: {
        live: bool(source.catalogs?.merged?.live, base.catalogs?.merged?.live ?? true),
        movie: bool(source.catalogs?.merged?.movie, base.catalogs?.merged?.movie ?? true),
        series: bool(source.catalogs?.merged?.series, base.catalogs?.merged?.series ?? true),
      },
      perList: bool(source.catalogs?.perList, base.catalogs?.perList ?? true),
      sort: ['name_asc', 'name_desc', 'added_desc', 'rating_desc', 'year_desc'].includes(source.catalogs?.sort)
        ? source.catalogs.sort
        : base.catalogs?.sort || 'name_asc',
    },
    tmdb: {
      enabled: bool(source.tmdb?.enabled, base.tmdb?.enabled ?? true),
      apiKey: str(source.tmdb?.apiKey ?? '', 300),
      language: /^[a-z]{2}(-[A-Z]{2})?$/.test(source.tmdb?.language || '') ? source.tmdb.language : (base.tmdb?.language || 'es-ES'),
      preferTitles: bool(source.tmdb?.preferTitles, base.tmdb?.preferTitles ?? true),
      ratePerSecond: clampInt(source.tmdb?.ratePerSecond, 1, 40, base.tmdb?.ratePerSecond || 6),
    },
    dedupe: {
      enabled: bool(source.dedupe?.enabled, base.dedupe?.enabled ?? true),
      byTmdb: bool(source.dedupe?.byTmdb, base.dedupe?.byTmdb ?? true),
    },
    cache: {
      syncHours: clampInt(source.cache?.syncHours, 1, 168, base.cache?.syncHours || DEFAULT_SYNC_HOURS),
      requestTtlSeconds: clampInt(source.cache?.requestTtlSeconds, 5, 3600, base.cache?.requestTtlSeconds || 120),
    },
    playback: {
      userAgent: str(source.playback?.userAgent ?? base.playback?.userAgent, 400),
      referer: str(source.playback?.referer ?? base.playback?.referer, 800),
      proxy: bool(source.playback?.proxy, base.playback?.proxy ?? false),
      proxySecret: base.playback?.proxySecret || newToken(18),
    },
    adult: bool(source.adult, base.adult ?? false),
  };

  if (config.tmdb.apiKey === MASK || !config.tmdb.apiKey) {
    config.tmdb.apiKey = source.tmdb?.clearApiKey === true ? '' : (base.tmdb?.apiKey || '');
  }

  const existingById = new Map((base.lists || []).map((list) => [list.id, list]));
  const seen = new Set();
  const lists = Array.isArray(source.lists) ? source.lists : base.lists;
  (lists || []).forEach((raw, index) => {
    const existingList = raw?.id ? existingById.get(raw.id) : null;
    const list = normalizeList(raw, existingList);
    if (!list.url) return;
    if (seen.has(list.id)) list.id = defaultList().id;
    seen.add(list.id);
    list.order = index;
    config.lists.push(list);
  });
  return config;
}

export function publicConfig(config, { includeSecrets = false } = {}) {
  const copy = structuredClone(config);
  copy.playback.proxySecret = undefined;
  if (!includeSecrets) {
    if (copy.tmdb) {
      copy.tmdb.hasApiKey = Boolean(copy.tmdb.apiKey);
      copy.tmdb.apiKey = copy.tmdb.apiKey ? MASK : '';
    }
    for (const list of copy.lists) {
      list.hasPassword = Boolean(list.password);
      list.password = list.password ? MASK : '';
      list.hasUsername = Boolean(list.username);
    }
  }
  return copy;
}

export function createEmptyConfig() {
  return defaultConfig();
}

export function listById(config, listId) {
  return (config.lists || []).find((list) => list.id === listId) || null;
}

export function enabledLists(config) {
  return (config.lists || []).filter((list) => list.enabled && list.url).sort((a, b) => a.order - b.order);
}

export function syncHoursFor(config, list) {
  return list?.syncHours || config.cache?.syncHours || DEFAULT_SYNC_HOURS;
}

export function nextSyncAt(config, list, from = nowSec()) {
  return from + syncHoursFor(config, list) * 3600;
}
