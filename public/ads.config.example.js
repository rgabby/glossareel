/**
 * Local AdMob production configuration template.
 *
 * To keep real AdMob IDs out of your public git repository:
 * 1. Copy this file to `public/ads.config.js` (already listed in `.gitignore`).
 * 2. Replace the IDs below with your real AdMob banner ad unit IDs and set
 *    `isTesting: false`.
 * 3. Load it before `./ads.js` in `public/index.html` for release builds
 *    (or inject it during your CI/release build before `npm run cap:sync`):
 *
 *      <script src="./ads.config.js" defer></script>
 *      <script src="./ads.js" defer></script>
 */
window.GLOSSAREEL_ADS_CONFIG = {
  isTesting: false,
  androidBannerId: 'ca-app-pub-XXXXXXXXXXXXXXXX/YYYYYYYYYY',
  iosBannerId: 'ca-app-pub-XXXXXXXXXXXXXXXX/ZZZZZZZZZZ'
};
