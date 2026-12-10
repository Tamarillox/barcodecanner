'use strict';

const CACHE_NAME = 'ean-scanner-pwa-v2';
const STATIC_ASSETS = [
  './',
  './index.html',
  './styles.css?v=2',
  './config.js?v=2',
  './validator.js',
  './crypto.js',
  './realtime.js',
  './scanner.js',
  './app.js?v=2',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
  './vendor/supabase.min.js',
  './vendor/zxing.min.js',
  './vendor/qrcode.min.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Never intercept external Supabase requests or WebSockets
  if (url.origin !== self.location.origin) {
    return;
  }

  // Cache-first ONLY for immutable vendor bundles and PNG icons
  const isCacheFirst =
    url.pathname.includes('/vendor/') || url.pathname.endsWith('.png');

  if (isCacheFirst) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((resp) => {
          const copy = resp.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
          return resp;
        });
      })
    );
    return;
  }

  // Network-first for HTML, JS, CSS, and config so updates arrive immediately
  event.respondWith(
    fetch(req)
      .then((resp) => {
        const copy = resp.clone();
        caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
        return resp;
      })
      .catch(() => caches.match(req))
  );
});
