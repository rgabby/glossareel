'use strict';

const crypto = require('node:crypto');

const DEFAULT_ROTATION_INTERVAL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MIN_WORDS = 10;
const DEFAULT_MAX_WORDS = 25;
const DEFAULT_USER_AGENT = 'Glossareel/1.0 (https://github.com/rgabby/glossareel)';
const DEFAULT_REQUEST_DELAY_MS = 450;
const DEFAULT_REQUEST_TIMEOUT_MS = 4000;
const MAX_RETRY_AFTER_MS = 15000;

const ALLOWED_PARTS_OF_SPEECH = new Set(['noun', 'verb', 'adjective', 'adverb']);

// High-yield starting bigrams for querying Wiktionary's English IPA category.
const ENGLISH_PREFIXES = [
  'ab', 'ac', 'ad', 'al', 'am', 'an', 'ap', 'ar', 'as', 'au',
  'ba', 'be', 'bl', 'bo', 'br', 'bu', 'ca', 'ch', 'ci', 'cl',
  'co', 'cr', 'cu', 'da', 'de', 'di', 'do', 'dr', 'du', 'el',
  'em', 'en', 'ep', 'eq', 'ev', 'ex', 'fa', 'fe', 'fi', 'fl',
  'fo', 'fr', 'ga', 'ge', 'gl', 'gr', 'gu', 'ha', 'he', 'hi',
  'ho', 'hu', 'im', 'in', 'ir', 'ja', 'jo', 'ju', 'ke', 'ki',
  'la', 'le', 'li', 'lo', 'lu', 'ma', 'me', 'mi', 'mo', 'mu',
  'na', 'ne', 'no', 'ob', 'oc', 'op', 'or', 'pa', 'pe', 'ph',
  'pi', 'pl', 'po', 'pr', 'pu', 'qu', 'ra', 're', 'ri', 'ro',
  'ru', 'sa', 'sc', 'se', 'sh', 'si', 'sk', 'sl', 'sm', 'sn',
  'so', 'sp', 'st', 'su', 'sw', 'sy', 'ta', 'te', 'th', 'ti',
  'to', 'tr', 'tu', 'un', 'va', 've', 'vi', 'vo', 'wa', 'we',
  'wh', 'wi', 'wo', 'ze'
];

// Reject non-lemma form-of pages and entries marked vulgar, offensive, or obsolete.
const DISALLOWED_WIKITEXT_PATTERN = new RegExp(
  [
    '\\{\\{\\s*(?:plural of|inflection of|alternative spelling of|alternative form of|misspelling of|obsolete spelling of|obsolete form of|archaic spelling of|archaic form of|past participle of|present participle of|en-past of|en-third-person singular of|en-ing form of|en-comparative of|en-superlative of|eye dialect of|dated form of)\\s*\\|\\s*en\\b',
    '\\{\\{\\s*(?:lb|label|tlb)\\s*\\|\\s*en\\b[^}]*\\b(?:vulgar|offensive|derogatory|pejorative|ethnic slur|slur|profanity|taboo|obsolete|archaic|rare|eye dialect|misspelling|nonstandard)\\b'
  ].join('|'),
  'i'
);

const DISALLOWED_DEFINITION_PREFIX = /^(?:(?:\((?:obsolete|archaic|rare|vulgar|offensive|derogatory|pejorative|slur|dated|nonstandard|slang|historical|eye dialect)[^)]*\)\s*)|(?:plural|simple past|past participle|present participle|third-person singular|comparative|superlative|alternative spelling|alternative form|obsolete spelling|obsolete form|archaic spelling|archaic form|misspelling|inflection|eye dialect|clipping|initialism|abbreviation)\s+(?:of|form of)\b)/i;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Strips HTML markup and decodes common HTML entities returned by Wiktionary's REST API.
 */
function cleanWiktionaryHtml(html) {
  if (typeof html !== 'string') return '';
  const text = html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .trim();

  if (!text) return '';
  return text.charAt(0).toUpperCase() + text.slice(1) + (/[.!?]$/.test(text) ? '' : '.');
}

function defaultRandomInt(min, maxExclusive) {
  return crypto.randomInt(min, maxExclusive);
}

function randomIntInclusive(min, max, randomIntImpl = defaultRandomInt) {
  const lo = Math.max(0, Math.floor(min));
  const hi = Math.max(lo, Math.floor(max));
  if (lo === hi) return lo;
  return randomIntImpl(lo, hi + 1);
}

function sampleDistinctIndices(length, count, randomIntImpl = defaultRandomInt) {
  const n = Math.min(Math.max(0, count), length);
  if (n === 0) return [];
  const indices = Array.from({ length }, (_, idx) => idx);
  for (let i = 0; i < n; i += 1) {
    const swapIdx = randomIntImpl(i, length);
    const tmp = indices[i];
    indices[i] = indices[swapIdx];
    indices[swapIdx] = tmp;
  }
  return indices.slice(0, n);
}

function shuffleArray(items, randomIntImpl = defaultRandomInt) {
  const copy = items.slice();
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = randomIntImpl(0, i + 1);
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

/**
 * Extracts the ==English== section from raw Wiktionary wikitext.
 */
function extractEnglishSection(wikitext) {
  if (typeof wikitext !== 'string' || !wikitext) return '';
  const startMatch = /^==\s*English\s*==\s*$/m.exec(wikitext);
  if (!startMatch) return '';
  const startIdx = startMatch.index + startMatch[0].length;
  const remainder = wikitext.slice(startIdx);
  const nextLangMatch = /^==[^=\n][^=\n]*==\s*$/m.exec(remainder);
  return nextLangMatch ? remainder.slice(0, nextLangMatch.index) : remainder;
}

/**
 * Extracts IPA pronunciation and hyphenated syllables from an English Wiktionary section,
 * and rejects entries flagged as offensive, obsolete, or inflection-only forms.
 */
function extractPronunciationAndSyllables(englishSection, word) {
  if (!englishSection || DISALLOWED_WIKITEXT_PATTERN.test(englishSection)) {
    return { rejected: true, pronunciation: '', syllables: word };
  }

  let pronunciation = '';
  const ipaMatches = englishSection.matchAll(/\{\{\s*IPA\s*\|\s*en\s*\|([^}]+)\}\}/gi);
  for (const match of ipaMatches) {
    const rawParams = match[1].split('|');
    for (const part of rawParams) {
      const cleaned = part.replace(/<[^>]+>/g, '').trim();
      if (!cleaned || cleaned.includes('=')) continue;
      if (/^\/[^/]+\/$/.test(cleaned) || /^\[[^\]]+\]$/.test(cleaned)) {
        pronunciation = cleaned;
        break;
      }
    }
    if (pronunciation) break;
  }

  let syllables = word;
  const hyphMatch = /\{\{\s*(?:hyphenation|hyph)\s*\|\s*en\s*\|([^}]+)\}\}/i.exec(englishSection);
  if (hyphMatch) {
    const parts = [];
    for (const rawPart of hyphMatch[1].split('|')) {
      const trimmed = rawPart.trim();
      if (!trimmed) {
        // Double pipe separates alternative hyphenations; stop after the primary one.
        if (parts.length > 0) break;
        continue;
      }
      if (trimmed.includes('=')) continue;
      parts.push(trimmed);
    }
    if (parts.length > 0 && parts.join('').toLowerCase() === word.toLowerCase()) {
      syllables = parts.join('·');
    }
  }

  return { rejected: false, pronunciation, syllables };
}

/**
 * Selects a clean, family-friendly English definition and part of speech
 * from Wiktionary's /api/rest_v1/page/definition/<word> JSON payload.
 */
function pickDefinitionFromRestPayload(payload) {
  const enEntries = Array.isArray(payload && payload.en) ? payload.en : [];
  for (const section of enEntries) {
    const pos = typeof section?.partOfSpeech === 'string'
      ? section.partOfSpeech.trim().toLowerCase()
      : '';
    if (!ALLOWED_PARTS_OF_SPEECH.has(pos)) continue;

    const defs = Array.isArray(section && section.definitions) ? section.definitions : [];
    for (const item of defs) {
      const cleaned = cleanWiktionaryHtml(item && item.definition);
      if (!cleaned || cleaned.length < 12 || cleaned.length > 220) continue;
      if (DISALLOWED_DEFINITION_PREFIX.test(cleaned)) continue;
      return { partOfSpeech: pos, definition: cleaned };
    }
  }
  return null;
}

function parseRetryAfterMs(headerValue) {
  if (!headerValue) return 5000;
  const seconds = Number(headerValue);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  const targetTime = Date.parse(headerValue);
  if (Number.isFinite(targetTime)) {
    return Math.max(0, targetTime - Date.now());
  }
  return 5000;
}

/**
 * Executes a single polite HTTP JSON request with timeout, compliant User-Agent,
 * and automatic Retry-After backoff on HTTP 429.
 */
async function fetchWiktionaryJson(url, { fetchImpl, userAgent, timeoutMs, sleepImpl }) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetchImpl(url, {
        signal: controller.signal,
        headers: {
          'Accept': 'application/json',
          'User-Agent': userAgent
        }
      });
    } finally {
      clearTimeout(timer);
    }

    if (response.status === 429) {
      const retryMs = parseRetryAfterMs(response.headers?.get?.('retry-after'));
      if (attempt === 0 && retryMs <= MAX_RETRY_AFTER_MS) {
        await sleepImpl(Math.max(1000, retryMs));
        continue;
      }
      return { ok: false, status: 429, rateLimited: true, data: null };
    }

    if (!response.ok) {
      return { ok: false, status: response.status, rateLimited: false, data: null };
    }

    const data = await response.json();
    return { ok: true, status: response.status, rateLimited: false, data };
  }

  return { ok: false, status: 429, rateLimited: true, data: null };
}

/**
 * Fetches `count` fresh, validated English dictionary words from Wiktionary using
 * batched Action API queries plus sequentially throttled REST definition lookups.
 */
async function fetchFreshWiktionaryWords({
  count,
  existingWords,
  fetchImpl = fetch,
  userAgent = DEFAULT_USER_AGENT,
  requestDelayMs = DEFAULT_REQUEST_DELAY_MS,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  sleepImpl = sleep,
  randomIntImpl = defaultRandomInt
}) {
  const targetCount = Math.max(0, Math.floor(count));
  if (targetCount === 0) {
    return { words: [], apiRequests: 0, rateLimited: false };
  }

  const excluded = new Set(Array.from(existingWords, (w) => String(w).toLowerCase()));
  const prefixIndices = sampleDistinctIndices(ENGLISH_PREFIXES.length, 4, randomIntImpl);
  const candidateTitles = [];
  const seenCandidates = new Set();
  let apiRequests = 0;
  let rateLimited = false;

  const pauseIfNeeded = async () => {
    if (requestDelayMs > 0 && apiRequests > 0) {
      await sleepImpl(requestDelayMs);
    }
  };

  // Step 1: Discover candidate English IPA lemmas via batched categorymembers queries (up to 4 calls).
  for (const idx of prefixIndices) {
    const prefix = ENGLISH_PREFIXES[idx];
    const params = new URLSearchParams({
      action: 'query',
      list: 'categorymembers',
      cmtitle: 'Category:English_terms_with_IPA_pronunciation',
      cmtype: 'page',
      cmnamespace: '0',
      cmsort: 'sortkey',
      cmstartsortkeyprefix: prefix,
      cmlimit: '50',
      format: 'json',
      formatversion: '2'
    });
    const url = `https://en.wiktionary.org/w/api.php?${params.toString()}`;

    await pauseIfNeeded();
    apiRequests += 1;
    let result;
    try {
      result = await fetchWiktionaryJson(url, {
        fetchImpl,
        userAgent,
        timeoutMs: requestTimeoutMs,
        sleepImpl
      });
    } catch {
      continue;
    }

    if (result.rateLimited) {
      rateLimited = true;
      break;
    }
    if (!result.ok) continue;

    const members = result.data?.query?.categorymembers;
    if (!Array.isArray(members)) continue;

    for (const member of members) {
      const title = typeof member?.title === 'string' ? member.title.trim() : '';
      if (!/^[a-z]{4,12}$/.test(title)) continue;
      if (excluded.has(title) || seenCandidates.has(title)) continue;
      seenCandidates.add(title);
      candidateTitles.push(title);
    }
  }

  if (rateLimited || candidateTitles.length === 0) {
    return { words: [], apiRequests, rateLimited };
  }

  // Step 2: Inspect wikitext in batches of 25 (max 2 calls) to filter lemmas and extract IPA + syllables.
  const shuffledCandidates = shuffleArray(candidateTitles, randomIntImpl);
  const maxInspect = Math.min(shuffledCandidates.length, Math.max(targetCount * 2, 50));
  const vettedCandidates = [];

  for (let offset = 0; offset < maxInspect; offset += 25) {
    const batch = shuffledCandidates.slice(offset, offset + 25);
    const params = new URLSearchParams({
      action: 'query',
      prop: 'revisions',
      rvprop: 'content',
      rvslots: 'main',
      titles: batch.join('|'),
      format: 'json',
      formatversion: '2'
    });
    const url = `https://en.wiktionary.org/w/api.php?${params.toString()}`;

    await pauseIfNeeded();
    apiRequests += 1;
    let result;
    try {
      result = await fetchWiktionaryJson(url, {
        fetchImpl,
        userAgent,
        timeoutMs: requestTimeoutMs,
        sleepImpl
      });
    } catch {
      continue;
    }

    if (result.rateLimited) {
      rateLimited = true;
      break;
    }
    if (!result.ok) continue;

    const pages = result.data?.query?.pages;
    if (!Array.isArray(pages)) continue;

    for (const page of pages) {
      const title = typeof page?.title === 'string' ? page.title.trim() : '';
      if (!/^[a-z]{4,12}$/.test(title) || excluded.has(title)) continue;
      const content = page?.revisions?.[0]?.slots?.main?.content || page?.revisions?.[0]?.content || '';
      const englishSection = extractEnglishSection(content);
      const parsed = extractPronunciationAndSyllables(englishSection, title);
      if (parsed.rejected) continue;
      vettedCandidates.push({
        word: title,
        syllables: parsed.syllables || title,
        pronunciation: parsed.pronunciation || ''
      });
    }
  }

  if (rateLimited || vettedCandidates.length === 0) {
    return { words: [], apiRequests, rateLimited };
  }

  // Step 3: Fetch structured definitions sequentially via Wiktionary's REST API until targetCount is reached.
  const freshWords = [];
  const maxRestChecks = Math.min(vettedCandidates.length, Math.max(targetCount * 2 + 10, 40));

  for (let i = 0; i < maxRestChecks && freshWords.length < targetCount; i += 1) {
    const candidate = vettedCandidates[i];
    const url = `https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(candidate.word)}`;

    await pauseIfNeeded();
    apiRequests += 1;
    let result;
    try {
      result = await fetchWiktionaryJson(url, {
        fetchImpl,
        userAgent,
        timeoutMs: requestTimeoutMs,
        sleepImpl
      });
    } catch {
      continue;
    }

    if (result.rateLimited) {
      rateLimited = true;
      break;
    }
    if (!result.ok) continue;

    const defInfo = pickDefinitionFromRestPayload(result.data);
    if (!defInfo) continue;

    excluded.add(candidate.word);
    freshWords.push({
      word: candidate.word,
      syllables: candidate.syllables,
      pronunciation: candidate.pronunciation,
      partOfSpeech: defInfo.partOfSpeech,
      definition: defInfo.definition
    });
  }

  return { words: freshWords, apiRequests, rateLimited };
}

/**
 * Manages automatic 24-hour rotation of 10-25 random words in both pools:
 * - Regular mode (`dictionary`): replaces random words with fresh Wiktionary entries
 * - Lyric mode (`songs`): swaps random words with a curated reserve bank
 */
function createRotationManager({
  pools,
  songReserve = [],
  wiktionaryCache = null,
  maxCacheSize = 1200,
  enabled = true,
  offlineOnly = false,
  intervalMs = DEFAULT_ROTATION_INTERVAL_MS,
  minWords = DEFAULT_MIN_WORDS,
  maxWords = DEFAULT_MAX_WORDS,
  rotateOnStartup = false,
  userAgent = DEFAULT_USER_AGENT,
  requestDelayMs = DEFAULT_REQUEST_DELAY_MS,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  fetchImpl = fetch,
  sleepImpl = sleep,
  randomIntImpl = defaultRandomInt,
  nowImpl = () => Date.now(),
  logger = console
}) {
  const safeMin = Math.max(1, Math.floor(minWords));
  const safeMax = Math.max(safeMin, Math.floor(maxWords));
  const safeIntervalMs = Math.max(1000, Math.floor(intervalMs));

  let timer = null;
  let inFlightPromise = null;
  let lastRotatedAt = null;
  let nextRotationAt = enabled ? nowImpl() + safeIntervalMs : null;
  let rotationCount = 0;
  let lastResult = null;

  function rotateSongs(targetCount) {
    const active = pools.songs;
    const swapCount = Math.min(targetCount, active.length, songReserve.length);
    if (swapCount <= 0) {
      return { replacedCount: 0, requestedCount: targetCount, skippedReason: 'reserve-empty' };
    }

    const activeIndices = sampleDistinctIndices(active.length, swapCount, randomIntImpl);
    const reserveIndices = sampleDistinctIndices(songReserve.length, swapCount, randomIntImpl);
    const addedWords = [];
    const removedWords = [];

    for (let i = 0; i < swapCount; i += 1) {
      const aIdx = activeIndices[i];
      const rIdx = reserveIndices[i];
      const outgoing = active[aIdx];
      const incoming = songReserve[rIdx];
      active[aIdx] = incoming;
      songReserve[rIdx] = outgoing;
      removedWords.push(outgoing.word);
      addedWords.push(incoming.word);
    }

    return {
      replacedCount: swapCount,
      requestedCount: targetCount,
      addedWords,
      removedWords
    };
  }

  async function rotateDictionary(targetCount) {
    if (offlineOnly) {
      return {
        replacedCount: 0,
        requestedCount: targetCount,
        apiRequests: 0,
        rateLimited: false,
        skippedReason: 'offline-only'
      };
    }

    const active = pools.dictionary;
    const existingWords = new Set(active.map((entry) => entry.word));
    const { words: freshWords, apiRequests, rateLimited } = await fetchFreshWiktionaryWords({
      count: targetCount,
      existingWords,
      fetchImpl,
      userAgent,
      requestDelayMs,
      requestTimeoutMs,
      sleepImpl,
      randomIntImpl
    });

    const swapCount = Math.min(freshWords.length, active.length);
    if (swapCount <= 0) {
      return {
        replacedCount: 0,
        requestedCount: targetCount,
        apiRequests,
        rateLimited,
        skippedReason: rateLimited ? 'rate-limited' : 'no-candidates'
      };
    }

    const replaceIndices = sampleDistinctIndices(active.length, swapCount, randomIntImpl);
    const addedWords = [];
    const removedWords = [];

    for (let i = 0; i < swapCount; i += 1) {
      const idx = replaceIndices[i];
      const outgoing = active[idx];
      const incoming = freshWords[i];
      active[idx] = incoming;
      removedWords.push(outgoing.word);
      addedWords.push(incoming.word);

      if (wiktionaryCache) {
        wiktionaryCache.delete(outgoing.word);
        if (wiktionaryCache.size >= maxCacheSize) {
          const oldestKey = wiktionaryCache.keys().next().value;
          if (oldestKey !== undefined) {
            wiktionaryCache.delete(oldestKey);
          }
        }
        wiktionaryCache.set(incoming.word, {
          partOfSpeech: incoming.partOfSpeech,
          definition: incoming.definition
        });
      }
    }

    return {
      replacedCount: swapCount,
      requestedCount: targetCount,
      addedWords,
      removedWords,
      apiRequests,
      rateLimited
    };
  }

  async function rotateNow(reason = 'manual') {
    if (inFlightPromise) {
      return inFlightPromise;
    }

    inFlightPromise = (async () => {
      const startedAt = nowImpl();
      const dictTarget = randomIntInclusive(safeMin, safeMax, randomIntImpl);
      const songTarget = randomIntInclusive(safeMin, safeMax, randomIntImpl);

      const songsResult = rotateSongs(songTarget);
      let dictionaryResult;
      try {
        dictionaryResult = await rotateDictionary(dictTarget);
      } catch (err) {
        dictionaryResult = {
          replacedCount: 0,
          requestedCount: dictTarget,
          apiRequests: 0,
          rateLimited: false,
          skippedReason: err?.message || 'error'
        };
      }

      const completedAt = nowImpl();
      lastRotatedAt = completedAt;
      nextRotationAt = enabled ? completedAt + safeIntervalMs : null;
      rotationCount += 1;
      lastResult = {
        reason,
        startedAt: new Date(startedAt).toISOString(),
        completedAt: new Date(completedAt).toISOString(),
        dictionary: {
          replacedCount: dictionaryResult.replacedCount,
          requestedCount: dictionaryResult.requestedCount,
          apiRequests: dictionaryResult.apiRequests,
          rateLimited: dictionaryResult.rateLimited,
          ...(dictionaryResult.skippedReason ? { skippedReason: dictionaryResult.skippedReason } : {})
        },
        songs: {
          replacedCount: songsResult.replacedCount,
          requestedCount: songsResult.requestedCount,
          ...(songsResult.skippedReason ? { skippedReason: songsResult.skippedReason } : {})
        }
      };

      if (logger && typeof logger.log === 'function') {
        logger.log(
          `[glossareel] Daily word rotation (${reason}): ` +
          `dictionary=${dictionaryResult.replacedCount}/${dictTarget} (apiCalls=${dictionaryResult.apiRequests}), ` +
          `songs=${songsResult.replacedCount}/${songTarget}`
        );
      }

      return {
        ...lastResult,
        dictionaryAdded: dictionaryResult.addedWords || [],
        dictionaryRemoved: dictionaryResult.removedWords || [],
        songsAdded: songsResult.addedWords || [],
        songsRemoved: songsResult.removedWords || []
      };
    })().finally(() => {
      inFlightPromise = null;
    });

    return inFlightPromise;
  }

  function maybeRotateIfDue() {
    if (!enabled || inFlightPromise || nextRotationAt === null) {
      return false;
    }
    if (nowImpl() >= nextRotationAt) {
      rotateNow('overdue').catch(() => {});
      return true;
    }
    return false;
  }

  function start() {
    if (!enabled) return;
    if (timer) return;

    nextRotationAt = nowImpl() + safeIntervalMs;

    if (rotateOnStartup) {
      rotateNow('startup').catch(() => {});
    }

    // Wake up hourly (or every interval if shorter) to guard against timer drift/throttling.
    const checkPeriodMs = Math.min(safeIntervalMs, 60 * 60 * 1000);
    timer = setInterval(() => {
      if (!inFlightPromise && nextRotationAt !== null && nowImpl() >= nextRotationAt) {
        rotateNow('scheduled').catch(() => {});
      }
    }, checkPeriodMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function getStatus() {
    return {
      enabled,
      offlineOnly,
      intervalHours: Number((safeIntervalMs / (60 * 60 * 1000)).toFixed(2)),
      minWords: safeMin,
      maxWords: safeMax,
      inProgress: Boolean(inFlightPromise),
      rotationCount,
      songReserveCount: songReserve.length,
      lastRotatedAt: lastRotatedAt ? new Date(lastRotatedAt).toISOString() : null,
      nextRotationAt: nextRotationAt ? new Date(nextRotationAt).toISOString() : null,
      lastResult
    };
  }

  return {
    start,
    stop,
    rotateNow,
    rotateSongs,
    rotateDictionary,
    maybeRotateIfDue,
    getStatus
  };
}

module.exports = {
  DEFAULT_ROTATION_INTERVAL_MS,
  DEFAULT_MIN_WORDS,
  DEFAULT_MAX_WORDS,
  DEFAULT_USER_AGENT,
  DEFAULT_REQUEST_DELAY_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  cleanWiktionaryHtml,
  extractEnglishSection,
  extractPronunciationAndSyllables,
  pickDefinitionFromRestPayload,
  parseRetryAfterMs,
  fetchFreshWiktionaryWords,
  createRotationManager
};
