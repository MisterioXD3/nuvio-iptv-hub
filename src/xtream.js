import crypto from 'node:crypto';
import {
  durationTextToMinutes,
  extractYear,
  fetchJson,
  fetchText,
  genresToField,
  normalizeTitle,
  parseGenres,
  stripHtml,
  tmdbImage,
  toAbsoluteUrl,
  yearFromDate,
} from './util.js';

function apiUrl(list, action, params = {}) {
  const base = String(list.url || '').replace(/\/+$/, '');
  const url = new URL(`${base}/player_api.php`);
  url.searchParams.set('username', list.username || '');
  url.searchParams.set('password', list.password || '');
  if (action) url.searchParams.set('action', action);
  for (const [key, value] of Object.entries(params)) {
    if (value != null && value !== '') url.searchParams.set(key, value);
  }
  return url.toString();
}

function headersFor(list, config) {
  const headers = {};
  const ua = list.userAgent || config?.playback?.userAgent;
  const referer = list.referer || config?.playback?.referer;
  if (ua) headers['User-Agent'] = ua;
  if (referer) headers.Referer = referer;
  else if (list.url) headers.Referer = list.url;
  return headers;
}

export async function xtreamRequest(list, action, params = {}, options = {}) {
  if (!list.username || !list.password) {
    throw new Error('La lista Xtream necesita usuario y contraseña');
  }
  return fetchJson(apiUrl(list, action, params), {
    timeoutMs: options.timeoutMs || 90_000,
    headers: headersFor(list, options.config),
  });
}

export async function probeXtream(list, config) {
  const started = Date.now();
  const account = await xtreamRequest(list, '', {}, { config, timeoutMs: 30_000 });
  if (!account || typeof account !== 'object') throw new Error('Respuesta Xtream no válida');
  if (account.user_info && account.user_info.auth === 0) {
    throw new Error('Credenciales Xtream rechazadas por el servidor');
  }
  const [liveCats, vodCats, seriesCats] = await Promise.allSettled([
    xtreamRequest(list, 'get_live_categories', {}, { config, timeoutMs: 30_000 }),
    xtreamRequest(list, 'get_vod_categories', {}, { config, timeoutMs: 30_000 }),
    xtreamRequest(list, 'get_series_categories', {}, { config, timeoutMs: 30_000 }),
  ]);
  return {
    ok: true,
    kind: 'xtream',
    latencyMs: Date.now() - started,
    user_info: account.user_info || {},
    server_info: account.server_info || {},
    categories: {
      live: liveCats.status === 'fulfilled' && Array.isArray(liveCats.value) ? liveCats.value.length : null,
      movie: vodCats.status === 'fulfilled' && Array.isArray(vodCats.value) ? vodCats.value.length : null,
      series: seriesCats.status === 'fulfilled' && Array.isArray(seriesCats.value) ? seriesCats.value.length : null,
    },
  };
}

export async function getAccountInfo(list, config) {
  const account = await xtreamRequest(list, '', {}, { config });
  return {
    user_info: account?.user_info || {},
    server_info: account?.server_info || {},
  };
}

export async function getCategories(list, kind, config) {
  const action = kind === 'live' ? 'get_live_categories' : kind === 'movie' ? 'get_vod_categories' : 'get_series_categories';
  const data = await xtreamRequest(list, action, {}, { config });
  return Array.isArray(data) ? data : [];
}

export async function getStreams(list, kind, config) {
  const action = kind === 'live' ? 'get_live_streams' : kind === 'movie' ? 'get_vod_streams' : 'get_series';
  const data = await xtreamRequest(list, action, {}, { config, timeoutMs: 180_000 });
  return Array.isArray(data) ? data : [];
}

export async function getSeriesInfo(list, seriesId, config) {
  return xtreamRequest(list, 'get_series_info', { series_id: seriesId }, { config, timeoutMs: 90_000 });
}

export async function getVodInfo(list, vodId, config) {
  return xtreamRequest(list, 'get_vod_info', { vod_id: vodId }, { config, timeoutMs: 60_000 });
}

function parseAdded(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (Number.isFinite(n) && n > 0) return n > 10_000_000_000 ? Math.floor(n / 1000) : Math.floor(n);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.floor(date / 1000) : null;
}

function pickImage(value) {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = pickImage(entry);
      if (found) return found;
    }
    return null;
  }
  if (typeof value !== 'string') return null;
  const candidate = value.trim();
  return candidate || null;
}

function imageFrom(value, size) {
  const candidate = pickImage(value);
  if (!candidate) return null;
  if (/^https?:\/\//i.test(candidate) || candidate.startsWith('//')) return toAbsoluteUrl(candidate, '');
  if (/^[a-zA-Z0-9/_-]+\.(jpg|jpeg|png|webp)(\?.*)?$/i.test(candidate)) return tmdbImage(candidate, size);
  return null;
}

function posterFrom(raw) {
  const candidates = [raw.stream_icon, raw.cover, raw.cover_big, raw.movie_image, raw.poster, raw.image];
  for (const candidate of candidates) {
    const url = imageFrom(candidate, 'w500');
    if (url) return url;
  }
  return null;
}

function backdropFrom(raw) {
  const candidates = [raw.backdrop_path, raw.backdrop, raw.background, raw.landscape];
  for (const candidate of candidates) {
    const url = imageFrom(candidate, 'w1280');
    if (url) return url;
  }
  return null;
}

function ratingFrom(raw) {
  const value = Number(raw.rating ?? raw.rating_5based);
  if (!Number.isFinite(value) || value <= 0) return null;
  if (value <= 5) return Math.round(value * 20) / 10;
  return Math.round(value * 10) / 10;
}

function canonicalKey(config, kind, name, year, tmdbId, imdbId, list, id) {
  if (!config?.dedupe?.enabled) return `u:${kind}:${list.id}:${id}`;
  if (config.dedupe.byTmdb !== false && tmdbId) return `tmdb:${tmdbId}`;
  if (imdbId) return `imdb:${imdbId}`;
  return `t:${normalizeTitle(name)}|${year || ''}`;
}

export function normalizeXtreamItems({ list, kind, raws, categories, config }) {
  const catMap = new Map((categories || []).map((cat) => [String(cat.category_id), cat.category_name]));
  const items = [];
  for (const raw of raws) {
    if (!raw || typeof raw !== 'object') continue;
    const id = kind === 'series' ? raw.series_id : raw.stream_id;
    if (id == null) continue;
    const name = String(raw.name || raw.title || `Sin título ${id}`).trim();
    const catId = raw.category_id != null ? String(raw.category_id) : null;
    const catName = catMap.get(catId) || raw.category_name || raw.group_title || null;
    const rawGenre = raw.genre || raw.genres || raw.genre_name || null;
    const year = extractYear(name) || yearFromDate(raw.releaseDate || raw.releasedate || raw.last_modified);
    const tmdbId = raw.tmdb_id || raw.tmdb || null;
    const imdbId = raw.imdb_id || raw.imdb || null;
    const genres = parseGenres(catName, rawGenre);
    const normalized = {
      kind,
      item_id: String(id),
      cat_id: catId,
      cat_name: catName,
      name,
      year,
      added: parseAdded(raw.added || raw.last_modified || raw.releaseDate),
      rating: ratingFrom(raw),
      poster: posterFrom(raw),
      background: backdropFrom(raw),
      description: stripHtml(raw.plot || raw.description || raw.overview || ''),
      genres,
      container_ext: raw.container_extension || (kind === 'movie' ? 'mp4' : null),
      tmdb_id: tmdbId ? String(tmdbId) : null,
      imdb_id: imdbId ? String(imdbId) : null,
      canonical_key: kind === 'live' ? null : canonicalKey(config, kind, name, year, tmdbId, imdbId, list, id),
      payload: {
        name,
        stream_type: raw.stream_type || kind,
        category_id: catId,
        category_name: catName,
        direct_source: raw.direct_source || null,
        container_extension: raw.container_extension || null,
        epg_channel_id: raw.epg_channel_id || null,
        tv_archive: raw.tv_archive ?? null,
        tv_archive_duration: raw.tv_archive_duration ?? null,
        rating: raw.rating ?? null,
        rating_5based: raw.rating_5based ?? null,
        added: raw.added ?? null,
        series_no: raw.series_no ?? null,
        youtube_trailer: raw.youtube_trailer || null,
        episode_run_time: raw.episode_run_time || null,
        releaseDate: raw.releaseDate || raw.releasedate || null,
        last_modified: raw.last_modified || null,
      },
    };
    items.push(normalized);
  }
  return items;
}

export function parseSeriesInfo(raw, { list, seriesId, kind = 'xtream' }) {
  const info = raw?.info || {};
  const seasonMeta = Array.isArray(raw?.seasons) ? raw.seasons : [];
  const seasonMetaMap = new Map();
  for (const season of seasonMeta) {
    const number = Number(season.season_number ?? season.season ?? 0);
    seasonMetaMap.set(number, {
      season: number,
      name: season.name || (number === 0 ? 'Especiales' : `Temporada ${number}`),
      poster: season.cover_big || season.cover || season.poster || null,
    });
  }

  let epSource = raw?.episodes;
  if (epSource && !Array.isArray(epSource) && typeof epSource === 'object') {
    // expected shape: { "1": [episodes], "2": [...] }
  } else if (!epSource) {
    epSource = {};
  }

  const episodes = [];
  const seen = new Set();
  const pushEpisode = (seasonRaw, episodeRaw, fallbackIndex = 0) => {
    if (!episodeRaw || typeof episodeRaw !== 'object') return;
    const season = Number(episodeRaw.season ?? seasonRaw ?? 0);
    const episode = Number(episodeRaw.episode_num ?? episodeRaw.episode ?? fallbackIndex + 1);
    if (!Number.isFinite(season) || !Number.isFinite(episode)) return;
    const key = `${season}:${episode}`;
    if (seen.has(key)) return;
    const epInfo = episodeRaw.info || {};
    const ext = episodeRaw.container_extension || epInfo.container_extension || 'mp4';
    seen.add(key);
    episodes.push({
      season,
      episode,
      episode_id: episodeRaw.id != null ? String(episodeRaw.id) : null,
      direct_url: null,
      title: String(episodeRaw.title || epInfo.name || `Episodio ${episode}`).trim(),
      container_ext: ext,
      description: stripHtml(epInfo.plot || epInfo.overview || episodeRaw.overview || ''),
      duration: epInfo.duration || episodeRaw.duration || null,
      image: epInfo.movie_image || epInfo.image || episodeRaw.movie_image || null,
      rating: ratingFrom(epInfo),
      air_date: epInfo.air_date || episodeRaw.air_date || null,
      tmdb_title: null,
      tmdb_overview: null,
      tmdb_still: null,
    });
  };

  if (Array.isArray(epSource)) {
    epSource.forEach((episode, index) => pushEpisode(episode?.season ?? 0, episode, index));
  } else {
    for (const [seasonKey, episodeList] of Object.entries(epSource)) {
      if (!Array.isArray(episodeList)) continue;
      episodeList.forEach((episode, index) => pushEpisode(seasonKey, episode, index));
    }
  }

  episodes.sort((a, b) => a.season - b.season || a.episode - b.episode);
  const seasonNumbers = [...new Set(episodes.map((ep) => ep.season))].sort((a, b) => a - b);
  const seasons = seasonNumbers.map((number) => seasonMetaMap.get(number) || {
    season: number,
    name: number === 0 ? 'Especiales' : `Temporada ${number}`,
    poster: null,
  });

  const base = {
    series_id: String(seriesId),
    info: {
      name: String(info.name || '').trim(),
      cover: info.cover || info.cover_big || null,
      plot: stripHtml(info.plot || ''),
      cast: info.cast || '',
      director: info.director || '',
      genre: info.genre || '',
      releaseDate: info.releaseDate || info.releasedate || '',
      rating: ratingFrom(info),
      rating_5based: info.rating_5based ?? null,
      backdrop_path: info.backdrop_path || null,
      youtube_trailer: info.youtube_trailer || null,
      episode_run_time: info.episode_run_time || null,
      category_id: info.category_id || null,
      tmdb_id: info.tmdb_id || info.tmdb || null,
      imdb_id: info.imdb_id || info.imdb || null,
      last_modified: info.last_modified || null,
    },
    seasons,
    episodes,
  };
  if (kind === 'm3u') base.source = 'm3u';
  return base;
}

export function buildXtreamStreamUrl(list, kind, itemId, extension) {
  const base = String(list.url || '').replace(/\/+$/, '');
  const user = encodeURIComponent(list.username || '');
  const pass = encodeURIComponent(list.password || '');
  const id = encodeURIComponent(String(itemId));
  if (kind === 'live') {
    return `${base}/live/${user}/${pass}/${id}.${extension || 'm3u8'}`;
  }
  if (kind === 'movie') {
    return `${base}/movie/${user}/${pass}/${id}.${extension || 'mp4'}`;
  }
  return `${base}/series/${user}/${pass}/${id}.${extension || 'mp4'}`;
}

export function buildM3uStreamUrl(directUrl) {
  return String(directUrl || '') || null;
}

/* -------------------------------------------------------------------- M3U */

function m3uHash(value) {
  return crypto.createHash('sha1').update(String(value)).digest('hex').slice(0, 14);
}

function parseExtInf(line) {
  const attrs = {};
  const attrRegex = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
  let match;
  while ((match = attrRegex.exec(line))) attrs[match[1].toLowerCase()] = match[2];
  const comma = line.lastIndexOf(',');
  const name = comma >= 0 ? line.slice(comma + 1).trim() : (attrs['tvg-name'] || '');
  return { attrs, name };
}

function guessM3uKind(name, url, group) {
  const lowerUrl = String(url).toLowerCase();
  const lowerGroup = String(group || '').toLowerCase();
  const lowerName = String(name || '').toLowerCase();
  const seriesPattern = /(?:^|[\s._-])s\d{1,2}\s*e\d{1,3}(?:[\s._-]|$)|(?:^|[\s._-])\d{1,2}x\d{2,3}(?:[\s._-]|$)/i;
  if (lowerUrl.includes('/series/') || seriesPattern.test(name || '')) return 'series';
  const ext = lowerUrl.split('?')[0].split('.').pop();
  if (lowerUrl.includes('/movie/') || ['mp4', 'mkv', 'avi', 'mov', 'webm', 'm4v'].includes(ext)) return 'movie';
  if (/(pelicula|películas|peliculas|vod|movie)/i.test(lowerGroup)) return 'movie';
  if (/(serie|series|temporada)/i.test(lowerGroup)) return 'series';
  if (/(pelicula|película|movie|vod)/i.test(lowerName)) return 'movie';
  return 'live';
}

export function parseM3u(text, { list, config }) {
  const lines = String(text || '').split(/\r?\n/);
  const items = [];
  const seriesMap = new Map();
  const episodesBySeries = new Map();
  let pending = null;

  const addSeriesEpisode = (seriesName, season, episode, name, url, group, logo, epgId) => {
    const clean = cleanSeriesTitle(seriesName || name);
    const key = normalizeTitle(clean);
    const year = extractYear(clean);
    const seriesId = `ms_${m3uHash(`${key}|${year || ''}`)}`;
    if (!seriesMap.has(seriesId)) {
      seriesMap.set(seriesId, {
        kind: 'series',
        item_id: seriesId,
        cat_id: group || null,
        cat_name: group || null,
        name: clean || name,
        year,
        added: null,
        rating: null,
        poster: logo || null,
        background: null,
        description: '',
        genres: parseGenres(group),
        container_ext: null,
        tmdb_id: null,
        imdb_id: epgId || null,
        canonical_key: canonicalKey(config, 'series', clean, year, null, epgId, list, seriesId),
        payload: { source: 'm3u', group },
      });
      items.push(seriesMap.get(seriesId));
    }
    if (!episodesBySeries.has(seriesId)) episodesBySeries.set(seriesId, []);
    const epKey = `${season}:${episode}`;
    const listEpisodes = episodesBySeries.get(seriesId);
    if (!listEpisodes.some((ep) => `${ep.season}:${ep.episode}` === epKey)) {
      listEpisodes.push({
        season,
        episode,
        episode_id: m3uHash(url),
        direct_url: url,
        title: name || `Episodio ${episode}`,
        container_ext: url.split('?')[0].split('.').pop() || 'mp4',
        description: '',
        duration: null,
        image: logo || null,
        rating: null,
        air_date: null,
      });
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF')) {
      pending = parseExtInf(line);
      continue;
    }
    if (line.startsWith('#')) continue;
    if (!/^https?:\/\//i.test(line)) {
      pending = null;
      continue;
    }
    if (!pending) continue;
    const { attrs, name } = pending;
    pending = null;
    const url = line;
    const group = attrs['group-title'] || attrs.group || null;
    const logo = attrs['tvg-logo'] || attrs.logo || null;
    const epgId = attrs['tvg-id'] || null;
    let kind = guessM3uKind(name, url, group);
    if (kind === 'series') {
      const episodeMatch = /s(\d{1,2})\s*e(\d{1,3})/i.exec(name) || /(\d{1,2})x(\d{2,3})/.exec(name);
      if (!episodeMatch) {
        // A series URL without episode numbers is safer as a movie than as an unusable series.
        kind = 'movie';
      } else {
        const season = Number(episodeMatch[1]);
        const episode = Number(episodeMatch[2]);
        addSeriesEpisode(name.slice(0, episodeMatch.index), season, episode, name, url, group, logo, epgId);
        continue;
      }
    }
    const id = `m_${m3uHash(url)}`;
    const year = extractYear(name);
    items.push({
      kind,
      item_id: id,
      cat_id: group || null,
      cat_name: group || null,
      name: name || id,
      year,
      added: null,
      rating: null,
      poster: logo,
      background: null,
      description: '',
      genres: parseGenres(group),
      container_ext: url.split('?')[0].split('.').pop() || (kind === 'live' ? 'm3u8' : 'mp4'),
      direct_url: url,
      tmdb_id: null,
      imdb_id: epgId || null,
      canonical_key: kind === 'live' ? null : canonicalKey(config, kind, name, year, null, epgId, list, id),
      payload: { source: 'm3u', url, group },
    });
  }
  return { items, episodesBySeries };
}

function cleanSeriesTitle(value) {
  return String(value || '')
    .replace(/s\d{1,2}\s*e\d{1,3}.*$/i, '')
    .replace(/\d{1,2}x\d{2,3}.*$/i, '')
    .replace(/\s+-\s+.*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function m3uSeriesInfo({ seriesId, episodes, info }) {
  const seasons = [...new Set(episodes.map((ep) => ep.season))].sort((a, b) => a - b)
    .map((season) => ({ season, name: season === 0 ? 'Especiales' : `Temporada ${season}`, poster: null }));
  return {
    series_id: String(seriesId),
    info: {
      name: info?.name || '',
      cover: info?.poster || null,
      plot: info?.description || '',
      genre: (info?.genres || []).join(', '),
      releaseDate: info?.year ? String(info.year) : '',
      tmdb_id: info?.tmdb_id || null,
      imdb_id: info?.imdb_id || null,
    },
    seasons,
    episodes,
    source: 'm3u',
  };
}

export function normalizeM3uInput(raw) {
  let url = String(raw.url || '').trim();
  if (url && !/^https?:\/\//i.test(url)) url = `http://${url}`;
  return { ...raw, url };
}

export function genreFieldFor(raw) {
  return genresToField(parseGenres(raw?.genre, raw?.category_name));
}

export { durationTextToMinutes };
