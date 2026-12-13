import crypto from 'node:crypto';

export const DAY = 86_400;
export const HOUR = 3_600;

export function nowSec() {
  return Math.floor(Date.now() / 1000);
}

export function clampInt(value, min, max, fallback) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

const TITLE_NOISE = new RegExp(
  [
    '\\b(4k|8k|uhd|fhd|fullhd|hd|sd|hq|hdrip|webrip|web-dl|bluray|blu-ray|brrip|dvdrip|hdtv|ts|cam|tscam)\\b',
    '\\b(latino|latina|castellano|espanol|español|ingles|english|vose|vostfr|subtitulado|sub|dub|dual|audio)\\b',
    '\\b(hevc|h265|h264|x265|x264|aac|ac3|ddp?5\\.1|atmos)\\b',
    '\\b(remastered|extended|uncut|directors cut|edicion extendida)\\b',
  ].join('|'),
  'gi',
);

export function stripAccents(value = '') {
  return String(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

export function cleanTitle(value = '') {
  return String(value)
    .replace(/\[[^\]]*]/g, ' ')
    .replace(/\([^)]*\)/g, (match) => (/(19|20)\d{2}/.test(match) ? match : ' '))
    .replace(/\{[^}]*}/g, ' ')
    .replace(TITLE_NOISE, ' ')
    .replace(/\s*[|/\\]\s*(latino|castellano|español|english|subtitulado|vose|hd|4k|sd)\s*$/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeTitle(value = '') {
  return stripAccents(cleanTitle(value))
    .toLowerCase()
    .replace(/^[-–—:\s]+|[-–—:\s]+$/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function slugify(value = '') {
  return normalizeTitle(value).replace(/\s+/g, '-').slice(0, 80);
}

export function extractYear(value = '') {
  const text = String(value);
  const matches = [...text.matchAll(/\b(19\d{2}|20\d{2})\b/g)];
  if (!matches.length) return null;
  for (let i = matches.length - 1; i >= 0; i -= 1) {
    const year = Number(matches[i][1]);
    if (year >= 1900 && year <= new Date().getFullYear() + 2) return year;
  }
  return null;
}

export function yearFromDate(value) {
  if (!value) return null;
  const match = String(value).match(/\b(19\d{2}|20\d{2})\b/);
  return match ? Number(match[1]) : null;
}

export function parseGenres(...values) {
  const out = [];
  const seen = new Set();
  for (const value of values) {
    if (!value) continue;
    const parts = Array.isArray(value) ? value : String(value).split(/[,/;|]/);
    for (const raw of parts) {
      const genre = String(raw)
        .replace(/[|]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!genre) continue;
      const key = genre.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(genre);
      if (out.length >= 30) return out;
    }
  }
  return out;
}

export function genresToField(genres) {
  const clean = parseGenres(genres);
  if (!clean.length) return '';
  return `|${clean.join('|')}|`;
}

export function genresFromField(field) {
  if (!field) return [];
  return field.split('|').map((g) => g.trim()).filter(Boolean);
}

export function mergeGenreFields(...fields) {
  const set = new Set();
  const out = [];
  for (const field of fields) {
    for (const genre of genresFromField(field)) {
      const key = genre.toLowerCase();
      if (set.has(key)) continue;
      set.add(key);
      out.push(genre);
    }
  }
  return genresToField(out);
}

export function base64UrlEncode(value) {
  return Buffer.from(value).toString('base64url');
}

export function base64UrlDecode(value) {
  return Buffer.from(value, 'base64url').toString('utf8');
}

export function hmac(value, secret) {
  return crypto.createHmac('sha256', secret).update(value).digest('base64url');
}

export function safeEqual(a, b) {
  const aa = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}

export function newToken(bytes = 18) {
  return crypto.randomBytes(bytes).toString('hex');
}

export function jsonParse(value, fallback = null) {
  if (value == null || value === '') return fallback;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export function formatDate(seconds) {
  if (!seconds) return null;
  return new Date(seconds * 1000).toISOString();
}

export async function mapLimit(items, limit, mapper) {
  const list = Array.from(items);
  const results = new Array(list.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, Math.max(1, list.length)) }, async () => {
    while (true) {
      const index = next;
      next += 1;
      if (index >= list.length) return;
      results[index] = await mapper(list[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const DEFAULT_MAX_BODY_BYTES = 64 * 1024 * 1024;

async function responseTextLimited(response, maxBytes = DEFAULT_MAX_BODY_BYTES) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`Respuesta demasiado grande (${declared} bytes; máximo ${maxBytes})`);
  }
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel('response too large');
        throw new Error(`Respuesta demasiado grande (máximo ${maxBytes} bytes)`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder().decode(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))));
}

export async function withRetry(fn, { attempts = 3, baseDelay = 400, onRetry } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fn(attempt);
    } catch (error) {
      lastError = error;
      if (attempt >= attempts) break;
      if (onRetry) onRetry(error, attempt);
      await sleep(baseDelay * 2 ** (attempt - 1));
    }
  }
  throw lastError;
}

export async function fetchJson(url, { timeoutMs = 45_000, maxBytes = DEFAULT_MAX_BODY_BYTES, headers = {}, ...options } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      ...options,
      headers: {
        'User-Agent': 'NuvioIPTVHub/1.0',
        Accept: 'application/json,text/plain,*/*',
        ...headers,
      },
      signal: controller.signal,
    });
    const text = await responseTextLimited(response, maxBytes);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}${text ? `: ${text.slice(0, 180)}` : ''}`);
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`Respuesta no JSON (${response.status}): ${text.slice(0, 180)}`);
    }
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchText(url, { timeoutMs = 60_000, maxBytes = DEFAULT_MAX_BODY_BYTES, headers = {}, ...options } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      ...options,
      headers: {
        'User-Agent': 'NuvioIPTVHub/1.0',
        Accept: '*/*',
        ...headers,
      },
      signal: controller.signal,
    });
    const text = await responseTextLimited(response, maxBytes);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`);
    }
    return text;
  } finally {
    clearTimeout(timer);
  }
}

export function normalizeMediaType(value) {
  const type = String(value || '').toLowerCase();
  if (type === 'movie' || type === 'movies' || type === 'vod') return 'movie';
  if (type === 'series' || type === 'show' || type === 'tvshow') return 'series';
  if (type === 'tv' || type === 'live' || type === 'channel') return 'live';
  return type;
}

export function normalizeBaseUrl(raw, username, password) {
  const input = String(raw || '').trim();
  if (!input) throw new Error('La URL de la lista es obligatoria');
  const withScheme = /^https?:\/\//i.test(input) ? input : `http://${input}`;
  let url;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error('URL de lista inválida');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Solo se admiten URLs http o https');
  }
  const user = username || url.searchParams.get('username') || '';
  const pass = password || url.searchParams.get('password') || '';
  if (/\/(get|player_api)\.php$/i.test(url.pathname)) {
    url.pathname = url.pathname.replace(/\/(get|player_api)\.php$/i, '');
  }
  url.search = '';
  url.hash = '';
  const base = url.toString().replace(/\/+$/, '');
  return { base, username: user, password: pass, origin: url.origin, path: url.pathname.replace(/\/+$/, '') };
}

export function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function parseExtraSegment(extra) {
  const out = {};
  for (const part of String(extra || '').split('&')) {
    if (!part) continue;
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = safeDecode(part.slice(0, index));
    const value = safeDecode(part.slice(index + 1));
    out[key] = value;
  }
  return out;
}

export function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, (m) => `\\${m}`);
}

export function truncate(value, max = 300) {
  const text = String(value ?? '');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function toAbsoluteUrl(value, base) {
  if (!value) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw)) return raw;
  if (raw.startsWith('//')) return `https:${raw}`;
  try {
    return new URL(raw, base).toString();
  } catch {
    return null;
  }
}

export function tmdbImage(path, size = 'w500') {
  let value = path;
  if (Array.isArray(value)) {
    value = value.map((entry) => (typeof entry === 'string' ? entry : '')).find(Boolean) || null;
  }
  if (value && typeof value === 'object') {
    value = value.url || value.path || value.poster || value.backdrop || null;
  }
  if (value == null) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  let url = null;
  if (/^https?:\/\//i.test(raw)) url = raw;
  else if (raw.startsWith('//')) url = `https:${raw}`;
  else if (/^[a-zA-Z0-9/_-]+\.(jpg|jpeg|png|webp)(\?.*)?$/i.test(raw)) url = `https://image.tmdb.org/t/p/${size}/${raw.replace(/^\/+/, '')}`;
  if (!url) return null;
  return url;
}

export function stripHtml(value = '') {
  return String(value)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .trim();
}

export function durationTextToMinutes(value) {
  if (!value) return null;
  if (typeof value === 'number') return Math.round(value / 60);
  const text = String(value);
  if (/^\d+$/.test(text)) return Math.round(Number(text) / 60) || Number(text);
  const h = text.match(/(\d+)\s*h/i);
  const m = text.match(/(\d+)\s*m/i);
  if (h || m) return (Number(h?.[1] || 0) * 60) + Number(m?.[1] || 0);
  const clock = text.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (clock) return Number(clock[1]) * 60 + Number(clock[2]);
  return null;
}

export function parseAired(value) {
  if (!value) return null;
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  const dmy = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  return null;
}
