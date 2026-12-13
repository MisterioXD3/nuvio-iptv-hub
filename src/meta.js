import {
  getCluster,
  getClusterSources,
  getEpisodesForSeries,
  getItem,
  getSeriesCache,
  getVodCache,
  replaceEpisodes,
  saveSeriesCache,
  saveVodCache,
} from './db.js';
import { parseMediaId } from './ids.js';
import {
  getSeriesInfo,
  getVodInfo,
  parseSeriesInfo,
} from './xtream.js';
import {
  enrichClusterWithTmdb,
  fetchTmdbEpisodes,
  getTmdbClient,
  tmdbAvailable,
} from './tmdb.js';
import {
  durationTextToMinutes,
  genresFromField,
  parseAired,
  stripHtml,
  tmdbImage,
} from './util.js';

const inflightSeries = new Map();

function listFor(config, listId) {
  return (config.lists || []).find((list) => list.id === listId) || null;
}

function combinedGenres(cluster, sources) {
  const out = [];
  const seen = new Set();
  const add = (genre) => {
    const value = String(genre || '').trim();
    if (!value) return;
    const key = value.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(value);
  };
  for (const genre of cluster?.genres || []) add(genre);
  for (const source of sources) {
    for (const genre of genresFromField(source.genres)) add(genre);
    for (const genre of source.payload?.genres || []) add(genre);
  }
  return out;
}

function bestYear(cluster, sources) {
  return cluster?.year || sources.find((source) => source.year)?.year || null;
}

function bestPoster(cluster, sources) {
  const value = cluster?.poster || sources.find((source) => source.poster)?.poster || null;
  const poster = tmdbImage(value, 'w500');
  if (typeof poster === 'string' && poster) return poster;
  if (typeof value === 'string' && value) return value;
  return null;
}

function bestBackground(cluster, sources) {
  const value = cluster?.background || sources.find((source) => source.background)?.background || bestPoster(cluster, sources);
  const background = tmdbImage(value, 'w1280');
  if (typeof background === 'string' && background) return background;
  if (typeof value === 'string' && value) return value;
  return null;
}

function bestDescription(cluster, sources) {
  return cluster?.description || sources.find((source) => source.description)?.description || '';
}

async function enrichMetaWithTmdb({ config, cluster, sources }) {
  if (!tmdbAvailable(config)) return null;
  const client = getTmdbClient(config);
  if (!client) return null;
  try {
    return await enrichClusterWithTmdb({ client, cluster, fallbackItem: sources[0] || null });
  } catch {
    // El enriquecimiento puntual no debe romper la ficha.
    return null;
  }
}

function metaRating(cluster, sources) {
  const value = cluster?.rating ?? sources.find((source) => source.rating)?.rating;
  return value ? String(Math.round(value * 10) / 10) : null;
}

function trailerList(sources) {
  const trailers = [];
  for (const source of sources) {
    const key = source.payload?.youtube_trailer;
    if (key && !trailers.some((trailer) => trailer.key === key)) {
      trailers.push({
        id: key,
        key,
        name: 'Trailer',
        site: 'YouTube',
        type: 'Trailer',
      });
    }
  }
  return trailers;
}

function appExtras(cluster) {
  if (!cluster) return undefined;
  const cast = Array.isArray(cluster.cast) ? cluster.cast : [];
  const director = Array.isArray(cluster.director) ? cluster.director : [];
  if (!cast.length && !director.length) return undefined;
  return {
    ...(cast.length ? { cast } : {}),
    ...(director.length ? { directors: director.map((name) => ({ name })) } : {}),
  };
}

async function mergeVodInfo({ token, config, source, list }) {
  if (!list || list.kind !== 'xtream') return source;
  if (source.description && source.poster) return source;
  let cached = getVodCache(token, list.id, source.item_id, (list.syncHours || 12) * 3600);
  if (!cached) {
    try {
      const raw = await getVodInfo(list, source.item_id, config);
      const info = raw?.info || raw?.movie_data || {};
      const data = {
        plot: stripHtml(info.plot || info.description || ''),
        poster: info.movie_image || info.cover_big || info.cover || null,
        background: info.backdrop_path || null,
        genre: info.genre || '',
        cast: info.cast || '',
        director: info.director || '',
        releasedate: info.releasedate || info.release_date || '',
        duration: info.duration || '',
        rating: info.rating ?? null,
        tmdb_id: info.tmdb_id || null,
        imdb_id: info.imdb_id || null,
        youtube_trailer: info.youtube_trailer || null,
      };
      saveVodCache(token, list.id, source.item_id, data);
      cached = { data };
    } catch {
      return source;
    }
  }
  const data = cached.data || {};
  const poster = source.poster || (data.poster ? (typeof data.poster === 'string' && /^https?:\/\//i.test(data.poster) ? data.poster : tmdbImage(data.poster, 'w500')) : null);
  const background = source.background || (data.background ? tmdbImage(data.background, 'w1280') : null);
  return {
    ...source,
    description: source.description || data.plot || '',
    poster: poster || null,
    background: background || null,
    year: source.year || (data.releasedate ? Number(String(data.releasedate).slice(0, 4)) || null : null),
    tmdb_id: source.tmdb_id || data.tmdb_id || null,
    imdb_id: source.imdb_id || data.imdb_id || null,
    payload: {
      ...(source.payload || {}),
      genre: data.genre || source.payload?.genre,
      cast: data.cast || source.payload?.cast,
      director: data.director || source.payload?.director,
      youtube_trailer: data.youtube_trailer || source.payload?.youtube_trailer,
      duration: data.duration || source.payload?.duration,
      rating: data.rating ?? source.payload?.rating,
    },
  };
}

async function ensureSeriesEpisodes({ token, config, source, list }) {
  if (!list) return [];
  if (list.kind === 'm3u') {
    return getEpisodesForSeries(token, list.id, source.item_id);
  }
  const maxAge = (list.syncHours || 12) * 3600;
  const cached = getSeriesCache(token, list.id, source.item_id, maxAge);
  if (cached) {
    const episodes = getEpisodesForSeries(token, list.id, source.item_id);
    if (episodes.length || cached.data?.episodes?.length === 0) return episodes;
  }
  const key = `${token}|${list.id}|${source.item_id}`;
  if (inflightSeries.has(key)) return inflightSeries.get(key);
  const promise = (async () => {
    try {
      const raw = await getSeriesInfo(list, source.item_id, config);
      const parsed = parseSeriesInfo(raw, { list, seriesId: source.item_id });
      replaceEpisodes(token, list.id, source.item_id, parsed.episodes);
      saveSeriesCache(token, list.id, source.item_id, parsed);
      return getEpisodesForSeries(token, list.id, source.item_id);
    } catch (error) {
      const stale = getSeriesCache(token, list.id, source.item_id, 0);
      if (stale) return getEpisodesForSeries(token, list.id, source.item_id);
      throw error;
    }
  })().finally(() => {
    inflightSeries.delete(key);
  });
  inflightSeries.set(key, promise);
  return promise;
}

export async function buildMeta({ token, type, id, config }) {
  const parsed = parseMediaId(id);
  if (!parsed) return null;

  if (parsed.kind === 'live') {
    const list = listFor(config, parsed.listId);
    if (!list || !list.enabled) return null;
    const item = getItem(token, list.id, 'live', parsed.itemId);
    if (!item) return null;
    const poster = typeof item.poster === 'string' ? item.poster : null;
    return {
      meta: {
        id,
        type: 'tv',
        name: item.name,
        poster,
        background: (typeof item.background === 'string' && item.background) || poster,
        description: item.description || `Canal en directo de ${list.name}.`,
        releaseInfo: item.cat_name || list.name,
        genres: genresFromField(item.genres),
        logo: null,
        videos: [],
        behaviorHints: {
          defaultVideoId: id,
        },
      },
      cacheMaxAge: 60,
    };
  }

  const cluster = getCluster(token, parsed.clusterId);
  if (!cluster) return null;
  let sources = getClusterSources(token, parsed.clusterId)
    .filter((source) => {
      const list = listFor(config, source.list_id);
      return list?.enabled && list.catalogs?.[source.kind];
    })
    .sort((a, b) => {
      const orderA = listFor(config, a.list_id)?.order ?? 999;
      const orderB = listFor(config, b.list_id)?.order ?? 999;
      return orderA - orderB;
    });

  if (!sources.length) return null;
  if (cluster.kind === 'movie') {
    sources = await Promise.all(sources.slice(0, 8).map((source) => mergeVodInfo({
      token,
      config,
      source,
      list: listFor(config, source.list_id),
    })));
  }

  const enriched = cluster.kind === 'movie' || cluster.kind === 'series'
    ? await enrichMetaWithTmdb({ config, cluster, sources })
    : null;
  const name = enriched?.title || cluster.title || sources[0]?.name || 'Sin título';
  const year = bestYear(cluster, sources);
  const genres = combinedGenres(cluster, sources);
  const clusterCast = (cluster.cast || [])
    .map((person) => (typeof person === 'string' ? person : person?.name))
    .filter(Boolean);
  const clusterDirectors = (cluster.director || [])
    .map((person) => (typeof person === 'string' ? person : person?.name))
    .filter(Boolean);
  const base = {
    id,
    type: cluster.kind === 'movie' ? 'movie' : 'series',
    name,
    imdb_id: cluster.imdb_id || sources.find((source) => source.imdb_id)?.imdb_id || enriched?.imdb_id || null,
    imdbId: cluster.imdb_id || sources.find((source) => source.imdb_id)?.imdb_id || enriched?.imdb_id || null,
    tmdb_id: cluster.tmdb_id || sources.find((source) => source.tmdb_id)?.tmdb_id || enriched?.tmdb_id || null,
    tmdbId: cluster.tmdb_id || sources.find((source) => source.tmdb_id)?.tmdb_id || enriched?.tmdb_id || null,
    poster: bestPoster(cluster, sources) || enriched?.poster || null,
    background: enriched?.background || bestBackground(cluster, sources) || bestPoster(cluster, sources),
    logo: cluster.logo || null,
    description: bestDescription(cluster, sources) || enriched?.description || '',
    releaseInfo: year ? String(year) : null,
    imdbRating: metaRating(cluster, sources),
    genres,
    runtime: null,
    status: cluster.status || null,
    released: cluster.release_date || null,
    cast: clusterCast,
    director: clusterDirectors,
    writer: [],
    trailers: trailerList(sources),
    links: [],
    videos: [],
    app_extras: appExtras(cluster),
  };

  if (enriched) {
    if (enriched.poster) base.poster = enriched.poster;
    if (enriched.background) base.background = enriched.background;
    if (enriched.description) base.description = enriched.description;
    if (enriched.rating != null) base.imdbRating = String(Math.round(enriched.rating * 10) / 10);
    if (Array.isArray(enriched.cast) && enriched.cast.length) {
      base.cast = enriched.cast.map((person) => (typeof person === 'string' ? person : person?.name)).filter(Boolean);
      base.app_extras = base.app_extras || {};
      base.app_extras.cast = base.cast.map((name) => ({ name }));
    }
    if (Array.isArray(enriched.director) && enriched.director.length) {
      base.director = enriched.director.map((person) => (typeof person === 'string' ? person : person?.name)).filter(Boolean);
    }
    const enrichedGenres = Array.isArray(enriched.genres)
      ? enriched.genres.map((genre) => (typeof genre === 'string' ? genre : genre?.name)).filter(Boolean)
      : [];
    if (enrichedGenres.length) base.genres = enrichedGenres;
    if (enriched.year) base.releaseInfo = String(enriched.year);
  }

  if (cluster.runtime) base.runtime = `${cluster.runtime} min`;
  else {
    const sourceDuration = sources.find((source) => source.payload?.duration)?.payload?.duration;
    const minutes = durationTextToMinutes(sourceDuration);
    if (minutes) base.runtime = `${minutes} min`;
  }

  if (cluster.kind === 'movie') {
    const castNames = sources.map((source) => source.payload?.cast).filter(Boolean);
    if (!base.cast.length && castNames.length) {
      base.cast = String(castNames[0]).split(',').map((value) => value.trim()).filter(Boolean);
    }
    const directors = sources.map((source) => source.payload?.director).filter(Boolean);
    if (!base.director.length && directors.length) {
      base.director = String(directors[0]).split(',').map((value) => value.trim()).filter(Boolean);
    }
    if (base.app_extras) {
      base.app_extras.directors = base.director.length
        ? base.director.map((director) => ({ name: director }))
        : base.app_extras.directors;
    }
    return { meta: base, cacheMaxAge: 300 };
  }

  // Series: merge every source's episodes by canonical season/episode so two lists
  // pointing to the same show become one season/episode tree with multiple streams.
  const episodesByKey = new Map();
  for (const source of sources) {
    const list = listFor(config, source.list_id);
    let episodes = [];
    try {
      episodes = await ensureSeriesEpisodes({ token, config, source, list });
    } catch {
      episodes = getEpisodesForSeries(token, list.id, source.item_id);
    }
    for (const episode of episodes) {
      const key = `${episode.season}:${episode.episode}`;
      const current = episodesByKey.get(key);
      const sourceLabel = list?.name || source.list_id;
      if (!current) {
        episodesByKey.set(key, {
          ...episode,
          sourceLabels: [sourceLabel],
          sourceCount: 1,
        });
      } else {
        current.sourceCount += 1;
        if (!current.sourceLabels.includes(sourceLabel)) current.sourceLabels.push(sourceLabel);
        if (!current.title && episode.title) current.title = episode.title;
        if (!current.description && episode.description) current.description = episode.description;
        if (!current.image && episode.image) current.image = episode.image;
        if (!current.rating && episode.rating) current.rating = episode.rating;
        if (!current.air_date && episode.air_date) current.air_date = episode.air_date;
      }
    }
  }

  const episodes = [...episodesByKey.values()].sort((a, b) => a.season - b.season || a.episode - b.episode);
  let tmdbEpisodes = new Map();
  if (tmdbAvailable(config) && cluster.tmdb_id) {
    const client = getTmdbClient(config);
    tmdbEpisodes = await fetchTmdbEpisodes({
      client,
      tmdbId: cluster.tmdb_id,
      seasons: [...new Set(episodes.map((episode) => episode.season))],
      language: config.tmdb.language,
    }).catch(() => new Map());
  }

  const videos = episodes.map((episode) => {
    const tmdbEpisode = tmdbEpisodes.get(`${episode.season}:${episode.episode}`);
    const rawTitle = String(episode.title || '').trim();
    const genericTitle = !rawTitle || /^episodio\s+\d+$/i.test(rawTitle) || /^\d+$/.test(rawTitle);
    const title = (genericTitle && tmdbEpisode?.title) ? tmdbEpisode.title : (rawTitle || tmdbEpisode?.title || `Episodio ${episode.episode}`);
    const runtime = durationTextToMinutes(episode.duration) || tmdbEpisode?.runtime || null;
    const rating = episode.rating || tmdbEpisode?.rating || null;
    return {
      // Nuvio expects `{metaId}:{season}:{episode}` for episode ids.
      id: `xtp:sv:${cluster.id}:${episode.season}:${episode.episode}`,
      title,
      season: episode.season,
      episode: episode.episode,
      released: parseAired(episode.air_date || tmdbEpisode?.airDate) || null,
      overview: episode.description || tmdbEpisode?.overview || '',
      thumbnail: tmdbImage(episode.image, 'w300') || tmdbImage(tmdbEpisode?.still, 'w300') || null,
      runtime: runtime || null,
      rating: rating ? String(Math.round(rating * 10) / 10) : null,
      available: true,
      sourceCount: episode.sourceCount,
    };
  });

  base.videos = videos;
  const firstYear = year || null;
  base.releaseInfo = firstYear ? String(firstYear) : null;
  base.description = base.description || `Serie de ${sources[0]?.name || name}.`;
  return { meta: base, cacheMaxAge: 300 };
}

export function invalidateSeriesInflight() {
  inflightSeries.clear();
}

export function seriesCacheInfo() {
  return { inflight: inflightSeries.size };
}
