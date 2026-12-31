// Copia local del Directorio para abrirlo sin internet.
// `vite build` antepone `self.DIR_BUILD` con la versión y los archivos publicados (ver vite.config.ts).
const build = self.DIR_BUILD || { version: 'dev', files: ['./index.html'] };
const PREFIX = 'directorio-';
const CACHE = PREFIX + build.version;
const FONT_CACHE = PREFIX + 'fuentes';
const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];
const MATCH = { ignoreVary: true };

async function fromCache(cacheName, request, key = request) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(key, MATCH);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok || res.type === 'opaque') await cache.put(key, res.clone()).catch(() => {});
  return res;
}

// Sin skipWaiting: la versión nueva espera a que el usuario pulse «Actualizar».
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(build.files.map((url) => new Request(url, { cache: 'reload' }))))
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'activate') self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  // Solo las copias propias: las otras apps del ecosistema viven en la misma dirección.
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE && k !== FONT_CACHE).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (FONT_HOSTS.includes(new URL(request.url).hostname)) {
    event.respondWith(fromCache(FONT_CACHE, request));
    return;
  }
  if (!request.url.startsWith(self.registration.scope)) return;
  // Toda pantalla es el mismo index.html: abre al instante y sin internet.
  const key = request.mode === 'navigate' ? new URL('./index.html', self.registration.scope).href : request;
  event.respondWith(fromCache(CACHE, request, key));
});
