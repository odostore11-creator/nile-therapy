// Lets the portal open with no signal (a doctor between visits). Network first, always: when online every request goes
// to the network exactly as before, so updates arrive immediately; the cached copy is used only when the network fails.
// Patient data is never cached here: requests to the database (Supabase) are not touched at all.
const CACHE = 'nt-shell-v2';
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

// ---------- phone notifications (Web Push, sent by the Edge Function send-push) ----------
// The payload carries everything the phone shows: title, text, a coloured picture for the kind (or the sender's photo),
// the white lotus for the status bar, the link to open, and the unread count for the app-icon badge.
// If the portal is open and in front, the page shows its own pop-up instead, so nothing appears twice.
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: 'Nile Therapy', body: e.data ? e.data.text() : '' }; }
  e.waitUntil((async () => {
    if (self.navigator.setAppBadge && typeof d.count === 'number') self.navigator.setAppBadge(d.count).catch(() => {});
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (wins.some(w => w.focused && w.visibilityState === 'visible')) return;
    const tag = d.tag || 'nt-' + (d.id || Date.now());
    let body = d.body || '', title = d.title || 'Nile Therapy', lines = [body];
    if (d.kind === 'message') { // several messages from one person stack into one notification, like a messaging app
      const [prev] = await self.registration.getNotifications({ tag });
      lines = [...((prev && prev.data && prev.data.lines) || []), body].slice(-5);
      body = lines.join('\n');
      if (lines.length > 1) title = `${title} (${lines.length})`;
    }
    await self.registration.showNotification(title, {
      body, tag, renotify: !!d.renotify, icon: d.icon || 'icon-192.png', badge: d.badge || 'push/badge.png',
      dir: d.dir || 'auto', lang: d.lang || '', timestamp: d.ts || Date.now(), vibrate: [70, 40, 70],
      actions: (d.actions || []).slice(0, 2), data: { link: d.link || './', id: d.id || null, lines },
    });
  })());
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const { link = './', id = null } = e.notification.data || {};
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = wins.find(w => new URL(w.url).origin === self.location.origin);
    if (win) { await win.focus(); win.postMessage({ type: 'open', link, id }); return; }
    await self.clients.openWindow(link);
  })());
});
