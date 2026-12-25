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
| **Word Pool** | **350** curated English dictionary words (`public/data/wiktionary-words.json`), rotating **10–25** words every 24h from Wiktionary | **350** iconic, singable English song-lyric words (`public/data/song-words.json`), rotating **10–25** words every 24h from a **224-word** curated reserve bank (`data/song-words-reserve.json`) |
| **Tagline & Idle Reel** | *Spin the reel. Meet your word.* (`SPIN`) | *Spin the reel. Find the melody.* (`SING`) |
| **Reveal Prompt** | *Press SPIN to draw again* | *Sing a lyric with this word* |
| **Visual Theme** | Warm editorial paper + Material 3 Expressive light theme (`#FFF8F6`) with serif masthead | Tron neon grid dark theme (`#050914`) with blocky rock-and-roll display typography |
| **Spin Audio** | Mechanical push-bar ratchet launch + reel ticks synced to letter crossings | Drumstick tap & kick launch into a continuous, crescendoing alternating-hand snare drumroll |
| **Reveal Audio** | Mechanical detent clack + warm arpeggiated harmonic chime flourish | Rock percussion finale (snare flam, kick drum, and bronze crash cymbal) |

---

## Dictionary Source & Offline Support

- **Daily 24-Hour Word Rotation:** Every 24 hours, the Node.js server automatically replaces **10–25** random words in each active pool:
  - **Regular Mode:** Fetches fresh, filtered English lemmas (4–12 letters, IPA pronunciation, hyphenated syllables, and clean definitions) politely from Wiktionary's public Action & REST APIs using sequential throttling, a compliant `User-Agent`, and `429`/`Retry-After` backoff—keeping daily usage to a few dozen requests (well within Wikimedia's 200 req/min limit).
  - **Lyric Mode:** Swaps 10–25 active words with the curated 224-word reserve bank (`data/song-words-reserve.json`) so every Lyric prompt stays singable and works even in offline mode.
  - Configure via optional environment variables: `ROTATION_ENABLED` (`0` to disable), `ROTATION_INTERVAL_MS` (default `86400000`), `ROTATION_MIN_WORDS` (`10`), `ROTATION_MAX_WORDS` (`25`), `ROTATE_ON_STARTUP` (`1` to rotate immediately at boot), and `WIKTIONARY_USER_AGENT`.
- **Live Wiktionary Enrichment:** When running on the Node.js server with internet access, `GET /api/word` enriches definitions and parts of speech live from the free public **Wiktionary REST API** (`https://en.wiktionary.org/api/rest_v1/page/definition/<word>`)—no API key required—with bounded in-memory caching and automatic fallback to bundled definitions.
- **Health Endpoint:** `GET /api/health` returns server status, active word counts for both pools, and current daily rotation status.
- **100% Offline Capable:** When offline, installed as a PWA, or packaged inside native Android/iOS Capacitor shells, GLOSSAREEL draws directly from its bundled JSON datasets. Set `OFFLINE_ONLY=1` to force offline-only behavior on the Node.js server (Lyric reserve rotation still runs locally).
- **Attribution:** Every revealed word links to its full English Wiktionary entry (`en.wiktionary.org`). Wiktionary text is available under the [Creative Commons Attribution-ShareAlike 4.0 License](https://creativecommons.org/licenses/by-sa/4.0/).

---

## Run Locally

Requires **Node.js 20+** (no third-party runtime dependencies required).

```bash
npm start
```

The server listens on `PORT` (default `8080`, available at `http://localhost:8080`). To run without calling the live Wiktionary API:

```bash
OFFLINE_ONLY=1 npm start
```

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
npm install @capacitor/core @capacitor/android @capacitor/ios
npm run cap:add:android
npm run cap:add:ios
npm run cap:sync
npm run cap:open:android
npm run cap:open:ios
```

---

## License

Personal and noncommercial use of GLOSSAREEL is free under the [PolyForm Noncommercial License 1.0.0](./LICENSE). Commercial or ad-supported use is not permitted under this license and requires a separate paid license from the author (`@rgabby`).
