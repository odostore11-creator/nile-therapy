'use strict';
// Sessions: the shared session form and table, the doctor portal, and the founders' Sessions page.
// Shared helpers come from core.js; all interface text from i18n.js (use t('key')).

// ---------- session form (shared by doctors and founders) ----------
// `fees`: founders' price/commission fields (saved to session_fees; doctors never see them).
// Now, rounded down to 5 minutes ("14:35"): a new session is usually logged right after it ends.
const nowTime = () => { const d = new Date(); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes() - d.getMinutes() % 5).padStart(2, '0')}`; };
// Persist the same reference across retries and draft restoration, until reset.
function wireSessionDraft(form, key) {
  const ref = document.createElement('input');
  ref.type = 'hidden'; ref.name = 'client_ref'; ref.value = newRef(); form.append(ref);
  wireTypePick(form);
  wireDraft(form, key, {skip:['location_url','session_type']});
  wireCapture(form);
  form.addEventListener('reset', () => { ref.value = newRef(); });
}
function sessionFormHtml(s = {}, { doctors, future = false, fees = false } = {}) {
  const type = s.id ? (s.session_type ?? '') : 'Home visit';
  return `
    ${doctors ? `<div class="field"><label>${t('form.doctor')}</label><select name="doctor_id" required><option value="">${t('form.choose')}</option>${doctors.filter(d => d.active).map(d => `<option value="${d.id}" ${s.doctor_id === d.id ? 'selected' : ''}>${esc(whoLabel(d))}</option>`).join('')}</select></div>` : ''}
    ${patientFieldHtml(s)}
    <input type="hidden" name="session_type" value="${esc(type)}">
    <div class="field"><label>${t('form.where')}</label><input name="location" dir="auto" required value="${esc(s.location)}" placeholder="${esc(t('form.where.ph'))}"></div>
    ${future?`<div class="field map-link-field"><label>${t('form.mapLink')} <span class="muted map-link-opt">${t(state.user?.role === 'doctor' && type !== 'Online' ? 'form.mapLink.req' : 'form.optional')}</span></label>
      <div class="search-row"><input name="location_url" type="url" dir="ltr" inputmode="url" autocomplete="off" value="${esc(s.location_url)}" placeholder="https://maps.app.goo.gl/…">
        <button type="button" class="btn ghost here-btn" data-here>${icon('pin')} ${t('form.useHere')}</button></div>
      <p class="muted small">${t('form.mapLink.help')}</p></div>`:!s.id?captureFields(type):''}
    <div class="grid3">
      <div class="field"><label>${t('form.date')}</label><input name="session_date" type="date" required value="${esc(s.session_date || today())}" ${future ? '' : `max="${today()}"`}></div>
      <div class="field"><label>${t('form.time')}</label><input name="session_time" type="time" value="${esc(s.session_time || (s.id || future ? '' : nowTime()))}"></div>
      <div class="field"><label>${t('form.minutes')}</label><input name="duration_min" type="number" min="0" max="600" step="${s.id ? 1 : 5}" value="${esc(s.duration_min ?? (s.id ? '' : 45))}"></div>
    </div>
    <div class="field"><label>${t('form.notes')} <span class="muted">${t('form.optional')}</span></label><textarea name="notes" dir="auto" placeholder="${esc(t('form.notes.ph'))}">${esc(s.notes)}</textarea></div>
    ${fees && isFounder() ? `<fieldset class="fee-box"><legend>${icon('lock')} ${t('fee.founderOnly')}</legend><div class="grid2">
      <div class="field"><label>${t('fee.price')}</label><input name="fee_price" type="number" min="0" max="1000000" step="1" inputmode="numeric" dir="ltr" value="${esc(s.price ?? '')}"></div>
      <div class="field"><label>${t('fee.commission')}</label><input name="fee_commission" type="number" min="0" max="1000000" step="1" inputmode="numeric" dir="ltr" value="${esc(s.commission ?? '')}"></div>
    </div></fieldset>` : ''}`;
}
const feeHtml = s => (isFounder() && (s.price != null || s.commission != null)
  ? `<span class="fee-tag" dir="auto" title="${esc(t('fee.founderOnly'))}">${s.price != null ? `${esc(t('fee.priceShort'))} <bdi>${s.price}</bdi>` : ''}${s.price != null && s.commission != null ? ' · ' : ''}${s.commission != null ? `${esc(t('fee.commissionShort'))} <bdi>${s.commission}</bdi>` : ''}</span>` : '');
// Patient name with suggestions from the patients list, plus optional phone and condition.
function patientFieldHtml(s = {}, { open = false } = {}) {
  return `<div class="field patient-field"><label for="pn-${s.id || 'new'}">${t('form.patient')}</label>
      <input type="hidden" name="patient_id" value="${esc(s.patient_id ?? '')}">
      <input id="pn-${s.id || 'new'}" name="patient_name" dir="auto" required autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" value="${esc(s.patient_name)}" placeholder="${esc(t('form.patient.ph'))}">
      <div class="search-results" data-presults role="listbox"></div>
      <details class="patient-more" ${open ? 'open' : ''}><summary>${t('patient.details')} <span class="muted small" data-pinfo></span></summary>
        <div class="grid2">
          <div class="field"><label>${t('patient.phone')} <span class="muted">${t('form.optional')}</span></label><input name="patient_phone" dir="ltr" inputmode="tel" autocomplete="off" placeholder="01x xxxx xxxx" disabled></div>
          <div class="field"><label>${t('patient.condition')} <span class="muted">${t('form.optional')}</span></label><input name="patient_condition" dir="auto" autocomplete="off" placeholder="${esc(t('patient.condition.ph'))}" disabled></div>
        </div></details>
    </div>`;
}
function wirePatientPicker(root) {
  const input = root.querySelector('[name=patient_name]'), idEl = root.querySelector('[name=patient_id]'), box = root.querySelector('[data-presults]');
  if (!input || !box || input.readOnly) return;
  const phone = root.querySelector('[name=patient_phone]'), cond = root.querySelector('[name=patient_condition]'), info = root.querySelector('[data-pinfo]');
  const more = root.querySelector('.patient-more');
  for (const [field, name] of [[phone,'phone_edited'],[cond,'condition_edited']]) {
    const flag = document.createElement('input');
    flag.type = 'hidden'; flag.name = name; root.append(flag);
    field.oninput = () => { flag.value = '1'; };
  }
  let list = [], active = -1, shown = [];
  const fill = p => {
    for (const name of ['phone_edited','condition_edited']) root.querySelector('[name=' + name + ']').value = '';
    phone.value = p?.phone || ''; cond.value = p?.condition || '';
    info.textContent = p ? [p.condition, p.phone].filter(Boolean).join(' · ') : '';
  };
  const close = () => { box.innerHTML = ''; input.setAttribute('aria-expanded', 'false'); active = -1; };
  const pick = p => { resetPlace(); input.value = p.full_name; idEl.value = p.id; fill(p); close(); input.dispatchEvent(new Event('change', { bubbles: true })); prefillPlace(p); };
  // A known patient: fill the place and map link from their last session, if those boxes are still empty.
  const form = root.closest('form');
  let lookup = 0;
  const automatic = new Map();
  const resetPlace = () => {
    lookup++;
    for (const [field,value] of automatic) if (field.value === value) field.value = '';
    automatic.clear();
  };
  form?.addEventListener('reset', resetPlace);
  const prefillPlace = async p => {
    const request = ++lookup;
    if (!form?.elements.location || form.elements.location.value.trim()) return;
    try {
      const last = check(await sb.from('sessions').select('location, location_url').eq('patient_id', p.id)
        .order('session_date', { ascending: false }).limit(1).maybeSingle());
      if (!last || request !== lookup || idEl.value != p.id || form.elements.location.value.trim()) return;
      form.elements.location.value = last.location || '';
      automatic.set(form.elements.location, form.elements.location.value);
      if (form.elements.location_url && !form.elements.location_url.value) {
        form.elements.location_url.value = last.location_url || '';
        automatic.set(form.elements.location_url, form.elements.location_url.value);
      }
      form.elements.location.dispatchEvent(new Event('input', { bubbles: true })); // keeps the draft in step
    } catch { /* no signal: the doctor types it */ }
  };
  const draw = () => {
    const q = nameKey(input.value);
    if (!q) { close(); return; }
    shown = list.filter(p => nameKey(p.full_name).includes(q)).slice(0, 6);
    const exact = shown.some(p => nameKey(p.full_name) === q);
    box.innerHTML = shown.map((p, i) => `<button type="button" role="option" data-i="${i}" class="${i === active ? 'active' : ''}"><b dir="auto">${esc(p.full_name)}</b>${p.condition || p.phone ? ` <span class="muted small" dir="auto">${esc([p.condition, p.phone].filter(Boolean).join(' · '))}</span>` : ''}</button>`).join('')
      + (exact || !list.length ? '' : `<button type="button" class="new-patient" data-new>＋ ${esc(t('patient.new', { name: cleanName(input.value) }))}</button>`);
    input.setAttribute('aria-expanded', box.innerHTML ? 'true' : 'false');
    box.querySelectorAll('[data-i]').forEach(b => b.onmousedown = e => { e.preventDefault(); pick(shown[+b.dataset.i]); });
    const nb = box.querySelector('[data-new]');
    if (nb) nb.onmousedown = e => { e.preventDefault(); resetPlace(); idEl.value = ''; fill(null); close(); more.open = true; phone.focus(); };
  };
  input.addEventListener('input', () => {
    const p = list.find(x => x.id == idEl.value);
    if (p && nameKey(p.full_name) !== nameKey(input.value)) { resetPlace(); idEl.value = ''; fill(null); }
    active = -1; draw();
  });
  input.addEventListener('focus', draw);
  input.addEventListener('blur', () => setTimeout(close, 150));
  input.addEventListener('keydown', e => {
    if (!box.innerHTML) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(-1, Math.min(shown.length - 1, active + (e.key === 'ArrowDown' ? 1 : -1))); draw(); }
    else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); pick(shown[active]); }
    else if (e.key === 'Escape') { e.stopPropagation(); close(); }
  });
  root.addEventListener('draft-restored', () => { if (!phone.value && !cond.value) fill(list.find(x => x.id == idEl.value) || null); });
  const ready = () => { phone.disabled = false; cond.disabled = false; };
  listPatients().then(l => {
    list = l; ready();
    const p = list.find(x => x.id == idEl.value);
    if (p && !phone.value && !cond.value && !root.querySelector('[name=phone_edited]').value && !root.querySelector('[name=condition_edited]').value) fill(p);
  }).catch(ready);
}

function wireTypePick(root) {
  root.querySelectorAll('[data-type]').forEach(b => b.onclick = () => {
    root.querySelectorAll('[data-type]').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
    root.querySelector('[name=session_type]').value = b.dataset.type;
    const loc = root.querySelector('[name=location]');
    if (b.dataset.type === 'Online' && !loc.value) loc.value = t('form.videoCall');
    const opt = root.querySelector('.map-link-opt'); // online sessions don't need a map link
    if (opt && state.user?.role === 'doctor') opt.textContent = t(b.dataset.type === 'Online' ? 'form.optional' : 'form.mapLink.req');
  });
  wireMapLink(root);
  wirePatientPicker(root);
}
// "Use my location": asks the phone/computer for its position and fills in a Google Maps link.
function wireMapLink(root) {
  const btn = root.querySelector('[data-here]'); if (!btn) return;
  if (!navigator.geolocation) { btn.hidden = true; return; }
  btn.onclick = () => {
    btn.disabled = true; btn.textContent = t('form.locating');
    navigator.geolocation.getCurrentPosition(p => {
      root.querySelector('[name=location_url]').value = `https://www.google.com/maps?q=${p.coords.latitude.toFixed(6)},${p.coords.longitude.toFixed(6)}`;
      btn.disabled = false; btn.innerHTML = icon('pin') + ' ' + esc(t('form.useHere')); toast(t('form.located'));
    }, err => {
      btn.disabled = false; btn.innerHTML = icon('pin') + ' ' + esc(t('form.useHere'));
      toast(t(err.code === 1 ? 'form.locDenied' : 'form.locFailed'));
    }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  };
}
function editSessionModal(s, onDone) {
  modal(`<h2>${t('edit.title')}</h2><form>${sessionFormHtml(s, { fees: true })}${mapLinkHtml(s.location_url)}<div data-saved-file></div><div class="error" role="alert"></div>
    <div class="actions">${isFounder() ? `<button type="button" class="btn danger" data-del>${t('common.delete')}</button>` : `<span class="muted small">${t('edit.askFounder')}</span>`}<span style="flex:1"></span><button type="button" class="btn ghost" data-close>${t('common.cancel')}</button><button class="btn">${t('common.save')}</button></div></form>`,
  (m, close) => {
    const f = m.querySelector('form'); wireTypePick(f); savedAttachment(f,s.id);
    onSubmit(f, async () => { await updateSession(s.id, formData(f)); close(); toast(t('edit.updated')); onDone(); });
    const del = m.querySelector('[data-del]');
    if (del) del.onclick = async () => { // only founders delete sessions (the price and commission go with them)
      if (!await confirmAction({ title: t('confirm.deleteSession'), message: t('confirm.deleteSessionMsg'), confirm: t('confirm.deleteSessionBtn') })) return;
      try { await deleteSession(s.id); close(); toast(t('edit.deleted')); onDone(); }
      catch (err) { f.querySelector('.error').textContent = err.message; }
    };
  });
}

function sessionRows(list, { showDoctor = true, editable = false } = {}) {
  if (!list.length) return emptyHtml('list', t('table.empty'));
  return `<div class="table-wrap cards"><table>
    <thead><tr><th>${t('th.date')}</th>${showDoctor ? `<th>${t('th.doctor')}</th>` : ''}<th>${t('th.patient')}</th><th>${t('th.type')}</th><th>${t('th.location')}</th><th>${t('th.min')}</th><th>${t('th.notes')}</th>${editable ? '<th></th>' : ''}</tr></thead>
    <tbody>${list.map(s => `<tr${editable ? ' class="row-link"' : ''}>
      <td class="c-date" style="white-space:nowrap">${fmtDate(s.session_date)}<span class="muted small c-time">${esc(s.session_time)}</span></td>
      ${showDoctor ? `<td class="c-doctor"><a href="#/doctors/${s.doctor_id}" dir="auto">${esc(s.doctor_name)}</a></td>` : ''}
      <td class="c-patient" dir="auto" style="white-space:nowrap"><strong>${esc(s.patient_name)}</strong></td>
      <td class="c-type">${s.session_type ? `<span class="pill ${typeClass(s.session_type)}">${esc(typeLabel(s.session_type))}</span>` : ''}</td>
      <td class="c-loc"><bdi>${esc(s.location)}</bdi>${mapLinkHtml(s.location_url)}</td>
      <td class="c-min" data-unit="${esc(t('th.min'))}">${esc(s.duration_min ?? '')}</td>
      <td class="c-notes small" dir="auto">${esc(s.notes)}${feeHtml(s)}</td>
      ${editable ? `<td class="c-edit"><button class="icon-btn" data-edit="${s.id}" aria-label="${esc(t('common.edit'))}" title="${esc(t('common.edit'))}">${icon('edit')}</button></td>` : ''}
    </tr>`).join('')}</tbody></table></div>`;
}

// ---------- doctor home: "Today" ----------
// What a doctor needs during the day: visits still to close, today's visits with a one-tap
// "Mark done", the next few days, a form to log any other session, and their recent sessions.
// `queued`: visit ids whose "Mark done" is waiting in the outbox (no signal yet), so it isn't logged twice.
function visitRow(a, { showDate = false, queued = new Set(), canEdit = false } = {}) {
  const planned = a.status === 'planned', waiting = planned && queued.has(a.id);
  return `<div class="visit-row ${a.status}">
    <div class="vr-time">${showDate ? `<b>${fmtDay(a.appt_date, { weekday: 'short', day: 'numeric', month: 'short' })}</b>` : ''}<span>${esc(a.appt_time || t('sched.anyTime'))}</span></div>
    <div class="vr-main"><b dir="auto">${esc(a.patient_name)}</b>
      ${visitTags(a)}
      <span class="muted small" dir="auto">${a.session_type ? esc(typeLabel(a.session_type)) + ' · ' : ''}${esc(a.location || '')}${mapLinkHtml(a.location_url)}</span></div>
    <div class="vr-actions">${waiting ? `<span class="status waiting">${icon('upload')} ${t('today.waiting')}</span>`
      : planned ? `<button type="button" class="btn sm" data-done="${a.id}">${icon('check')} ${t('sched.markDone')}</button>`
      : canEdit && a.session_id ? `<button type="button" class="btn ghost sm" data-editsess="${a.session_id}">${t('today.editSession')}</button>` : statusBadge(a.status)}
      <button type="button" class="btn ghost sm" data-open="${a.id}" aria-label="${esc(t('today.details'))}" title="${esc(t('today.details'))}">⋯</button></div>
  </div>`;
}

// The one visit to think about now: the first open visit today (by time), or else the next booked one.
// Big and thumb-friendly: who, when, where, a map button and Mark done.
function nextVisitCard(now, soon, queued) {
  const byTime = (x, y) => (x.appt_date + (x.appt_time || '99')).localeCompare(y.appt_date + (y.appt_time || '99'));
  const a = now.filter(v => v.status === 'planned' && !queued.has(v.id)).sort(byTime)[0] || [...soon].sort(byTime)[0];
  if (!a) return '';
  const isToday = a.appt_date === today();
  const when = `${isToday ? t('next.today') : fmtDay(a.appt_date, { weekday: 'long', day: 'numeric', month: 'short' })}${a.appt_time ? ` · <bdi dir="ltr">${esc(a.appt_time)}</bdi>` : ''}`;
  const map = /^https:\/\//i.test(a.location_url || '') ? `<a class="btn ghost" href="${esc(a.location_url)}" target="_blank" rel="noopener">${icon('map')}<span class="map-full">${t('next.map')}</span><span class="map-short">${t('ux.map')}</span></a>` : '';
  return `<section class="next-visit">
    <div class="nv-top"><span class="nv-label">${t('next.title')}</span><span class="nv-when">${when}</span></div>
    <h2><bdi>${esc(a.patient_name)}</bdi></h2>
    ${visitTags(a)}
    <p class="nv-where" dir="auto">${a.session_type ? esc(typeLabel(a.session_type)) + ' · ' : ''}${esc(a.location || '')}</p>
    <div class="nv-actions">${map}${isToday ? `<button type="button" class="btn" data-done="${a.id}">${icon('check')} ${t('sched.markDone')}</button>` : ''}
      <button type="button" class="btn ghost" data-open="${a.id}">${t('today.details')}</button></div>
  </section>`;
}

async function doctorPortal(main) {
  const u = state.user, td = today();
  main.innerHTML = `
    <section class="band">
      <div class="head"><div class="band-who">${avatarHtml(u)}<div><h1 dir="auto">${esc(t('portal.hi', { name: u.full_name.split(' ').slice(0, 2).join(' ') }))}</h1>
        <p class="muted">${fmtDay(td, { weekday: 'long', day: 'numeric', month: 'long' })}</p></div></div></div>
      <div class="stats band-3"><div class="stat"><div class="n" id="b-today">–</div><div class="l">${t('band.today')}</div></div>
        <div class="stat"><div class="n" id="b-soon">–</div><div class="l">${t('band.soon')}</div></div>
        <div class="stat"><div class="n" id="b-month">–</div><div class="l">${t('band.month')}</div></div></div>
      <button type="button" class="btn band-cta" id="go-log">+ ${t('portal.log')}</button>
    </section>
    <div id="next"></div>
    <div id="outbox"></div>
    <div id="closing"></div>
    <section class="card today-card">
      <div class="card-head"><h2>${t('today.visits')}</h2><a href="#/schedule" class="small">${t('today.fullSchedule')}</a></div>
      <div id="todaylist">${skeleton('cards', 2)}</div>
      <div id="soon"></div>
    </section>
    <div class="portal">
      <form class="card" id="new">
        <h2>${t('portal.log')}</h2><p class="muted small" style="margin:4px 0 14px">${t('today.logHelp')}</p>
        ${sessionFormHtml()}
        <div class="error" role="alert"></div>
        <button class="btn block">${t('portal.submit')}</button>
      </form>
      <section class="card"><div class="head" style="margin-bottom:10px"><h2>${t('portal.mine')}</h2><span class="muted small" id="count"></span></div>
        <div id="mine">${skeleton('table')}</div>
        <button type="button" class="btn ghost block" id="older" hidden>${t('today.older')}</button></section>
    </div>`;
  drawOutbox();
  const $ = id => main.querySelector('#' + id);
  const form = $('new');
  wireSessionDraft(form, 'log');
  $('go-log').onclick = () => { // the main job, one tap from the top: jump to the form and start typing
    form.scrollIntoView({ block: 'start' });
    form.querySelector('input:not([type=hidden]), select, textarea')?.focus({ preventScroll: true });
  };
  let allSessions = false;

  // The last list of visits is kept on this phone: with no signal the doctor still sees today's visits and addresses.
  const visitsKey = `nt_visits_${u.id}`;
  let recent = []; // sessions of the last 30 days, for "Edit session" on a done visit
  const loadVisits = async () => {
    let visits, savedAt = null;
    try {
      visits = await listAppointments({ from: addDays(td, -30), to: addDays(td, 3), doctorId: u.id, statuses: ['planned', 'done'] });
      try { localStorage.setItem(visitsKey, JSON.stringify({ at: Date.now(), visits })); } catch { /* full/blocked */ }
    } catch (err) {
      let saved = null; try { saved = JSON.parse(localStorage.getItem(visitsKey) || 'null'); } catch { /* blocked */ }
      if (!isNetworkError(err) || !saved) { $('todaylist').innerHTML = `<div class="empty">${esc(err.message)}</div>`; return; }
      visits = saved.visits; savedAt = saved.at;
    }
    const queued = new Set(readOutbox().filter(x => x.kind === 'complete').map(x => x.apptId));
    const row = (a, o = {}) => visitRow(a, { ...o, queued, canEdit: recent.some(s => s.id === a.session_id) });
    const open = visits.filter(a => a.status === 'planned' && a.appt_date < td);
    const now = visits.filter(a => a.appt_date === td);
    const soon = visits.filter(a => a.status === 'planned' && a.appt_date > td);
    $('closing').innerHTML = open.length ? `<section class="card closing-card"><div class="card-head"><h2>${icon('warn')} ${t('today.closing', { n: open.length })}</h2></div>
      <p class="muted small">${t('today.closingHelp')}</p>${open.map(a => row(a, { showDate: true })).join('')}</section>` : '';
    $('todaylist').innerHTML = (savedAt ? `<p class="saved-copy small">${icon('warn')} ${t('today.savedCopy', { time: new Date(savedAt).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }) })}</p>` : '')
      + (now.length ? now.map(a => row(a)).join('')
      : `<div class="small-art">${emptyHtml('today', t('today.none'))}</div>`);
    countUp($('b-today'), now.length); countUp($('b-soon'), soon.length);
    $('next').innerHTML = nextVisitCard(now, soon, queued);
    $('soon').innerHTML = soon.length ? `<h3 class="sub-title">${t('today.soon')}</h3>${soon.map(a => row(a, { showDate: true })).join('')}` : '';
    main.querySelectorAll('[data-editsess]').forEach(b => b.onclick = () => editSessionModal(recent.find(s => s.id == b.dataset.editsess), refresh));
    main.querySelectorAll('[data-done]').forEach(b => b.onclick = () => markDoneModal(visits.find(a => a.id == b.dataset.done), refresh));
    main.querySelectorAll('[data-open]').forEach(b => b.onclick = () => visitModal(visits.find(a => a.id == b.dataset.open), refresh));
  };
  const loadSessions = async () => {
    const sessions = await listSessions({ doctorId: u.id, from: allSessions ? null : addDays(td, -29), to: td });
    recent = sessions;
    countUp($('b-month'), inRange(sessions, addDays(td, -29), td).length);
    $('count').textContent = t(allSessions ? 'portal.total' : 'today.last30', { n: sessions.length });
    $('older').hidden = allSessions;
    $('mine').innerHTML = sessions.length ? sessionRows(sessions, { showDoctor: false, editable: true })
      : emptyHtml('list', t('portal.empty'));
    main.querySelectorAll('#mine [data-edit]').forEach(b => b.onclick = () => editSessionModal(sessions.find(x => x.id == b.dataset.edit), refresh));
  };
  // Sessions first (quick), so a done visit can offer "Edit session"; visits still show if sessions fail.
  const refresh = () => { loadSessions().catch(err => { $('mine').innerHTML = `<div class="empty">${esc(err.message)}</div>`; }).finally(loadVisits); };
  $('older').onclick = () => { allSessions = true; $('mine').innerHTML = skeleton('table'); loadSessions(); };

  onSubmit(form, async () => {
    const b = formData(form);
    await form.capture(b);
    try {
      const r = await addSession(b, u.id);
      toast(t(r.linkedVisit ? 'portal.thanksLinked' : 'portal.thanks'));
    } catch (e) {
      if (!(e.network || isNetworkError(e))) throw e;
      if (state.user?.id !== u.id) throw new Error(t('err.login'));
      queueOutbox({ kind: 'session', data: b, doctorId: u.id }); // no connection: keep it and send it later
      toast(t('outbox.queued'));
    }
    if (state.user?.id !== u.id) return;
    clearDraft('log');
    const keep = form.querySelector('[name=session_type]').value;
    form.reset(); form.querySelector('[name=session_type]').value = keep;
    form.querySelector('[name=session_date]').value = today();
    form.querySelector('.draft-note')?.remove();
    refresh();
  });
  const onSent = () => { if (main.isConnected && $('mine')) refresh(); else window.removeEventListener('outbox-sent', onSent); };
  window.addEventListener('outbox-sent', onSent);
  refresh();
  flushOutbox();
}

// ---------- admin: sessions ----------
async function sessionsPage(main) {
  let doctors;
  try { doctors = await listTreaters(); }
  catch (err) { main.innerHTML = `<div class="card empty">${esc(err.message)}</div>`; return; }
  main.innerHTML = `
    <div class="head">
      <div><h1>${t('sessions.title')}</h1><p class="muted">${t('sessions.sub')}</p></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn ghost" id="add">${t('sessions.add')}</button><button class="btn ghost" id="batch">${t('batch.open')}</button><button class="btn" id="excel" disabled>${t('sessions.excel')}</button></div>
    </div>
    <details class="compact-tools totals" ${innerWidth > 760 ? 'open' : ''}><summary>${t('ux.stats')}</summary><div class="stats" id="stats"></div></details>
    <div class="toolbar session-search">
      <div class="field grow"><label for="q">${t('ux.list')}</label><input id="q" placeholder="${esc(t('sessions.search.ph'))}" dir="auto"></div>
    </div>
    <details class="compact-tools" ${innerWidth > 760 ? 'open' : ''}><summary>${t('ux.filters')} <span id="filter-summary"></span></summary>
    <div class="toolbar filter-body">
      <div class="field"><label for="doc">${t('form.doctor')}</label><select id="doc"><option value="">${t('sessions.allDoctors')}</option>${doctors.map(d => `<option value="${d.id}">${esc(whoLabel(d))}</option>`).join('')}</select></div>
      <div class="field"><label for="from">${t('sessions.from')}</label><input id="from" type="date" value="${today().slice(0, 8)}01"></div>
      <div class="field"><label for="to">${t('sessions.to')}</label><input id="to" type="date"></div>
      <div class="seg" role="group" aria-label="${esc(t('sessions.view'))}"><button data-view="grouped">${t('sessions.byDoctor')}</button><button data-view="list">${t('sessions.oneList')}</button></div>
    </div>
    </details>
    <p class="muted small range-hint" id="rangehint">${t('sessions.monthHint')} <button type="button" class="link" id="alltime">${t('sessions.allTime')}</button></p>
    <div id="list">${skeleton('table')}</div>`;
  const f = id => main.querySelector('#' + id);
  const setView = () => main.querySelectorAll('[data-view]').forEach(b => { b.classList.toggle('on', b.dataset.view === state.sessionsView); b.setAttribute('aria-pressed', b.dataset.view === state.sessionsView); });
  setView();

  const filters = () => ({ q: f('q').value, doctorId: f('doc').value || null, from: f('from').value, to: f('to').value });
  // Export exactly the visible filter result, synchronously within the user's click.
  const excel = f('excel');
  f('batch').onclick = () => openSessionImport(load);
  let loadNo = 0;
  const load = async () => {
    const mine = ++loadNo;
    const {from,to,doctorId} = filters();
    f('filter-summary').textContent = [doctorId && f('doc').selectedOptions[0]?.textContent,
      from || to ? [from && fmtDate(from),to && fmtDate(to)].filter(Boolean).join(' – ') : t('day.all')].filter(Boolean).join(' · ');
    excel.disabled = true;
    let sessions;
    try { sessions = await listSessions(filters()); }
    catch (err) {
      if (mine === loadNo) f('list').innerHTML = `<div class="card empty">${esc(err.message)}</div>`;
      return;
    }
    if (mine !== loadNo) return;
    excel.disabled = !sessions.length;
    excel.onclick = () => {
      try { excelExport.sessions(sessions); }
      catch { toast(t('excel.error')); }
    };
    const month = today().slice(0, 7);
    const thisMonth = sessions.filter(s => s.session_date.startsWith(month)).length;
    const active = doctors.filter(d => d.active);
    const seen = new Set(sessions.map(s => s.doctor_id));
    f('stats').innerHTML = [
      [sessions.length, t('sessions.stat.filtered')],
      [thisMonth, t('sessions.stat.month')],
      [inRange(sessions, addDays(today(), -6), today()).length, t('sessions.stat.week')],
      [`<bdi dir="ltr">${active.filter(d => seen.has(d.id)).length} / ${active.length}</bdi>`, t('sessions.stat.active')],
    ].map(([n, l]) => `<div class="stat"><div class="n">${n}</div><div class="l">${l}</div></div>`).join('');

    if (state.sessionsView === 'list') {
      f('list').innerHTML = `<div class="card" style="padding:6px 6px">${sessionRows(sessions, { editable: true })}</div>`;
    } else {
      const byDoc = new Map();
      for (const s of sessions) { if (!byDoc.has(s.doctor_id)) byDoc.set(s.doctor_id, []); byDoc.get(s.doctor_id).push(s); }
      f('list').innerHTML = byDoc.size ? [...byDoc.entries()].map(([id, list]) => `
        <section class="group card">
          <div class="group-head">
            <div style="display:flex;gap:12px;align-items:center"><div class="avatar">${esc(initials(list[0].doctor_name))}</div>
              <div><h3 dir="auto">${esc(list[0].doctor_name)}</h3><span class="muted small"><bdi dir="ltr">@${esc(list[0].doctor_username)}</bdi> · ${t('sessions.count', list.length)}</span></div></div>
            <a class="btn ghost sm" href="#/doctors/${id}">${t('sessions.profile')}</a>
          </div>
          ${sessionRows(list, { showDoctor: false, editable: true })}
        </section>`).join('') : `<div class="card">${emptyHtml('search', t('sessions.noMatch'))}</div>`;
    }
    main.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => editSessionModal(sessions.find(s => s.id == b.dataset.edit), load));
  };
  let timer; f('q').oninput = () => { ++loadNo; excel.disabled = true; clearTimeout(timer); timer = setTimeout(load, 250); };
  ['doc', 'from', 'to'].forEach(id => f(id).onchange = () => { f('rangehint').hidden = true; load(); });
  f('alltime').onclick = () => { f('from').value = ''; f('rangehint').hidden = true; load(); };
  main.querySelectorAll('[data-view]').forEach(b => b.onclick = () => { state.sessionsView = b.dataset.view; setView(); load(); });
  wireSessionViews(main, filters, setView, load);
  f('add').onclick = () => addSessionModal(doctors, load);
  load();
}

function addSessionModal(doctors, load) {
  modal(`<h2>${t('sessions.addTitle')}</h2><form>${sessionFormHtml({}, { doctors, fees: true })}<div class="error" role="alert"></div>
      <div class="actions"><button type="button" class="btn ghost" data-close>${t('common.cancel')}</button><button class="btn">${t('sessions.addBtn')}</button></div></form>`, (m, close) => {
    const form = m.querySelector('form'), owner = state.user.id;
    wireSessionDraft(form, 'add-session');
    onSubmit(form, async () => {
      const b = formData(form);
      if (state.user?.id !== owner) throw new Error(t('err.login'));
      await form.capture(b);
      const r = await addSession(b, b.doctor_id);
      if (state.user?.id !== owner) return;
      clearDraft('add-session'); close(); toast(t(r.linkedVisit ? 'sessions.addedLinked' : 'sessions.added')); load();
    });
  });
}
