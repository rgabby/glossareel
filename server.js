'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const {
  DEFAULT_ROTATION_INTERVAL_MS,
  DEFAULT_MIN_WORDS,
  DEFAULT_MAX_WORDS,
  DEFAULT_USER_AGENT,
  cleanWiktionaryHtml,
  createRotationManager
} = require('./lib/word-rotation');

const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const DICTIONARY_WORDS_PATH = path.join(PUBLIC_DIR, 'data', 'wiktionary-words.json');
const SONG_WORDS_PATH = path.join(PUBLIC_DIR, 'data', 'song-words.json');
const SONG_RESERVE_PATH = path.join(__dirname, 'data', 'song-words-reserve.json');
const WIKTIONARY_USER_AGENT = process.env.WIKTIONARY_USER_AGENT || DEFAULT_USER_AGENT;
const MAX_WIKTIONARY_CACHE_SIZE = 1200;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.woff2': 'font/woff2'
};

function readJsonArraySafe(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const WORD_POOLS = {
  dictionary: JSON.parse(fs.readFileSync(DICTIONARY_WORDS_PATH, 'utf8')),
  songs: JSON.parse(fs.readFileSync(SONG_WORDS_PATH, 'utf8'))
};

const SONG_RESERVE_POOL = readJsonArraySafe(SONG_RESERVE_PATH);

const wiktionaryCache = new Map();

function setCachedDefinition(word, value) {
  if (wiktionaryCache.has(word)) {
    wiktionaryCache.delete(word);
  } else if (wiktionaryCache.size >= MAX_WIKTIONARY_CACHE_SIZE) {
    const oldestKey = wiktionaryCache.keys().next().value;
    if (oldestKey !== undefined) {
      wiktionaryCache.delete(oldestKey);
    }
  }
  wiktionaryCache.set(word, value);
}

function parsePositiveInt(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

const rotationEnabled = process.env.ROTATION_ENABLED !== '0' && process.env.ROTATION_ENABLED !== 'false';
const rotationManager = createRotationManager({
  pools: WORD_POOLS,
  songReserve: SONG_RESERVE_POOL,
  wiktionaryCache,
  enabled: rotationEnabled,
  offlineOnly: process.env.OFFLINE_ONLY === '1',
  intervalMs: parsePositiveInt(process.env.ROTATION_INTERVAL_MS, DEFAULT_ROTATION_INTERVAL_MS),
  minWords: parsePositiveInt(process.env.ROTATION_MIN_WORDS, DEFAULT_MIN_WORDS),
  maxWords: parsePositiveInt(process.env.ROTATION_MAX_WORDS, DEFAULT_MAX_WORDS),
  rotateOnStartup: process.env.ROTATE_ON_STARTUP === '1',
  userAgent: WIKTIONARY_USER_AGENT
});

function wiktionaryUrl(word) {
  return `https://en.wiktionary.org/wiki/${encodeURIComponent(word)}#English`;
}

/**
 * Picks a cryptographically random word entry from the requested mode pool,
 * avoiding an immediate repeat.
 */
function pickRandomLocalEntry(mode, excludeWord) {
  const poolKey = mode === 'songs' ? 'songs' : 'dictionary';
  const pool = WORD_POOLS[poolKey];
  const normalizedExclude = typeof excludeWord === 'string' ? excludeWord.trim().toLowerCase() : '';

  if (pool.length === 1) {
    return { entry: pool[0], mode: poolKey };
  }

  let candidate = pool[crypto.randomInt(pool.length)];
  for (let attempt = 0; attempt < 6 && candidate.word === normalizedExclude; attempt += 1) {
    candidate = pool[crypto.randomInt(pool.length)];
  }
  return { entry: candidate, mode: poolKey };
}

/**
 * Enriches a selected word with a live definition from the free public Wiktionary REST API
 * (no API key required), gracefully falling back to the bundled offline entry when unavailable.
 */
async function enrichFromWiktionaryApi(baseEntry, mode) {
  const fallback = {
    ...baseEntry,
    mode,
    url: wiktionaryUrl(baseEntry.word),
    source: 'bundled'
  };

  if (process.env.OFFLINE_ONLY === '1') {
    return fallback;
  }

  const cached = wiktionaryCache.get(baseEntry.word);
  if (cached) {
    return {
      ...baseEntry,
      ...cached,
      mode,
      url: wiktionaryUrl(baseEntry.word),
      source: 'wiktionary-api'
    };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1500);

  try {
    const endpoint = `https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(baseEntry.word)}`;
    const response = await fetch(endpoint, {
      signal: controller.signal,
      headers: {
        'Accept': 'application/json',
        'User-Agent': WIKTIONARY_USER_AGENT
      }
    });

    if (!response.ok) {
      throw new Error(`Wiktionary API returned ${response.status}`);
    }

    const payload = await response.json();
    const enEntries = Array.isArray(payload && payload.en) ? payload.en : [];
    let pickedPos = baseEntry.partOfSpeech;
    let pickedDef = '';

    for (const section of enEntries) {
      const defs = Array.isArray(section && section.definitions) ? section.definitions : [];
      for (const item of defs) {
        const cleaned = cleanWiktionaryHtml(item && item.definition);
        if (cleaned && cleaned.length >= 12 && cleaned.length <= 220) {
          pickedDef = cleaned;
          if (typeof section.partOfSpeech === 'string' && section.partOfSpeech.trim()) {
            pickedPos = section.partOfSpeech.trim().toLowerCase();
          }
          break;
        }
      }
      if (pickedDef) break;
    }

    if (!pickedDef) {
      return fallback;
    }

    const liveFields = {
      partOfSpeech: pickedPos,
      definition: pickedDef
    };

    setCachedDefinition(baseEntry.word, liveFields);

    return {
      ...baseEntry,
      ...liveFields,
      mode,
      url: wiktionaryUrl(baseEntry.word),
      source: 'wiktionary-api'
    };
  } catch {
    return fallback;
  } finally {
    clearTimeout(timeout);
  }
}

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(payload);
}

function serveStaticFile(req, res, pathname) {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(safePath);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  const resolvedPath = path.resolve(PUBLIC_DIR, `.${decodedPath}`);
  if (!resolvedPath.startsWith(PUBLIC_DIR + path.sep) && resolvedPath !== PUBLIC_DIR) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.stat(resolvedPath, (statErr, stats) => {
    if (statErr || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(resolvedPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const cacheControl = ext === '.html' || ext === '.js' || ext === '.css'
      ? 'no-cache'
      : 'public, max-age=86400';

    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff'
    });

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    const stream = fs.createReadStream(resolvedPath);
    stream.on('error', () => {
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      }
      res.end('Internal Server Error');
    });
    stream.pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const method = req.method || 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  if (url.pathname === '/api/health') {
    sendJson(res, 200, {
      status: 'ok',
      dictionary: 'wiktionary',
      wordCounts: {
        dictionary: WORD_POOLS.dictionary.length,
        songs: WORD_POOLS.songs.length
      },
      rotation: rotationManager.getStatus()
    });
    return;
  }

  if (url.pathname === '/api/word') {
    rotationManager.maybeRotateIfDue();
    const mode = url.searchParams.get('mode') || 'dictionary';
    const exclude = url.searchParams.get('exclude') || '';
    const { entry, mode: resolvedMode } = pickRandomLocalEntry(mode, exclude);
    const enriched = await enrichFromWiktionaryApi(entry, resolvedMode);
    sendJson(res, 200, enriched);
    return;
  }

  serveStaticFile(req, res, url.pathname);
});

server.on('close', () => {
  rotationManager.stop();
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    rotationManager.start();
    console.log(`Glossareel listening on http://localhost:${PORT}`);
  });
}

module.exports = { server, rotationManager, WORD_POOLS, SONG_RESERVE_POOL };
