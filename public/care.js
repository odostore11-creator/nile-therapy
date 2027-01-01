'use strict';
// Match records by patient ID only. Keep profile data and care forms in memory.
function careProgress(plan, sessions, day = today()) {
  const used = sessions.filter(s => s.patient_id === plan.patient_id && s.doctor_id === plan.doctor_id
    && s.session_date >= plan.start_date && s.session_date <= day).length;
  return { used, left: Math.max(0, plan.session_target - used), percent: Math.min(100, Math.round(used * 100 / plan.session_target)) };
}

function careTimeline(sessions, visits, requests, referrals, care) {
  const logged = new Set(sessions.map(s => s.id));
  const events = [];
  const push = (date, time, ic, label, ...detail) => {
    if (!date) return;
    // Timestamps use the same local calendar as today(). Visit and session dates are already local.
    const day = date.includes('T') ? new Date(date).toLocaleDateString('en-CA') : date;
    events.push({ date: day, time: time?.slice(0,5), ic, label, detail: detail.filter(Boolean) });
  };
  for (const s of sessions) push(s.session_date, s.session_time, 'note', t('care.session'), s.doctor?.full_name,
    s.location, s.duration_min && t('care.duration', { n: s.duration_min }), s.notes);
  for (const a of visits) {
    if (a.status === 'done' && logged.has(a.session_id)) continue;
    push(a.appt_date, a.appt_time, 'cal', t('care.visit') + ' · ' + stageLabel(a),
      a.doctor?.full_name, a.location, a.notes);
  }
  for (const r of requests) push(r.created_at, '', 'pin', t('care.request'), r.address);
  for (const r of referrals) push(r.created_at, '', 'users', t('day.referral'), r.partner?.full_name, r.address);
  for (const c of care) {
    push(c.created_at, '', 'file', t('care.' + c.kind), c.title);
    if (c.closed_on) push(c.closed_on, '', 'check', t('care.closed') + ' · ' + t('care.' + c.kind), c.title, c.outcome);
  }
  return events.sort((a,b) => b.date.localeCompare(a.date) || (b.time || '').localeCompare(a.time || ''));
}

function careDue(c, review = false) {
  const key = c.due_date < today() ? 'overdue' : c.due_date === today() ? 'dueToday' : 'upcoming';
  return `<span class="care-pill ${key}">${review && key === 'upcoming' ? t('care.review') : t('care.' + key)} · ${fmtDate(c.due_date)}</span>`;
}

// Fetch dates only when the founder opens the shared follow-up list.
async function showNextVisits(m, rows, owner) {
  const next = new Map();
  let failed = false;
  try {
    const appointments = await allPages(() => sb.from('appointments')
      .select('id,patient_id,doctor_id,appt_date').eq('status','planned')
      .gte('appt_date',today()).order('appt_date').order('id'));
    for (const a of appointments) {
      for (const key of [String(a.patient_id), a.patient_id + '/' + a.doctor_id]) {
        if (!next.has(key) || next.get(key) > a.appt_date) next.set(key, a.appt_date);
      }
    }
  } catch { failed = true; }
  if (!m.isConnected || owner !== state.user || !isFounder()) return;
  m.querySelectorAll('[data-task]').forEach(btn => {
    const c = rows[btn.dataset.task], plan = c.kind === 'plan';
    const date = next.get(plan ? c.patient_id + '/' + c.doctor_id : String(c.patient_id));
    const line = document.createElement('small');
    line.className = 'care-next';
    line.textContent = failed ? t('review.unavailable') : date ? t('review.next') + ' · ' + fmtDate(date)
      : t(plan ? 'review.gap' : 'review.none');
    btn.firstElementChild.append(line);
  });
}

// One shared list for the Overview and Patients. Refresh after local changes or a live redraw.
async function careQueue(slot) {
  if (!slot || !isFounder()) return;
  const user = state.user;
  const current = () => slot.isConnected && user === state.user;
  const token = slot.request = {};
  try {
    const rows = await allPages(() => sb.from('patient_care')
      .select('id, patient_id, doctor_id, kind, title, due_date, patient:patients(full_name)')
      .is('closed_on', null).order('due_date').order('id'));
    if (!current() || token !== slot.request) return;
    rows.sort((a,b) => a.due_date.localeCompare(b.due_date));
    const due = rows.filter(c => c.due_date <= today()).length;
    slot.replaceChildren();
    if (!rows.length) return;
    slot.innerHTML = `<button type="button" class="care-queue ${due ? 'due' : ''}">${icon('clock')}
      <span>${t('care.queue')}</span><b>${t(due ? 'care.dueCount' : 'care.futureCount', { n: due || rows.length })}</b>${icon('back')}</button>`;
    slot.firstElementChild.onclick = () => modal(`${dailyTitle('care.queue')}
      <div class="care-queue-list">${rows.map((c, i) => `<button type="button" data-task="${i}">
        <span><strong dir="auto">${esc(c.patient?.full_name)}</strong><small>${t(c.kind === 'plan' ? 'care.review' : 'care.followup')} · <bdi>${esc(c.title)}</bdi></small></span>
        ${careDue(c)}</button>`).join('')}</div>`, (m, close) => {
      showNextVisits(m, rows, user);
      m.querySelectorAll('[data-task]').forEach(btn => btn.onclick = () => {
        const c = rows[btn.dataset.task];
        close();
        patientProfile(c.patient_id, c.kind, c.id);
      });
    });
  } catch {
    if (!current() || token !== slot.request) return;
    slot.innerHTML = `<button type="button" class="link">${t('care.unavailable')} · ${t('outbox.retry')}</button>`;
    slot.firstElementChild.onclick = () => careQueue(slot);
  }
}

async function careRead(patientId, owner) {
  const founder = owner.role === 'admin';
  const linked = (table, fields, order, own = false) => allPages(() => {
    let q = sb.from(table).select(fields).eq('patient_id', patientId);
    if (own && !founder) q = q.eq('doctor_id', owner.id);
    return q.order(order, { ascending: false }).order('id');
  });
  const [patient, sessions, visits, care, requests, referrals, doctors] = await Promise.all([
    Promise.resolve(sb.from('patients').select('id,full_name,phone,condition,notes,created_at').eq('id',patientId).single()).then(check),
    linked('sessions','id,patient_id,doctor_id,session_date,session_time,duration_min,location,notes,doctor:profiles!sessions_doctor_id_fkey(full_name)','session_date',true),
    linked('appointments','id,session_id,appt_date,appt_time,status,visit_stage,location,notes,doctor:profiles!appointments_doctor_id_fkey(full_name)','appt_date',true),
    linked('patient_care','*','due_date',true).catch(() => null),
    founder ? linked('patient_requests','id,created_at,address','created_at') : [],
    founder ? linked('referrals','id,partner_id,created_at,address,partner:profiles!referrals_partner_id_fkey(full_name)','created_at') : [],
    founder ? listTreaters() : [owner],
  ]);
  if (!patient || patient.id !== patientId) throw Error(t('care.loadError'));
  return { patient, sessions, visits, care, requests, referrals, doctors };
}

function patientProfile(patientId, initial = 'plan', focusId = '') {
  const owner = state.user;
  if (!['admin','doctor'].includes(owner?.role) || !patientId) return;
  const founder = isFounder();
  let tab = initial, sequence = 0;
  modal(`${dailyTitle('care.profile')}<div data-care-body></div>`, (m, close) => {
    m.classList.add('care-profile');
    if (founder) m.dataset.linkedProfile = patientId;
    m.setAttribute('aria-label', t('care.profile'));
    const body = m.querySelector('[data-care-body]');
    const valid = () => m.isConnected && state.user === owner;
    const load = async () => {
      const mine = ++sequence;
      body.innerHTML = skeleton('list', 3);
      let data;
      try { data = await careRead(patientId, owner); }
      catch {
        if (!valid() || mine !== sequence) return;
        body.innerHTML = `<p class="error">${t('care.loadError')}</p><button class="btn ghost">${t('outbox.retry')}</button>`;
        body.querySelector('button').onclick = load;
        return;
      }
      if (!valid() || mine !== sequence) return;
      const { patient: p, sessions, visits, care, requests, referrals, doctors } = data;
      const next = visits.filter(a => a.status === 'planned' && a.appt_date >= today())
        .sort((a,b) => a.appt_date.localeCompare(b.appt_date) || (a.appt_time || '').localeCompare(b.appt_time || ''))[0];
      const latest = sessions.slice().sort((a,b) => b.session_date.localeCompare(a.session_date))[0];
      const team = [...new Set([...sessions,...visits].map(x => x.doctor?.full_name).filter(Boolean))];
      const metric = (key, value) => `<div><span>${t(key)}</span><strong>${esc(value)}</strong></div>`;
      const tabs = ['plan', ...(founder ? ['followup'] : []), 'timeline', 'documents'];
      body.innerHTML = `<div class="care-person">
        <span class="avatar">${esc(initials(p.full_name))}</span>
        <div><h3 dir="auto">${esc(p.full_name)}</h3><span class="muted small" dir="auto">${esc(p.condition || t('care.noCondition'))}</span></div>
        ${founder ? `<button class="btn sm ghost" data-edit>${icon('edit')} ${t('common.edit')}</button>` : ''}
        </div>
        <dl class="kv care-contact"><dt>${t('patient.phone')}</dt><dd>${p.phone ? `<a href="tel:${esc(p.phone)}" dir="ltr">${esc(p.phone)}</a>` : '—'}</dd>
        ${p.notes && founder ? `<dt>${t('form.notes')}</dt><dd dir="auto">${esc(p.notes)}</dd>` : ''}
        ${founder && referrals.some(r=>r.partner_id) ? `<dt>${t('partner.source')}</dt><dd>${[...new Map(referrals.filter(r=>r.partner_id).map(r=>[r.partner_id,partnerLink(r.partner_id,r.partner?.full_name || t('partner.view'))])).values()].join(' · ')}</dd>` : ''}
        ${team.length ? `<dt>${t('pat.doctors')}</dt><dd>${team.map(x=>`<bdi>${esc(x)}</bdi>`).join(' · ')}</dd>` : ''}</dl>
        <div class="care-metrics">
          ${metric(founder ? 'pat.sessions' : 'portal.mine',sessions.length)}
          ${metric('profile.last',fmtDate(latest?.session_date))}
          ${metric('care.next',next ? fmtDate(next.appt_date) + (next.appt_time ? ' · ' + fmtClock(next.appt_time) : '') : '—')}
        </div>
        <div class="care-tabs" role="group" aria-label="${t('care.profile')}">${tabs.map(k =>
          `<button type="button" data-care-tab="${k}">${t('care.'+k+'Tab')}</button>`).join('')}</div>
        <div class="care-content"></div>
        ${founder ? `<div class="actions"><button class="btn ghost" data-care-book>${icon('cal')} ${t('sched.bookTitle')}</button></div>` : ''}`;
      if (founder) wirePartnerLinks(body);
      const panel = body.querySelector('.care-content');
      const changed = () => {
        if (!valid()) return;
        document.querySelectorAll('[data-care-queue]').forEach(careQueue);
        load();
      };
      const draw = () => {
        m.querySelectorAll('[data-care-tab]').forEach(b => b.setAttribute('aria-pressed', b.dataset.careTab === tab));
        if (tab === 'documents') {
          panel.innerHTML = '<div data-documents></div>';
          patientDocuments(panel.firstChild, patientId, owner);
          return;
        }
        if (tab === 'timeline') {
          const events = careTimeline(sessions, visits, requests, referrals, care || []);
          let count = 12;
          function timeline() {
            panel.innerHTML = (care ? '' : `<p class="error">${t('care.unavailable')}</p>`) + (events.length ? `<ol class="care-events">${events.slice(0,count).map(e =>
              `<li><span>${icon(e.ic)}</span><div><strong>${esc(e.label)}</strong><small>${fmtDate(e.date)}${e.time ? ' · ' + fmtClock(e.time) : ''}</small>
              <div>${e.detail.map(x => `<bdi>${esc(x)}</bdi>`).join(' · ')}</div></div></li>`).join('')}</ol>` : `<p class="muted">${t('care.noEvents')}</p>`);
            if (events.length > count) {
              panel.insertAdjacentHTML('beforeend', `<button type="button" class="link">${t('day.showMore',{n:events.length-count})}</button>`);
              panel.lastElementChild.onclick = () => { count = events.length; timeline(); };
            }
          }
          timeline(); return;
        }
        if (!care) {
          panel.innerHTML = `<p class="error">${t('care.unavailable')}</p><button class="btn ghost">${t('outbox.retry')}</button>`;
          panel.querySelector('button').onclick = load;
          return;
        }
        const rows = care.filter(c => c.kind === tab).sort((a,b) => Number(!!a.closed_on)-Number(!!b.closed_on)
          || a.due_date.localeCompare(b.due_date));
        const plan = tab === 'plan';
        panel.innerHTML = `<div class="care-section"><h3>${t(plan ? 'care.packages' : 'care.followupTab')}</h3>
          ${founder ? `<button class="btn sm" data-create>${icon('plus')} ${t(plan ? 'care.newPlan' : 'care.newFollow')}</button>` : ''}</div>
          ${!rows.length ? `<p class="muted">${t(plan ? 'care.noPlan' : 'care.noFollow')}</p>` : ''}
          ${rows.map((c,i) => careCard(c,i,doctors,sessions,founder)).join('')}`;
        const create = panel.querySelector('[data-create]');
        if (create) create.onclick = () => careForm({ patientId, doctors, kind: tab, changed, care });
        panel.querySelectorAll('[data-record]').forEach(el => {
          const record = rows[el.dataset.record];
          if (record.id === focusId) { el.classList.add('care-focus'); el.scrollIntoView({ block:'nearest' }); }
          el.querySelectorAll('[data-care-action]').forEach(b => b.onclick = () =>
            careForm({ patientId, doctors, kind: tab, changed, record, care, finish: b.dataset.careAction === 'finish' }));
        });
        focusId = '';
      };
      body.querySelectorAll('[data-care-tab]').forEach(b => b.onclick = () => { tab = b.dataset.careTab; draw(); });
      const edit = body.querySelector('[data-edit]');
      if (edit) edit.onclick = async () => {
        edit.disabled = true;
        try {
          const list = await listPatients(true);
          if (!valid()) return;
          close(); patientModal(p, { sessions: sessions.length, protected: !care || care.length }, list, liveRefresh);
        } catch (err) { toast(friendly(err)); edit.disabled = false; }
      };
      const book = body.querySelector('[data-care-book]');
      if (book) book.onclick = () => bookVisitModal(changed, { doctors, patient: p });
      draw();
    };
    load();
  });
}

function careCard(c, i, doctors, sessions, founder) {
  const plan = c.kind === 'plan';
  const doctor = doctors.find(d => d.id === c.doctor_id);
  const progress = plan && !c.closed_on ? careProgress(c,sessions) : null;
  return `<article class="care-record" data-record="${i}">
    <div class="care-section"><strong dir="auto">${esc(c.title)}</strong>${c.closed_on
      ? `<span class="care-pill">${t('care.closed')} · ${fmtDate(c.closed_on)}</span>` : careDue(c, plan)}</div>
    ${plan ? `<p class="muted small"><bdi>${esc(doctor?.full_name || '—')}</bdi> · ${fmtDate(c.start_date)}${c.weekly ? ' · ' + t('care.perWeek',{n:c.weekly}) : ''} · ${t('care.targetCount',{n:c.session_target})}</p>` : ''}
    ${progress ? `<div class="care-progress"><b>${t('care.used',{n:progress.used,total:c.session_target})}</b><span>${t('care.left',{n:progress.left})}</span></div>
      <progress max="100" value="${progress.percent}" aria-label="${t('care.packages')}"></progress>
      <p class="small muted">${t('care.countRule')}</p>
      ${progress.left <= 1 ? '<p class="care-next">' + t(progress.left ? 'review.last' : 'review.target') + '</p>' : ''}` : ''}
    ${c.notes ? `<p dir="auto">${esc(c.notes)}</p>` : ''}
    ${c.outcome ? `<p><b>${t('care.outcome')}</b> · <bdi>${esc(c.outcome)}</bdi></p>` : ''}
    ${founder && !c.closed_on ? `<div class="actions"><button class="btn ghost sm" data-care-action="edit">${t('common.edit')}</button>
      <button class="btn ghost sm" data-care-action="finish">${icon('check')} ${t(plan ? 'care.finish' : 'care.complete')}</button></div>` : ''}
  </article>`;
}

function careForm({ patientId, doctors, kind, changed, record, care, finish = false }) {
  if (!isFounder()) return;
  const owner = state.user, plan = kind === 'plan', c = record || {}, id = c.id || newRef();
  const heading = finish ? (plan ? 'care.finish' : 'care.complete') : record ? 'common.edit' : plan ? 'care.newPlan' : 'care.newFollow';
  const field = (key, html) => `<div class="field"><label>${t(key)}</label>${html}</div>`;
  const busy = new Set(care.filter(x => x.kind === 'plan' && !x.closed_on && x.id !== c.id).map(x => x.doctor_id));
  const available = doctors.filter(d => d.id === c.doctor_id || (d.active && !busy.has(d.id)));
  const date = (name, value) => `<input type="date" name="${name}" value="${esc(value)}" required>`;
  modal(`<h2>${t(heading)}</h2><form data-care-form>
    ${finish ? `<p dir="auto"><strong>${esc(c.title)}</strong></p><p class="muted small">${t('care.closeHelp')}</p>
      ${field('care.outcome', '<textarea name="outcome" maxlength="1000" dir="auto"></textarea>')}` : `
    ${field(plan ? 'care.goal' : 'care.reason', `<input required maxlength="200" name="title" dir="auto" value="${esc(c.title)}">`)}
    ${plan ? `${field('form.doctor', `<select name="doctor_id" required ${record ? 'disabled' : ''}><option value="">${t('form.choose')}</option>${available.map(d =>
      `<option value="${esc(d.id)}" ${d.id === c.doctor_id ? 'selected' : ''}>${esc(whoLabel(d))}</option>`).join('')}</select>`)}
      ${busy.size && !record ? `<p class="small muted">${t('care.busy')}</p>` : ''}
      <div class="grid2">
      ${field('care.target', `<input name="session_target" type="number" inputmode="numeric" min="1" max="999" required value="${esc(c.session_target)}">`)}
      ${field('care.weekly', `<input name="weekly" type="number" inputmode="numeric" min="1" max="7" value="${esc(c.weekly)}">`)}</div>` : ''}
    <div class="${plan ? 'grid2' : ''}">${plan ? field('care.start',date('start_date',c.start_date || today())) : ''}
      ${field(plan ? 'care.review' : 'care.due',date('due_date',c.due_date || ''))}</div>
    ${field('form.notes', `<textarea name="notes" dir="auto" maxlength="1500">${esc(c.notes)}</textarea>`)}
    <p class="small muted">${t(plan ? 'care.planHelp' : 'care.followHelp')}</p>`}
    <div class="error" role="alert"></div>
    <div class="actions"><button class="btn ghost" type="button" data-close>${t('common.cancel')}</button><button class="btn">${t(finish ? heading : 'common.save')}</button></div>
  </form>`, (m, close) => {
    const form = m.querySelector('form');
    form.addEventListener('input', () => { form.querySelector('.error').textContent = ''; });
    onSubmit(form, async () => {
      if (owner !== state.user || !m.isConnected) return;
      const b = formData(form);
      if (!finish && !b.title.trim()) throw Error(t('care.required'));
      if (!finish && plan && b.start_date > b.due_date) throw Error(t('care.dates'));
      const values = finish ? { closed_on: today(), outcome: b.outcome.trim() }
        : { title: b.title.trim(), notes: b.notes.trim(), due_date: b.due_date,
          ...(plan ? { start_date: b.start_date, session_target: Number(b.session_target), weekly: Number(b.weekly) || null } : {}) };
      const query = sb.from('patient_care');
      const save = record
        ? query.update(values).eq('id', id).eq('patient_id', patientId).eq('updated_at', c.updated_at).is('closed_on', null)
        : query.insert({ ...values, id, patient_id: patientId, kind, doctor_id: plan ? b.doctor_id : null });
      const { data, error } = await save.select('id');
      if (owner !== state.user) return;
      if (error) throw Error(error.code === '23505' ? t('care.duplicate') : friendly(error));
      if (!data?.length) throw Error(t('care.stale'));
      close(); toast(t('care.saved')); changed();
    });
  });
}
