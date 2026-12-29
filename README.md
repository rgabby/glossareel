# GLOSSAREEL

*Spin the reel. Meet your word.*

**GLOSSAREEL** is a web, Android, and iOS random word and song-lyric slot-machine app. Inspired by the party game **Grab the Mic**, GLOSSAREEL was created to expand word availability beyond a fixed physical deck—giving players a much larger, replayable pool of dictionary words and singable song lyrics with a tactile slot-machine reveal.

---

## Features & Functionality

### Core Experience
- **Slot-Machine Reel Animation:** Press the full-pill **SPIN** button (or `Space` on desktop) to spin virtualized letter reels for a random duration between **3.0 and 7.0 seconds**, complete with high-speed motion blur, smooth cosine braking, tactile overshoot snap-back, and simultaneous lock-in.
- **Repeat Avoidance:** Selects words randomly while preventing immediate back-to-back repeats within the active mode.
- **Rich Dictionary Cards:** Each revealed word displays its syllable breakdown, part of speech, phonetic pronunciation, definition, and a direct link to its full English Wiktionary entry.
- **Procedural Web Audio & Haptics:** Synthesizes all sound effects in real time via the Web Audio API (with a persistent mute toggle in the header) and pairs spin and reveal moments with subtle vibration haptics on supported mobile devices.
- **Persistent Preferences:** Remembers your selected mode and sound mute state across sessions, with pre-paint theme restoration so the app opens directly in the right theme.
- **Offline-First & Cross-Platform:** Runs on a zero-dependency Node.js server and works fully offline as an installable Progressive Web App (PWA) or native Android/iOS app via Capacitor.

### Regular Mode (`Word`) vs. Lyric Mode (`Lyric`)

Switch between modes anytime using the pill toggle at the top of the app. While both modes share the same 3–7 second slot-machine reveal and Wiktionary entry card, they differ in word pool, visual design, prompts, and audio:

| Feature | Regular Mode (**Word**) | Lyric Mode (**Lyric**) |
| --- | --- | --- |
| **Purpose** | General word discovery or harder vocabulary challenges | *Grab the Mic*-style song lyric gameplay |
| **Word Pool** | **350** active English dictionary words (`public/data/wiktionary-words.json`) + **3,000-word** local reserve (`public/data/wiktionary-words-reserve.json`) | **350** active singable English song-lyric words (`public/data/song-words.json`) + **3,000-word** local reserve (`public/data/song-words-reserve.json`) |
| **Tagline & Idle Reel** | *Spin the reel. Meet your word.* (`SPIN`) | *Spin the reel. Find the melody.* (`SING`) |
| **Reveal Prompt** | *Press SPIN to draw again* | *Sing a lyric with this word* |
| **Visual Theme** | Warm editorial paper + Material 3 Expressive light theme (`#FFF8F6`) with serif masthead | Tron neon grid dark theme (`#050914`) with blocky rock-and-roll display typography |
| **Spin Audio** | Mechanical push-bar ratchet launch + reel ticks synced to letter crossings | Drumstick tap & kick launch into a continuous, crescendoing alternating-hand snare drumroll |
| **Reveal Audio** | Mechanical detent clack + warm arpeggiated harmonic chime flourish | Rock percussion finale (snare flam, kick drum, and bronze crash cymbal) |

---

## On-Device Rotation & Offline Support

- **Zero-Server 24-Hour Shuffled-Queue Rotation:** Both modes run **100% on-device** via `public/rotation.js` and IndexedDB—no backend server or runtime external API calls required for web, PWA, or native Android/iOS apps:
  - Every 24 hours, **10–25** random words in the active 350-word deck are replaced from a pre-shuffled **3,000-word** local reserve queue (~6 months of strictly unique daily rotations before any retired word re-enters the queue).
  - Bumping `PACK_VERSION` in `public/rotation.js` seamlessly refreshes the reserve queue on future app updates while preserving each device's current active deck.
- **100% Offline Capable:** All active and reserve datasets live inside `public/data/`, pre-cached by `public/sw.js` for PWAs and bundled natively by Capacitor for Android/iOS.
- **Health Endpoint:** When serving via the optional Node.js static server, `GET /api/health` returns server status and active + reserve word counts for both modes.
- **Attribution:** Every revealed word links directly to its full English Wiktionary entry (`en.wiktionary.org`). Reserve definitions are adapted from [Open English WordNet](https://github.com/globalwordnet/english-wordnet) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)), with IPA pronunciations derived from the [CMU Pronouncing Dictionary](https://github.com/cmusphinx/cmudict) and syllable breaks from the public-domain Moby Hyphenation List.

---

## Run Locally

Requires **Node.js 20+** (no third-party runtime dependencies required).

```bash
npm start
```

The server listens on `PORT` (default `8080`, available at `http://localhost:8080`). Because all rotation and word pools run client-side, you can also serve `public/` directly from any static host (or package it with Capacitor) with no server required.

---

## Run as an Android or iOS App

### Option 1: Install as a Progressive Web App (PWA)
Once deployed to an HTTPS URL:
- **iOS (Safari):** Tap **Share → Add to Home Screen**
- **Android (Chrome):** Tap **Menu → Install app**

Includes `public/manifest.webmanifest`, `public/sw.js` offline caching, custom app icons, pre-paint mode restoration, and safe-area layout insets.

### Option 2: Package as Native Android & iOS Apps (Capacitor)
`capacitor.config.json` is preconfigured with `webDir: "public"` so the bundled word pools work offline inside native shells with no backend hosting required:

```bash
npm install --no-save @capacitor/core @capacitor/android @capacitor/ios
npm run cap:add:android
npm run cap:add:ios
npm run cap:sync
npm run cap:open:android
npm run cap:open:ios
```

---

## License

Personal and noncommercial use of GLOSSAREEL is free under the [PolyForm Noncommercial License 1.0.0](./LICENSE). Commercial or ad-supported use is not permitted under this license and requires a separate paid license from the author (`@rgabby`).
