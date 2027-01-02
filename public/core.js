'use strict';
// Nile Therapy portal: shared setup, helpers, the data layer (Supabase) and small UI pieces.
// Load order (index.html): config, i18n, core, then the page files, and app.js last.
// Data lives in Supabase. Who can see/change what is enforced by Row Level Security in the
// database (supabase/migrations), not by this file. Admin actions and the AI run in Edge Functions.
// All interface text is in i18n.js (English + Arabic); use t('key') here, never hard-coded words.

const $app = document.getElementById('app');
const CFG = window.NILE_CONFIG;
// Database reads and saves give up after 15 s. On a weak signal a request can hang without ever failing; this turns
// it into a normal "no connection" error, so a session goes to the outbox instead of the button spinning forever.
// File uploads, the AI assistant and sign-in are left alone (they can rightly take longer).
const DB_TIMEOUT_MS = 15000;
const timedFetch = (url, opts = {}) => {
  if (!String(url).includes('/rest/v1/') || opts.signal) return fetch(url, opts);
  return fetch(url, { ...opts, signal: AbortSignal.timeout(DB_TIMEOUT_MS) });
};
const sb = supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  global: { fetch: timedFetch },
});
const MODELS = ['claude-sonnet-5-5', 'claude-opus-5-5'];
// Every session is a home visit (decided 2026-12-04). Old rows may still say Clinic/Online, so the labels stay translatable.
const SESSION_TYPES = ['Home visit']; // stored in English, shown translated
const state = { user: null, ai: { default: 'claude-sonnet-5-5', connected: null }, sessionsView: 'grouped' };

// ---------- helpers ----------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const initials = name => String(name || '?').replace(/^(Dr\.?|د\.)\s*/i, '').split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase();
const today = () => new Date().toLocaleDateString('en-CA'); // local date, YYYY-MM-DD
const fmtDate = d => d ? new Date(d + 'T00:00:00').toLocaleDateString(LANG === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
const typeClass = v => /home/i.test(v) ? 'home' : /online/i.test(v) ? 'online' : '';
const typeLabel = v => (STRINGS.en['type.' + v] ? t('type.' + v) : v);
const langButton = (cls = '') => `<button type="button" class="lang-btn ${cls}" data-lang title="${esc(t('lang.switchLabel'))}" lang="${LANG === 'ar' ? 'en' : 'ar'}">${t('lang.switch')}</button>`;
function wireLangButtons() {
  document.querySelectorAll('[data-lang]').forEach(b => b.onclick = () => { setLang(LANG === 'ar' ? 'en' : 'ar'); render(); });
}

// ---------- data layer (Supabase) ----------
function friendly(e) {
  const m = e?.message || String(e);
  if (m==='SESSION_FILE_REQUIRED')return t('capture.missing');
  if (m==='SESSION_FILE_INVALID')return t('capture.failed');
  if (m==='SESSION_GPS_REQUIRED')return t('capture.need');
  if (/JWT expired|not authenticated|invalid claim|session.*missing/i.test(m)) return t('err.login');
  if (/row-level security|permission denied/i.test(m)) return t('err.notAllowed');
  if (/violates check constraint/i.test(m)) return t('err.invalid');
  if (/Failed to fetch|NetworkError|Load failed|AbortError|TimeoutError|timed out|aborted/i.test(m)) return t('err.network');
  return trServer(m);
}
function check({ data, error }) { if (error) throw new Error(friendly(error)); return data; }
const loginEmail = username => `${String(username || '').trim().toLowerCase()}@${CFG.loginEmailDomain}`;

async function callFunction(name, body, retried = false) {
  const { data, error } = await sb.functions.invoke(name, { body });
  if (!error) return data;
  if (error.context?.status === 401) {
    // The server no longer accepts this login (expired, or ended on the server). Renew it once and
    // retry; if that fails too, go back to the login page instead of leaving the user stuck.
    if (!retried && !(await sb.auth.refreshSession()).error) return callFunction(name, body, true);
    await sessionEnded();
    throw new Error(t('err.login'));
  }
  let msg = error.message;
  try { const j = await error.context.json(); msg = j.error || j.message || msg; } catch { /* not JSON */ }
  if (error.context?.status === 404) msg = t('err.fnMissing');
  throw new Error(friendly({ message: msg }));
}

/** Called when the server says the login is no longer valid: forget it here and show the login page. */
async function sessionEnded() {
  await sb.auth.signOut({ scope: 'local' }).catch(() => {});
  if (state.user) { state.user = null; location.hash = ''; render(); setTimeout(() => toast(t('err.login')), 50); }
}

// The signed-in person's profile is also kept on this phone, so the portal still opens with no signal
// (a doctor between visits). It is only used when the server can't be reached at all, never instead of a real check.
const meKey = id => `nt_me_${id}`;
async function loadMe() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return null;
  const offlineMe = () => { try { const me = JSON.parse(localStorage.getItem(meKey(session.user.id)) || 'null'); return me?.active ? me : null; } catch { return null; } };
  // Ask the server whether this login is still valid (it may have been ended on another device).
  const { data: { user }, error } = await sb.auth.getUser();
  if (error && isNetworkError(error)) return await needsCode(session.user) ? null : offlineMe();
  if (error || !user) { await sb.auth.signOut({ scope: 'local' }).catch(() => {}); return null; }
  if (user.id !== session.user.id || await needsCode(user)) return null;
  let me;
  try { me = check(await sb.from('profiles').select('*').eq('id', user.id).maybeSingle()); }
  catch (e) { if (isNetworkError(e)) return offlineMe(); throw e; }
  // A stale device may have lost access after MFA setup. Never end the verified device's session.
  if (!me || !me.active) { try { localStorage.removeItem(meKey(user.id)); } catch { /* fine */ } await sb.auth.signOut({ scope: 'local' }); return null; }
  try { localStorage.setItem(meKey(me.id), JSON.stringify(me)); } catch { /* full/blocked */ }
  return me;
}

const isFounder = () => state.user?.role === 'admin';
const normalizeSession = s => ({
  ...s,
  price: s.fee?.price ?? null, commission: s.fee?.commission ?? null, // founders only (session_fees)
  session_time: s.session_time ? s.session_time.slice(0, 5) : '',
  doctor_name: s.doctor?.full_name || '',
  doctor_username: s.doctor?.username || '',
});
// Callers must supply a stable order with a unique final key.
async function allPages(query) {
  const rows = [];
  for (let start = 0; ; start += 1000) {
    const page = check(await query().range(start, start + 999));
    rows.push(...page);
    if (page.length < 1000) return rows;
  }
}
async function listSessions({ doctorId, from, to, q } = {}) {
  const term = String(q || '').replace(/["\\,()]/g, ' ').trim().slice(0, 100);
  const out = [];
  for (let start = 0; ; start += 1000) { // Supabase returns at most 1000 rows per request
    // Price and commission live in session_fees, which only founders can read (RLS).
    let query = sb.from('sessions').select('*, doctor:profiles!sessions_doctor_id_fkey(full_name, username)' + (isFounder() ? ', fee:session_fees(price, commission)' : ''))
      .order('session_date', { ascending: false })
      .order('session_time', { ascending: false, nullsFirst: false })
      .order('id', { ascending: false })
      .range(start, start + 999);
    if (doctorId) query = query.eq('doctor_id', doctorId);
    if (from) query = query.gte('session_date', from);
    if (to) query = query.lte('session_date', to);
    if (term) query = query.or(['patient_name', 'location', 'notes'].map(c => `${c}.ilike."%${term}%"`).join(','));
    const rows = check(await query);
    out.push(...rows.map(normalizeSession));
    if (rows.length < 1000) return out;
  }
}
/** Map links must be https; doctors must give one unless the session is online (the database checks this too). */
function checkMapLink(raw, type) {
  const url = String(raw || '').trim();
  if (url && !/^https:\/\/\S+$/i.test(url)) throw new Error(t('err.mapLinkBad'));
  if (!url && state.user?.role === 'doctor' && type !== 'Online') throw new Error(t('err.mapLink'));
  return url;
}
/** A small "open in maps" link, only for https links. */
const mapLinkHtml = url => (/^https:\/\//i.test(url || '') ? ` <a class="map-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${icon('map')} ${t('form.openMap')}</a>` : '');

function sessionPayload(b) {
  const s = {
    patient_name: cleanName(b.patient_name), location: String(b.location || '').trim(),
    session_date: b.session_date || '', session_time: b.session_time || null,
    session_type: b.session_type || '', notes: String(b.notes || '').trim(),
    duration_min: b.duration_min === '' || b.duration_min == null ? null : Math.max(0, Math.min(600, parseInt(b.duration_min, 10) || 0)),
  };
  if ('location_url' in b) s.location_url = checkMapLink(b.location_url, s.session_type);
  if (!s.patient_name) throw new Error(t('err.patient'));
  if (!s.location) throw new Error(t('err.location'));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s.session_date)) throw new Error(t('err.date'));
  return s;
}
/**
 * Logs a session. `b.client_ref` (made once per form submit) means a retry after a lost
 * connection can't store it twice. Returns { linkedVisit } when the database closed a matching
 * booked visit (same doctor, day and patient).
 */
// ---------- price & commission (founders only) ----------
const feeNum = v => {
  const s = String(v ?? '').trim(); if (!s) return null;
  const n = Number(s);
  if (!Number.isInteger(n) || n < 0 || n > 1000000) throw new Error(t('err.fee'));
  return n;
};
function checkFees(b) { if ('fee_price' in b) { feeNum(b.fee_price); feeNum(b.fee_commission); } }
async function saveFee(sessionId, b) {
  if (!isFounder() || !('fee_price' in b)) return;
  const price = feeNum(b.fee_price), commission = feeNum(b.fee_commission);
  if (price == null && commission == null) check(await sb.from('session_fees').delete().eq('session_id', sessionId));
  else check(await sb.from('session_fees').upsert({ session_id: sessionId, price, commission }));
}

async function addSession(b, doctorId) {
  if (!doctorId) throw new Error(t('err.pickDoctor'));
  const s = sessionPayload(b);
  checkFees(b);
  const owner = state.user.id;
  s.patient_id = await ensurePatient(b);
  if (state.user?.id !== owner) throw new Error(t('err.login'));
  b.patient_id = s.patient_id;
  const row = { ...s, doctor_id: doctorId, client_ref: b.client_ref || newRef() };
  // Founder fees and the visit commit together. Replaying the same form is idempotent.
  const result = await sb.rpc('log_session_visit',{entry:row,attachment:b.attachment||null,
    ...(isFounder()?{price_input:feeNum(b.fee_price),commission_input:feeNum(b.fee_commission)}:{})});
  if (state.user?.id !== owner) throw new Error(t('err.login'));
  let { data, error } = result;
  if (!isFounder() && error?.code === '23505') {
    data = check(await sb.from('sessions').select('id').eq('client_ref', row.client_ref).eq('doctor_id', doctorId).maybeSingle());
    if (data) error = null;
  }
  if (error) throw Object.assign(new Error(friendly(error)), { network: isNetworkError(error) });
  if (!data?.id) throw new Error(t('err.invalid'));
  patientCache.stale = true;
  // A failed optional lookup must never turn a committed insert into a failed save.
  const linked = await sb.from('appointments').select('id').eq('session_id', data.id).then(r => r.data, () => null);
  return { linkedVisit: !!linked?.length };
}
async function updateSession(id, b) {
  const s = sessionPayload(b);
  checkFees(b);
  s.patient_id = await ensurePatient(b);
  const rows = check(await sb.from('sessions').update(s).eq('id', id).select('id'));
  if (!rows.length) throw new Error(t('err.notAllowed'));
  await saveFee(id, b);
}

// ---------- patients ----------
// One row per patient (name, optional phone, why they come). Founders see all; doctors see the
// patients they added or treat (database rule). The list is cached and refreshed when needed.
const cleanName = v => String(v || '').trim().replace(/\s+/g, ' ');
const nameKey = v => cleanName(v).toLowerCase();
const patientCache = { owner: null, list: null, stale: true, at: 0 };
function patientScope() {
  const owner = state.user?.id;
  if (patientCache.owner !== owner) Object.assign(patientCache, { owner, list: null, stale: true, at: 0 });
  return owner;
}
async function listPatients(force = false) {
  const owner = patientScope();
  if (!owner) return [];
  if (!force && patientCache.list && !patientCache.stale && Date.now() - patientCache.at < 120000) return patientCache.list;
  const out = [];
  for (let start = 0; ; start += 1000) {
    const rows = check(await sb.from('patients').select('id, full_name, phone, condition, notes, created_at').order('full_name').order('id').range(start, start + 999));
    if (owner !== state.user?.id) return [];
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  Object.assign(patientCache, { list: out, stale: false, at: Date.now() });
  return out;
}
/**
 * Works out which patient a form is about. Picked from the list -> that id (and saves a changed
 * phone/condition). Typed a name that matches exactly one patient -> that one. Otherwise a new
 * patient is created. No name -> null.
 */
async function ensurePatient(b) {
  const name = cleanName(b.patient_name);
  if (!name) return null;
  const phone = String(b.patient_phone ?? '').trim().slice(0, 40), condition = String(b.patient_condition ?? '').trim().slice(0, 500);
  let id = Number(b.patient_id) || null;
  const owner = patientScope();
  if (!owner) throw new Error(t('err.login'));
  const list = patientCache.list || [];
  const picked = !!id;
  if (id) {
    const p = list.find(x => x.id === id);
    if (p && nameKey(p.full_name) !== nameKey(name)) id = null; // the name was changed after picking: treat as typed
  }
  if (!id) {
    const same = list.filter(x => nameKey(x.full_name) === nameKey(name));
    if (same.length === 1) id = same[0].id;
  }
  if (id) {
    const p = list.find(x => x.id === id);
    const changes = {};
    if ('patient_phone' in b && p && (phone || (picked && b.phone_edited)) && phone !== (p.phone || '')) changes.phone = phone;
    if ('patient_condition' in b && p && (condition || (picked && b.condition_edited)) && condition !== (p.condition || '')) changes.condition = condition;
    if (Object.keys(changes).length) { check(await sb.from('patients').update(changes).eq('id', id).select('id')); Object.assign(p, changes); }
    return id;
  }
  const { data, error } = await sb.from('patients').insert({ full_name: name, phone, condition }).select('id, full_name, phone, condition, notes, created_at').single();
  if (error) throw Object.assign(new Error(friendly(error)), { network: isNetworkError(error) });
  if (owner !== state.user?.id) throw new Error(t('err.login'));
  (patientCache.list ||= []).push(data);
  return data.id;
}

// ---------- safety nets: double taps, drafts, offline outbox ----------
const newRef = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => (Math.random() * 16 | 0).toString(16)));
const isNetworkError = e => !navigator.onLine || e?.message === t('err.network') || /Failed to fetch|NetworkError|Load failed|fetch failed|network|abort|timeout|timed out/i.test(e?.message || String(e));

/** form.onsubmit that can't run twice at once: the submit button is locked until it finishes. */
function onSubmit(form, handler) {
  let running = false;
  form.onsubmit = async e => {
    e.preventDefault();
    if (running) return;
    running = true;
    const btns = [...form.querySelectorAll('button:not([type=button])')];
    btns.forEach(b => { b.disabled = true; b.classList.add('loading'); });
    const err = form.querySelector('.error'); if (err) err.textContent = '';
    try { await handler(e); }
    catch (x) { if (err) err.textContent = x.message; else toast(x.message); }
    finally { running = false; btns.forEach(b => { if (b.isConnected) { b.disabled = false; b.classList.remove('loading'); } }); }
  };
}

// Drafts: what's typed in a form is kept on this device until it's sent, so a closed tab,
// a dead battery or a lost connection never loses a session.
const draftKey = key => `nt_draft_${state.user?.id || 'x'}_${key}`;
const draftTimers = new Map();
function wireDraft(form, key, { skip = [], extra } = {}) {
  let saved = null;
  const storageKey = draftKey(key);
  try { saved = JSON.parse(localStorage.getItem(storageKey) || 'null'); } catch { /* storage blocked */ }
  if (saved && Date.now() - saved.at < 7 * 864e5) {
    for (const [k, v] of Object.entries(saved.data)) {
      const el = form.elements[k];
      if (el && !skip.includes(k) && v !== '' && el.type !== 'file') el.value = v;
    }
    form.querySelectorAll('[data-type]').forEach(b => { const on = b.dataset.type === form.elements.session_type?.value; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
    extra?.restore(saved.extra);
    form.dispatchEvent(new Event('draft-restored'));
    const note = document.createElement('p');
    note.className = 'draft-note';
    note.innerHTML = `${icon('save')} ${t('draft.restored')} <button type="button" class="link">${t('draft.discard')}</button>`;
    note.querySelector('button').onclick = () => { clearDraft(key); form.reset(); note.remove(); form.dispatchEvent(new Event('draft-restored')); };
    form.prepend(note);
  }
  const save = () => {
    clearTimeout(draftTimers.get(storageKey));
    const data = formData(form);
    for (const k of skip) delete data[k];
    draftTimers.set(storageKey, setTimeout(() => {
      draftTimers.delete(storageKey);
      try { localStorage.setItem(storageKey, JSON.stringify({ at: Date.now(), data, extra: extra?.read() })); } catch { /* full/blocked */ }
    }, 300));
  };
  form.addEventListener('input', save);
  form.addEventListener('change', save);
}
function clearDraft(key) {
  const storageKey = draftKey(key);
  clearTimeout(draftTimers.get(storageKey));
  draftTimers.delete(storageKey);
  try { localStorage.removeItem(storageKey); } catch { /* unavailable */ }
}

// Outbox: a session (or "mark done") that couldn't be sent because there was no connection is
// kept here and sent automatically when the connection comes back. Each one carries a client_ref,
// so it is stored once even if it is sent twice.
const outboxKey = () => `nt_outbox_${state.user?.id || 'x'}`;
function readOutbox(key = outboxKey(), strict = false) {
  try {
    const list = JSON.parse(localStorage.getItem(key) || '[]');
    if (!Array.isArray(list)) throw new Error();
    return list;
  } catch { if (strict) throw new Error(t('outbox.storage')); return []; }
}
function writeOutbox(list, key = outboxKey()) {
  try {
    if (list.length) localStorage.setItem(key, JSON.stringify(list));
    else localStorage.removeItem(key);
  } catch { throw new Error(t('outbox.storage')); }
  if (key === outboxKey()) drawOutbox();
}
const completionQueued = id => readOutbox().some(x => x.kind === 'complete' && x.apptId == id);
function queueOutbox(item) {
  const list = readOutbox(outboxKey(), true);
  if (item.kind === 'complete' && completionQueued(item.apptId)) throw new Error(t('today.waiting'));
  writeOutbox([...list, { ...item, at: Date.now(), queueId: newRef() }]);
}
// Older devices may still have entries from before queueId was added.
const queueIdentity = x => x.queueId || x.data?.client_ref || 'visit-' + x.apptId;
const flushing = new Set();
async function flushOutbox() {
  const key = outboxKey();
  if (flushing.has(key) || !state.user || !navigator.onLine) return;
  const list = readOutbox(key);
  if (!list.length) return;
  flushing.add(key); drawOutbox();
  let sent = 0;
  try {
    for (const item of list) {
      if (outboxKey() !== key) break;
      const matches = x => queueIdentity(x) === queueIdentity(item);
      if (!readOutbox(key, true).some(matches)) continue;
      let problem;
      try {
        if (item.kind === 'session') await addSession(item.data, item.doctorId);
        else if (item.kind === 'complete') await completeAppointment({ id: item.apptId }, item.data);
        else continue;
      } catch (e) {
        if (isNetworkError(e) || e.network || outboxKey() !== key) continue;
        problem = e.message || t('err.invalid');
      }
      // Read again after the network wait. Never overwrite a newly queued visit.
      const current = readOutbox(key, true);
      writeOutbox(problem ? current.map(x => matches(x) ? { ...x, error: problem } : x)
        : current.filter(x => !matches(x)), key);
      if (!problem) sent++;
    }
  } catch (e) { if (outboxKey() === key) toast(e.message); }
  finally { flushing.delete(key); if (key === outboxKey()) drawOutbox(); }
  if (sent && outboxKey() === key) { toast(t('outbox.sent', { n: sent })); window.dispatchEvent(new Event('outbox-sent')); }
}
function drawOutbox() {
  if (typeof drawSyncStatus === 'function') drawSyncStatus();
  const slot = document.getElementById('outbox'); if (!slot) return;
  const list = readOutbox();
  if (!list.length) { slot.innerHTML = ''; return; }
  const bad = list.filter(x => x.error);
  slot.innerHTML = `<div class="outbox-bar ${bad.length ? 'bad' : ''}" role="status"><span aria-hidden="true">${icon(bad.length ? 'warn' : 'upload')}</span>
    <span><b>${t('outbox.waiting', { n: list.length })}</b><br><span class="small">${bad.length ? esc(bad[0].error) : t(navigator.onLine ? 'outbox.retrying' : 'outbox.offline')}</span></span>
    <button type="button" class="btn sm ghost" data-retry>${t('outbox.retry')}</button>${bad.length ? `<button type="button" class="btn sm ghost" data-drop>${t('outbox.drop')}</button>` : ''}</div>`;
  slot.querySelector('[data-retry]').onclick = flushOutbox;
  const drop = slot.querySelector('[data-drop]');
  if (drop) drop.onclick = async () => {
    if (!await confirmAction({ title: t('outbox.dropQ'), message: bad.map(x => x.data?.patient_name).join(', '), confirm: t('outbox.drop') })) return;
    try { writeOutbox(readOutbox(outboxKey(), true).filter(x => !x.error)); }
    catch (e) { toast(e.message); }
  };
}
window.addEventListener('online', () => { drawOutbox(); flushOutbox(); });
window.addEventListener('offline', drawOutbox);

/** Grey placeholder shapes while a page loads (instead of "Loading…"). */
function skeleton(kind = 'cards', n = 3) {
  const line = w => `<span class="sk-line" style="width:${w}%"></span>`;
  if (kind === 'table') return `<div class="skeleton card" aria-busy="true" aria-label="${esc(t('common.loading'))}">${Array.from({ length: n + 2 }, (_, i) => `<div class="sk-row">${line(18)}${line(26)}${line(16)}${line(30 - i % 3 * 6)}</div>`).join('')}</div>`;
  if (kind === 'page') return `<div class="skeleton" aria-busy="true" aria-label="${esc(t('common.loading'))}"><div class="sk-head">${line(30)}${line(45)}</div><div class="sk-grid">${Array.from({ length: 4 }, () => `<div class="sk-card">${line(40)}${line(70)}</div>`).join('')}</div><div class="sk-card tall">${line(35)}${line(90)}${line(80)}${line(60)}</div></div>`;
  return `<div class="skeleton" aria-busy="true" aria-label="${esc(t('common.loading'))}">${Array.from({ length: n }, () => `<div class="sk-card">${line(35)}${line(75)}${line(55)}</div>`).join('')}</div>`;
}
async function deleteSession(id) {
  const rows = check(await sb.from('sessions').delete().eq('id', id).select('id'));
  if (!rows.length) throw new Error(t('err.notAllowed'));
}

const statsFor = s => ({ total: s?.total ?? 0, this_month: s?.this_month ?? 0, patients: s?.patients ?? 0, last_session: s?.last_session ?? null });
async function listDoctors() {
  const [docs, stats] = await Promise.all([
    sb.from('profiles').select('*').in('role', ['doctor', 'admin']).order('active', { ascending: false }).order('full_name'),
    sb.from('doctor_stats').select('*'),
  ]);
  const byId = new Map(check(stats).map(s => [s.doctor_id, s]));
  return check(docs).map(d => ({ ...d, stats: statsFor(byId.get(d.id)) }));
}
// One roster for history and assignment. Pickers restrict new assignments to active staff.
async function listTreaters() {
  const staff = await listDoctors();
  return staff.sort((a, b) => Number(a.role === 'admin') - Number(b.role === 'admin'));
}
const whoLabel = d => d.role === 'admin' ? `${d.full_name} · ${t('role.founder')}` : d.full_name;

// Profile pictures (public/img/people/<username>.jpg). Anyone without one gets their initials.
const PHOTOS = new Set(['mostafa', 'abdelrahman', 'ahmed']);
function avatarHtml(p, cls = '') {
  if (p && PHOTOS.has(p.username)) return `<div class="avatar photo ${cls}"><img src="img/people/${p.username}.jpg" alt="" width="72" height="72" loading="lazy" decoding="async"></div>`;
  return `<div class="avatar ${cls}">${esc(initials(p?.full_name))}</div>`;
}

async function getDoctor(id, from = null) {
  const [doc, stats, sessions] = await Promise.all([
    sb.from('profiles').select('*').eq('id', id).in('role', ['doctor', 'admin']).maybeSingle(),
    sb.from('doctor_stats').select('*').eq('doctor_id', id).maybeSingle(),
    listSessions({ doctorId: id, from }),
  ]);
  const d = check(doc);
  if (!d) throw new Error(t('err.noDoctor'));
  const byPatient = new Map();
  for (const s of sessions) {
    const key = s.patient_id ? 'p' + s.patient_id : 'n' + nameKey(s.patient_name);
    const p = byPatient.get(key) || { patient_name: s.patient_name, sessions: 0, last: '' };
    p.sessions++; if (s.session_date > p.last) p.last = s.session_date;
    byPatient.set(key, p);
  }
  const patients = [...byPatient.values()].sort((a, b) => b.last.localeCompare(a.last));
  return { doctor: { ...d, stats: statsFor(check(stats)) }, sessions, patients };
}
async function updateMyClinicalProfile(b) {
  check(await sb.rpc('update_my_clinical_profile', {
    p_title: b.title, p_specialty: b.specialty, p_phone: b.phone,
    p_area: b.area, p_availability: b.availability, p_bio: b.bio,
  }));
}
async function updateDoctor(id, b) {
  const rows = check(await sb.from('profiles').update({
    full_name: String(b.full_name || '').trim(), title: String(b.title || '').trim(), specialty: String(b.specialty || '').trim(),
    phone: String(b.phone || '').trim(), area: String(b.area || '').trim(), availability: String(b.availability || '').trim().slice(0, 120), bio: String(b.bio || '').trim(), active: !!b.active,
  }).eq('id', id).eq('role', 'doctor').select('id'));
  if (!rows.length) throw new Error(t('err.notAllowed'));
}

function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg; el.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => el.classList.remove('show'), 2600);
}
function formData(form) { return Object.fromEntries(new FormData(form).entries()); }

const icons = {
  messages: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M15 9.5a5.5 5.5 0 0 1-8 4.9L3.5 16l1.1-3.3A5.5 5.5 0 1 1 15 9.5Z"/><path d="M10.6 17.2A5.5 5.5 0 0 0 19.4 18.5L21 20l-.6-3.4A5.5 5.5 0 0 0 17.5 7"/></svg>',
  sessions: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="4" width="18" height="17" rx="3"/><path d="M3 9h18M8 2v4M16 2v4"/></svg>',
  doctors: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="9" cy="8" r="4"/><path d="M2 21c0-4 3-6 7-6s7 2 7 6M17 11a3 3 0 1 0 0-6M22 21c0-3-2-5-5-5.5"/></svg>',
  chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 21l1.9-5.4A8 8 0 1 1 21 12Z"/><path d="M8.5 11h.01M12 11h.01M15.5 11h.01" stroke-width="2.6" stroke-linecap="round"/></svg>',
  today: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="4" width="18" height="17" rx="3"/><path d="M3 9h18M8 2v4M16 2v4"/><path d="m8.5 14.5 2.5 2.5 4.5-5"/></svg>',
  patients: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="10" cy="8" r="4"/><path d="M3 21c0-4 3-6.5 7-6.5 1.4 0 2.7.3 3.8.8"/><path d="M18 14v7M14.5 17.5h7"/></svg>',
  log: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  overview: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="3" width="7" height="9" rx="2"/><rect x="14" y="3" width="7" height="5" rx="2"/><rect x="14" y="12" width="7" height="9" rx="2"/><rect x="3" y="16" width="7" height="5" rx="2"/></svg>',
  calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="4" width="18" height="17" rx="3"/><path d="M3 9h18M8 2v4M16 2v4"/><path d="M7.5 13h2M11 13h2M14.5 13h2M7.5 17h2M11 17h2" stroke-linecap="round"/></svg>',
  schedule: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  map: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M9 4 3 6.5v13.5l6-2.5 6 2.5 6-2.5V4l-6 2.5z"/><path d="M9 4v13.5M15 6.5V20"/></svg>',
  partners: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M3 21V8l6-4 6 4v13"/><path d="M15 21V11h6v10M7 12h4M7 16h4M9 4v4"/></svg>',
  activity: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M3 12h4l3-8 4 16 3-8h4"/></svg>',
  money: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="2.5" y="6" width="19" height="12" rx="2"/><circle cx="12" cy="12" r="2.8"/><path d="M6 9.5v5M18 9.5v5"/></svg>',
  inbox: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M4 13 6.5 5h11L20 13v6H4z"/><path d="M4 13h4.5l1.5 2.5h4l1.5-2.5H20"/></svg>',
  history: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/></svg>',
  report: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4M9 17v-3M12 17v-6M15 17v-4"/></svg>',
};


// ---------- icons ----------
// One drawn icon set (stroke icons, 1em, colour follows the text) instead of emoji, which render differently on every phone.
const ICONS = {
  find: '<circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/>',
  plus: '<path d="M12 4v16M4 12h16"/>',
  bookmark: '<path d="M5 4a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v17l-7-5-7 5z"/>',
  pin: '<path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/>',
  warn: '<path d="M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  steth: '<path d="M6 3H5v5a5 5 0 0 0 10 0V3h-1"/><path d="M10 13v1a5 5 0 0 0 10 0v-2"/><circle cx="20" cy="10" r="2"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  map: '<path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2z"/><path d="M9 4v14M15 6v14"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5"/><path d="M5 20h14"/>',
  check: '<path d="M5 12.5 10 17.5 19 7"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  cal: '<rect x="3" y="4" width="18" height="17" rx="3"/><path d="M3 9h18M8 2v4M16 2v4"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 21h4"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-5.5 6.5-5.5s6.5 1.9 6.5 5.5"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18.5 14.8c1.9.7 3 2.4 3 5.2"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="m21 16-5-5-9 9"/>',
  note: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  save: '<path d="M5 3h11l3 3v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M7 3v5h8V3M7 21v-7h10v7"/>',
  target: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
  spark: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  send: '<path d="M4 12 20 4l-4 16-4.5-6.5z"/><path d="M11.5 13.5 20 4"/>',
  chat: '<path d="M20 11.5a7.5 7.5 0 0 1-10.9 6.7L4 20l1.7-4.6A7.5 7.5 0 1 1 20 11.5Z"/>',
  edit: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
};
// ---------- empty states ----------
// Small flat pictures in the lotus style (soft water shape + teal + mint petals) for "nothing here" moments.
// emptyHtml(kind, text, sub?, action?) -> the picture, the line, an optional smaller line and an optional button/link.
const lotus = (x, y, k = 1) => `<g transform="translate(${x} ${y}) scale(${k})"><g class="e-float"><path class="e-mint" d="M0-15C7-7 7 2 0 7C-7 2-7-7 0-15Z"/>
  <path class="e-teal" d="M-2 7C-12 6-17-1-17-8C-9-7-4-2-2 7Z"/><path class="e-teal" d="M2 7C12 6 17-1 17-8C9-7 4-2 2 7Z"/></g></g>`;
const EMPTY_ART = {
  today: `<circle class="e-soft" cx="70" cy="58" r="44"/><circle cx="96" cy="26" r="11" fill="#f5c46b"/>
    <path class="e-line" d="M30 84h80M44 92h52" stroke-width="4" stroke-linecap="round" fill="none" opacity=".35"/>${lotus(70, 72, 1.5)}`,
  inbox: `<circle class="e-soft" cx="70" cy="56" r="44"/><path class="e-paper" stroke-width="3" d="M30 58l12-26h56l12 26v24a6 6 0 0 1-6 6H36a6 6 0 0 1-6-6z"/>
    <path class="e-line" d="M30 58h22l6 10h24l6-10h22" stroke-width="3" fill="none" stroke-linejoin="round"/>${lotus(70, 44, 1.05)}`,
  list: `<circle class="e-soft" cx="70" cy="56" r="44"/><rect class="e-paper" stroke-width="3" x="44" y="24" width="52" height="64" rx="8" transform="rotate(-6 70 56)"/>
    <rect class="e-paper" stroke-width="3" x="44" y="24" width="52" height="64" rx="8"/><path class="e-line" d="M54 40h32M54 52h32M54 64h20" stroke-width="4" stroke-linecap="round" fill="none" opacity=".4"/>${lotus(92, 82, .9)}`,
  week: `<circle class="e-soft" cx="70" cy="56" r="44"/><rect class="e-paper" stroke-width="3" x="36" y="28" width="68" height="58" rx="10"/>
    <path class="e-line" d="M36 44h68M52 22v12M88 22v12" stroke-width="3" stroke-linecap="round" fill="none"/>${lotus(70, 70, 1.05)}`,
  bell: `<circle class="e-soft" cx="70" cy="56" r="42"/><path class="e-paper" stroke-width="3" d="M50 74V56a20 20 0 0 1 40 0v18l6 6H44z"/><path class="e-line" d="M64 88h12" stroke-width="4" stroke-linecap="round"/>${lotus(98, 34, .8)}`,
  search: `<circle class="e-soft" cx="70" cy="56" r="44"/><circle class="e-paper" stroke-width="4" cx="64" cy="50" r="20"/><path class="e-line" d="M79 65l16 16" stroke-width="7" stroke-linecap="round"/>${lotus(64, 52, .75)}`,
};
function emptyHtml(kind, text, sub = '', action = '') {
  return `<div class="empty-art"><svg viewBox="0 0 140 104" aria-hidden="true">${EMPTY_ART[kind] || EMPTY_ART.list}</svg><p class="e-title">${text}</p>${sub ? `<p class="e-sub">${sub}</p>` : ''}${action}</div>`;
}
// A table row marked .row-link opens like its edit button: click anywhere on the row (except its own links and buttons).
document.addEventListener('click', e => {
  const tr = e.target.closest?.('tr.row-link');
  if (!tr || e.target.closest('a, button, input, select, textarea, label') || getSelection()?.toString()) return;
  tr.querySelector('[data-edit]')?.click();
});
// A number in the home band counts up once when its page opens (not on live redraws, not for people who asked for less motion).
function countUp(el, n) {
  if (!el) return;
  const opening = el.closest('#main')?.classList.contains('page-in');
  if (!opening || !(n > 0) || matchMedia('(prefers-reduced-motion: reduce)').matches) { el.textContent = n; return; }
  const t0 = performance.now(), dur = 700;
  const step = now => { const k = Math.min(1, (now - t0) / dur); el.textContent = Math.round(n * (1 - Math.pow(1 - k, 3))); if (k < 1) requestAnimationFrame(step); };
  el.textContent = 0; requestAnimationFrame(step);
}
const icon = name => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;

// ---------- labels for screen readers ----------
// Forms are written as <label>Name</label><input>, which looks right but leaves the field without a name for
// screen readers (and clicking the label doesn't focus the field). This links every such label to the field that
// follows it, in pages and dialogs alike, as soon as they appear. A label that wraps its field is already fine; a
// label above a group of buttons (session type) names that group instead. Dialogs are named by their title.
const LABEL_CTL = 'input:not([type=hidden]), select, textarea';
let labelSeq = 0;
function linkLabels(root) {
  if (!root?.querySelectorAll) return;
  root.querySelectorAll('label:not([for])').forEach(l => {
    if (l.querySelector(LABEL_CTL)) return;
    // Look at the next two elements only, so a label never grabs an unrelated field further down.
    for (let el = l.nextElementSibling, i = 0; el && el.tagName !== 'LABEL' && i < 2; el = el.nextElementSibling, i++) {
      const ctl = el.matches(LABEL_CTL) ? el : el.querySelector(LABEL_CTL);
      const group = !ctl && (el.matches('.type-pick, .seg, [role=group]') ? el : el.querySelector('.type-pick, .seg'));
      if (ctl) { ctl.id ||= 'nt-f' + (++labelSeq); l.htmlFor = ctl.id; return; }
      if (group) { l.id ||= 'nt-l' + (++labelSeq); group.setAttribute('role', 'group'); group.setAttribute('aria-labelledby', l.id); return; }
    }
  });
  root.querySelectorAll('[role=dialog]:not([aria-labelledby])').forEach(d => {
    const h = d.querySelector('h1, h2'); if (!h) return;
    h.id ||= 'nt-h' + (++labelSeq); d.setAttribute('aria-labelledby', h.id);
  });
}
// ---------- date fields ----------
// The browser draws date fields in its own language and order (an Arabic page showed "mm/dd/yyyy"). Each date field gets
// a label on top that shows the date the portal's way ("3 ديسمبر 2026" / "3 Dec 2026") or "Pick a date"; while the field
// is being typed in, the browser's own field shows again. Clicking opens the calendar. The value itself is unchanged.
const nativeValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
// Time fields get the same treatment: "3:30 PM" / "3:30 م" instead of the browser's own "15:30" or "03:30 م".
const fmtClock = v => { const [h, m] = String(v).split(':').map(Number); if (!Number.isFinite(h)) return v;
  return new Date(2000, 0, 1, h, m || 0).toLocaleTimeString(LANG === 'ar' ? 'ar-EG-u-nu-latn' : 'en-US', { hour: 'numeric', minute: '2-digit' }); };
function enhanceDates(root) {
  if (!root?.querySelectorAll) return;
  root.querySelectorAll('input[type=date]:not([data-df]), input[type=time]:not([data-df])').forEach(inp => {
    const isTime = inp.type === 'time';
    inp.dataset.df = '1';
    const wrap = document.createElement('span'); wrap.className = 'date-wrap';
    const face = document.createElement('span'); face.className = 'date-face'; face.setAttribute('aria-hidden', 'true');
    inp.replaceWith(wrap); wrap.append(inp, face);
    const sync = () => { const v = nativeValue.get.call(inp); face.textContent = v ? (isTime ? fmtClock(v) : fmtDate(v)) : t(isTime ? 'time.pick' : 'date.pick'); wrap.classList.toggle('no-date', !v); };
    // Code that sets .value directly (drafts, "today", resets) updates the label too.
    Object.defineProperty(inp, 'value', { configurable: true, get() { return nativeValue.get.call(this); }, set(v) { nativeValue.set.call(this, v); sync(); } });
    inp.addEventListener('input', sync); inp.addEventListener('change', sync);
    inp.form?.addEventListener('reset', () => setTimeout(sync));
    inp.addEventListener('click', () => { try { inp.showPicker?.(); } catch { /* not allowed here: the field still works */ } });
    sync();
  });
}
// One pass per changed parent, not one per added child (a list of 300 rows used to rescan its parent 300 times).
new MutationObserver(list => { const roots = new Set(); for (const m of list) for (const n of m.addedNodes) if (n.nodeType === 1 && !n.classList?.contains('date-wrap')) roots.add(n.parentElement || n); roots.forEach(r => { linkLabels(r); enhanceDates(r); }); })
  .observe(document.body, { childList: true, subtree: true });

// Keep native profile buttons as keyboard targets and leave secondary actions independent.
function profileSurface(target, selector) {
  const surface = target.closest(selector);
  if (!surface || surface.hasAttribute('data-profile-surface')) return;
  surface.setAttribute('data-profile-surface', '');
  surface.addEventListener('click', event => {
    if (event.defaultPrevented || event.target.closest('a,button,input,select,textarea,label,summary,[role="button"]')) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.containsNode(surface, true)) return;
    target.click();
  });
}

// ---------- dialogs ----------
// A dialog on top of the page. Escape or a click outside closes only the top-most one;
// Tab stays inside it; focus goes back to where it was when it closes.
function modal(html, onMount, { onClose } = {}) {
  const before = document.activeElement;
  const bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}</div>`;
  const onKey = e => {
    if ([...document.querySelectorAll('.modal-bg')].pop() !== bg) return; // only the top dialog reacts
    if (e.key === 'Escape') { e.preventDefault(); requestClose(); }
    if (e.key === 'Tab') {
      const items = [...bg.querySelectorAll('button, [href], input, select, textarea')].filter(el => !el.disabled && el.offsetParent);
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  };
  function close() {
    if (!bg.isConnected) return;
    bg.remove(); document.removeEventListener('keydown', onKey);
    if (bg.navigationId && history.state?.ntDialog === bg.navigationId) history.back();
    if (before?.isConnected) before.focus();
    onClose?.();
  }
  const dialog = bg.firstElementChild;
  function requestClose() {
    if (dialog.guardClose) dialog.guardClose(close);
    else close();
  }
  bg.requestClose = requestClose;
  bg.addEventListener('click', e => { if (e.target === bg || e.target.closest('[data-close]')) requestClose(); });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(bg);
  bg.querySelector('input, textarea, select, button')?.focus();
  onMount?.(dialog, close);
  // A single same-URL history entry shields the underlying list. No patient data in history.
  if (dialog.matches('.care-profile,.work-modal') && !history.state?.ntDialog) {
    bg.navigationId = newRef();
    history.pushState({ntDialog:bg.navigationId}, '');
  }
}

// "Are you sure?" with a red confirm button, for anything that matters if pressed by accident.
// Resolves true only if the red button is pressed. Focus starts on "Go back", the safe choice.
function confirmAction({ title, message = '', confirm, danger = true }) {
  return new Promise(resolve => {
    let yes = false;
    modal(`<div class="confirm-box"><h2 dir="auto">${esc(title)}</h2>${message ? `<p class="muted" dir="auto">${esc(message)}</p>` : ''}
      <div class="actions"><button type="button" class="btn ghost" data-close>${t('common.back')}</button>
      <button type="button" class="btn ${danger ? 'btn-red' : ''}" data-yes>${esc(confirm)}</button></div></div>`,
    (m, close) => { m.querySelector('[data-yes]').onclick = () => { yes = true; close(); }; },
    { onClose: () => resolve(yes) });
  });
}

