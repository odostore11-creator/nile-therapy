// Lets the portal open with no signal (a doctor between visits). Network first, always: when online every request goes
// to the network exactly as before, so updates arrive immediately; the cached copy is used only when the network fails.
// Patient data is never cached here: requests to the database (Supabase) are not touched at all.
const CACHE = 'nt-shell-v1';
const SHARED = ['https://cdn.jsdelivr.net/', 'https://fonts.googleapis.com/', 'https://fonts.gstatic.com/'];

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET') return;
  const own = url.origin === self.location.origin;
  if (!own && !SHARED.some(p => req.url.startsWith(p))) return; // database, maps, everything else: untouched
  if (own && url.searchParams.has('nt')) return; // the version check in live.js must always ask the network
  e.respondWith((async () => {
    try {
      const res = await fetch(req);
      if (res.ok || res.type === 'opaque') {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {});
      }
      return res;
    } catch (err) {
      const c = await caches.open(CACHE);
      const hit = await c.match(req) || (own && await c.match(req, { ignoreSearch: true }))
        || (req.mode === 'navigate' && (await c.match('./') || await c.match('index.html')));
      if (hit) return hit;
      throw err;
    }
  })());
});
