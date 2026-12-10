// Nachlese – Service Worker: hält die App selbst offline bereit. Die Artikel liegen in IndexedDB (backend.js).
const VERSION = 'nachlese-10'; // bei jeder Änderung an der App hochzählen, ebenso NL_VERSION in config.js
const SHELL = ['./', 'index.html', 'reader.css', 'app.css', 'config.js', 'shared.js', 'backend.js', 'reader.js', 'app.js',
  'manifest.webmanifest', 'icons/icon32.png', 'icons/icon128.png', 'icons/icon192.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Eigene Dateien: erst aus dem Netz (damit Updates sofort ankommen), ohne Netz aus dem Speicher.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith((async () => {
    try {
      // no-cache: beim Server nachfragen, ob es eine neuere Datei gibt, statt eine alte aus dem Browser-Speicher zu nehmen.
      const res = await fetch(e.request.url, { cache: 'no-cache', credentials: 'same-origin' });
      if (res.ok) { const c = await caches.open(VERSION); c.put(e.request, res.clone()); }
      return res;
    } catch {
      const hit = await caches.match(e.request, { ignoreSearch: true });
      if (hit) return hit;
      if (e.request.mode === 'navigate') return caches.match('index.html');
      throw new Error('offline');
    }
  })());
});
