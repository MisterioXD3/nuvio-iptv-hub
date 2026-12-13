import { getConfigUpdatedAt, getGenres, getKv } from './db.js';
import { enabledLists } from './config.js';

const LABELS = {
  live: { catalog: 'TV en directo', type: 'tv' },
  movie: { catalog: 'Películas', type: 'movie' },
  series: { catalog: 'Series', type: 'series' },
};

const manifestCache = new Map();

export const KINDS = ['live', 'movie', 'series'];
export const KIND_TO_TYPE = { live: 'tv', movie: 'movie', series: 'series' };
export const TYPE_TO_KIND = { tv: 'live', movie: 'movie', series: 'series' };

export function catalogId(scope, kind) {
  return scope === 'all' ? `all-${kind}` : `list-${scope}-${kind}`;
}

export function parseCatalogId(id) {
  let match = /^all-(live|movie|series)$/.exec(id);
  if (match) return { scope: 'all', kind: match[1] };
  match = /^list-(l[a-zA-Z0-9]+)-(live|movie|series)$/.exec(id);
  if (match) return { scope: match[1], kind: match[2] };
  return null;
}

function extraFor(genres, kind) {
  const extra = [];
  if (genres.length) {
    extra.push({
      name: 'genre',
      isRequired: false,
      options: genres.slice(0, 1200),
      optionsLimit: 1200,
    });
  }
  extra.push({ name: 'skip', isRequired: false });
  extra.push({ name: 'search', isRequired: false });
  return extra;
}

export function buildManifest({ token, config, baseUrl }) {
  const updated = getConfigUpdatedAt(token) || 0;
  const builtAt = getKv(token, 'entries_built_at') || 0;
  const cacheKey = `${token}|${updated}|${builtAt}|${baseUrl}|${config.name}`;
  const cached = manifestCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 60_000) return cached.value;

  const lists = enabledLists(config);
  const catalogs = [];
  const merged = config.catalogs?.merged || {};
  const showMerged = lists.length > 0;

  if (config.catalogs?.perList) {
    for (const list of lists) {
      for (const kind of KINDS) {
        if (!list.catalogs?.[kind]) continue;
        catalogs.push({
          type: KIND_TO_TYPE[kind],
          id: catalogId(list.id, kind),
          name: `${LABELS[kind].catalog} · ${list.name}`,
          extra: extraFor(getGenres(token, list.id, kind), kind),
          pageSize: 100,
          showInHome: true,
          extraSupported: ['genre', 'skip', 'search'],
          extraRequired: [],
        });
      }
    }
  }

  if (showMerged) {
    for (const kind of KINDS) {
      if (!merged[kind]) continue;
      catalogs.push({
        type: KIND_TO_TYPE[kind],
        id: catalogId('all', kind),
        name: `${LABELS[kind].catalog} · Todas las listas`,
        extra: extraFor(getGenres(token, 'all', kind), kind),
        pageSize: 100,
        showInHome: true,
        extraSupported: ['genre', 'skip', 'search'],
        extraRequired: [],
      });
    }
  }

  const manifest = {
    id: `org.nuvio.iptvhub.${token.slice(0, 10)}`,
    version: '1.0.0',
    name: `IPTV Hub · ${config.name || 'Xtream'}`,
    description: [
      'Listas IPTV/Xtream grandes, rápidas y organizadas para Nuvio.',
      'TV en directo, películas y series con temporadas y episodios.',
      'Fusión de listas, deduplicación, todos los géneros y cache persistente.',
      'Abre Configuración para añadir tus listas y conservar tu API key de TMDB para Nuvio.',
    ].join(' '),
    logo: `${baseUrl}/assets/logo.svg`,
    background: `${baseUrl}/assets/background.svg`,
    types: ['movie', 'series', 'tv'],
    idPrefixes: ['xtp'],
    resources: [
      { name: 'catalog', types: ['movie', 'series', 'tv'], idPrefixes: ['xtp'] },
      { name: 'meta', types: ['movie', 'series', 'tv'], idPrefixes: ['xtp'] },
      { name: 'stream', types: ['movie', 'series', 'tv'], idPrefixes: ['xtp', 'tt', 'tmdb'] },
    ],
    catalogs,
    behaviorHints: {
      configurable: true,
      configurationRequired: false,
      adult: Boolean(config.adult),
      p2p: false,
    },
  };

  manifestCache.set(cacheKey, { at: Date.now(), value: manifest });
  if (manifestCache.size > 50) {
    const oldest = [...manifestCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) manifestCache.delete(oldest[0]);
  }
  return manifest;
}

export function buildSetupManifest(baseUrl) {
  return {
    id: 'org.nuvio.iptvhub.setup',
    version: '1.0.0',
    name: 'IPTV Hub (configurar)',
    description: 'Abre la configuración del addon para añadir tus listas Xtream/M3U y conservar tu API key de TMDB para Nuvio.',
    logo: `${baseUrl}/assets/logo.svg`,
    background: `${baseUrl}/assets/background.svg`,
    types: ['movie', 'series', 'tv'],
    idPrefixes: ['xtp'],
    resources: [
      { name: 'catalog', types: ['movie', 'series', 'tv'], idPrefixes: ['xtp'] },
      { name: 'meta', types: ['movie', 'series', 'tv'], idPrefixes: ['xtp'] },
      { name: 'stream', types: ['movie', 'series', 'tv'], idPrefixes: ['xtp'] },
    ],
    catalogs: [],
    behaviorHints: {
      configurable: true,
      configurationRequired: true,
      adult: false,
      p2p: false,
    },
  };
}

export function clearManifestCache() {
  manifestCache.clear();
}
