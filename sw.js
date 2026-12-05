/* SokeriJet service worker: network-first, cache fallback, no third parties. */
const VERSION = 'sokerijet-v1';
const SHELL = [
  './',
  './index.html',
  './planner.html',
  './manifest.webmanifest',
  './assets/css/base.css',
  './assets/css/landing.css',
  './assets/css/planner.css',
  './assets/js/cities.js',
  './assets/js/timezone.js',
  './assets/js/planner.js',
  './assets/js/checklist.js',
  './assets/js/ics.js',
  './assets/js/planner-ui.js',
  './assets/js/pwa.js',
  './assets/fonts/instrument-serif-normal-latin.woff2',
  './assets/fonts/instrument-serif-italic-latin.woff2',
  './assets/fonts/instrument-serif-normal-latin-ext.woff2',
  './assets/fonts/instrument-serif-italic-latin-ext.woff2',
  './assets/fonts/inter-tight-normal-latin.woff2',
  './assets/fonts/inter-tight-normal-latin-ext.woff2',
  './assets/img/icon.svg',
  './assets/img/icon-192.png',
  './assets/img/icon-512.png',
  './assets/img/icon-maskable-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(VERSION)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith(networkFirst(request));
});

async function networkFirst(request) {
  const cache = await caches.open(VERSION);
  try {
    const response = await fetch(request);
    if (response && response.ok) cache.put(request, response.clone());
    return response;
  } catch {
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;
    if (request.mode === 'navigate') {
      return (await cache.match('./planner.html')) || (await cache.match('./index.html'));
    }
    return new Response('Offline', { status: 503, headers: { 'content-type': 'text/plain' } });
  }
}
