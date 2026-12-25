(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.GlossareelRotation = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DB_NAME = 'glossareel-word-pools';
  const DB_VERSION = 1;
  const STORE_NAME = 'modes';

  const PACK_VERSION = '2026.12.v1';
  const ROTATION_INTERVAL_MS = 24 * 60 * 60 * 1000;
  const MIN_REPLACE_COUNT = 10;
  const MAX_REPLACE_COUNT = 25;
  const MAX_CATCHUP_DAYS = 7;

  const MODE_DATA_FILES = {
    dictionary: {
      activeFile: './data/wiktionary-words.json',
      reserveFile: './data/wiktionary-words-reserve.json'
    },
    songs: {
      activeFile: './data/song-words.json',
      reserveFile: './data/song-words-reserve.json'
    }
  };

  function defaultRandomInt(min, maxExclusive) {
    const span = maxExclusive - min;
    if (span <= 1) return min;
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const limit = Math.floor(0x100000000 / span) * span;
      const buf = new Uint32Array(1);
      let val;
      do {
        crypto.getRandomValues(buf);
        val = buf[0];
      } while (val >= limit);
      return min + (val % span);
    }
    return min + Math.floor(Math.random() * span);
  }

  function randomIntInclusive(min, max, randomIntImpl) {
    const lo = Math.max(0, Math.floor(min));
    const hi = Math.max(lo, Math.floor(max));
    if (lo === hi) return lo;
    return randomIntImpl(lo, hi + 1);
  }

  function shuffleArray(items, randomIntImpl) {
    const copy = items.slice();
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = randomIntImpl(0, i + 1);
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  }

  function sampleDistinctIndices(length, count, randomIntImpl) {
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

  /**
   * Builds the initial on-device state for a mode with a shuffled reserve queue.
   */
  function createInitialModeState(modeId, activeWords, reserveWords, options) {
    const opts = options || {};
    const randomIntImpl = opts.randomIntImpl || defaultRandomInt;
    const now = typeof opts.now === 'number' ? opts.now : Date.now();
    const packVersion = opts.packVersion || PACK_VERSION;

    const active = activeWords.slice();
    const activeSet = new Set(active.map((entry) => entry.word));
    const uniqueReserve = [];
    const seenReserve = new Set();

    for (let i = 0; i < reserveWords.length; i += 1) {
      const entry = reserveWords[i];
      if (!entry || typeof entry.word !== 'string') continue;
      if (activeSet.has(entry.word) || seenReserve.has(entry.word)) continue;
      seenReserve.add(entry.word);
      uniqueReserve.push(entry);
    }

    return {
      modeId,
      packVersion,
      active,
      queue: shuffleArray(uniqueReserve, randomIntImpl),
      retired: [],
      lastRotatedAt: now,
      rotationCount: 0
    };
  }

  /**
   * Upgrades an existing on-device mode state when a newer bundled reserve pack
   * ships, keeping the current active deck intact and refreshing the queue.
   */
  function applyPackUpgrade(state, freshReserveWords, options) {
    const opts = options || {};
    const randomIntImpl = opts.randomIntImpl || defaultRandomInt;
    const packVersion = opts.packVersion || PACK_VERSION;

    const activeSet = new Set(state.active.map((entry) => entry.word));
    const freshQueue = [];
    const seen = new Set();

    for (let i = 0; i < freshReserveWords.length; i += 1) {
      const entry = freshReserveWords[i];
      if (!entry || typeof entry.word !== 'string') continue;
      if (activeSet.has(entry.word) || seen.has(entry.word)) continue;
      seen.add(entry.word);
      freshQueue.push(entry);
    }

    return {
      ...state,
      packVersion,
      queue: shuffleArray(freshQueue, randomIntImpl),
      retired: []
    };
  }

  /**
   * Performs one daily rotation step (10-25 words) using a shuffled queue:
   * - Pops fresh words from the front of `queue` into random `active` slots.
   * - Moves displaced active words into `retired`.
   * - Only reshuffles `retired` back into `queue` once `queue` runs low, ensuring
   *   every reserve word rotates through before any retired word can reappear.
   */
  function rotateModeStateOnce(state, options) {
    const opts = options || {};
    const minWords = typeof opts.minWords === 'number' ? opts.minWords : MIN_REPLACE_COUNT;
    const maxWords = typeof opts.maxWords === 'number' ? opts.maxWords : MAX_REPLACE_COUNT;
    const randomIntImpl = opts.randomIntImpl || defaultRandomInt;

    const active = state.active.slice();
    let queue = state.queue.slice();
    let retired = state.retired.slice();

    const targetCount = randomIntInclusive(minWords, maxWords, randomIntImpl);

    if (queue.length < targetCount && retired.length > 0) {
      queue = queue.concat(shuffleArray(retired, randomIntImpl));
      retired = [];
    }

    const swapCount = Math.min(targetCount, active.length, queue.length);
    if (swapCount <= 0) {
      return { state, replacedCount: 0, addedWords: [], removedWords: [] };
    }

    const incomingBatch = queue.slice(0, swapCount);
    queue = queue.slice(swapCount);

    const activeIndices = sampleDistinctIndices(active.length, swapCount, randomIntImpl);
    const addedWords = [];
    const removedWords = [];

    for (let i = 0; i < swapCount; i += 1) {
      const idx = activeIndices[i];
      const outgoing = active[idx];
      const incoming = incomingBatch[i];
      active[idx] = incoming;
      retired.push(outgoing);
      removedWords.push(outgoing.word);
      addedWords.push(incoming.word);
    }

    return {
      state: {
        ...state,
        active,
        queue,
        retired,
        rotationCount: (state.rotationCount || 0) + 1
      },
      replacedCount: swapCount,
      addedWords,
      removedWords
    };
  }

  /**
   * Checks whether at least one 24-hour rotation window has elapsed since
   * `state.lastRotatedAt` and advances the shuffled queue accordingly.
   */
  function applyDueRotations(state, options) {
    const opts = options || {};
    const now = typeof opts.now === 'number' ? opts.now : Date.now();
    const intervalMs = typeof opts.intervalMs === 'number' ? opts.intervalMs : ROTATION_INTERVAL_MS;
    const maxCatchupDays = typeof opts.maxCatchupDays === 'number' ? opts.maxCatchupDays : MAX_CATCHUP_DAYS;

    if (typeof state.lastRotatedAt !== 'number' || now - state.lastRotatedAt < intervalMs) {
      return { state, rotated: false, stepsApplied: 0, totalReplaced: 0 };
    }

    const elapsedIntervals = Math.floor((now - state.lastRotatedAt) / intervalMs);
    const steps = Math.min(elapsedIntervals, Math.max(1, maxCatchupDays));
    let current = state;
    let totalReplaced = 0;

    for (let s = 0; s < steps; s += 1) {
      const stepResult = rotateModeStateOnce(current, opts);
      current = stepResult.state;
      totalReplaced += stepResult.replacedCount;
    }

    current = {
      ...current,
      lastRotatedAt: now
    };

    return {
      state: current,
      rotated: totalReplaced > 0,
      stepsApplied: steps,
      totalReplaced
    };
  }

  /**
   * Lightweight IndexedDB persistence adapter (falls back cleanly when unavailable).
   */
  function createIndexedDbStorage(indexedDBImpl) {
    const idb = indexedDBImpl || (typeof indexedDB !== 'undefined' ? indexedDB : null);
    if (!idb) return null;

    let dbPromise = null;

    function openDb() {
      if (!dbPromise) {
        dbPromise = new Promise((resolve, reject) => {
          try {
            const req = idb.open(DB_NAME, DB_VERSION);
            req.onupgradeneeded = () => {
              const db = req.result;
              if (!db.objectStoreNames.contains(STORE_NAME)) {
                db.createObjectStore(STORE_NAME, { keyPath: 'modeId' });
              }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
          } catch (err) {
            reject(err);
          }
        }).catch(() => {
          dbPromise = null;
          return null;
        });
      }
      return dbPromise;
    }

    return {
      async get(modeId) {
        const db = await openDb();
        if (!db) return null;
        return new Promise((resolve) => {
          try {
            const tx = db.transaction(STORE_NAME, 'readonly');
            const req = tx.objectStore(STORE_NAME).get(modeId);
            req.onsuccess = () => resolve(req.result || null);
            req.onerror = () => resolve(null);
          } catch {
            resolve(null);
          }
        });
      },
      async set(modeId, record) {
        const db = await openDb();
        if (!db) return false;
        return new Promise((resolve) => {
          try {
            const tx = db.transaction(STORE_NAME, 'readwrite');
            tx.objectStore(STORE_NAME).put({ ...record, modeId });
            tx.oncomplete = () => resolve(true);
            tx.onerror = () => resolve(false);
            tx.onabort = () => resolve(false);
          } catch {
            resolve(false);
          }
        });
      }
    };
  }

  /**
   * Creates an on-device pool store that loads bundled active + reserve JSON files,
   * persists shuffled-queue rotation state in IndexedDB, and serves random words
   * completely offline with zero backend or external API calls.
   */
  function createOnDevicePoolStore(options) {
    const opts = options || {};
    const fetchImpl = opts.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    const storage = opts.storage !== undefined ? opts.storage : createIndexedDbStorage(opts.indexedDBImpl);
    const nowImpl = opts.nowImpl || (() => Date.now());
    const randomIntImpl = opts.randomIntImpl || defaultRandomInt;
    const intervalMs = typeof opts.intervalMs === 'number' ? opts.intervalMs : ROTATION_INTERVAL_MS;
    const minWords = typeof opts.minWords === 'number' ? opts.minWords : MIN_REPLACE_COUNT;
    const maxWords = typeof opts.maxWords === 'number' ? opts.maxWords : MAX_REPLACE_COUNT;
    const packVersion = opts.packVersion || PACK_VERSION;
    const modeFiles = opts.modeFiles || MODE_DATA_FILES;

    const memoryStates = {};
    const pendingLoads = {};

    async function fetchJsonArray(url) {
      if (!fetchImpl) throw new Error('fetch is not available');
      const res = await fetchImpl(url);
      if (!res.ok) throw new Error(`Failed to load ${url} (${res.status})`);
      const data = await res.json();
      if (!Array.isArray(data)) throw new Error(`Expected JSON array from ${url}`);
      return data;
    }

    async function loadOrInitializeMode(modeId) {
      const cfg = modeFiles[modeId] || modeFiles.dictionary;
      const resolvedId = modeFiles[modeId] ? modeId : 'dictionary';

      let state = memoryStates[resolvedId] || null;
      let dirty = false;

      if (!state && storage) {
        const stored = await storage.get(resolvedId);
        if (stored && Array.isArray(stored.active) && stored.active.length > 0 && Array.isArray(stored.queue)) {
          state = {
            ...stored,
            retired: Array.isArray(stored.retired) ? stored.retired : []
          };
        }
      }

      if (!state) {
        const activeWords = await fetchJsonArray(cfg.activeFile);
        let reserveWords = [];
        try {
          reserveWords = await fetchJsonArray(cfg.reserveFile);
        } catch {
          reserveWords = [];
        }
        state = createInitialModeState(resolvedId, activeWords, reserveWords, {
          now: nowImpl(),
          packVersion,
          randomIntImpl
        });
        dirty = true;
      } else if (state.packVersion !== packVersion) {
        try {
          const freshReserve = await fetchJsonArray(cfg.reserveFile);
          state = applyPackUpgrade(state, freshReserve, { packVersion, randomIntImpl });
          dirty = true;
        } catch {
          // Keep existing reserve queue offline until the new pack can be loaded
        }
      }

      const rotationResult = applyDueRotations(state, {
        now: nowImpl(),
        intervalMs,
        minWords,
        maxWords,
        randomIntImpl
      });
      if (rotationResult.stepsApplied > 0) {
        state = rotationResult.state;
        dirty = true;
      }

      memoryStates[resolvedId] = state;

      if (dirty && storage) {
        storage.set(resolvedId, state).catch(() => {});
      }

      return state;
    }

    async function getModeState(modeId) {
      const resolvedId = modeFiles[modeId] ? modeId : 'dictionary';
      if (!pendingLoads[resolvedId]) {
        pendingLoads[resolvedId] = loadOrInitializeMode(resolvedId).finally(() => {
          delete pendingLoads[resolvedId];
        });
      }
      return pendingLoads[resolvedId];
    }

    async function getActivePool(modeId) {
      const state = await getModeState(modeId);
      return state.active;
    }

    async function pickRandomWord(modeId, excludeWord) {
      const resolvedId = modeFiles[modeId] ? modeId : 'dictionary';
      const active = await getActivePool(resolvedId);
      const normalizedExclude = typeof excludeWord === 'string' ? excludeWord.trim().toLowerCase() : '';

      let pick = active[randomIntImpl(0, active.length)];
      for (let i = 0; i < 6 && pick.word === normalizedExclude && active.length > 1; i += 1) {
        pick = active[randomIntImpl(0, active.length)];
      }

      return {
        ...pick,
        mode: resolvedId,
        url: `https://en.wiktionary.org/wiki/${encodeURIComponent(pick.word)}#English`,
        source: 'on-device'
      };
    }

    async function getStatus(modeId) {
      const state = await getModeState(modeId);
      return {
        modeId: state.modeId,
        packVersion: state.packVersion,
        activeCount: state.active.length,
        reserveRemaining: state.queue.length,
        retiredCount: state.retired.length,
        rotationCount: state.rotationCount || 0,
        lastRotatedAt: state.lastRotatedAt ? new Date(state.lastRotatedAt).toISOString() : null,
        nextRotationAt: state.lastRotatedAt
          ? new Date(state.lastRotatedAt + intervalMs).toISOString()
          : null
      };
    }

    return {
      getModeState,
      getActivePool,
      pickRandomWord,
      getStatus
    };
  }

  return {
    DB_NAME,
    DB_VERSION,
    STORE_NAME,
    PACK_VERSION,
    ROTATION_INTERVAL_MS,
    MIN_REPLACE_COUNT,
    MAX_REPLACE_COUNT,
    MODE_DATA_FILES,
    createInitialModeState,
    applyPackUpgrade,
    rotateModeStateOnce,
    applyDueRotations,
    createIndexedDbStorage,
    createOnDevicePoolStore
  };
});
