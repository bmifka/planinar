/* Service worker: aplikacija radi offline, pločice karata se spremaju u memoriju */
const APP_CACHE = 'app-v10';
const TILE_CACHE = 'tiles-v1';
const APP_FILES = [
  './', 'index.html', 'about.html', 'style.css', 'app.js', 'manifest.webmanifest',
  'vendor/leaflet.js', 'vendor/leaflet.css',
  'vendor/images/layers.png', 'vendor/images/layers-2x.png',
  'vendor/images/marker-icon.png', 'vendor/images/marker-icon-2x.png', 'vendor/images/marker-shadow.png',
  'icons/icon-192.png', 'icons/icon-512.png', 'meteo.js', 'geoid.js', 'profile.js',
];
const TILE_HOSTS = ['tile.opentopomap.org', 'server.arcgisonline.com', 'tile.waymarkedtrails.org'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(APP_CACHE).then((c) => c.addAll(APP_FILES.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('app-') && k !== APP_CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Pločice karata: prvo iz memorije, inače s mreže (i spremi što si pregledao)
  if (TILE_HOSTS.includes(url.hostname)) {
    e.respondWith((async () => {
      const cache = await caches.open(TILE_CACHE);
      const hit = await cache.match(req.url, { ignoreVary: true });
      if (hit) return hit;
      try {
        const res = await fetch(req);
        if (res.ok && res.type !== 'opaque') cache.put(req.url, res.clone());
        return res;
      } catch {
        return new Response('', { status: 504, statusText: 'offline' });
      }
    })());
    return;
  }

  // Kopija meteo popisa (meteo/*.json) uvijek ide s mreže
  if (url.origin === self.location.origin && /\/meteo\/[^/]+\.json$/.test(url.pathname)) return;

  // Datoteke aplikacije: iz memorije odmah, a u pozadini osvježi s mreže
  if (url.origin === self.location.origin) {
    e.respondWith((async () => {
      const cache = await caches.open(APP_CACHE);
      const hit = await cache.match(req, { ignoreSearch: true });
      const net = fetch(req.url, { cache: 'no-cache' }).then((res) => {
        if (res.ok) cache.put(req, res.clone());
        return res;
      }).catch(() => null);
      if (hit) { e.waitUntil(net); return hit; }
      return (await net) || (await cache.match('index.html')) || new Response('Offline', { status: 503 });
    })());
  }
});
