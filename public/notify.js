'use strict';
// Notifications: a bell with an unread count in every role's header, a list that opens under it, and a pop-up card
// the moment something new arrives (Supabase Realtime on public.notifications; RLS sends each person only their own).
// Rows are written only by the database (triggers + remind_doctor), see migration 20261206010000_notifications.sql.

const notif = { list: [], unread: 0, ch: null, uid: null, open: false, loaded: false };
const NOTIF_LIMIT = 40;
const NOTIF_ICON = { remind: 'bell', note_new: 'note', note_reply: 'note', note_status: 'note', visit_new: 'cal', visit_moved: 'cal',
  visit_cancelled: 'cal', visit_removed: 'cal', booking_new: 'users', referral_new: 'users', referral_status: 'users' };

// ---------- data ----------
async function loadNotifs() {
  const { data, error } = await sb.from('notifications').select('*').order('created_at', { ascending: false }).limit(NOTIF_LIMIT);
  if (error) return;
  notif.list = data || []; notif.loaded = true;
  const { count } = await sb.from('notifications').select('id', { count: 'exact', head: true }).is('read_at', null);
  notif.unread = count ?? notif.list.filter(n => !n.read_at).length;
  drawBell();
}
function startNotifs() {
  if (!state.user || notif.uid === state.user.id) return;
  stopNotifs();
  notif.uid = state.user.id;
  loadNotifs();
  notif.ch = sb.channel('nt-notif-' + notif.uid)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${notif.uid}` }, p => {
      const n = p.new; if (!n || notif.list.some(x => x.id === n.id)) return;
      notif.list.unshift(n); notif.list.length = Math.min(notif.list.length, NOTIF_LIMIT);
      notif.unread += 1; drawBell(); popNotif(n);
      if (notif.open) drawNotifPanel();
    })
    .subscribe(status => { if (status === 'SUBSCRIBED' && notif.loaded) loadNotifs(); }); // catch up after a reconnect
}
function stopNotifs() {
  if (notif.ch) { sb.removeChannel(notif.ch); notif.ch = null; }
  notif.uid = null; notif.list = []; notif.unread = 0; notif.loaded = false; closeNotifPanel();
  document.querySelectorAll('.notif-pops').forEach(e => e.remove());
  setTitleCount(0);
}
async function markRead(ids) {
  const now = new Date().toISOString();
  const fresh = notif.list.filter(n => ids.includes(n.id) && !n.read_at);
  if (!fresh.length) return;
  fresh.forEach(n => { n.read_at = now; });
  notif.unread = Math.max(0, notif.unread - fresh.length); drawBell();
  await sb.from('notifications').update({ read_at: now }).in('id', fresh.map(n => n.id));
}
async function markAllRead() {
  const now = new Date().toISOString();
  notif.list.forEach(n => { n.read_at ||= now; }); notif.unread = 0; drawBell();
  if (notif.open) drawNotifPanel();
  await sb.from('notifications').update({ read_at: now }).is('read_at', null);
}

// ---------- words ----------
function notifDate(d) { return d ? fmtDay(d, { weekday: 'short', day: 'numeric', month: 'short' }) : ''; }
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
    ${notif.list.length ? `<ul class="notif-list">${notif.list.map(n => notifItem(n)).join('')}</ul>`
      : `<div class="notif-empty">${icon('bell')}<p>${notif.loaded ? t('notif.empty') : t('common.loading')}</p></div>`}`;
  p.querySelector('#notif-all')?.addEventListener('click', e => { e.stopPropagation(); markAllRead(); });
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
