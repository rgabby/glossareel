'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  DEFAULT_USER_AGENT,
  extractEnglishSection,
  extractPronunciationAndSyllables,
  pickDefinitionFromRestPayload,
  parseRetryAfterMs,
  fetchFreshWiktionaryWords,
  createRotationManager
} = require('../lib/word-rotation');

const ROOT_DIR = path.join(__dirname, '..');
const DICT_WORDS = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'public/data/wiktionary-words.json'), 'utf8'));
const SONG_WORDS = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'public/data/song-words.json'), 'utf8'));
const SONG_RESERVE = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'data/song-words-reserve.json'), 'utf8'));

test('Both active pools contain 350 valid unique words and Lyric reserve is disjoint', () => {
  assert.equal(DICT_WORDS.length, 350, 'Expected 350 Regular mode words');
  assert.equal(SONG_WORDS.length, 350, 'Expected 350 Lyric mode words');
  assert.ok(SONG_RESERVE.length >= 100, 'Expected a substantial curated Lyric reserve bank');

  const seenDict = new Set();
  for (const entry of DICT_WORDS) {
    assert.match(entry.word, /^[a-z]{4,12}$/, `Invalid dictionary word format: ${entry.word}`);
    assert.ok(!seenDict.has(entry.word), `Duplicate word in dictionary: ${entry.word}`);
    seenDict.add(entry.word);
    for (const field of ['syllables', 'pronunciation', 'partOfSpeech', 'definition']) {
      assert.equal(typeof entry[field], 'string');
      assert.ok(entry[field].trim().length > 0, `Missing ${field} on ${entry.word}`);
    }
  }

  const activeWords = new Set();
  for (const entry of SONG_WORDS) {
    assert.match(entry.word, /^[a-z]{4,10}$/, `Invalid active lyric word format: ${entry.word}`);
    assert.ok(!activeWords.has(entry.word), `Duplicate word in active songs: ${entry.word}`);
    activeWords.add(entry.word);
    for (const field of ['syllables', 'pronunciation', 'partOfSpeech', 'definition']) {
      assert.equal(typeof entry[field], 'string');
      assert.ok(entry[field].trim().length > 0, `Missing ${field} on ${entry.word}`);
    }
  }

  const seenReserve = new Set();
  for (const entry of SONG_RESERVE) {
    assert.match(entry.word, /^[a-z]{4,10}$/, `Invalid lyric reserve word format: ${entry.word}`);
    assert.ok(!activeWords.has(entry.word), `Duplicate word across active and reserve: ${entry.word}`);
    assert.ok(!seenReserve.has(entry.word), `Duplicate word inside reserve: ${entry.word}`);
    seenReserve.add(entry.word);

    for (const field of ['syllables', 'pronunciation', 'partOfSpeech', 'definition']) {
      assert.equal(typeof entry[field], 'string');
      assert.ok(entry[field].trim().length > 0, `Missing ${field} on ${entry.word}`);
    }
  }
});

test('extractEnglishSection isolates only the ==English== block', () => {
  const wikitext = [
    '==French==',
    '===Pronunciation===',
    '{{IPA|fr|/ʃɑ̃/}}',
    '==English==',
    '===Pronunciation===',
    '{{IPA|en|/ˈlæn.tɚn/}}',
    '{{hyphenation|en|lan|tern}}',
    '==Spanish==',
    '===Noun===',
    '# something else'
  ].join('\n');

  const section = extractEnglishSection(wikitext);
  assert.ok(section.includes('/ˈlæn.tɚn/'));
  assert.ok(!section.includes('/ʃɑ̃/'));
  assert.ok(!section.includes('something else'));
});

test('extractPronunciationAndSyllables parses IPA & hyphenation and rejects disallowed entries', () => {
  const cleanSection = [
    '===Pronunciation===',
    '* {{a|en|GA}} {{IPA|en|/ˈkæn.dəl/}}',
    '* {{hyphenation|en|can|dle||can|d|le}}',
    '===Noun===',
    '# A wax light.'
  ].join('\n');

  const parsed = extractPronunciationAndSyllables(cleanSection, 'candle');
  assert.equal(parsed.rejected, false);
  assert.equal(parsed.pronunciation, '/ˈkæn.dəl/');
  assert.equal(parsed.syllables, 'can·dle');

  const vulgarSection = '===Noun===\n# {{lb|en|vulgar|slang}} Something inappropriate.';
  assert.equal(extractPronunciationAndSyllables(vulgarSection, 'badword').rejected, true);

  const pluralSection = '===Noun===\n# {{plural of|en|candle}}';
  assert.equal(extractPronunciationAndSyllables(pluralSection, 'candles').rejected, true);
});

test('pickDefinitionFromRestPayload cleans HTML and skips inflection or archaic definitions', () => {
  const payload = {
    en: [
      {
        partOfSpeech: 'Proper noun',
        definitions: [{ definition: 'A city in a faraway land.' }]
      },
      {
        partOfSpeech: 'Noun',
        definitions: [
          { definition: 'Plural of <a href="/wiki/prism">prism</a>.' },
          { definition: '(obsolete) An outdated optical device.' },
          { definition: 'A transparent optical element with flat, polished surfaces that refract light.' }
        ]
      }
    ]
  };

  const picked = pickDefinitionFromRestPayload(payload);
  assert.deepEqual(picked, {
    partOfSpeech: 'noun',
    definition: 'A transparent optical element with flat, polished surfaces that refract light.'
  });
});

test('parseRetryAfterMs handles numeric seconds and fallback', () => {
  assert.equal(parseRetryAfterMs('3'), 3000);
  assert.equal(parseRetryAfterMs('0'), 0);
  assert.equal(parseRetryAfterMs(null), 5000);
});

test('fetchFreshWiktionaryWords filters candidates, sends compliant User-Agent, and backs off on 429', async () => {
  const candidatePool = [
    'albatross', 'banquet', 'caliber', 'dandelion', 'eclipse',
    'falcon', 'garnet', 'harbor', 'icicle', 'jasmine',
    'kestrel', 'labyrinth', 'BadCaps', 'two words', 'ab', 'vulgarity'
  ];

  let saw429Once = false;
  const seenUserAgents = new Set();
  const sleepCalls = [];

  const mockFetch = async (url, options) => {
    seenUserAgents.add(options.headers['User-Agent']);
    const parsedUrl = new URL(url);

    if (parsedUrl.pathname === '/w/api.php' && parsedUrl.searchParams.get('list') === 'categorymembers') {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          query: {
            categorymembers: candidatePool.map((title) => ({ title }))
          }
        })
      };
    }

    if (parsedUrl.pathname === '/w/api.php' && parsedUrl.searchParams.get('prop') === 'revisions') {
      const titles = parsedUrl.searchParams.get('titles').split('|');
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          query: {
            pages: titles.map((title) => ({
              title,
              revisions: [
                {
                  slots: {
                    main: {
                      content: title === 'vulgarity'
                        ? '==English==\n===Noun===\n# {{lb|en|vulgar}} Offensive term.'
                        : `==English==\n===Pronunciation===\n{{IPA|en|/ˈ${title}/}}\n{{hyphenation|en|${title.slice(0, 3)}|${title.slice(3)}}}\n===Noun===\n# A clean English noun.`
                    }
                  }
                }
              ]
            }))
          }
        })
      };
    }

    if (parsedUrl.pathname.startsWith('/api/rest_v1/page/definition/')) {
      const word = decodeURIComponent(parsedUrl.pathname.split('/').pop());
      if (!saw429Once) {
        saw429Once = true;
        return {
          ok: false,
          status: 429,
          headers: new Headers({ 'Retry-After': '2' }),
          json: async () => ({})
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          en: [
            {
              partOfSpeech: 'Noun',
              definitions: [{ definition: `A vivid English definition describing <i>${word}</i> clearly.` }]
            }
          ]
        })
      };
    }

    throw new Error(`Unexpected URL: ${url}`);
  };

  const result = await fetchFreshWiktionaryWords({
    count: 10,
    existingWords: new Set(['abacus', 'harbor']),
    fetchImpl: mockFetch,
    requestDelayMs: 50,
    sleepImpl: async (ms) => { sleepCalls.push(ms); }
  });

  assert.equal(result.rateLimited, false);
  assert.equal(result.words.length, 10);
  assert.deepEqual(Array.from(seenUserAgents), [DEFAULT_USER_AGENT]);
  assert.ok(sleepCalls.includes(2000), 'Expected Retry-After 2s backoff on 429');
  assert.ok(sleepCalls.includes(50), 'Expected polite delay between requests');

  for (const entry of result.words) {
    assert.notEqual(entry.word, 'harbor', 'Must skip existing words');
    assert.notEqual(entry.word, 'vulgarity', 'Must reject vulgar-labeled entries');
    assert.match(entry.word, /^[a-z]{4,12}$/);
    assert.ok(entry.pronunciation.startsWith('/'));
    assert.ok(entry.syllables.includes('·'));
    assert.equal(entry.partOfSpeech, 'noun');
    assert.ok(!entry.definition.includes('<i>'));
  }
});

test('createRotationManager rotates 10-25 words in both modes, updates cache, and handles overdue triggers', async () => {
  const pools = {
    dictionary: DICT_WORDS.map((e) => ({ ...e })),
    songs: SONG_WORDS.map((e) => ({ ...e }))
  };
  const songReserve = SONG_RESERVE.map((e) => ({ ...e }));
  const cache = new Map([['abacus', { partOfSpeech: 'noun', definition: 'Cached.' }]]);

  const fakeFresh = Array.from({ length: 30 }, (_, i) => `newword${String.fromCharCode(97 + (i % 26))}${i < 26 ? '' : 'x'}`);

  const mockFetch = async (url) => {
    const parsedUrl = new URL(url);
    if (parsedUrl.searchParams.get('list') === 'categorymembers') {
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          query: { categorymembers: fakeFresh.map((title) => ({ title })) }
        })
      };
    }
    if (parsedUrl.searchParams.get('prop') === 'revisions') {
      const titles = parsedUrl.searchParams.get('titles').split('|');
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          query: {
            pages: titles.map((title) => ({
              title,
              revisions: [{ slots: { main: { content: `==English==\n{{IPA|en|/ˈ${title}/}}` } } }]
            }))
          }
        })
      };
    }
    const word = decodeURIComponent(parsedUrl.pathname.split('/').pop());
    return {
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({
        en: [{ partOfSpeech: 'noun', definitions: [{ definition: `A valid Wiktionary definition for ${word}.` }] }]
      })
    };
  };

  let now = 1_700_000_000_000;
  const manager = createRotationManager({
    pools,
    songReserve,
    wiktionaryCache: cache,
    intervalMs: 24 * 60 * 60 * 1000,
    minWords: 10,
    maxWords: 25,
    fetchImpl: mockFetch,
    requestDelayMs: 0,
    sleepImpl: async () => {},
    nowImpl: () => now,
    logger: { log() {} }
  });

  const initialDictWords = new Set(pools.dictionary.map((e) => e.word));
  const initialSongWords = new Set(pools.songs.map((e) => e.word));

  const outcome = await manager.rotateNow('test');

  assert.equal(pools.dictionary.length, DICT_WORDS.length);
  assert.equal(pools.songs.length, SONG_WORDS.length);
  assert.equal(songReserve.length, SONG_RESERVE.length);

  assert.ok(outcome.dictionary.replacedCount >= 10 && outcome.dictionary.replacedCount <= 25);
  assert.ok(outcome.songs.replacedCount >= 10 && outcome.songs.replacedCount <= 25);

  const afterDictWords = new Set(pools.dictionary.map((e) => e.word));
  const afterSongWords = new Set(pools.songs.map((e) => e.word));
  const afterReserveWords = new Set(songReserve.map((e) => e.word));

  // Verify no duplicates and active/reserve remain disjoint
  assert.equal(afterDictWords.size, DICT_WORDS.length);
  assert.equal(afterSongWords.size, SONG_WORDS.length);
  assert.equal(afterReserveWords.size, SONG_RESERVE.length);
  for (const w of afterSongWords) {
    assert.ok(!afterReserveWords.has(w), `Active song word ${w} leaked into reserve`);
  }

  // Verify words actually changed
  let dictChanged = 0;
  for (const w of afterDictWords) {
    if (!initialDictWords.has(w)) dictChanged += 1;
  }
  let songsChanged = 0;
  for (const w of afterSongWords) {
    if (!initialSongWords.has(w)) songsChanged += 1;
  }
  assert.equal(dictChanged, outcome.dictionary.replacedCount);
  assert.equal(songsChanged, outcome.songs.replacedCount);

  // Verify fresh Wiktionary words were pre-cached
  for (const added of outcome.dictionaryAdded) {
    assert.ok(cache.has(added), `Expected rotated word ${added} to be pre-cached`);
  }

  // Verify overdue check does not fire before 24h, and fires after 24h
  assert.equal(manager.maybeRotateIfDue(), false);
  now += 24 * 60 * 60 * 1000;
  assert.equal(manager.maybeRotateIfDue(), true);
});

test('createRotationManager rotates Lyric reserve even when offlineOnly=true', async () => {
  const pools = {
    dictionary: DICT_WORDS.map((e) => ({ ...e })),
    songs: SONG_WORDS.map((e) => ({ ...e }))
  };
  const songReserve = SONG_RESERVE.map((e) => ({ ...e }));

  let fetchCalled = false;
  const manager = createRotationManager({
    pools,
    songReserve,
    offlineOnly: true,
    fetchImpl: async () => { fetchCalled = true; throw new Error('Should not call fetch'); },
    logger: { log() {} }
  });

  const outcome = await manager.rotateNow('offline-test');
  assert.equal(fetchCalled, false);
  assert.equal(outcome.dictionary.replacedCount, 0);
  assert.equal(outcome.dictionary.skippedReason, 'offline-only');
  assert.ok(outcome.songs.replacedCount >= 10 && outcome.songs.replacedCount <= 25);
});

test('HTTP server exposes rotation status on /api/health and serves /api/word cleanly', async () => {
  process.env.OFFLINE_ONLY = '1';
  const { server } = require('../server');

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const healthRes = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.status, 'ok');
    assert.equal(health.wordCounts.dictionary, 350);
    assert.equal(health.wordCounts.songs, 350);
    assert.equal(health.rotation.enabled, true);
    assert.equal(health.rotation.intervalHours, 24);
    assert.equal(health.rotation.minWords, 10);
    assert.equal(health.rotation.maxWords, 25);
    assert.equal(health.rotation.songReserveCount, SONG_RESERVE.length);

    const dictRes = await fetch(`http://127.0.0.1:${port}/api/word?mode=dictionary`);
    assert.equal(dictRes.status, 200);
    const dictWord = await dictRes.json();
    assert.equal(dictWord.mode, 'dictionary');
    assert.equal(typeof dictWord.word, 'string');
    assert.ok(dictWord.word.length >= 4);

    const songRes = await fetch(`http://127.0.0.1:${port}/api/word?mode=songs`);
    assert.equal(songRes.status, 200);
    const songWord = await songRes.json();
    assert.equal(songWord.mode, 'songs');
    assert.equal(typeof songWord.word, 'string');
    assert.ok(songWord.word.length >= 4);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
