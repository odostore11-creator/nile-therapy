'use strict';
// Staff conversations follow private.can_message. Send text or a single attachment through separate RPCs.
// Live: new messages to me arrive by Realtime; "seen" ticks update when the other person opens the conversation.
// Shared helpers come from core.js; all interface text from i18n.js (use t('key')).

const msg = { uid: null, ch: null, unread: 0, contacts: null, withId: null, list: [], pending: 0 };
const MSG_MAX = 2000;

function msgFileSize(bytes) {
  return bytes < 1048576 ? Math.ceil(bytes/1024)+' '+t('docs.kb') : (bytes/1048576).toFixed(1)+' '+t('docs.mb');
}
function msgFileContent(file) {
  return new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.readAsDataURL(file);
  });
}
function msgFileCard(m) {
  return `<div class="msg-file-card">
    <span class="msg-file-type" dir="ltr">${esc(m.file_name.split('.').pop().toUpperCase())}</span>
    <div><strong dir="auto">${esc(m.file_name)}</strong><small>${msgFileSize(m.file_bytes)}</small>
    ${m._failed || m._pending ? '' : `<button type="button" data-message-file="${esc(m.id)}">↓ ${t('docs.get')}</button>`}
    </div></div>`;
}
async function downloadMessageFile(button) {
  const owner = msg.uid, peer = msg.withId;
  const m = msg.list.find(row => String(row.id) === button.dataset.messageFile);
  if (!m || !owner || state.user?.id !== owner || button.disabled) return;
  button.disabled = true;
  try {
    const content = check(await sb.rpc('download_message_file',{p_message:m.id}));
    if (owner !== msg.uid || state.user?.id !== owner || peer !== msg.withId) return;
    const raw = atob(content);
    if (raw.length !== m.file_bytes) throw Error();
    const bytes = new Uint8Array(raw.length);
    for (let i=0;i<raw.length;i++) bytes[i] = raw.charCodeAt(i);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}));
    a.download = m.file_name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href),30000);
  } catch {
    if (owner === msg.uid && peer === msg.withId) toast(t('msg.fileError'));
  } finally { button.disabled = false; }
}

// ---------- live connection + unread badge (runs on every founder/doctor page) ----------
function startMessages() {
  const u = state.user;
  if (!u || !['admin', 'doctor', 'tech', 'partner'].includes(u.role)) return;
  drawMsgBadge();
  if (msg.uid === u.id) return;
  stopMessages();
  msg.uid = u.id;
  refreshMsgUnread();
  msg.ch = sb.channel('nt-msg-' + u.id)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: `recipient_id=eq.${u.id}` }, p => onMsgIn(p.new))
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'messages', filter: `sender_id=eq.${u.id}` }, p => onMsgSeen(p.new))
    .subscribe(status => { if (status === 'SUBSCRIBED') { refreshMsgUnread(); if (msg.withId) loadThread(msg.withId, true); } });
}
function stopMessages() {
  if (msg.ch) { sb.removeChannel(msg.ch); msg.ch = null; }
  Object.assign(msg, { uid: null, unread: 0, contacts: null, withId: null, list: [] });
}
async function refreshMsgUnread() {
  if (!msg.uid) return;
  const { count, error } = await sb.from('messages').select('id', { count: 'exact', head: true }).eq('recipient_id', msg.uid).is('read_at', null);
  if (!error) { msg.unread = count || 0; drawMsgBadge(); }
}
function drawMsgBadge() {
  document.querySelectorAll('.nav[href="#/messages"] .nav-badge, .tab[href="#/messages"] .nav-badge, .p-tabs a[href="#/messages"] .nav-badge').forEach(b => b.remove());
  if (msg.unread) document.querySelectorAll('.nav[href="#/messages"], .tab[href="#/messages"], .p-tabs a[href="#/messages"]')
    .forEach(a => a.insertAdjacentHTML('beforeend', `<span class="nav-badge red">${msg.unread > 99 ? '99+' : msg.unread}</span>`));
}
const inThreadWith = id => msg.withId === id && document.getElementById('msg-thread') && document.visibilityState === 'visible';
function onMsgIn(m) {
  if (!m || m.recipient_id !== msg.uid) return;
  if (inThreadWith(m.sender_id)) {
    if (!msg.list.some(x => x.id === m.id)) { msg.list.push(m); drawBubbles(true); }
    markThreadRead(m.sender_id);
  } else { msg.unread += 1; drawMsgBadge(); }
  bumpContact(m.sender_id, m, !inThreadWith(m.sender_id));
}
function onMsgSeen(m) {
  const x = msg.list.find(y => y.id === m.id); if (!x || x.read_at) return;
  x.read_at = m.read_at; drawBubbles(false);
}
// Coming back to the tab while a conversation is open: mark what arrived meanwhile as read.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && msg.withId && document.getElementById('msg-thread')) markThreadRead(msg.withId);
});

// ---------- page ----------
async function messagesPage(el, withId) {
  msg.withId = withId || null;
  el.innerHTML = `<div class="msg-wrap ${withId ? 'has-thread' : ''}">
    <aside class="msg-side" aria-label="${esc(t('msg.title'))}">
      <div class="msg-side-head"><h1>${t('msg.title')}</h1><p class="muted">${t({ admin: 'msg.introF', tech: 'msg.introT', partner: 'msg.introP' }[state.user.role] || 'msg.introD')}</p></div>
      <div class="msg-search"><input type="search" id="msg-q" placeholder="${esc(t('msg.search'))}" aria-label="${esc(t('msg.search'))}" autocomplete="off"></div>
      <ul class="msg-contacts" id="msg-contacts"><li>${skeleton('cards', 3)}</li></ul>
    </aside>
    <section class="msg-main" id="msg-main">${withId ? '' : `<div class="msg-pick">${msgArt()}<h2>${t('msg.pickTitle')}</h2><p class="muted">${t('msg.pickSub')}</p></div>`}</section>
  </div>`;
  document.getElementById('msg-q').oninput = drawContacts;
  await loadContacts();
  if (withId && msg.withId === withId && el.isConnected) openThread(withId);
}
const msgArt = () => `<svg class="msg-art" viewBox="0 0 120 96" aria-hidden="true"><rect x="8" y="14" width="70" height="44" rx="14" fill="var(--water-soft)"/><path d="M24 58v14l14-14" fill="var(--water-soft)"/>
  <rect x="42" y="36" width="70" height="44" rx="14" fill="var(--brand)"/><path d="M96 80v12L84 80" fill="var(--brand)"/>
  <circle cx="62" cy="58" r="4" fill="#fff"/><circle cx="77" cy="58" r="4" fill="#fff" opacity=".8"/><circle cx="92" cy="58" r="4" fill="#fff" opacity=".6"/>
  <path d="M22 30h40M22 41h26" stroke="var(--brand)" stroke-width="4" stroke-linecap="round" opacity=".35"/></svg>`;

async function loadContacts() {
  const owner = msg.uid;
  const { data, error } = await sb.rpc('message_contacts');
  if (owner !== msg.uid) return;
  if (error) { const ul = document.getElementById('msg-contacts'); if (ul) ul.innerHTML = `<li class="msg-empty">${esc(friendly(error))}</li>`; return; }
  msg.contacts = data || [];
  drawContacts();
}
function bumpContact(id, m, unread) {
  const c = msg.contacts?.find(x => x.id === id); if (!c) { if (document.getElementById('msg-contacts')) loadContacts(); return; }
  Object.assign(c, { last_body: m.body, last_at: m.created_at, last_mine: m.sender_id === msg.uid, last_read: !!m.read_at });
  if (unread) c.unread = (c.unread || 0) + 1;
  msg.contacts.sort((a, b) => (b.last_at || '').localeCompare(a.last_at || ''));
  drawContacts();
}
const roleLine = c => c.role === 'admin' ? t('role.founder') : c.role === 'tech' ? t('role.tech') : c.role === 'partner' ? t('role.partner') : (c.title || t('role.doctor'));
function shortWhen(iso) {
  if (!iso) return '';
  const d = new Date(iso), now = new Date(), loc = LANG === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB';
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(loc, { hour: 'numeric', minute: '2-digit' });
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return t('msg.yesterday');
  return d.toLocaleDateString(loc, now - d < 6 * 864e5 ? { weekday: 'short' } : { day: 'numeric', month: 'short' });
}
function drawContacts() {
  const ul = document.getElementById('msg-contacts'); if (!ul || !msg.contacts) return;
  const q = (document.getElementById('msg-q')?.value || '').trim().toLowerCase();
  const list = msg.contacts.filter(c => !q || (c.full_name || '').toLowerCase().includes(q) || (c.username || '').includes(q));
  ul.innerHTML = list.length ? list.map(c => `<li><a class="msg-contact ${c.id === msg.withId ? 'on' : ''} ${c.unread ? 'unread' : ''}" href="#/messages/${c.id}" ${c.id === msg.withId ? 'aria-current="true"' : ''}>
      ${avatarHtml(c, 'sm')}
      <span class="mc-txt"><span class="mc-top"><b dir="auto">${esc(c.full_name)}</b><time>${esc(shortWhen(c.last_at))}</time></span>
        <span class="mc-last" dir="auto">${c.last_body ? `${c.last_mine ? `<span class="mc-you">${c.last_read ? icon('check') : ''}${t('msg.you')}</span> ` : ''}${esc(c.last_body)}` : `<i>${esc(roleLine(c))}</i>`}</span></span>
      ${c.unread ? `<span class="nav-badge red">${c.unread}</span>` : ''}
    </a></li>`).join('') : `<li class="msg-empty">${t(q ? 'msg.noMatch' : 'msg.noOne')}</li>`;
}

// ---------- one conversation ----------
async function openThread(id) {
  const main = document.getElementById('msg-main'); if (!main) return;
  const c = msg.contacts?.find(x => x.id === id);
  if (!c) { main.innerHTML = `<div class="msg-pick"><p class="muted">${t('msg.notAllowed')}</p><a class="btn ghost" href="#/messages">${t('msg.back')}</a></div>`; return; }
  msg.list = [];
  main.innerHTML = `<div class="msg-thread" id="msg-thread">
    <header class="msg-head">
      <a class="icon-btn msg-back" href="#/messages" aria-label="${esc(t('msg.back'))}">${icon('back')}</a>
      ${avatarHtml(c, 'sm')}
      <div class="msg-who"><b dir="auto">${esc(c.full_name)}</b><span class="muted" dir="auto">${esc(roleLine(c))}</span></div>
      ${isFounder() && ['doctor', 'admin'].includes(c.role) ? `<a class="btn ghost sm" href="#/doctors/${c.id}">${t('msg.profile')}</a>` : ''}
    </header>
    <div class="msg-scroll" id="msg-scroll" role="log" aria-live="polite" aria-label="${esc(t('msg.convWith', { name: c.full_name }))}"><div class="msg-loading">${t('common.loading')}</div></div>
    <form class="msg-compose" id="msg-form" autocomplete="off">
      <div id="msg-selection" aria-live="polite" hidden></div>
      <input type="file" id="msg-file" hidden accept=".pdf,.png,.jpeg,.jpg,.docx,.xlsx,.pptx,.txt,.csv">
      <button type="button" class="msg-attach" aria-label="${t('msg.attach')}" title="${t('msg.types')}">
        <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8"><path d="M21 11 12 20a6 6 0 0 1-8.5-8.5l9-9a4 4 0 0 1 5.7 5.7l-9 9a2 2 0 0 1-2.8-2.8l8.5-8.5"/></svg>
      </button>
      <textarea id="msg-text" rows="1" maxlength="${MSG_MAX}" dir="auto" placeholder="${esc(t('msg.ph'))}" aria-label="${esc(t('msg.ph'))}"></textarea>
      <button type="submit" class="msg-send" aria-label="${esc(t('msg.send'))}" title="${esc(t('msg.send'))}" disabled>${icon('send')}</button>
    </form>
  </div>`;
  const ta = document.getElementById('msg-text'), send = main.querySelector('.msg-send');
  const picker = main.querySelector('#msg-file'), selection = main.querySelector('#msg-selection');
  const owner = msg.uid;
  let file = null;
  const fit = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 140) + 'px'; send.disabled = !ta.value.trim() && !file; };
  const choose = f => {
    picker.value = '';
    file = f;
    selection.hidden = !f;
    selection.innerHTML = f ? `<span><bdi>${esc(f.name)}</bdi> · ${msgFileSize(f.size)}</span>
      <button type="button" aria-label="${t('msg.removeFile')}">×</button>` : '';
    if (f) selection.querySelector('button').onclick = () => choose(null);
    fit();
  };
  main.querySelector('.msg-attach').onclick = () => picker.click();
  picker.onchange = () => {
    const f = picker.files[0];
    if (!f) return;
    if (!f.size || f.size > 5242880 || f.name.length > 150 || !/^.+\.(pdf|png|jpe?g|docx|xlsx|pptx|txt|csv)$/i.test(f.name)
        || /[\\/:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(f.name)) {
      choose(null); toast(t('msg.types')); return;
    }
    choose(f);
  };
  ta.oninput = fit;
  const coarse = matchMedia('(pointer: coarse)').matches; // on phones Enter makes a new line; the button sends
  ta.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !coarse && !e.isComposing) { e.preventDefault(); document.getElementById('msg-form').requestSubmit(); } };
  document.getElementById('msg-form').onsubmit = e => {
    e.preventDefault();
    const v = ta.value.trim(), attachment = file;
    if ((!v && !attachment) || msg.withId !== id || msg.uid !== owner || state.user?.id !== owner) return;
    ta.value = ''; choose(null); sendMsg(id, v, attachment); ta.focus();
  };
  try { const d = localStorage.getItem(msgDraftKey(id)); if (d) { ta.value = d; fit(); } } catch { /* fine */ }
  ta.addEventListener('input', () => { try { ta.value ? localStorage.setItem(msgDraftKey(id), ta.value) : localStorage.removeItem(msgDraftKey(id)); } catch { /* fine */ } });
  if (!coarse) ta.focus();
  await loadThread(id);
}
const msgDraftKey = id => `nt_msgdraft_${msg.uid}_${id}`;
async function loadThread(id, quiet = false) {
  const owner = msg.uid;
  const { data, error } = await sb.from('messages').select('*')
    .or(`and(sender_id.eq.${msg.uid},recipient_id.eq.${id}),and(sender_id.eq.${id},recipient_id.eq.${msg.uid})`)
    .order('created_at', { ascending: false }).limit(200);
  if (owner !== msg.uid || msg.withId !== id) return;
  if (error) { if (!quiet) { const s = document.getElementById('msg-scroll'); if (s) s.innerHTML = `<div class="msg-loading">${esc(friendly(error))}</div>`; } return; }
  const pending = msg.list.filter(m => (m._pending || m._failed) &&
    !(m.file_ref && data?.some(row => row.sender_id === owner && row.file_ref === m.file_ref)));
  msg.list = [...(data || []).reverse(), ...pending];
  drawBubbles(true);
  markThreadRead(id);
}
async function markThreadRead(id) {
  const had = msg.list.some(m => m.sender_id === id && !m.read_at);
  const c = msg.contacts?.find(x => x.id === id);
  if (!had && !c?.unread) return;
  const owner = msg.uid, thread = msg.list;
  const { data, error } = await sb.rpc('read_messages', { p_with: id });
  if (owner !== msg.uid || thread !== msg.list) return;
  if (error) { toast(friendly(error)); refreshMsgUnread(); return; }
  msg.list.forEach(m => { if (m.sender_id === id) m.read_at ||= new Date().toISOString(); });
  if (c) { msg.unread = Math.max(0, msg.unread - (c.unread || data || 0)); c.unread = 0; drawContacts(); }
  refreshMsgUnread();
  // the bell's own copies of these messages are now read too
  notif.list.forEach(n => { if (n.kind === 'message' && n.data?.sender === id) n.read_at ||= new Date().toISOString(); });
}

function dayLabel(iso) {
  const d = new Date(iso), now = new Date(), y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === now.toDateString()) return t('msg.today');
  if (d.toDateString() === y.toDateString()) return t('msg.yesterday');
  return d.toLocaleDateString(LANG === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
}
// Links in messages become clickable (https only); everything else is plain text.
const msgBody = s => esc(s).replace(/https:\/\/[^\s<]+/g, u => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`);
function drawBubbles(toBottom) {
  const box = document.getElementById('msg-scroll'); if (!box) return;
  const nearEnd = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
  if (!msg.list.length) {
    const c = msg.contacts?.find(x => x.id === msg.withId);
    box.innerHTML = `<div class="msg-hello">${avatarHtml(c, 'lg')}<h3 dir="auto">${esc(c?.full_name || '')}</h3><p class="muted">${t('msg.hello')}</p></div>`;
    return;
  }
  let html = '', day = '', prev = null;
  const lastMine = [...msg.list].reverse().find(m => m.sender_id === msg.uid && !m._pending && !m._failed);
  msg.list.forEach((m, i) => {
    const dk = new Date(m.created_at).toDateString();
    if (dk !== day) { day = dk; html += `<div class="msg-day"><span>${esc(dayLabel(m.created_at))}</span></div>`; prev = null; }
    const mine = m.sender_id === msg.uid, next = msg.list[i + 1];
    const first = !prev || prev.sender_id !== m.sender_id || new Date(m.created_at) - new Date(prev.created_at) > 5 * 60e3;
    const last = !next || next.sender_id !== m.sender_id || new Date(next.created_at).toDateString() !== dk || new Date(next.created_at) - new Date(m.created_at) > 5 * 60e3;
    const time = new Date(m.created_at).toLocaleTimeString(LANG === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', { hour: 'numeric', minute: '2-digit' });
    const tick = !mine ? '' : m._failed ? '' : m._pending ? `<span class="tick wait" aria-label="${esc(t('msg.sending'))}">${icon('clock')}</span>`
      : `<span class="tick ${m.read_at ? 'seen' : ''}" aria-label="${esc(t(m.read_at ? 'msg.seen' : 'msg.sent'))}">${icon('check')}${m.read_at ? icon('check') : ''}</span>`;
    html += `<div class="bubble-row ${mine ? 'mine' : 'theirs'} ${first ? 'first' : ''} ${last ? 'last' : ''}" data-mid="${esc(m.id)}">
      <div class="bubble ${m._failed ? 'failed' : ''}">${m.file_name ? msgFileCard(m) : ''}${m.body && !(m.file_name && m.body==='📎') ? `<span class="b-text" dir="auto">${msgBody(m.body)}</span>` : ''}<span class="b-meta"><time>${esc(time)}</time>${tick}</span></div>
      ${m._failed ? `<button type="button" class="link msg-retry" data-retry="${esc(m.id)}">${t('msg.failed')}</button>` : ''}
      ${mine && lastMine && m.id === lastMine.id && m.read_at ? `<span class="msg-seen">${t('msg.seen')}</span>` : ''}
    </div>`;
    prev = m;
  });
  box.innerHTML = html;
  box.querySelectorAll('[data-message-file]').forEach(b => b.onclick = () => downloadMessageFile(b));
  box.querySelectorAll('[data-retry]').forEach(b => b.onclick = () => {
    const m = msg.list.find(x => String(x.id) === b.dataset.retry); if (!m) return;
    msg.list = msg.list.filter(x => x !== m); sendMsg(m.recipient_id, m.body, m._file, m.file_ref);
  });
  if (toBottom || nearEnd) box.scrollTop = box.scrollHeight;
}

async function sendMsg(to, body, file = null, ref = null) {
  const owner = msg.uid;
  if (!owner || state.user?.id !== owner || msg.withId !== to) return;
  const tmp = { id: 'tmp' + (++msg.pending), sender_id: msg.uid, recipient_id: to, body, created_at: new Date().toISOString(), read_at: null, _pending: true };
  if (file) Object.assign(tmp, { file_name:file.name, file_bytes:file.size, file_ref:ref || crypto.randomUUID(), _file:file });
  msg.list.push(tmp); drawBubbles(true);
  try { localStorage.removeItem(msgDraftKey(to)); } catch { /* fine */ }
  try {
    const contents = file ? await msgFileContent(file) : null;
    if (owner !== msg.uid || state.user?.id !== owner) return;
    const { data, error } = file
      ? await sb.rpc('send_message_file', { p_to:to, p_body:body, p_name:file.name, p_content:contents, p_ref:tmp.file_ref })
      : await sb.rpc('send_message', { p_to: to, p_body: body });
    if (owner !== msg.uid || state.user?.id !== owner) return;
    if (error) throw error;
    const i = msg.list.indexOf(tmp);
    if (i >= 0) msg.list[i] = data;
    else if (msg.withId === to && !msg.list.some(x => x.id === data.id)) msg.list.push(data);
    if (msg.withId === to) drawBubbles(true);
    bumpContact(to, data, false);
  } catch (err) {
    if (owner !== msg.uid || state.user?.id !== owner) return;
    tmp._pending = false; tmp._failed = true;
    if (msg.withId === to) drawBubbles(true);
    toast(isNetworkError(err) ? t('err.network') : err.message === 'invalid attachment' ? t('msg.types') : friendly(err));
  }
}
