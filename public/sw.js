const CACHE_NAME = 'glossareel-v20';
const APP_SHELL = [
  '/',
  '/index.html',
  '/privacy.html',
  '/styles.css',
  '/audio.js',
  '/rotation.js',
  '/ads.js',
  '/app.js',
  '/manifest.webmanifest',
  '/fonts/Saira-SemiBold.woff2',
  '/data/wiktionary-words.json',
  '/data/wiktionary-words-reserve.json',
  '/data/song-words.json',
  '/data/song-words-reserve.json',
  '/icons/icon-192.png',
  '/icons/icon-192-dark.png',
  '/icons/icon-512.png',
  '/icons/icon-512-dark.png',
  '/icons/apple-touch-icon.png',
  '/icons/apple-touch-icon-dark.png',
  '/icons/favicon-32.png',
  '/icons/favicon-32-dark.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) {
    return;
  }
  if (url.pathname.startsWith('/api/')) {
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached || Response.error());

      return cached || networkFetch;
    })
  );
});
