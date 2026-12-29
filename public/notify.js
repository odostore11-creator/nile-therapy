'use strict';
// Notifications: a bell with an unread count in every role's header, a list that opens under it, and a pop-up card
// the moment something new arrives (Supabase Realtime on public.notifications; RLS sends each person only their own).
// Rows are written only by the database (triggers + remind_doctor), see migration 20261206010000_notifications.sql.

const notif = { list: [], unread: 0, ch: null, uid: null, open: false, loaded: false, push: 'none' };
const NOTIF_LIMIT = 40;
const NOTIF_ICON = { remind: 'bell', note_new: 'note', note_reply: 'note', note_status: 'note', visit_new: 'cal', visit_moved: 'cal',
  visit_cancelled: 'cal', visit_removed: 'cal', booking_new: 'users', referral_new: 'users', referral_status: 'users', message: 'chat', push_test: 'spark', visits_open: 'check', week_summary: 'cal' };
// Chat messages also arrive as notifications (for the pop-up and the phone), but the bell leaves them to the Messages page.
const inBell = n => n.kind !== 'message';

// ---------- data ----------
async function loadNotifs() {
  const owner = notif.uid;
  const { data, error } = await sb.from('notifications').select('*').neq('kind', 'message').order('created_at', { ascending: false }).limit(NOTIF_LIMIT);
  if (error || owner !== notif.uid) return;
  notif.list = data || []; notif.loaded = true;
  const { count } = await sb.from('notifications').select('id', { count: 'exact', head: true }).neq('kind', 'message').is('read_at', null);
  if (owner !== notif.uid) return;
  notif.unread = count ?? notif.list.filter(n => !n.read_at).length;
  drawBell();
}
function startNotifs() {
  if (!state.user || notif.uid === state.user.id) return;
  stopNotifs();
  notif.uid = state.user.id;
  loadNotifs();
  refreshPush(true);
  notif.ch = sb.channel('nt-notif-' + notif.uid)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${notif.uid}` }, p => {
      const n = p.new; if (!n || notif.list.some(x => x.id === n.id)) return;
      if (!inBell(n)) { if (location.hash !== n.link || document.visibilityState !== 'visible') popNotif(n); return; } // an open conversation shows it itself
      notif.list.unshift(n); notif.list.length = Math.min(notif.list.length, NOTIF_LIMIT);
      notif.unread += 1; drawBell(); popNotif(n);
      if (notif.open) drawNotifPanel();
    })
    .subscribe(status => { if (status === 'SUBSCRIBED' && notif.loaded) loadNotifs(); }); // catch up after a reconnect
}
function stopNotifs() {
  if (notif.ch) { sb.removeChannel(notif.ch); notif.ch = null; }
  notif.uid = null; notif.list = []; notif.unread = 0; notif.loaded = false; closeNotifPanel();
  document.querySelectorAll('.notif-pops, .push-invite').forEach(e => e.remove());
  setTitleCount(0);
}
async function markRead(ids) {
  const now = new Date().toISOString();
  const fresh = notif.list.filter(n => ids.includes(n.id) && !n.read_at);
  if (!fresh.length) return;
  const owner = notif.uid;
  const { error } = await sb.from('notifications').update({ read_at: now }).in('id', fresh.map(n => n.id));
  if (owner !== notif.uid) return;
  if (error) { toast(friendly(error)); return; }
  fresh.forEach(n => { n.read_at = now; });
  notif.unread = Math.max(0, notif.unread - fresh.length); drawBell();
  if (notif.open) drawNotifPanel();
}
async function markAllRead() {
  const now = new Date().toISOString();
  const owner = notif.uid;
  const { error } = await sb.from('notifications').update({ read_at: now }).neq('kind', 'message').is('read_at', null);
  if (owner !== notif.uid) return;
  if (error) { toast(friendly(error)); return; }
  notif.list.forEach(n => { n.read_at ||= now; }); notif.unread = 0; drawBell();
  if (notif.open) drawNotifPanel();
  loadNotifs();
}

// ---------- words ----------
function notifDate(d) { return d ? fmtDay(d, { weekday: 'short', day: 'numeric', month: 'short' }) : ''; }
// "3 sessions logged · 2 visits coming up · 1 still to log" (same words as send-push).
const weekLine = d => (!+d.sessions && !+d.upcoming && !+d.open ? t('notif.weekNone')
  : t('notif.weekSub', { s: d.sessions ?? 0, u: d.upcoming ?? 0 }) + (+d.open ? t('notif.weekOpen', { o: d.open }) : ''));
function notifText(n) {
  const d = n.data || {};
  const when = [notifDate(d.date), d.time].filter(Boolean).join(' · ');
  switch (n.kind) {
    case 'remind': return [t('notif.remind', { from: d.from || '' }), d.days != null && d.days !== '' ? t('notif.remindDays', { n: d.days }) : t('notif.remindNever')];
    case 'note_new': return [t('notif.noteNew', { from: d.from || '' }), d.text];
    case 'note_reply': return [t('notif.noteReply'), d.text];
    case 'note_status': return [t('notif.noteStatus', { status: t('notes.st.' + d.status) }), d.note];
    case 'visit_new': return [t('notif.visitNew', { patient: d.patient }), when];
    case 'visit_moved': return [t('notif.visitMoved', { patient: d.patient }), t('notif.newTime', { when })];
    case 'visit_cancelled': return [t('notif.visitCancelled', { patient: d.patient }), when];
    case 'visit_removed': return [t('notif.visitRemoved', { patient: d.patient }), when];
    case 'booking_new': return [t('notif.bookingNew', { patient: d.patient }), t('notif.bookingSub')];
    case 'referral_new': return [t('notif.referralNew', { patient: d.patient }), d.from ? t('notif.from', { from: d.from }) : ''];
    case 'message': return [d.from || t('notif.generic'), d.text];
    case 'push_test': return [t('push.testTitle'), t('push.testSub')];
    case 'visits_open': return [d.n == 1 ? t('notif.visitsOpen1') : t('notif.visitsOpen', { n: d.n }), t('notif.visitsOpenSub')];
    case 'week_summary': return [t('notif.week'), weekLine(d)];
    case 'referral_status': return [t('notif.referralStatus', { patient: d.patient }), t('ref.ps.' + ({ new: 'received', closed: 'done' }[d.status] || d.status))];
    default: return [t('notif.generic'), ''];
  }
}
function notifItem(n, tag = 'li') {
  const [title, body] = notifText(n);
  return `<${tag} class="notif ${n.read_at ? '' : 'unread'}" data-nid="${n.id}">
    <span class="notif-ic k-${esc(n.kind.split('_')[0])}" aria-hidden="true">${icon(NOTIF_ICON[n.kind] || 'bell')}</span>
    <span class="notif-txt"><b dir="auto">${esc(title)}</b>${body ? `<span class="notif-body" dir="auto">${esc(body)}</span>` : ''}<span class="notif-when">${esc(ago(n.created_at))}</span></span>
  </${tag}>`;
}

// ---------- bell + list ----------
// Each shell puts bellHtml() in its header and calls wireBell() after drawing (shells are redrawn on every page change).
const bellHtml = () => `<span class="bell-wrap"><button type="button" class="bell" id="bell" aria-haspopup="true" aria-expanded="false" aria-label="${esc(t('notif.title'))}" title="${esc(t('notif.title'))}">${icon('bell')}<span class="bell-n" hidden></span></button></span>`;
function wireBell() {
  const b = document.getElementById('bell'); if (!b) return;
  b.onclick = e => { e.stopPropagation(); notif.open ? closeNotifPanel() : openNotifPanel(); };
  closeNotifPanel(); // a page change redraws the header
  drawBell();
  startNotifs();
}
function drawBell() {
  const n = document.querySelector('#bell .bell-n'), b = document.getElementById('bell');
  if (n) { n.hidden = !notif.unread; n.textContent = notif.unread > 99 ? '99+' : notif.unread; }
  if (b) b.setAttribute('aria-label', notif.unread ? t('notif.titleN', { n: notif.unread }) : t('notif.title'));
  setTitleCount(notif.unread);
  if (navigator.setAppBadge) (notif.unread ? navigator.setAppBadge(notif.unread) : navigator.clearAppBadge()).catch(() => {});
}
function setTitleCount(n) {
  const base = document.title.replace(/^\(\d+\+?\)\s*/, '');
  document.title = n ? `(${n > 99 ? '99+' : n}) ${base}` : base;
}
function openNotifPanel() {
  closeNotifPanel();
  if (!document.getElementById('bell')) return;
  notif.open = true;
  document.getElementById('bell').setAttribute('aria-expanded', 'true');
  const p = document.createElement('div');
  p.className = 'notif-panel'; p.id = 'notif-panel'; p.setAttribute('role', 'dialog'); p.setAttribute('aria-label', t('notif.title'));
  document.body.appendChild(p); // not inside the side menu, which clips what hangs out of it
  placeNotifPanel();
  drawNotifPanel();
  if (!notif.loaded) loadNotifs().then(() => notif.open && drawNotifPanel());
  setTimeout(() => p.querySelector('button, [tabindex]')?.focus(), 0);
}
// The panel is position: fixed (the side menu clips anything that hangs out of it), placed under the bell and
// opened towards the middle of the screen; on phones it spans the width.
function placeNotifPanel() {
  const p = document.getElementById('notif-panel'), b = document.getElementById('bell'); if (!p || !b) return;
  const r = b.getBoundingClientRect(), vw = document.documentElement.clientWidth;
  p.style.top = Math.round(r.bottom + 8) + 'px';
  p.style.left = p.style.right = '';
  if (vw < 520) { p.style.left = '8px'; p.style.right = '8px'; return; }
  if (r.left + r.width / 2 > vw / 2) p.style.right = Math.max(8, Math.round(vw - r.right)) + 'px';
  else p.style.left = Math.max(8, Math.round(r.left)) + 'px';
}
window.addEventListener('resize', () => notif.open && placeNotifPanel());
function drawNotifPanel() {
  const p = document.getElementById('notif-panel'); if (!p) return;
  p.innerHTML = `<div class="notif-head"><b>${t('notif.title')}</b>${notif.unread ? `<button type="button" class="link" id="notif-all">${t('notif.markAll')}</button>` : ''}</div>
    ${pushStrip()}
    ${notif.list.length ? `<ul class="notif-list">${notif.list.map(n => notifItem(n)).join('')}</ul>`
      : (notif.loaded ? `<div class="notif-empty">${emptyHtml('bell', t('notif.empty'))}</div>` : `<div class="notif-empty">${icon('bell')}<p>${t('common.loading')}</p></div>`)}`;
  p.querySelector('#notif-all')?.addEventListener('click', e => { e.stopPropagation(); markAllRead(); });
  wirePushButtons(p);
  p.querySelectorAll('.notif').forEach(li => {
    li.tabIndex = 0; li.setAttribute('role', 'button');
    const go = () => openNotif(notif.list.find(n => n.id == li.dataset.nid));
    li.onclick = go; li.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } };
  });
}
function closeNotifPanel() {
  notif.open = false;
  document.getElementById('notif-panel')?.remove();
  document.getElementById('bell')?.setAttribute('aria-expanded', 'false');
}
function openNotif(n) {
  if (!n) return;
  markRead([n.id]); closeNotifPanel();
  if (n.link && location.hash !== n.link) location.hash = n.link; else if (n.link) render();
}
document.addEventListener('click', e => { if (notif.open && !e.target.closest('.bell-wrap, .notif-panel')) closeNotifPanel(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && notif.open) { closeNotifPanel(); document.getElementById('bell')?.focus(); } });

// ---------- pop-up ----------
// A card in the corner for each new notification (at most 3 at once), gone after 8 s unless the mouse is on it.
function popNotif(n) {
  let box = document.querySelector('.notif-pops');
  if (!box) { box = document.createElement('div'); box.className = 'notif-pops'; box.setAttribute('aria-live', 'polite'); document.body.appendChild(box); }
  const card = document.createElement('div');
  card.className = 'notif-pop';
  card.innerHTML = notifItem(n, 'div') + `<button type="button" class="notif-x" aria-label="${esc(t('common.close'))}">${icon('x')}</button>`;
  box.prepend(card);
  while (box.children.length > 3) box.lastElementChild.remove();
  const close = () => { card.classList.add('out'); setTimeout(() => card.remove(), 250); };
  let timer = setTimeout(close, 8000);
  card.onmouseenter = () => clearTimeout(timer);
  card.onmouseleave = () => { timer = setTimeout(close, 4000); };
  card.querySelector('.notif-x').onclick = e => { e.stopPropagation(); close(); };
  card.querySelector('.notif').onclick = () => { close(); openNotif(n); };
}

// ---------- phone notifications (Web Push) ----------
// The phone shows them even when the portal is closed. Sent by the Edge Function send-push for every notification above.
// Needs the service worker (sw.js, registered on the real https site only). iPhone: only once the portal is added to the
// Home Screen (iOS 16.4+). notif.push: 'on' | 'off' (can turn on) | 'denied' (blocked in browser settings) | 'ios' | 'none'.
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const pushCapable = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && location.protocol === 'https:';
async function pushSub() {
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}
async function refreshPush(sync = false) {
  let st = 'none';
  try {
    if (!pushCapable()) st = isIOS() && !standalone() ? 'ios' : 'none';
    else if (Notification.permission === 'denied') st = 'denied';
    else {
      const sub = Notification.permission === 'granted' ? await pushSub() : null;
      st = sub ? 'on' : 'off';
      if (sub && sync) savePushSub(sub); // keeps this device tied to whoever is logged in, in the current language
    }
  } catch { st = 'none'; }
  notif.push = st;
  if (notif.open) drawNotifPanel();
  if (sync) setTimeout(maybeInvitePush, 4000);
}
const deviceName = () => { const u = navigator.userAgent;
  const os = /iPhone|iPad/.test(u) ? 'iPhone' : /Android/.test(u) ? 'Android' : /Windows/.test(u) ? 'Windows' : /Mac/.test(u) ? 'Mac' : 'Other';
  const br = /Edg\//.test(u) ? 'Edge' : /SamsungBrowser/.test(u) ? 'Samsung' : /Firefox/.test(u) ? 'Firefox' : /Chrome/.test(u) ? 'Chrome' : /Safari/.test(u) ? 'Safari' : '';
  return [os, br].filter(Boolean).join(' · '); };
function savePushSub(sub) {
  const j = sub.toJSON();
  return sb.rpc('push_subscribe', { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_lang: LANG, p_device: deviceName() });
}
const b64ToBytes = b64 => { const s = atob((b64 + '='.repeat((4 - b64.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(s, c => c.charCodeAt(0)); };
async function enablePush(btn) {
  if (btn) btn.disabled = true;
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { await refreshPush(); if (perm === 'denied') toast(t('push.blocked')); return; }
    const reg = await navigator.serviceWorker.ready;
    const { data: key, error } = await sb.rpc('push_public_key');
    if (error || !key) throw error || new Error(t('push.failed'));
    const sub = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
    const { error: e2 } = await savePushSub(sub); if (e2) throw e2;
    notif.push = 'on'; closePushInvite();
    toast(t('push.onToast'));
    sb.rpc('push_test').then(() => {}); // a first notification, so they see what it looks like
  } catch (err) { toast(friendly(err) || t('push.failed')); }
  finally { if (btn) btn.disabled = false; await refreshPush(); }
}
async function disablePush() {
  try { const sub = await pushSub(); if (sub) { await sb.rpc('push_unsubscribe', { p_endpoint: sub.endpoint }); await sub.unsubscribe(); } } catch { /* fine */ }
  toast(t('push.offToast')); refreshPush();
}
// On log out: this device stops getting this person's notifications (call before signOut, while still logged in).
async function pushForget() {
  try { const sub = pushCapable() ? await pushSub() : null; if (sub) { await sb.rpc('push_unsubscribe', { p_endpoint: sub.endpoint }); await sub.unsubscribe(); } } catch { /* fine */ }
  try { navigator.clearAppBadge?.(); } catch { /* fine */ }
}
function pushStrip() {
  const st = notif.push;
  if (st === 'off') return `<div class="push-strip"><span class="push-ic" aria-hidden="true">${icon('bell')}</span><span><b>${t('push.stripTitle')}</b><small>${t('push.stripSub')}</small></span><button type="button" class="btn sm" data-push="on">${t('push.turnOn')}</button></div>`;
  if (st === 'ios') return `<div class="push-strip soft"><span class="push-ic" aria-hidden="true">${icon('bell')}</span><span><b>${t('push.stripTitle')}</b><small>${t('push.ios')}</small></span></div>`;
  if (st === 'denied') return `<div class="push-strip soft"><span class="push-ic" aria-hidden="true">${icon('bell')}</span><span><small>${t('push.blocked')}</small></span></div>`;
  if (st === 'on') return `<div class="push-on"><span>${icon('check')} ${t('push.isOn')}</span><button type="button" class="link" data-push="test">${t('push.test')}</button><button type="button" class="link" data-push="off">${t('push.turnOff')}</button></div>`;
  return '';
}
function wirePushButtons(root) {
  root.querySelectorAll('[data-push]').forEach(b => b.addEventListener('click', async e => {
    e.stopPropagation();
    const a = b.dataset.push;
    if (a === 'on') return enablePush(b);
    if (a === 'off') return disablePush();
    if (a === 'test') { b.disabled = true; const { error } = await sb.rpc('push_test'); toast(error ? friendly(error) : t('push.testSent')); setTimeout(() => { b.disabled = false; }, 20000); }
  }));
}
// A one-time invitation card (again after 7 days if "Not now", at most 3 times per device and person).
function maybeInvitePush() {
  if (notif.push !== 'off' || Notification.permission !== 'default' || !state.user || document.querySelector('.push-invite')) return;
  const key = 'nt_push_ask_' + state.user.id;
  let ask = {}; try { ask = JSON.parse(localStorage.getItem(key) || '{}'); } catch { /* fine */ }
  if ((ask.n || 0) >= 3 || Date.now() - (ask.at || 0) < 7 * 864e5) return;
  const card = document.createElement('div');
  card.className = 'push-invite'; card.setAttribute('role', 'dialog'); card.setAttribute('aria-labelledby', 'push-inv-t');
  card.innerHTML = `<div class="pi-art" aria-hidden="true"><img src="push/badge.png" alt="" width="34" height="34"><span class="pi-dot"></span></div>
    <div class="pi-txt"><b id="push-inv-t">${t('push.inviteTitle')}</b><p>${t(state.user.role === 'doctor' ? 'push.inviteDoc' : 'push.inviteSub')}</p>
    <div class="pi-btns"><button type="button" class="btn sm" data-push="on">${t('push.turnOn')}</button><button type="button" class="btn ghost sm" data-later>${t('push.later')}</button></div></div>`;
  document.body.appendChild(card);
  wirePushButtons(card);
  card.querySelector('[data-later]').onclick = () => {
    try { localStorage.setItem(key, JSON.stringify({ n: (ask.n || 0) + 1, at: Date.now() })); } catch { /* fine */ }
    closePushInvite();
  };
}
function closePushInvite() { const c = document.querySelector('.push-invite'); if (c) { c.classList.add('out'); setTimeout(() => c.remove(), 250); } }
// A tap on a phone notification while the portal is already open: the service worker asks this page to go there.
if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', e => {
  const m = e.data || {};
  if (m.type !== 'open' || !state.user) return;
  const hash = String(m.link || '').replace(/^[^#]*/, '') || '#/';
  if (m.id) { const n = notif.list.find(x => x.id === m.id); if (n) markRead([n.id]); else sb.from('notifications').update({ read_at: new Date().toISOString() }).eq('id', m.id).is('read_at', null).then(() => {}); }
  if (location.hash !== hash) location.hash = hash; else render();
});
