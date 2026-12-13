export function movieId(clusterId) {
  return `xtp:mv:${clusterId}`;
}

export function seriesId(clusterId) {
  return `xtp:sv:${clusterId}`;
}

export function episodeId(clusterId, season, episode) {
  return `xtp:se:${clusterId}:${season}:${episode}`;
}

export function liveId(listId, itemId) {
  return `xtp:lv:${listId}:${encodeURIComponent(String(itemId))}`;
}

export function parseMediaId(value) {
  const id = String(value || '');
  let match = /^xtp:mv:(\d+)$/.exec(id);
  if (match) return { kind: 'movie', clusterId: Number(match[1]) };
  match = /^xtp:sv:(\d+)$/.exec(id);
  if (match) return { kind: 'series', clusterId: Number(match[1]) };
  // Nuvio asks for episodes as `{metaId}:{season}:{episode}`.
  match = /^xtp:sv:(\d+):(\d+):(\d+)$/.exec(id);
  if (match) {
    return {
      kind: 'episode',
      clusterId: Number(match[1]),
      season: Number(match[2]),
      episode: Number(match[3]),
    };
  }
  match = /^xtp:se:(\d+):(\d+):(\d+)$/.exec(id);
  if (match) {
    return {
      kind: 'episode',
      clusterId: Number(match[1]),
      season: Number(match[2]),
      episode: Number(match[3]),
    };
  }
  match = /^xtp:lv:(l[a-zA-Z0-9]+):(.+)$/.exec(id);
  if (match) return { kind: 'live', listId: match[1], itemId: decodeURIComponent(match[2]) };
  return null;
}
