/* FFF service worker — app shell offline cache. Bump CACHE when you ship changes. */
const CACHE = 'fff-v1.1.0-17535644';
const ASSETS = [
  './index.html',
  './core.js',
  './avatar.js',
  './trends.js',
  './manifest.json',
  './fonts.css',
  './fonts/cormorant-garamond.woff2',
  './fonts/cormorant-garamond-italic.woff2',
  './fonts/manrope.woff2',
  './fonts/plus-jakarta-sans.woff2',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put('./index.html', copy));
          return res;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  // Código (js/css/json): red primero para no quedarse con versiones viejas; caché sin conexión.
  if (/\.(js|css|json)$/.test(url.pathname) && !url.pathname.startsWith('/api/')) {
    event.respondWith(
      fetch(req)
        .then((res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); } return res; })
        .catch(() => caches.match(req))
    );
    return;
  }
  if (url.pathname.startsWith('/api/')) return; // nunca cachear la API de grupos

  // Fuentes e íconos: caché primero.
  event.respondWith(
    caches.match(req).then((cached) => cached || fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    }))
  );
});
