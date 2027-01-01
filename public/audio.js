(() => {
  'use strict';

  const PENTATONIC_HZ = [
    523.25, // C5
    587.33, // D5
    659.25, // E5
    783.99, // G5
    880.0,  // A5
    1046.5, // C6
    1174.66, // D6
    1318.51, // E6
    1567.98 // G6
  ];

  // Classic metallic bronze cymbal inharmonic ratios
  const CYMBAL_RATIOS = [1.0, 1.342, 1.2312, 1.6532, 1.9523, 2.1523];

  let ctx = null;
  let masterGain = null;
  let shortNoiseBuffer = null;
  let longNoiseBuffer = null;
  let muted = false;
  let lastTickTimeMs = 0;

  // Active snare drumroll scheduler state (Lyric mode)
  let drumrollTimer = null;
  let drumrollActive = false;

  try {
    muted = window.localStorage.getItem('glossareel:muted') === '1';
  } catch {
    muted = false;
  }

  function ensureContext() {
    if (ctx) return ctx;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;

    ctx = new AudioCtx();

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-12, ctx.currentTime);
    compressor.knee.setValueAtTime(16, ctx.currentTime);
    compressor.ratio.setValueAtTime(4.5, ctx.currentTime);
    compressor.attack.setValueAtTime(0.003, ctx.currentTime);
    compressor.release.setValueAtTime(0.14, ctx.currentTime);

    masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(muted ? 0 : 0.76, ctx.currentTime);

    masterGain.connect(compressor);
    compressor.connect(ctx.destination);

    const sampleRate = ctx.sampleRate;

    // Short decaying white-noise buffer for mechanical ticks and snare strokes
    const shortLen = Math.floor(sampleRate * 0.16);
    shortNoiseBuffer = ctx.createBuffer(1, shortLen, sampleRate);
    const shortData = shortNoiseBuffer.getChannelData(0);
    for (let i = 0; i < shortLen; i += 1) {
      shortData[i] = Math.random() * 2 - 1;
    }

    // Longer white-noise buffer for crash cymbal shimmer
    const longLen = Math.floor(sampleRate * 1.6);
    longNoiseBuffer = ctx.createBuffer(1, longLen, sampleRate);
    const longData = longNoiseBuffer.getChannelData(0);
    for (let i = 0; i < longLen; i += 1) {
      longData[i] = Math.random() * 2 - 1;
    }

    return ctx;
  }

  /**
   * Synchronously unlocks/resumes Web Audio inside a user gesture handler
   * (essential for iOS Safari/WKWebView 'suspended' & 'interrupted' states,
   * Android Chrome, and desktop autoplay rules).
   */
  function unlock() {
    const audioCtx = ensureContext();
    if (!audioCtx) return;
    if (audioCtx.state !== 'running') {
      audioCtx.resume().catch(() => {});
    }
  }

  /**
   * Stops active loops and suspends Web Audio when the app moves to the background.
   */
  function suspend() {
    stopDrumroll();
    if (ctx && ctx.state === 'running' && typeof ctx.suspend === 'function') {
      ctx.suspend().catch(() => {});
    }
  }

  function isMuted() {
    return muted;
  }

  function setMuted(nextMuted) {
    muted = Boolean(nextMuted);
    try {
      window.localStorage.setItem('glossareel:muted', muted ? '1' : '0');
    } catch {
      // Ignore storage failures
    }
    if (ctx && masterGain) {
      masterGain.gain.setTargetAtTime(muted ? 0 : 0.76, ctx.currentTime, 0.02);
    }
  }

  function connectToMaster(node, panValue) {
    if (!ctx || !masterGain) return;
    if (typeof panValue === 'number' && panValue !== 0 && typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(panValue, ctx.currentTime);
      node.connect(panner);
      panner.connect(masterGain);
    } else {
      node.connect(masterGain);
    }
  }

  function scheduleNoiseClick(startTime, freq, q, gainLevel, duration) {
    if (!ctx || !masterGain || !shortNoiseBuffer || muted) return;

    const src = ctx.createBufferSource();
    src.buffer = shortNoiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(freq, startTime);
    filter.Q.setValueAtTime(q, startTime);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(gainLevel, startTime + 0.0025);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(masterGain);

    src.start(startTime);
    src.stop(startTime + duration + 0.01);
  }

  function scheduleTone({
    startTime,
    freq,
    endFreq,
    type = 'sine',
    gainLevel = 0.14,
    attack = 0.006,
    duration = 0.22,
    pan = 0
  }) {
    if (!ctx || !masterGain || muted) return;

    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, startTime);
    if (typeof endFreq === 'number') {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), startTime + duration);
    }

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(gainLevel, startTime + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

    osc.connect(gain);
    connectToMaster(gain, pan);

    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }

  /* ── Acoustic Percussion Synthesizers (Lyric Mode) ──────────────────────── */

  /**
   * Synthesizes a single snare drum stroke with dual layers:
   * crisp snare-wire noise + resonant wooden/metal shell body.
   */
  function scheduleSnareStroke(startTime, intensity, handSign, isAccent) {
    if (!ctx || !masterGain || !shortNoiseBuffer || muted) return;

    const vel = Math.max(0.08, Math.min(1.0, intensity));
    const pan = handSign * 0.14;
    const wireDuration = isAccent ? 0.16 : 0.068 + vel * 0.032;

    // Layer 1: Snare wires (high-passed crisp rattle)
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = shortNoiseBuffer;

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(1400 + vel * 600, startTime);

    const peak = ctx.createBiquadFilter();
    peak.type = 'peaking';
    peak.frequency.setValueAtTime(3200 + handSign * 180, startTime);
    peak.Q.setValueAtTime(1.4, startTime);
    peak.gain.setValueAtTime(isAccent ? 6 : 3.5, startTime);

    const wireGain = ctx.createGain();
    wireGain.gain.setValueAtTime(0.0001, startTime);
    wireGain.gain.linearRampToValueAtTime(vel * (isAccent ? 0.34 : 0.22), startTime + 0.002);
    wireGain.gain.exponentialRampToValueAtTime(0.0001, startTime + wireDuration);

    noiseSrc.connect(hp);
    hp.connect(peak);
    peak.connect(wireGain);
    connectToMaster(wireGain, pan);

    noiseSrc.start(startTime);
    noiseSrc.stop(startTime + wireDuration + 0.015);

    // Layer 2: Drumhead shell body (subtle left/right hand pitch nuance)
    const headBase = 212 + handSign * 8 + (Math.random() - 0.5) * 6;
    scheduleTone({
      startTime,
      freq: isAccent ? headBase + 38 : headBase,
      endFreq: 148 + handSign * 4,
      type: 'triangle',
      gainLevel: vel * (isAccent ? 0.28 : 0.15),
      attack: 0.0018,
      duration: isAccent ? 0.095 : 0.048,
      pan
    });
  }

  /**
   * Deep, punchy acoustic kick drum with sub-bass drop and beater attack.
   */
  function scheduleKickDrum(startTime, intensity) {
    if (!ctx || !masterGain || muted) return;
    const vel = Math.max(0.2, Math.min(1.0, intensity));

    scheduleTone({
      startTime,
      freq: 145,
      endFreq: 42,
      type: 'sine',
      gainLevel: vel * 0.56,
      attack: 0.003,
      duration: 0.28
    });

    // Subtle beater click for punch on phone speakers
    scheduleNoiseClick(startTime, 2400, 1.5, vel * 0.18, 0.016);
  }

  /**
   * Tuned rack/floor tom hit for rhythmic reel-lock fills in Lyric mode.
   */
  function scheduleTomHit(startTime, startFreq, endFreq, intensity, pan) {
    if (!ctx || !masterGain || muted) return;
    const vel = Math.max(0.15, Math.min(1.0, intensity));

    scheduleTone({
      startTime,
      freq: startFreq,
      endFreq,
      type: 'sine',
      gainLevel: vel * 0.3,
      attack: 0.0025,
      duration: 0.17,
      pan
    });

    scheduleTone({
      startTime,
      freq: startFreq * 1.48,
      endFreq: endFreq * 1.35,
      type: 'triangle',
      gainLevel: vel * 0.08,
      attack: 0.002,
      duration: 0.07,
      pan
    });

    scheduleNoiseClick(startTime, 1800, 2.2, vel * 0.1, 0.02);
  }

  /**
   * Lush bronze crash cymbal combining metallic inharmonic partials + high-passed sizzle.
   */
  function scheduleCrashCymbal(startTime, intensity) {
    if (!ctx || !masterGain || !longNoiseBuffer || muted) return;
    const vel = Math.max(0.2, Math.min(1.0, intensity));

    // Shimmering high-frequency cymbal wash
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = longNoiseBuffer;

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(4200, startTime);

    const shelf = ctx.createBiquadFilter();
    shelf.type = 'highshelf';
    shelf.frequency.setValueAtTime(7500, startTime);
    shelf.gain.setValueAtTime(4, startTime);

    const washGain = ctx.createGain();
    washGain.gain.setValueAtTime(0.0001, startTime);
    washGain.gain.linearRampToValueAtTime(vel * 0.28, startTime + 0.008);
    washGain.gain.exponentialRampToValueAtTime(vel * 0.085, startTime + 0.32);
    washGain.gain.exponentialRampToValueAtTime(0.0001, startTime + 1.45);

    noiseSrc.connect(hp);
    hp.connect(shelf);
    shelf.connect(washGain);
    washGain.connect(masterGain);

    noiseSrc.start(startTime);
    noiseSrc.stop(startTime + 1.5);

    // Metallic bronze overtone cluster
    const baseFreq = 320;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(6200, startTime);
    bp.Q.setValueAtTime(0.85, startTime);

    const metalGain = ctx.createGain();
    metalGain.gain.setValueAtTime(0.0001, startTime);
    metalGain.gain.linearRampToValueAtTime(vel * 0.08, startTime + 0.005);
    metalGain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.85);

    bp.connect(metalGain);
    metalGain.connect(masterGain);

    CYMBAL_RATIOS.forEach((ratio) => {
      const osc = ctx.createOscillator();
      osc.type = 'square';
      osc.frequency.setValueAtTime(baseFreq * ratio, startTime);
      osc.connect(bp);
      osc.start(startTime);
      osc.stop(startTime + 0.9);
    });
  }

  /**
   * Starts a continuous, crescendoing alternating-hand snare drumroll
   * synchronized to the spin duration in Lyric mode.
   */
  function startDrumroll(totalDurationMs) {
    stopDrumroll();
    unlock();
    if (!ctx) return;

    drumrollActive = true;
    const rollStartSec = ctx.currentTime + 0.05;
    const rollDurationSec = Math.max(2.0, (totalDurationMs || 4500) / 1000);
    const rollEndSec = rollStartSec + rollDurationSec;

    let nextStrokeSec = rollStartSec;
    let strokeCount = 0;

    function scheduleAhead() {
      if (!drumrollActive || !ctx) return;
      const horizonSec = Math.min(rollEndSec - 0.04, ctx.currentTime + 0.14);

      while (nextStrokeSec < horizonSec) {
        const progress = Math.max(0, Math.min(1, (nextStrokeSec - rollStartSec) / rollDurationSec));
        // Smooth rock crescendo: starts restrained and swells intensely into the finale
        const intensity = 0.22 + Math.pow(progress, 1.55) * 0.64;
        const handSign = strokeCount % 2 === 0 ? -1 : 1;
        // Subtle organic micro-timing jitter so the roll feels human, not mechanical
        const jitter = (Math.random() - 0.5) * 0.004;

        scheduleSnareStroke(nextStrokeSec + jitter, intensity, handSign, false);

        // Roll cadence tightens slightly as tension builds (from ~15/sec to ~20/sec)
        const stepSec = 0.066 - progress * 0.017;
        nextStrokeSec += stepSec;
        strokeCount += 1;
      }

      if (nextStrokeSec >= rollEndSec - 0.04) {
        stopDrumroll();
      }
    }

    scheduleAhead();
    drumrollTimer = window.setInterval(scheduleAhead, 45);
  }

  function stopDrumroll() {
    drumrollActive = false;
    if (drumrollTimer !== null) {
      window.clearInterval(drumrollTimer);
      drumrollTimer = null;
    }
  }

  /* ── Mode-Aware Public Sound Hooks ──────────────────────────────────────── */

  /**
   * Tactile launch sound when pressing SPIN.
   * - Word mode: mechanical push-bar ratchet spin-up
   * - Lyric mode: crisp drumstick tap + kick launch into snare drumroll
   */
  function playSpinStart(mode, totalDurationMs) {
    unlock();
    if (!ctx) return;

    if (mode === 'songs') {
      if (!muted) {
        const now = ctx.currentTime;
        // Crisp rim/stick tap + punchy launch kick
        scheduleNoiseClick(now, 2800, 3.4, 0.22, 0.022);
        scheduleKickDrum(now + 0.01, 0.55);
      }
      startDrumroll(totalDurationMs);
      return;
    }

    stopDrumroll();
    if (muted) return;
    const now = ctx.currentTime;

    scheduleTone({
      startTime: now,
      freq: 190,
      endFreq: 420,
      type: 'triangle',
      gainLevel: 0.15,
      attack: 0.004,
      duration: 0.11
    });

    const offsets = [0.008, 0.036, 0.068, 0.104];
    offsets.forEach((offset, idx) => {
      scheduleNoiseClick(now + offset, 1400 + idx * 280, 2.8, 0.16 - idx * 0.02, 0.028);
    });
  }

  /**
   * Mechanical slot-drum tick synced to reel letter crossings (Word mode only;
   * Lyric mode uses the continuous crescendoing snare drumroll instead).
   */
  function playReelTick(velocityStepsPerSec, mode) {
    if (mode === 'songs') return;
    if (!ctx || muted || ctx.state !== 'running') return;

    const nowMs = performance.now();
    const minIntervalMs = velocityStepsPerSec > 12 ? 36 : 48;
    if (nowMs - lastTickTimeMs < minIntervalMs) return;
    lastTickTimeMs = nowMs;

    const now = ctx.currentTime;
    const speedFactor = Math.max(0, Math.min(1, velocityStepsPerSec / 22));
    const clickFreq = 1250 + speedFactor * 950 + (Math.random() - 0.5) * 140;
    const bodyFreq = 320 + speedFactor * 160;
    const level = 0.075 + speedFactor * 0.045;

    scheduleNoiseClick(now, clickFreq, 3.2, level, 0.022);
    scheduleTone({
      startTime: now,
      freq: bodyFreq,
      endFreq: bodyFreq * 0.65,
      type: 'triangle',
      gainLevel: level * 0.52,
      attack: 0.002,
      duration: 0.028
    });
  }

  /**
   * Reel lock accent as each letter snaps into place left-to-right:
   * - Word mode: mechanical detent clack + ascending pentatonic chime
   * - Lyric mode: percussive tom-fill hit stepping into the finale
   */
  function playReelLock(reelIndex, totalReels, mode) {
    if (!ctx || muted || ctx.state !== 'running') return;
    const now = ctx.currentTime;

    if (mode === 'songs') {
      const ratio = totalReels <= 1 ? 0.5 : reelIndex / (totalReels - 1);
      // Classic descending rack-to-floor tom fill across locking reels
      const startFreq = 250 - ratio * 115;
      const endFreq = 155 - ratio * 75;
      const pan = -0.28 + ratio * 0.56;
      scheduleTomHit(now, startFreq, endFreq, 0.48 + ratio * 0.26, pan);
      return;
    }

    scheduleNoiseClick(now, 1950, 2.0, 0.2, 0.036);
    scheduleTone({
      startTime: now,
      freq: 260,
      endFreq: 115,
      type: 'triangle',
      gainLevel: 0.16,
      attack: 0.002,
      duration: 0.065
    });

    const scaleIndex = totalReels <= 1
      ? 4
      : Math.min(
        PENTATONIC_HZ.length - 1,
        Math.round((reelIndex / (totalReels - 1)) * 5)
      );
    const baseNote = PENTATONIC_HZ[scaleIndex];

    scheduleTone({
      startTime: now + 0.004,
      freq: baseNote,
      type: 'sine',
      gainLevel: 0.11,
      attack: 0.004,
      duration: 0.24
    });
    scheduleTone({
      startTime: now + 0.004,
      freq: baseNote * 2,
      type: 'sine',
      gainLevel: 0.032,
      attack: 0.004,
      duration: 0.14
    });
  }

  /**
   * Finale sound when the final reel snaps in and reveals the word:
   * - Word mode: warm arpeggiated harmonic chime flourish
   * - Lyric mode: crisp drumroll cutoff + big rock percussion slam (kick + snare flam + crash cymbal)
   */
  function playRevealFlourish(mode) {
    stopDrumroll();
    if (!ctx || muted || ctx.state !== 'running') return;
    const now = ctx.currentTime;

    if (mode === 'songs') {
      // Big rock percussion reveal: tight snare flam + booming kick + shimmering crash cymbal
      scheduleSnareStroke(now, 0.72, -1, true);
      scheduleSnareStroke(now + 0.016, 0.96, 1, true);
      scheduleKickDrum(now + 0.012, 1.0);
      scheduleCrashCymbal(now + 0.014, 0.95);
      return;
    }

    // Single crisp mechanical detent clack as all Word reels lock in unison
    scheduleNoiseClick(now, 1950, 2.0, 0.2, 0.036);
    scheduleTone({
      startTime: now,
      freq: 260,
      endFreq: 115,
      type: 'triangle',
      gainLevel: 0.16,
      attack: 0.002,
      duration: 0.065
    });

    const notes = [523.25, 659.25, 783.99, 987.77, 1174.66, 1567.98];

    notes.forEach((freq, idx) => {
      const t = now + idx * 0.052;
      const isTop = idx === notes.length - 1;

      scheduleTone({
        startTime: t,
        freq,
        type: 'triangle',
        gainLevel: isTop ? 0.16 : 0.115,
        attack: 0.006,
        duration: isTop ? 0.95 : 0.56
      });

      scheduleTone({
        startTime: t + 0.005,
        freq: freq * 2,
        type: 'sine',
        gainLevel: isTop ? 0.055 : 0.028,
        attack: 0.008,
        duration: isTop ? 0.72 : 0.34
      });
    });

    const rootFreq = 261.63;
    scheduleTone({
      startTime: now + 0.02,
      freq: rootFreq,
      type: 'sine',
      gainLevel: 0.14,
      attack: 0.025,
      duration: 1.05
    });
    scheduleTone({
      startTime: now + 0.04,
      freq: rootFreq * 1.5,
      type: 'sine',
      gainLevel: 0.085,
      attack: 0.03,
      duration: 0.95
    });
  }

  window.GlossareelAudio = {
    unlock,
    suspend,
    isMuted,
    setMuted,
    playSpinStart,
    playReelTick,
    playReelLock,
    playRevealFlourish,
    stopDrumroll
  };
})();
