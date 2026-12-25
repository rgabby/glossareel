'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  PACK_VERSION,
  ROTATION_INTERVAL_MS,
  createInitialModeState,
  applyPackUpgrade,
  rotateModeStateOnce,
  applyDueRotations,
  createOnDevicePoolStore
} = require('../public/rotation');

const ROOT_DIR = path.join(__dirname, '..');
const DICT_ACTIVE = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'public/data/wiktionary-words.json'), 'utf8'));
const DICT_RESERVE = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'public/data/wiktionary-words-reserve.json'), 'utf8'));
const SONG_ACTIVE = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'public/data/song-words.json'), 'utf8'));
const SONG_RESERVE = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'public/data/song-words-reserve.json'), 'utf8'));

function validateDataset(entries, { expectedCount, wordPattern, label, disjointFrom = null }) {
  assert.equal(entries.length, expectedCount, `Expected ${expectedCount} entries in ${label}`);
  const seen = new Set();
  for (const entry of entries) {
    assert.match(entry.word, wordPattern, `Invalid word format in ${label}: ${entry.word}`);
    assert.ok(!seen.has(entry.word), `Duplicate word in ${label}: ${entry.word}`);
    if (disjointFrom) {
      assert.ok(!disjointFrom.has(entry.word), `Word "${entry.word}" overlaps between active and ${label}`);
    }
    seen.add(entry.word);
    for (const field of ['syllables', 'pronunciation', 'partOfSpeech', 'definition']) {
      assert.equal(typeof entry[field], 'string', `Non-string ${field} on ${entry.word} in ${label}`);
      assert.ok(entry[field].trim().length > 0, `Empty ${field} on ${entry.word} in ${label}`);
    }
  }
  return seen;
}

test('Both modes have 350 active words and 3,000 disjoint, valid reserve words', () => {
  const dictActiveSet = validateDataset(DICT_ACTIVE, {
    expectedCount: 350,
    wordPattern: /^[a-z]{4,12}$/,
    label: 'wiktionary-words.json'
  });
  validateDataset(DICT_RESERVE, {
    expectedCount: 3000,
    wordPattern: /^[a-z]{4,12}$/,
    label: 'wiktionary-words-reserve.json',
    disjointFrom: dictActiveSet
  });

  const songActiveSet = validateDataset(SONG_ACTIVE, {
    expectedCount: 350,
    wordPattern: /^[a-z]{4,10}$/,
    label: 'song-words.json'
  });
  validateDataset(SONG_RESERVE, {
    expectedCount: 3000,
    wordPattern: /^[a-z]{4,10}$/,
    label: 'song-words-reserve.json',
    disjointFrom: songActiveSet
  });
});

test('Shuffled queue rotates 10-25 words/day without repeating retired words until all 3,000 drain', () => {
  let state = createInitialModeState('dictionary', DICT_ACTIVE, DICT_RESERVE, { now: 1_700_000_000_000 });
  assert.equal(state.active.length, 350);
  assert.equal(state.queue.length, 3000);
  assert.equal(state.retired.length, 0);

  const initialReserveWords = new Set(DICT_RESERVE.map((e) => e.word));
  const seenAddedFromQueue = new Set();
  let stepsBeforeRecycle = 0;

  while (state.queue.length >= 25) {
    const res = rotateModeStateOnce(state);
    assert.ok(res.replacedCount >= 10 && res.replacedCount <= 25);
    for (const w of res.addedWords) {
      assert.ok(initialReserveWords.has(w), `Expected fresh reserve word, got ${w}`);
      assert.ok(!seenAddedFromQueue.has(w), `Reserve word "${w}" repeated before queue drained`);
      seenAddedFromQueue.add(w);
    }
    state = res.state;
    stepsBeforeRecycle += 1;

    // Total unique word conservation across active + queue + retired
    const total = state.active.length + state.queue.length + state.retired.length;
    assert.equal(total, 3350);
    assert.equal(state.active.length, 350);
  }

  // At 10-25/day, draining 3,000 words takes at least 119 days (~4-6 months)
  assert.ok(stepsBeforeRecycle >= 119, `Expected >= 119 days before recycle, got ${stepsBeforeRecycle}`);
  assert.ok(seenAddedFromQueue.size > 2975);

  // Next rotation recycles retired words cleanly when queue runs low
  const recycled = rotateModeStateOnce(state);
  assert.ok(recycled.replacedCount >= 10 && recycled.replacedCount <= 25);
  assert.equal(recycled.state.active.length, 350);
  assert.equal(
    recycled.state.active.length + recycled.state.queue.length + recycled.state.retired.length,
    3350
  );

  // Active deck must still contain 350 strictly unique words
  assert.equal(new Set(recycled.state.active.map((e) => e.word)).size, 350);
});

test('applyDueRotations respects 24-hour window and caps multi-day catch-up', () => {
  const start = 1_700_000_000_000;
  const initial = createInitialModeState('songs', SONG_ACTIVE, SONG_RESERVE, { now: start });

  // 23 hours later: no rotation yet
  const tooEarly = applyDueRotations(initial, { now: start + ROTATION_INTERVAL_MS - 1000 });
  assert.equal(tooEarly.rotated, false);
  assert.equal(tooEarly.stepsApplied, 0);

  // Exactly 24 hours later: 1 rotation step (10-25 words)
  const oneDay = applyDueRotations(initial, { now: start + ROTATION_INTERVAL_MS });
  assert.equal(oneDay.rotated, true);
  assert.equal(oneDay.stepsApplied, 1);
  assert.ok(oneDay.totalReplaced >= 10 && oneDay.totalReplaced <= 25);
  assert.equal(oneDay.state.active.length, 350);

  // 30 days later: capped at 7 catch-up steps so the queue isn't burned needlessly
  const oneMonth = applyDueRotations(initial, { now: start + 30 * ROTATION_INTERVAL_MS });
  assert.equal(oneMonth.rotated, true);
  assert.equal(oneMonth.stepsApplied, 7);
  assert.ok(oneMonth.totalReplaced >= 70 && oneMonth.totalReplaced <= 175);
});

test('applyPackUpgrade replaces reserve queue while keeping current active deck intact', () => {
  const start = 1_700_000_000_000;
  let state = createInitialModeState('dictionary', DICT_ACTIVE, DICT_RESERVE, {
    now: start,
    packVersion: '2026.12.v1'
  });
  state = rotateModeStateOnce(state).state;
  const activeBefore = state.active.map((e) => e.word);

  const newPack = [
    // Include one overlap with active to verify deduplication
    state.active[0],
    { word: 'brandnewone', syllables: 'brand·new·one', pronunciation: '/test/', partOfSpeech: 'noun', definition: 'Test entry one.' },
    { word: 'brandnewtwo', syllables: 'brand·new·two', pronunciation: '/test/', partOfSpeech: 'noun', definition: 'Test entry two.' }
  ];

  const upgraded = applyPackUpgrade(state, newPack, { packVersion: '2027.03.v1' });
  assert.equal(upgraded.packVersion, '2027.03.v1');
  assert.deepEqual(upgraded.active.map((e) => e.word), activeBefore);
  assert.equal(upgraded.retired.length, 0);
  assert.equal(upgraded.queue.length, 2);
  assert.ok(!upgraded.queue.some((e) => e.word === state.active[0].word));
});

test('createOnDevicePoolStore persists state, rotates after 24h, upgrades packs, and avoids repeat picks', async () => {
  const db = new Map();
  const mockStorage = {
    async get(key) { return db.get(key) || null; },
    async set(key, value) { db.set(key, JSON.parse(JSON.stringify(value))); return true; }
  };

  const mockFiles = {
    './data/wiktionary-words.json': DICT_ACTIVE,
    './data/wiktionary-words-reserve.json': DICT_RESERVE,
    './data/song-words.json': SONG_ACTIVE,
    './data/song-words-reserve.json': SONG_RESERVE
  };

  const mockFetch = async (url) => {
    const payload = mockFiles[url];
    if (!payload) return { ok: false, status: 404, json: async () => [] };
    return { ok: true, status: 200, json: async () => payload };
  };

  let now = 1_700_000_000_000;
  const store1 = createOnDevicePoolStore({
    fetchImpl: mockFetch,
    storage: mockStorage,
    nowImpl: () => now,
    packVersion: PACK_VERSION
  });

  const firstPick = await store1.pickRandomWord('songs', '');
  assert.equal(firstPick.mode, 'songs');
  assert.equal(firstPick.source, 'on-device');
  assert.ok(firstPick.url.includes(encodeURIComponent(firstPick.word)));

  const secondPick = await store1.pickRandomWord('songs', firstPick.word);
  assert.notEqual(secondPick.word, firstPick.word);

  const initialStatus = await store1.getStatus('songs');
  assert.equal(initialStatus.activeCount, 350);
  assert.equal(initialStatus.reserveRemaining, 3000);
  assert.equal(initialStatus.rotationCount, 0);

  // Simulate app reopening 25 hours later with a fresh store instance backed by the same storage
  now += 25 * 60 * 60 * 1000;
  const store2 = createOnDevicePoolStore({
    fetchImpl: mockFetch,
    storage: mockStorage,
    nowImpl: () => now,
    packVersion: PACK_VERSION
  });

  const afterStatus = await store2.getStatus('songs');
  assert.equal(afterStatus.activeCount, 350);
  assert.equal(afterStatus.rotationCount, 1);
  assert.ok(afterStatus.reserveRemaining <= 2990 && afterStatus.reserveRemaining >= 2975);
  assert.equal(afterStatus.retiredCount, 3000 - afterStatus.reserveRemaining);

  // Graceful fallback when storage is unavailable
  const noStorageStore = createOnDevicePoolStore({
    fetchImpl: mockFetch,
    storage: null,
    nowImpl: () => now
  });
  const fallbackPick = await noStorageStore.pickRandomWord('dictionary', '');
  assert.equal(fallbackPick.mode, 'dictionary');
  assert.ok(fallbackPick.word.length >= 4);
});

test('HTTP server serves rotation.js, reserve JSONs, and /api/health counts', async () => {
  const { server } = require('../server');
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const healthRes = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.status, 'ok');
    assert.equal(health.architecture, 'on-device-shuffled-queue');
    assert.deepEqual(health.wordCounts, { dictionary: 350, songs: 350 });
    assert.deepEqual(health.reserveCounts, { dictionary: 3000, songs: 3000 });

    const rotRes = await fetch(`http://127.0.0.1:${port}/rotation.js`);
    assert.equal(rotRes.status, 200);

    const dictRes = await fetch(`http://127.0.0.1:${port}/data/wiktionary-words-reserve.json`);
    assert.equal(dictRes.status, 200);
    assert.equal((await dictRes.json()).length, 3000);

    const songRes = await fetch(`http://127.0.0.1:${port}/data/song-words-reserve.json`);
    assert.equal(songRes.status, 200);
    assert.equal((await songRes.json()).length, 3000);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
