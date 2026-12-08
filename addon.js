const { addonBuilder, serveHTTP } = require('stremio-addon-sdk');

const manifest = {
  id: 'org.outlawed.streamaggregator',
  version: '1.0.0',
  name: 'Outlawed Aggregator',
  description: 'Aggregates movie and TV show streams from public sources.',
  resources: ['stream'],
  types: ['movie', 'series'],
  idPrefixes: ['tt'],
  catalogs: []
};

const builder = new addonBuilder(manifest);

// Request timeout in ms so slow or blocked upstream sources don't hang Stremio
const FETCH_TIMEOUT_MS = 8000;

/**
 * Parse Stremio video IDs:
 * - Movie:  "tt1254207"     -> { imdbId: "tt1254207", season: null, episode: null }
 * - Series: "tt0944947:1:1" -> { imdbId: "tt0944947", season: 1, episode: 1 }
 */
function parseMediaId(id) {
  const parts = String(id).split(':');
  return {
    imdbId: parts[0],
    season: parts[1] ? Number(parts[1]) : null,
    episode: parts[2] ? Number(parts[2]) : null
  };
}

/**
 * Fetch JSON with a timeout so unresponsive external hosts fail fast.
 */
async function fetchJsonWithTimeout(url, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'OutlawedStremioAddon/1.0'
      }
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${url}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Format bytes into a readable size label (e.g., "1.4 GB").
 */
function formatBytes(bytes) {
  const num = Number(bytes);
  if (!Number.isFinite(num) || num <= 0) return null;
  const gb = num / (1024 ** 3);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  const mb = num / (1024 ** 2);
  return `${Math.round(mb)} MB`;
}

/**
 * Source #1: Public YTS movie API (movies only, keyed by IMDb ID).
 * Returns torrent streams with infoHash and tracker sources for Stremio.
 */
async function fetchFromYts({ type, imdbId }) {
  if (type !== 'movie' || !imdbId) return [];

  const url = `https://yts.mx/api/v2/movie_details.json?imdb_id=${encodeURIComponent(imdbId)}`;
  const data = await fetchJsonWithTimeout(url);
  const movie = data && data.data && data.data.movie;
  const torrents = Array.isArray(movie && movie.torrents) ? movie.torrents : [];

  const trackers = [
    'udp://open.demonii.com:1337/announce',
    'udp://tracker.openbittorrent.com:80',
    'udp://tracker.opentrackr.org:1337/announce',
    'udp://glotorrents.pw:6969/announce'
  ];

  return torrents
    .filter((t) => t && t.hash)
    .map((t) => {
      const sizeText = formatBytes(t.size_bytes) || t.size || '';
      const meta = [t.quality, t.type, sizeText].filter(Boolean).join(' • ');
      const seedInfo = typeof t.seeds === 'number' ? ` | Seeds: ${t.seeds}` : '';

      return {
        name: `YTS ${t.quality || ''}`.trim(),
        title: `${movie.title || imdbId} (${movie.year || ''})
${meta}${seedInfo}`.trim(),
        infoHash: String(t.hash).toLowerCase(),
        sources: trackers.map((tr) => `tracker:${tr}`)
      };
    });
}

/**
 * Source #2: Add your own JSON endpoint or scraper here.
 * Return an array of Stremio stream objects: { name, title, url } or { name, title, infoHash }.
 */
async function fetchFromCustomSource({ type, imdbId, season, episode }) {
  void type;
  void imdbId;
  void season;
  void episode;
  return [];
}

/**
 * Remove duplicate streams by direct URL or torrent infoHash.
 */
function deduplicateStreams(streams) {
  const seen = new Set();
  const unique = [];

  for (const stream of streams) {
    if (!stream || (!stream.url && !stream.infoHash)) continue;
    const key = stream.url
      ? `url:${stream.url}`
      : `hash:${stream.infoHash.toLowerCase()}:${stream.fileIdx ?? ''}`;
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(stream);
    }
  }

  return unique;
}

builder.defineStreamHandler(async ({ type, id }) => {
  if (!['movie', 'series'].includes(type)) {
    return { streams: [] };
  }

  const parsed = parseMediaId(id);
  const providers = [fetchFromYts, fetchFromCustomSource];

  const results = await Promise.allSettled(
    providers.map((provider) => provider({ type, ...parsed }))
  );

  const combined = [];
  for (const result of results) {
    if (result.status === 'fulfilled' && Array.isArray(result.value)) {
      combined.push(...result.value);
    } else if (result.status === 'rejected') {
      console.error('Stream source error:', result.reason && result.reason.message ? result.reason.message : result.reason);
    }
  }

  return {
    streams: deduplicateStreams(combined),
    cacheMaxAge: 1800,
    staleRevalidate: 7200,
    staleError: 43200
  };
});

const port = Number(process.env.PORT) || 7000;

serveHTTP(builder.getInterface(), {
  port,
  cacheMaxAge: 1800
});
