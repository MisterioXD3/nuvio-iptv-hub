import {
  getCluster,
  getClusterSources,
  getEpisodeSources,
  getEpisodesForCluster,
  getItem,
  findClusterByExternalId,
  resolveClusterId,
} from './db.js';
import { parseMediaId } from './ids.js';
import { buildXtreamStreamUrl } from './xtream.js';
import { base64UrlEncode, hmac, safeEqual } from './util.js';

function listFor(config, listId) {
  return (config.lists || []).find((list) => list.id === listId) || null;
}

function playbackHeaders(config, list) {
  const headers = {};
  const ua = list?.userAgent || config.playback?.userAgent;
  const referer = list?.referer || config.playback?.referer || list?.url;
  if (ua) headers['User-Agent'] = ua;
  if (referer) headers.Referer = referer;
  return headers;
}

function qualityLabel(source) {
  const payload = source.payload || {};
  const bits = [];
  if (payload.rating_5based) bits.push(`${Number(payload.rating_5based).toFixed(1)}★`);
  if (source.container_ext) bits.push(String(source.container_ext).toUpperCase());
  if (payload.tv_archive) bits.push('ARCHIVO');
  return bits.join(' · ');
}

function movieTitle(source, cluster) {
  const raw = String(source.name || cluster?.title || 'Película').trim() || 'Película';
  const match = raw.match(/^(.*?)\s*\((\d{4})\)\s*$/);
  const title = (match ? match[1] : raw).trim() || 'Película';
  const year = match ? match[2] : (source.year || cluster?.year || null);
  return year ? `${title} (${year})` : title;
}

function sourceUrl({ config, list, source, kind, itemId, extension }) {
  if (source.direct_url) return source.direct_url;
  if (source.payload?.direct_source) return source.payload.direct_source;
  if (list.kind === 'm3u') return source.payload?.url || null;
  return buildXtreamStreamUrl(list, kind, itemId, extension);
}

function externalIdParts(type, rawId) {
  const id = decodeURIComponent(String(rawId || '')).trim();
  if (!id || !['movie', 'series'].includes(type)) return null;
  let base = id;
  let season = null;
  let episode = null;
  if (type === 'series') {
    const match = base.match(/^(.*?)(?::(\d+)):(\d+)$/);
    if (match) {
      base = match[1];
      season = Number(match[2]);
      episode = Number(match[3]);
    }
  }

  const imdbIds = [];
  const tmdbIds = [];
  if (/^tt\d+$/i.test(base)) {
    imdbIds.push(base, base.replace(/^tt/i, ''));
  } else if (/^tmdb(?::|_)(?:movie:|tv:)?\d+$/i.test(base)) {
    const numeric = base.match(/(\d+)$/)?.[1];
    if (numeric) tmdbIds.push(base, numeric);
  } else {
    return null;
  }
  return { imdbIds, tmdbIds, season, episode };
}

function resolveRequestedMedia({ token, type, id }) {
  const parsed = parseMediaId(id);
  if (parsed) return parsed;
  const external = externalIdParts(type, id);
  if (!external) return null;
  const clusterId = findClusterByExternalId(token, type, external);
  if (!clusterId) return null;
  if (type === 'series' && external.season != null && external.episode != null) {
    return { kind: 'episode', clusterId, season: external.season, episode: external.episode };
  }
  return { kind: type === 'movie' ? 'movie' : 'series', clusterId };
}

function proxySecret(config) {
  return config.playback?.proxySecret || config.playback?.apiSecret || 'nuvio-iptv';
}

export function makeProxyUrl({ baseUrl, token, config, targetUrl, headers }) {
  const secret = proxySecret(config);
  const data = base64UrlEncode(JSON.stringify({ u: targetUrl, h: headers || {} }));
  const signature = hmac(`${token}|${data}`, secret);
  return `${baseUrl}/p/${token}?d=${encodeURIComponent(data)}&s=${encodeURIComponent(signature)}`;
}

export function verifyProxyRequest({ token, data, signature, config }) {
  if (!data || !signature) return null;
  const secret = proxySecret(config);
  const expected = hmac(`${token}|${data}`, secret);
  if (!safeEqual(expected, signature)) return null;
  try {
    const decoded = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    const url = new URL(decoded.u);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    return { url: url.toString(), headers: decoded.h || {} };
  } catch {
    return null;
  }
}

function decorateStream({ url, baseUrl, token, config, list, headers, bingeGroup }) {
  const canProxy = config.playback?.proxy && !/\.m3u8(\?|$)/i.test(url);
  const finalUrl = canProxy ? makeProxyUrl({ baseUrl, token, config, targetUrl: url, headers }) : url;
  const behaviorHints = {
    bingeGroup,
    notWebReady: Boolean(Object.keys(headers).length || canProxy),
  };
  if (Object.keys(headers).length) {
    behaviorHints.proxyHeaders = { request: headers };
  }
  return { finalUrl, behaviorHints };
}

export function buildStreams({ token, type, id, config, baseUrl }) {
  const parsed = resolveRequestedMedia({ token, type, id });
  if (!parsed) return null;
  const streams = [];

  if (parsed.kind === 'live') {
    const list = listFor(config, parsed.listId);
    if (!list?.enabled) return { streams: [] };
    const item = getItem(token, list.id, 'live', parsed.itemId);
    if (!item) return { streams: [] };
    const headers = playbackHeaders(config, list);
    const url = sourceUrl({
      config,
      list,
      source: item,
      kind: 'live',
      itemId: item.item_id,
      extension: list.liveExt || 'm3u8',
    });
    if (!url) return { streams: [] };
    const { finalUrl, behaviorHints } = decorateStream({
      url,
      baseUrl,
      token,
      config,
      list,
      headers,
      bingeGroup: `xtp-live-${list.id}`,
    });
    streams.push({
      name: `${list.name}`,
      title: '🔴 EN DIRECTO',
      description: item.cat_name ? `${item.cat_name} · ${list.name}` : list.name,
      url: finalUrl,
      behaviorHints,
    });
    return { streams, cacheMaxAge: 60 };
  }

  if (parsed.kind === 'movie') {
    const cluster = getCluster(token, parsed.clusterId);
    if (!cluster) return { streams: [] };
    const sources = getClusterSources(token, parsed.clusterId);
    for (const source of sources) {
      const list = listFor(config, source.list_id);
      if (!list?.enabled || !list.catalogs?.movie) continue;
      const url = sourceUrl({
        config,
        list,
        source,
        kind: 'movie',
        itemId: source.item_id,
        extension: source.container_ext || 'mp4',
      });
      if (!url) continue;
      const headers = playbackHeaders(config, list);
      const { finalUrl, behaviorHints } = decorateStream({
        url,
        baseUrl,
        token,
        config,
        list,
        headers,
        bingeGroup: `xtp-movie-${cluster.id}`,
      });
      const quality = qualityLabel(source);
      streams.push({
        name: quality ? `${list.name} · ${quality}` : list.name,
        title: movieTitle(source, cluster),
        description: [quality, source.cat_name, list.name].filter(Boolean).join(' · '),
        url: finalUrl,
        behaviorHints,
      });
    }
    return { streams, cacheMaxAge: 120 };
  }

  if (parsed.kind === 'episode') {
    const cluster = getCluster(token, parsed.clusterId);
    if (!cluster) return { streams: [] };
    const episodes = getEpisodeSources(token, parsed.clusterId, parsed.season, parsed.episode);
    for (const episode of episodes) {
      const list = listFor(config, episode.list_id);
      if (!list?.enabled || !list.catalogs?.series) continue;
      const url = episode.direct_url || (list.kind === 'm3u'
        ? episode.direct_url
        : buildXtreamStreamUrl(list, 'series', episode.episode_id, episode.container_ext || 'mp4'));
      if (!url) continue;
      const headers = playbackHeaders(config, list);
      const { finalUrl, behaviorHints } = decorateStream({
        url,
        baseUrl,
        token,
        config,
        list,
        headers,
        bingeGroup: `xtp-series-${resolveClusterId(token, parsed.clusterId)}`,
      });
      const label = `S${String(parsed.season).padStart(2, '0')}E${String(parsed.episode).padStart(2, '0')}`;
      streams.push({
        name: list.name,
        title: `${label} · ${episode.title || cluster.title || 'Episodio'}`,
        description: [list.name, episode.air_date, episode.duration ? `${episode.duration}` : null].filter(Boolean).join(' · '),
        url: finalUrl,
        behaviorHints,
      });
    }
    return { streams, cacheMaxAge: 120 };
  }

  if (parsed.kind === 'series') {
    // Nuvio normally asks with an episode id from meta.videos, but this fallback
    // keeps the first episode playable for clients that press play on the show.
    const episodes = getEpisodesForCluster(token, parsed.clusterId);
    if (!episodes.length) return { streams: [] };
    return buildStreams({
      token,
      type,
      id: `xtp:se:${parsed.clusterId}:${episodes[0].season}:${episodes[0].episode}`,
      config,
      baseUrl,
    });
  }

  return { streams: [] };
}
