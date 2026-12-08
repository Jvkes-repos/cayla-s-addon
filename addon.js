const { addonBuilder, serveHTTP } = require('stremio-addon-sdk');

const manifest = {
  id: 'org.outlawed.streamaggregator',
  version: '1.0.0',
  name: 'Outlawed Aggregator',
  description: 'Aggregates movie and TV show streams from multiple sources.',
  resources: ['stream'],
  types: ['movie', 'series'],
  idPrefixes: ['tt'],
  catalogs: []
};

const builder = new addonBuilder(manifest);

/**
 * Helper to parse Stremio video IDs:
 * - Movie:  "tt1254207"         -> { imdbId: "tt1254207", season: null, episode: null }
 * - Series: "tt0944947:1:1"     -> { imdbId: "tt0944947", season: 1, episode: 1 }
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
 * Example stream source #1.
 * Replace with your real scraper, API, or Debrid/stream resolver.
 */
async function fetchFromSourceA({ type, imdbId, season, episode }) {
  // Demo stream for Big Buck Bunny (tt1254207)
  if (type === 'movie' && imdbId === 'tt1254207') {
    return [
      {
        name: 'Source A',
        title: '1080p MP4 Demo',
        url: 'http://distribution.bbb3d.renderfarming.net/video/mp4/bbb_sunflower_1080p_30fps_normal.mp4'
      }
    ];
  }

  // Example pattern for TV series episodes:
  if (type === 'series' && season && episode) {
    return [];
  }

  return [];
}

/**
 * Example stream source #2.
 */
async function fetchFromSourceB({ type, imdbId, season, episode }) {
  void type;
  void imdbId;
  void season;
  void episode;
  return [];
}

/**
 * Deduplicate streams by URL or infoHash so sources don't show identical duplicates.
 */
function deduplicateStreams(streams) {
  const seen = new Set();
  const unique = [];

  for (const stream of streams) {
    if (!stream || (!stream.url && !stream.infoHash)) continue;
    const key = stream.url ? `url:${stream.url}` : `hash:${stream.infoHash}:${stream.fileIdx ?? ''}`;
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
  const providers = [fetchFromSourceA, fetchFromSourceB];

  const results = await Promise.allSettled(
    providers.map((provider) => provider({ type, ...parsed }))
  );

  const combined = [];
  for (const result of results) {
    if (result.status === 'fulfilled' && Array.isArray(result.value)) {
      combined.push(...result.value);
    } else if (result.status === 'rejected') {
      console.error('Stream provider error:', result.reason);
    }
  }

  return {
    streams: deduplicateStreams(combined),
    cacheMaxAge: 3600,
    staleRevalidate: 14400,
    staleError: 86400
  };
});

const port = Number(process.env.PORT) || 7000;

serveHTTP(builder.getInterface(), {
  port,
  cacheMaxAge: 3600
});
