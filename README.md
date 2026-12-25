# GLOSSAREEL

*Spin the reel. Meet your word.*

A web, Android, and iOS app that randomly picks a word from **Wiktionary**—or common English song lyrics—using a full-pill **SPIN** button, a simultaneous slot-machine letter-rolling animation (randomly lasting between **3.0 and 7.0 seconds**), and synced Web Audio sound effects.

## Modes
- **Word** (*Spin the reel. Meet your word.*): 304 curated English dictionary entries (`public/data/wiktionary-words.json`) in a warm editorial + Material 3 Expressive light theme, with mechanical reel ticks and a harmonic chime reveal flourish.
- **Lyric** (*Spin the reel. Find the melody.*): 287 iconic, singable English song lyric words (`public/data/song-words.json`) in a Tron neon grid dark theme with blocky rock-and-roll title typography, a crescendoing alternating-hand snare drumroll, and a rock kick/snare/crash-cymbal percussion finale.

## Dictionary Source & Offline Support
- When online on the Node.js server, `GET /api/word` enriches definitions live from the free public **Wiktionary REST API** (`https://en.wiktionary.org/api/rest_v1/page/definition/<word>`)—no API key required—with in-memory caching.
- When offline, in an installed PWA, or packaged inside native Android/iOS Capacitor apps, GLOSSAREEL runs 100% locally from its bundled JSON datasets (`OFFLINE_ONLY=1` also forces offline-only server mode).
- Every revealed word links to its full English Wiktionary page (`en.wiktionary.org`). Wiktionary text is available under the [Creative Commons Attribution-ShareAlike 4.0 License](https://creativecommons.org/licenses/by-sa/4.0/).

## Run Locally

```bash
npm start
```

The server listens on `PORT` (default `8080`).

## Run as an Android or iOS App

### Option 1: Install as a Progressive Web App (PWA)
Once deployed to an HTTPS URL:
- **iOS (Safari)**: Tap **Share → Add to Home Screen**
- **Android (Chrome)**: Tap **Menu → Install app**

Includes `public/manifest.webmanifest`, `public/sw.js` offline caching, app icons, pre-paint mode restoration, and safe-area layout insets.

### Option 2: Package as Native Android & iOS Apps (Capacitor)
`capacitor.config.json` is preconfigured with `webDir: "public"` so the bundled datasets work offline inside native shells with no hosting required:

```bash
npm install @capacitor/core @capacitor/android @capacitor/ios
npm run cap:add:android
npm run cap:add:ios
npm run cap:sync
npm run cap:open:android
npm run cap:open:ios
```
