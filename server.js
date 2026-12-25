'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';
const PUBLIC_DIR = path.join(__dirname, 'public');
const DICTIONARY_WORDS_PATH = path.join(PUBLIC_DIR, 'data', 'wiktionary-words.json');
const DICTIONARY_RESERVE_PATH = path.join(PUBLIC_DIR, 'data', 'wiktionary-words-reserve.json');
const SONG_WORDS_PATH = path.join(PUBLIC_DIR, 'data', 'song-words.json');
const SONG_RESERVE_PATH = path.join(PUBLIC_DIR, 'data', 'song-words-reserve.json');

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
  dictionary: readJsonArraySafe(DICTIONARY_WORDS_PATH),
  songs: readJsonArraySafe(SONG_WORDS_PATH)
};

const RESERVE_POOLS = {
  dictionary: readJsonArraySafe(DICTIONARY_RESERVE_PATH),
  songs: readJsonArraySafe(SONG_RESERVE_PATH)
};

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

const server = http.createServer((req, res) => {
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
      architecture: 'on-device-shuffled-queue',
      wordCounts: {
        dictionary: WORD_POOLS.dictionary.length,
        songs: WORD_POOLS.songs.length
      },
      reserveCounts: {
        dictionary: RESERVE_POOLS.dictionary.length,
        songs: RESERVE_POOLS.songs.length
      }
    });
    return;
  }

  if (url.pathname === '/api/word') {
    const mode = url.searchParams.get('mode') || 'dictionary';
    const exclude = url.searchParams.get('exclude') || '';
    const { entry, mode: resolvedMode } = pickRandomLocalEntry(mode, exclude);
    sendJson(res, 200, {
      ...entry,
      mode: resolvedMode,
      url: wiktionaryUrl(entry.word),
      source: 'bundled'
    });
    return;
  }

  serveStaticFile(req, res, url.pathname);
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`Glossareel listening on http://localhost:${PORT}`);
  });
}

module.exports = { server, WORD_POOLS, RESERVE_POOLS };
