(() => {
  'use strict';

  const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const MIN_SPIN_MS = 3000;
  const MAX_SPIN_MS = 7000;

  const MODES = {
    dictionary: {
      id: 'dictionary',
      tagline: 'Spin the reel. Meet your word.',
      idleWord: 'SPIN',
      idleStatus: 'Discover · Press SPIN to draw a word',
      rollingStatus: 'Spinning the reel…',
      revealedStatus: 'Press SPIN to draw again',
      buttonLabel: 'Spin the reel for a random Wiktionary word',
      dataFile: './data/wiktionary-words.json'
    },
    songs: {
      id: 'songs',
      tagline: 'Spin the reel. Find the melody.',
      idleWord: 'SING',
      idleStatus: 'Rock & Roll · Press SPIN to draw a lyric',
      rollingStatus: 'Spinning the lyric reel…',
      revealedStatus: 'Sing a lyric with this word',
      buttonLabel: 'Spin the reel for a random English song lyric word',
      dataFile: './data/song-words.json'
    }
  };

  const audio = window.GlossareelAudio;

  const mastheadTagline = document.getElementById('masthead-tagline');
  const modeSwitcher = document.getElementById('mode-switcher');
  const modeTrack = document.getElementById('mode-track');
  const modeInputs = Array.from(document.querySelectorAll('input[name="word-mode"]'));
  const soundToggle = document.getElementById('sound-toggle');
  const reelStage = document.getElementById('reel-stage');
  const slotChassis = document.getElementById('slot-chassis');
  const statusText = document.getElementById('status-text');
  const entryPanel = document.getElementById('entry-panel');
  const entrySyllables = document.getElementById('entry-syllables');
  const entryPos = document.getElementById('entry-pos');
  const entryPronunciation = document.getElementById('entry-pronunciation');
  const entryDefinition = document.getElementById('entry-definition');
  const entryLink = document.getElementById('entry-link');
  const spinButton = document.getElementById('spin-btn');
  const spinLabel = document.getElementById('spin-label');

  const rotationStore = window.GlossareelRotation
    ? window.GlossareelRotation.createOnDevicePoolStore()
    : null;
  const localPoolPromises = {};
  let currentMode = 'dictionary';
  let lastWordByMode = { dictionary: '', songs: '' };
  let isSpinning = false;
  let activeFrameId = null;

  try {
    const savedMode = window.localStorage.getItem('glossareel:mode');
    if (savedMode && MODES[savedMode]) {
      currentMode = savedMode;
    }
  } catch {
    // Ignore storage errors
  }

  /**
   * Loads (and rotates every 24h via the on-device shuffled reserve queue) the
   * active 350-word deck for the given mode so web, PWA, and native Capacitor
   * apps work identically and 100% offline with zero server dependency.
   */
  function getLocalPool(modeId) {
    const cfg = MODES[modeId] || MODES.dictionary;
    if (rotationStore) {
      return rotationStore.getActivePool(cfg.id);
    }
    if (!localPoolPromises[cfg.id]) {
      localPoolPromises[cfg.id] = fetch(cfg.dataFile).then((res) => {
        if (!res.ok) throw new Error(`Failed to load ${cfg.id} word list`);
        return res.json();
      });
    }
    return localPoolPromises[cfg.id];
  }

  /**
   * Picks a random word for the active mode from the on-device active deck
   * (automatically applying any due 24-hour reserve rotations first).
   */
  async function fetchRandomWord(modeId) {
    const lastWord = lastWordByMode[modeId] || '';

    if (rotationStore) {
      return rotationStore.pickRandomWord(modeId, lastWord);
    }

    const words = await getLocalPool(modeId);
    let pick = words[Math.floor(Math.random() * words.length)];
    for (let i = 0; i < 6 && pick.word === lastWord && words.length > 1; i += 1) {
      pick = words[Math.floor(Math.random() * words.length)];
    }

    return {
      ...pick,
      mode: modeId,
      url: `https://en.wiktionary.org/wiki/${encodeURIComponent(pick.word)}#English`,
      source: 'bundled'
    };
  }

  /**
   * Generates a letter sequence for one slot reel ending precisely at targetChar
   * at index `totalSteps`, with extra neighbors for smooth spring overshoot.
   */
  function buildReelSequence(totalSteps, targetChar, startChar) {
    const length = totalSteps + 4;
    const seq = new Array(length);
    seq[0] = startChar;

    for (let i = 1; i < length; i += 1) {
      let ch = ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
      if (ch === seq[i - 1]) {
        ch = ALPHABET[(ALPHABET.indexOf(ch) + 1 + Math.floor(Math.random() * 24)) % ALPHABET.length];
      }
      seq[i] = ch;
    }

    seq[totalSteps] = targetChar;
    if (seq[totalSteps - 1] === targetChar) {
      seq[totalSteps - 1] = ALPHABET[(ALPHABET.indexOf(targetChar) + 7) % ALPHABET.length];
    }
    if (seq[totalSteps + 1] === targetChar) {
      seq[totalSteps + 1] = ALPHABET[(ALPHABET.indexOf(targetChar) + 13) % ALPHABET.length];
    }
    return seq;
  }

  /**
   * Computes continuous reel position in [0, totalSteps] for normalized time t in [0, 1]:
   * - [0.00, 0.08]: crisp launch acceleration
   * - [0.08, 0.76]: steady high-speed slot-drum spin
   * - [0.76, 0.94]: smooth cosine braking to a 0.15-cell mechanical overshoot
   * - [0.94, 1.00]: tactile detent snap-back onto the exact target letter
   */
  function computeReelPosition(t, totalSteps) {
    if (t <= 0) return 0;
    if (t >= 1) return totalSteps;

    const t1 = 0.08;
    const t2 = 0.76;
    const t3 = 0.94;
    const overshoot = 0.15;
    const peakPos = totalSteps + overshoot;
    const effectiveSpan = 0.5 * (t2 + t3 - t1);
    const cruiseRate = peakPos / effectiveSpan;

    if (t < t1) {
      return 0.5 * cruiseRate * (t * t) / t1;
    }

    const d1 = 0.5 * cruiseRate * t1;
    if (t < t2) {
      return d1 + cruiseRate * (t - t1);
    }

    const d2 = d1 + cruiseRate * (t2 - t1);
    if (t < t3) {
      const s = (t - t2) / (t3 - t2);
      const brakeSpan = t3 - t2;
      return d2 + 0.5 * cruiseRate * brakeSpan * (s + Math.sin(Math.PI * s) / Math.PI);
    }

    const settle = (t - t3) / (1 - t3);
    return totalSteps + overshoot * 0.5 * (1 + Math.cos(Math.PI * settle));
  }

  /**
   * Creates `count` virtualized 4-cell slot reels inside #reel-stage.
   */
  function createReels(count, initialLetters, isIdle) {
    reelStage.style.setProperty('--reel-count', String(count));
    reelStage.innerHTML = '';

    const reels = [];
    for (let i = 0; i < count; i += 1) {
      const reelEl = document.createElement('div');
      reelEl.className = isIdle ? 'reel is-idle' : 'reel';
      reelEl.setAttribute('aria-hidden', 'true');

      const stripEl = document.createElement('div');
      stripEl.className = 'reel-strip';

      const cells = [];
      for (let c = 0; c < 4; c += 1) {
        const cell = document.createElement('span');
        cell.className = 'reel-cell';
        cells.push(cell);
        stripEl.appendChild(cell);
      }

      const initialChar = (initialLetters[i] || 'A').toUpperCase();
      cells[0].textContent = ALPHABET[(ALPHABET.indexOf(initialChar) + 1) % ALPHABET.length];
      cells[1].textContent = initialChar;
      cells[2].textContent = ALPHABET[(ALPHABET.indexOf(initialChar) + 25) % ALPHABET.length];
      cells[3].textContent = ALPHABET[(ALPHABET.indexOf(initialChar) + 24) % ALPHABET.length];
      stripEl.style.transform = 'translate3d(0, -100%, 0)';

      reelEl.appendChild(stripEl);
      reelStage.appendChild(reelEl);

      reels.push({
        el: reelEl,
        stripEl,
        cells,
        lastBaseIdx: 0,
        locked: false
      });
    }

    return reels;
  }

  /**
   * Renders a reel strip at continuous step position `pos` so letters
   * roll smoothly downward through the drum viewport.
   * Returns true whenever the reel crosses into a new letter cell (for synced audio ticks).
   */
  function renderReelAt(reel, seq, pos, velocityStepsPerSec) {
    const baseIdx = Math.floor(pos);
    const frac = pos - baseIdx;
    const stepped = baseIdx !== reel.lastBaseIdx;

    if (stepped) {
      const maxIdx = seq.length - 1;
      const clamp = (idx) => Math.max(0, Math.min(maxIdx, idx));
      reel.cells[0].textContent = seq[clamp(baseIdx + 1)];
      reel.cells[1].textContent = seq[clamp(baseIdx)];
      reel.cells[2].textContent = seq[clamp(baseIdx - 1)];
      reel.cells[3].textContent = seq[clamp(baseIdx - 2)];
      reel.lastBaseIdx = baseIdx;
    }

    const offsetPct = (-1 + frac) * 100;
    reel.stripEl.style.transform = `translate3d(0, ${offsetPct.toFixed(3)}%, 0)`;

    const blurPx = velocityStepsPerSec > 10
      ? Math.min(1.8, (velocityStepsPerSec - 10) * 0.08)
      : 0;
    reel.stripEl.style.filter = blurPx > 0.15 ? `blur(${blurPx.toFixed(2)}px)` : '';

    return stepped;
  }

  function triggerHaptic(durationMs) {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(durationMs);
      } catch {
        // Ignore on unsupported platforms
      }
    }
  }

  function applyMode(modeId, resetStage) {
    const cfg = MODES[modeId] || MODES.dictionary;
    currentMode = cfg.id;

    document.documentElement.dataset.mode = currentMode;
    const themeColorMeta = document.getElementById('theme-color-meta');
    if (themeColorMeta) {
      themeColorMeta.setAttribute('content', currentMode === 'songs' ? '#050914' : '#FFF8F6');
    }
    const faviconLink = document.getElementById('favicon-link');
    if (faviconLink) {
      faviconLink.setAttribute(
        'href',
        currentMode === 'songs' ? './icons/favicon-32-dark.png' : './icons/favicon-32.png'
      );
    }

    try {
      window.localStorage.setItem('glossareel:mode', currentMode);
    } catch {
      // Ignore storage failures
    }

    modeTrack.dataset.mode = currentMode;
    modeInputs.forEach((input) => {
      input.checked = input.value === currentMode;
    });
    if (mastheadTagline) {
      mastheadTagline.textContent = cfg.tagline;
    }
    spinButton.setAttribute('aria-label', cfg.buttonLabel);

    if (resetStage) {
      slotChassis.dataset.state = 'idle';
      entryPanel.dataset.visible = 'false';
      statusText.textContent = cfg.idleStatus;
      createReels(cfg.idleWord.length, cfg.idleWord.split(''), true);
      reelStage.setAttribute('aria-label', 'Ready to spin');
    }

    // Prewarm the selected pool for instant offline/mobile access
    getLocalPool(currentMode).catch(() => {});
  }

  /**
   * Runs the slot-machine spin animation for a uniformly random duration
   * strictly between 3.0 and 7.0 seconds, with synced audio and reveal flourish.
   */
  async function handleSpin() {
    if (isSpinning) return;

    const modeCfg = MODES[currentMode] || MODES.dictionary;

    // Random duration strictly within [3000ms, 7000ms]
    const totalDurationMs = MIN_SPIN_MS + Math.random() * (MAX_SPIN_MS - MIN_SPIN_MS);

    // Synchronously unlock & fire launch audio inside the direct user gesture
    if (audio) {
      audio.unlock();
      audio.playSpinStart(currentMode, totalDurationMs);
    }

    isSpinning = true;
    spinButton.disabled = true;
    modeSwitcher.disabled = true;
    spinButton.classList.add('is-spinning');
    if (spinLabel) spinLabel.textContent = 'SPINNING';
    slotChassis.dataset.state = 'rolling';
    entryPanel.dataset.visible = 'false';
    statusText.textContent = modeCfg.rollingStatus;
    triggerHaptic(18);

    let entry;
    try {
      entry = await fetchRandomWord(currentMode);
    } catch {
      if (audio) audio.stopDrumroll();
      isSpinning = false;
      spinButton.disabled = false;
      modeSwitcher.disabled = false;
      spinButton.classList.remove('is-spinning');
      if (spinLabel) spinLabel.textContent = 'SPIN';
      slotChassis.dataset.state = 'idle';
      statusText.textContent = 'Could not load a word — try spinning again';
      return;
    }

    const letters = entry.word.replace(/[^a-zA-Z]/g, '').toUpperCase().split('');
    const reelCount = letters.length;
    const prevWord = lastWordByMode[currentMode] || modeCfg.idleWord;
    const prevChars = prevWord.toUpperCase().split('');

    const reels = createReels(
      reelCount,
      letters.map((_, idx) => prevChars[idx % prevChars.length] || ALPHABET[idx % 26]),
      false
    );

    // All reels spin at slightly varied speeds and lock simultaneously at totalDurationMs
    const reelConfigs = reels.map((reel, idx) => {
      const stepsPerSec = 14 + Math.random() * 5;
      const totalSteps = Math.max(24, Math.round((totalDurationMs / 1000) * stepsPerSec));
      const startChar = prevChars[idx % prevChars.length] || ALPHABET[Math.floor(Math.random() * 26)];
      const seq = buildReelSequence(totalSteps, letters[idx], startChar);

      return {
        reel,
        seq,
        totalSteps,
        prevPos: 0
      };
    });

    const startTime = performance.now();
    let lastFrameTime = startTime;

    function tick(now) {
      const elapsed = now - startTime;
      const dtSec = Math.max(0.001, (now - lastFrameTime) / 1000);
      lastFrameTime = now;

      if (elapsed < totalDurationMs) {
        const progress = Math.min(1, elapsed / totalDurationMs);
        let anyReelStepped = false;
        let maxActiveVelocity = 0;

        for (let i = 0; i < reelConfigs.length; i += 1) {
          const cfg = reelConfigs[i];
          const pos = computeReelPosition(progress, cfg.totalSteps);
          const velocity = Math.abs(pos - cfg.prevPos) / dtSec;
          cfg.prevPos = pos;

          if (velocity > maxActiveVelocity) {
            maxActiveVelocity = velocity;
          }

          if (renderReelAt(cfg.reel, cfg.seq, pos, velocity)) {
            anyReelStepped = true;
          }
        }

        // Trigger mechanical drum tick synchronized to real letter crossings (Word mode)
        if (anyReelStepped && audio) {
          audio.playReelTick(maxActiveVelocity, currentMode);
        }

        activeFrameId = requestAnimationFrame(tick);
        return;
      }

      // Lock all reels onto their final target letters simultaneously
      for (let i = 0; i < reelConfigs.length; i += 1) {
        const cfg = reelConfigs[i];
        cfg.reel.locked = true;
        renderReelAt(cfg.reel, cfg.seq, cfg.totalSteps, 0);
        cfg.reel.el.classList.add('is-locked');
      }

      finishSpin(entry);
    }

    activeFrameId = requestAnimationFrame(tick);
  }

  function finishSpin(entry) {
    activeFrameId = null;
    lastWordByMode[currentMode] = entry.word;
    isSpinning = false;

    const modeCfg = MODES[currentMode] || MODES.dictionary;

    spinButton.disabled = false;
    modeSwitcher.disabled = false;
    spinButton.classList.remove('is-spinning');
    if (spinLabel) spinLabel.textContent = 'SPIN';
    slotChassis.dataset.state = 'revealed';

    statusText.textContent = modeCfg.revealedStatus;

    entrySyllables.textContent = entry.syllables || entry.word;
    entryPos.textContent = entry.partOfSpeech || '';
    entryPronunciation.textContent = entry.pronunciation || '';
    entryDefinition.textContent = entry.definition || '';
    entryLink.href = entry.url || `https://en.wiktionary.org/wiki/${encodeURIComponent(entry.word)}#English`;
    entryPanel.scrollTop = 0;
    entryPanel.dataset.visible = 'true';
    reelStage.setAttribute('aria-label', `Revealed word: ${entry.word}`);

    triggerHaptic(24);
    if (audio) {
      audio.playRevealFlourish(currentMode);
    }
  }

  // Initialize UI state
  if (audio && soundToggle) {
    soundToggle.checked = !audio.isMuted();
    soundToggle.addEventListener('change', () => {
      audio.unlock();
      audio.setMuted(!soundToggle.checked);
    });
  }

  modeInputs.forEach((input) => {
    input.addEventListener('change', () => {
      if (isSpinning) return;
      if (input.checked) {
        applyMode(input.value, true);
      }
    });
  });

  applyMode(currentMode, true);
  getLocalPool('dictionary').catch(() => {});
  getLocalPool('songs').catch(() => {});

  if (window.GlossareelAds && typeof window.GlossareelAds.initAdMob === 'function') {
    window.GlossareelAds.initAdMob().catch(() => {});
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      getLocalPool(currentMode).catch(() => {});
    }
  });

  spinButton.addEventListener('click', handleSpin);

  document.addEventListener('keydown', (event) => {
    const tag = document.activeElement && document.activeElement.tagName;
    if (
      event.code === 'Space' &&
      document.activeElement !== spinButton &&
      document.activeElement !== entryLink &&
      tag !== 'INPUT'
    ) {
      event.preventDefault();
      handleSpin();
    }
  });

  // Register offline Service Worker for PWA installability on Android & iOS
  if (
    'serviceWorker' in navigator &&
    (window.location.protocol === 'https:' ||
      window.location.hostname === 'localhost' ||
      window.location.hostname === '127.0.0.1')
  ) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  window.addEventListener('beforeunload', () => {
    if (audio) {
      audio.stopDrumroll();
    }
    if (activeFrameId !== null) {
      cancelAnimationFrame(activeFrameId);
    }
  });
})();
