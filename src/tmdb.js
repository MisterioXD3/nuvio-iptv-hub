import { getTmdbCache, setTmdbCache } from './db.js';
import {
  fetchJson,
  normalizeTitle,
  sleep,
  stripHtml,
  tmdbImage,
  yearFromDate,
} from './util.js';

const TMDB_BASE = (process.env.TMDB_BASE_URL || 'https://api.themoviedb.org/3').replace(/\/+$/, '');

const clients = new Map();

class TmdbClient {
  constructor({ apiKey, language = 'es-ES', ratePerSecond = 6 }) {
    this.apiKey = apiKey;
    this.language = language;
    this.minInterval = 1000 / Math.max(1, ratePerSecond);
    this.lastRequest = 0;
    this.queue = Promise.resolve();
    this.isV4 = apiKey.startsWith('eyJ') || apiKey.length > 60;
  }

  async request(path, params = {}, { ttl = 30 * 86_400 } = {}) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value != null && value !== '') search.set(key, String(value));
    }
    if (!this.isV4) search.set('api_key', this.apiKey);
    const url = `${TMDB_BASE}${path}${search.toString() ? `?${search}` : ''}`;
    const cacheKey = `tmdb|${path}|${this.language}|${search.toString().replace(/&?api_key=[^&]*/, '')}`;
    const cached = getTmdbCache(cacheKey, ttl);
    if (cached) return cached.data;

    const task = this.queue.then(async () => {
      const wait = this.minInterval - (Date.now() - this.lastRequest);
      if (wait > 0) await sleep(wait);
      const data = await this.execute(url);
      this.lastRequest = Date.now();
      setTmdbCache(cacheKey, data);
      return data;
    });
    this.queue = task.catch(() => {});
    return task;
  }

  async execute(url) {
    let lastError;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        return await fetchJson(url, {
          timeoutMs: 30_000,
          headers: this.isV4
            ? { Authorization: `Bearer ${this.apiKey}`, Accept: 'application/json' }
            : { Accept: 'application/json' },
        });
      } catch (error) {
        lastError = error;
        if (attempt < 3) await sleep(400 * attempt);
      }
    }
    throw lastError;
  }
}

export function getTmdbClient(config) {
  const tmdb = config?.tmdb || {};
  if (!tmdb.enabled || !tmdb.apiKey) return null;
  const key = `${tmdb.apiKey}|${tmdb.language}|${tmdb.ratePerSecond}`;
  let client = clients.get(key);
  if (!client) {
    client = new TmdbClient(tmdb);
    clients.set(key, client);
    if (clients.size > 12) {
      const first = clients.keys().next().value;
      clients.delete(first);
    }
  }
  return client;
}

export function tmdbAvailable(config) {
  return Boolean(config?.tmdb?.enabled && config?.tmdb?.apiKey);
}

function yearOf(item) {
  return item.year || yearFromDate(item.release_date || item.releaseDate || item.first_air_date);
}

function scoreCandidate(queryTitle, queryYear, candidate, kind) {
  const target = normalizeTitle(queryTitle);
  const name = normalizeTitle(candidate.title || candidate.name || '');
  if (!target || !name) return 0;
  let score = 0;
  if (target === name) score += 100;
  else if (name.startsWith(target) || target.startsWith(name)) score += 70;
  else if (name.includes(target) || target.includes(name)) score += 45;
  else {
    const targetWords = new Set(target.split(' '));
    const nameWords = name.split(' ');
    const common = nameWords.filter((word) => targetWords.has(word)).length;
    if (common) score += Math.min(40, common * 12);
  }
  const candidateYear = yearOf({ ...candidate, year: yearFromDate(candidate.release_date || candidate.first_air_date) });
  if (queryYear && candidateYear) {
    const diff = Math.abs(queryYear - candidateYear);
    if (diff === 0) score += 40;
    else if (diff === 1) score += 20;
    else if (diff > 3) score -= 35;
  } else if (!queryYear && candidateYear) {
    score += 5;
  }
  if (candidate.popularity) score += Math.min(8, Math.log10(1 + candidate.popularity) * 2);
  if (kind === 'movie' && candidate.media_type === 'tv') score -= 60;
  if (kind === 'series' && candidate.media_type === 'movie') score -= 60;
  return score;
}

function bestCandidate(queryTitle, queryYear, results, kind) {
  if (!Array.isArray(results) || !results.length) return null;
  let best = null;
  for (const candidate of results) {
    const score = scoreCandidate(queryTitle, queryYear, candidate, kind);
    if (!best || score > best.score) best = { candidate, score };
  }
  if (!best || best.score < 55) return null;
  return best.candidate;
}

function peopleFrom(credits = {}, kind) {
  const cast = (credits.cast || []).slice(0, 15).map((person) => ({
    name: person.name,
    role: person.character || null,
    photo: tmdbImage(person.profile_path, 'w185'),
    tmdbId: person.id,
  }));
  const director = kind === 'movie'
    ? (credits.crew || []).filter((person) => person.job === 'Director').slice(0, 4).map((person) => person.name)
    : [];
  return { cast, director };
}

export async function findTmdbMatch({ client, title, year, kind, imdbId, tmdbId }) {
  if (tmdbId) {
    const details = await client.request(`/${kind === 'movie' ? 'movie' : 'tv'}/${tmdbId}`, {
      language: client.language,
      append_to_response: 'external_ids,credits',
    });
    return details || null;
  }
  if (imdbId) {
    const found = await client.request(`/find/${encodeURIComponent(imdbId)}`, {
      external_source: 'imdb_id',
      language: client.language,
    });
    const list = kind === 'movie' ? found?.movie_results : found?.tv_results;
    if (list?.length) {
      const id = list[0].id;
      return client.request(`/${kind === 'movie' ? 'movie' : 'tv'}/${id}`, {
        language: client.language,
        append_to_response: 'external_ids,credits',
      });
    }
  }
  const params = { query: title, language: client.language, include_adult: false };
  if (year) {
    if (kind === 'movie') params.year = year;
    else params.first_air_date_year = year;
  }
  const search = await client.request(`/search/${kind === 'movie' ? 'movie' : 'tv'}`, params);
  const candidate = bestCandidate(title, year, search?.results, kind === 'movie' ? 'movie' : 'series');
  if (!candidate) return null;
  return client.request(`/${kind === 'movie' ? 'movie' : 'tv'}/${candidate.id}`, {
    language: client.language,
    append_to_response: 'external_ids,credits',
  });
}

export function detailsToClusterData(details, kind) {
  if (!details) return null;
  const { cast, director } = peopleFrom(details.credits, kind);
  const isMovie = kind === 'movie';
  const date = isMovie ? details.release_date : details.first_air_date;
  const genres = (details.genres || []).map((genre) => genre.name);
  return {
    tmdb_id: details.id,
    imdb_id: details.imdb_id || details.external_ids?.imdb_id || null,
    title: isMovie ? details.title : details.name,
    original_title: isMovie ? details.original_title : details.original_name,
    year: yearFromDate(date),
    poster: tmdbImage(details.poster_path, 'w500'),
    background: tmdbImage(details.backdrop_path, 'w1280'),
    logo: null,
    description: stripHtml(details.overview || ''),
    rating: details.vote_average || null,
    votes: details.vote_count || null,
    genres,
    runtime: isMovie ? details.runtime || null : (details.episode_run_time?.[0] || null),
    status: details.status || null,
    release_date: date || null,
    cast,
    director,
  };
}

export async function enrichClusterWithTmdb({ client, cluster, fallbackItem }) {
  const title = cluster.title || fallbackItem?.name || '';
  const year = cluster.year || fallbackItem?.year || null;
  if (!title) return null;
  const details = await findTmdbMatch({
    client,
    title,
    year,
    kind: cluster.kind,
    imdbId: cluster.imdb_id || fallbackItem?.imdb_id,
    tmdbId: cluster.tmdb_id || fallbackItem?.tmdb_id,
  });
  if (!details) return null;
  return detailsToClusterData(details, cluster.kind);
}

export async function fetchTmdbEpisodes({ client, tmdbId, seasons, language }) {
  if (!client || !tmdbId) return new Map();
  const out = new Map();
  const unique = [...new Set(seasons)].filter((n) => Number.isFinite(n) && n >= 0).slice(0, 60);
  for (const season of unique) {
    try {
      const data = await client.request(`/tv/${tmdbId}/season/${season}`, { language: language || client.language });
      for (const episode of data?.episodes || []) {
        out.set(`${season}:${Number(episode.episode_number)}`, {
          title: episode.name || null,
          overview: stripHtml(episode.overview || ''),
          still: tmdbImage(episode.still_path, 'w300'),
          airDate: episode.air_date || null,
          runtime: episode.runtime || null,
          rating: episode.vote_average || null,
        });
      }
    } catch {
      // A missing season should not break the whole meta response.
    }
  }
  return out;
}

export async function fetchTmdbDetailById({ client, kind, tmdbId, config }) {
  if (!client || !tmdbId) return null;
  const details = await client.request(`/${kind === 'movie' ? 'movie' : 'tv'}/${tmdbId}`, {
    language: client.language,
    append_to_response: 'external_ids,credits',
  });
  return detailsToClusterData(details, kind);
}
