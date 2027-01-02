'use strict';
// Daily tools are mounted only by the founder/doctor shell.
function dailyToolbar() {
  return `<div class="daily-bar no-print">
    <button type="button" id="daily-find" aria-keyshortcuts="Control+k Meta+k">${icon('find')}<span>${t('day.search')}</span><kbd dir="ltr">Ctrl K</kbd></button>
    <button type="button" id="daily-sync" aria-live="polite"></button>
    <button type="button" class="btn" id="daily-add" aria-label="${t('day.quick')}">${icon('plus')}<span>${t('day.quick')}</span></button>
  </div>`;
}

function wireDailyTools(nav) {
  document.getElementById('daily-find').onclick = () => dailySearch(nav);
  document.getElementById('daily-add').onclick = () => dailySearch(nav, true);
  document.getElementById('daily-sync').onclick = () => modal(`${dailyTitle('day.sync')}<div id="sync-details"></div>`, drawSyncStatus);
  drawSyncStatus();
}
document.addEventListener('keydown', e => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || (e.key.toLowerCase() !== 'k' && e.code !== 'KeyK')) return;
  const find = document.getElementById('daily-find');
  if (!find || document.querySelector('.modal-bg')) return;
  e.preventDefault();
  if (!e.repeat) find.click();
});
window.addEventListener('storage', e => { if (state.user && e.key === outboxKey()) drawOutbox(); });

function dailyTitle(key) {
  return `<div class="daily-title"><h2>${t(key)}</h2><button type="button" data-close aria-label="${t('common.close')}">${icon('x')}</button></div>`;
}

// This is the local outbox, not a claim that the server is reachable or that a draft has been submitted.
function drawSyncStatus() {
  const btn = document.getElementById('daily-sync');
  if (!btn || !state.user) return;
  let queue = [], unreadable = false;
  try {
    queue = readOutbox(outboxKey(), true);
    if (queue.some(item => !item || !item.data)) { queue = []; unreadable = true; }
  } catch { unreadable = true; }
  const busy = flushing.has(outboxKey()), pending = queue.length, failed = queue.some(x => x.error);
  const status = unreadable ? 'unavailable' : busy ? 'sending' : failed ? 'failed' : !navigator.onLine ? 'offline' : pending ? 'pending' : 'clear';
  const label = t('day.' + status);
  btn.classList.toggle('attention', unreadable || !!pending || !navigator.onLine);
  btn.innerHTML = `${icon(unreadable || failed ? 'warn' : busy || pending ? 'upload' : navigator.onLine ? 'check' : 'clock')}<span>${label}</span>${pending ? `<b>${pending}</b>` : ''}`;
  btn.setAttribute('aria-label', t('day.sync') + ' · ' + btn.textContent);
  const details = document.getElementById('sync-details');
  if (!details) return;
  details.innerHTML = `<p>${unreadable ? t('outbox.storage') : pending ? t('outbox.waiting', { n: pending }) : t('day.emptyQueue')}</p>
    <p class="muted small">${!navigator.onLine ? t('outbox.offline') : t('day.device')}</p>
    ${queue.map(item => `<div class="daily-row"><div><bdi>${esc(item.data?.patient_name)}</bdi><div class="small muted">${esc(item.data?.session_date)} · ${ago(item.at)}</div>
      ${item.error ? `<div class="error">${esc(item.error)}</div>` : ''}</div></div>`).join('')}
    ${pending ? `<button class="btn block" type="button" data-send ${busy || !navigator.onLine ? 'disabled' : ''}>${busy ? label : t('outbox.retry')}</button>` : ''}`;
  details.querySelector('[data-send]')?.addEventListener('click', flushOutbox);
}

function dailyActions() {
  if (isFounder()) return [
    ['cal', t('sched.bookTitle'), async () => {
      const doctors = await listTreaters();
      return () => bookVisitModal(liveRefresh, { doctors });
    }],
    ['note', t('sessions.addTitle'), async () => {
      const doctors = await listTreaters();
      return () => addSessionModal(doctors, liveRefresh);
    }],
    ['pin', t('req.newTitle'), () => () => newRequestModal(liveRefresh)],
    ['chat', t('nav.messages'), () => () => { location.hash = '#/messages'; }],
  ];
  return [
    ['note', t('portal.log'), () => () => {
      if (!document.getElementById('go-log')) {
        history.pushState(null, '', '#/log');
        render();
      }
      document.getElementById('go-log')?.click();
    }],
    ['cal', t('nav.mySchedule'), () => () => { state.schedWeek = weekStart(today()); if (location.hash === '#/schedule') render(); else location.hash = '#/schedule'; }],
    ['map', t('nav.openPatients'), () => () => { location.hash = '#/requests'; }],
    ['chat', t('nav.messages'), () => () => { location.hash = '#/messages'; }],
  ];
}

// Match either keyboard's digits, case and common Arabic spelling variations.
function dailyKey(s) {
  return String(s || '').toLowerCase().replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 1632))
    .replace(/[۰-۹]/g, c => String(c.charCodeAt(0) - 1776))
    .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/[\u0640\u064b-\u065f]/g, '').trim();
}
function dailyMatch(term, ...values) {
  const normal=v=>dailyKey(v).replace(/ة/g,'ه').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  const hay=values.map(normal).join(' ');
  const query=normal(term);
  if(!query)return !term;
  const digits=query.replace(/ /g,'');
  if(/^\d+$/.test(digits))return values.some(v=>normal(v).replace(/ /g,'').includes(digits.replace(/^0020(?=1)|^20(?=1)/,'').replace(/^0(?=1)/,'')));
  return query.split(' ').every(word=>hay.includes(word)) || values.some(v=>normal(v).replace(/ /g,'').includes(digits));
}

// Only request a short list of matches. Fetch full clinical/fee fields only when opening a record.
async function dailyRecords(table, text, doctorId) {
  const visit = table === 'appointments', date = visit ? 'appt_date' : 'session_date';
  const term = text.replace(/["\\,()%_*]/g, ' ').trim();
  if (term.length < 2) return [];
  let query = sb.from(table).select('id, patient_name, location, ' + date + ', doctor:profiles!' + table + '_doctor_id_fkey(full_name)')
    .or(['patient_name', 'location'].map(k => k + '.ilike."%' + term + '%"').join(','));
  if (doctorId) query = query.eq('doctor_id', doctorId);
  if (visit) query = query.eq('status', 'planned');
  const rows = check(await query.order(date, { ascending: visit }).order('id').range(0, 4));
  return rows.map(r => [visit ? 'cal' : 'note', r.patient_name, async () => {
    let one = sb.from(table).select('*, doctor:profiles!' + table + '_doctor_id_fkey(full_name, username)' +
      (!visit && !doctorId ? ', fee:session_fees(price, commission)' : '')).eq('id', r.id);
    if (doctorId) one = one.eq('doctor_id', doctorId);
    const record = check(await one.single());
    if (!visit) return () => editSessionModal(normalizeSession(record), liveRefresh);
    const doctors = doctorId ? [] : await listTreaters();
    return () => visitModal(normalizeAppt(record), liveRefresh, doctors);
  }, [fmtDate(r[date]), r.doctor?.full_name, r.location].filter(Boolean).join(' · ')]);
}

function dailySearch(nav, quick = false) {
  if (!['admin', 'doctor'].includes(state.user?.role)) return;
  const owner = state.user, founder = isFounder(), actions = dailyActions();
  let timer, sequence = 0, locked = false, partners;
  modal(`${dailyTitle(quick ? 'day.quick' : 'day.search')}
    ${quick ? '' : `<input type="search" id="daily-query" dir="auto" autocomplete="off" maxlength="80" aria-label="${t('day.search')}" placeholder="${t('day.placeholder')}">`}
    <div class="small muted" role="status"></div><div class="daily-results"></div>`, (m, close) => {
    m.setAttribute('aria-label', m.querySelector('h2').textContent);
    const input = m.querySelector('input'), results = m.querySelector('.daily-results'), status = m.querySelector('[role=status]');
    const current = n => m.isConnected && owner === state.user && n === sequence;
    const group = (key, rows) => {
      if (!rows.length) return;
      const part = document.createElement('section');
      if (key) part.innerHTML = `<h3>${t(key)}</h3>`;
      const n = sequence;
      for (const [symbol, name, prepare, detail] of rows) {
        const button = document.createElement('button');
        button.type = 'button';
        button.innerHTML = `${icon(symbol)}<span><bdi>${esc(name)}</bdi>${detail ? `<small dir="auto">${esc(detail)}</small>` : ''}</span>${icon('back')}`;
        button.onclick = async () => {
          if (!current(n) || locked) return;
          locked = true;
          status.textContent = t('common.loading');
          try {
            const open = await prepare();
            if (!current(n)) return;
            close(); open();
          } catch (err) { if (current(n)) status.textContent = friendly(err); }
          finally { locked = false; }
        };
        part.appendChild(button);
      }
      results.appendChild(part);
    };
    group(quick ? '' : 'day.quick', actions);
    m.onkeydown = e => {
      if (e.isComposing) return;
      const choices = [...results.querySelectorAll('button')];
      if (e.key === 'Enter' && e.target === input && choices.length) { e.preventDefault(); choices[0].click(); }
      if (!['ArrowDown', 'ArrowUp'].includes(e.key) || !choices.length) return;
      e.preventDefault();
      const i = choices.indexOf(e.target);
      (e.key === 'ArrowDown' ? choices[i + 1] || input || choices[0] : i === 0 && input || choices[i - 1] || choices.at(-1)).focus();
    };
    if (!input) { results.querySelector('button')?.focus(); return; }
    input.focus();
    let patients, staff, inbox;
    input.oninput = () => {
      const n = ++sequence, raw = input.value.trim(), term = dailyKey(raw);
      clearTimeout(timer);
      results.replaceChildren(); results.scrollTop = 0;
      status.textContent = '';
      if (!term) return group('day.quick', actions);
      const match = label => {
        const k = Object.keys(STRINGS[LANG]).find(key => STRINGS[LANG][key] === label);
        return dailyMatch(term, label, STRINGS[LANG === 'ar' ? 'en' : 'ar'][k] || '');
      };
      const links = nav.filter(([key,label]) => match(label) || (key === 'schedule' && match(t('nav.schedule')))).map(([key,label]) =>
        ['target', label, () => () => { location.hash = '#/' + key; }]);
      const showLinks = () => {
        const tasks = actions.filter(([,label]) => match(label));
        if (match(t('plan.hours')) || match(t('plan.leave'))) tasks.push(['clock', t('plan.hours'), async () => {
          const doctors = founder ? await listTreaters() : [owner];
          return () => availabilityModal(doctors, null, liveRefresh);
        }]);
        group('day.quick', tasks);
        group('nav.menu', links);
      };
      if (term.length < 2) { showLinks(); status.textContent = t('day.moreLetters'); return; }
      status.textContent = t('common.loading');
      timer = setTimeout(async () => {
        if (!current(n)) return;
        const own = founder ? null : owner.id;
        const data = await Promise.allSettled([
          patients ||= listPatients(),
          founder ? staff ||= listDoctors() : [],
          founder ? inbox ||= inboxItems() : [],
          dailyRecords('appointments', raw, own), dailyRecords('sessions', raw, own),
          founder ? partners ||= allPages(()=>sb.from('profiles').select('id,full_name,username,phone').eq('role','partner').order('id')) : [],
        ]);
        if (!current(n)) return;
        const [people, docs, requests, visits, sessions, partnersFound] = data.map(r => r.value || []);
        if (!data[0].value) patients = null;
        if (!data[1].value) staff = null;
        if (!data[2].value) inbox = null;
        group('nav.patients', people.filter(p => dailyMatch(term, p.full_name, p.phone)).slice(0, 6).map(p =>
          ['users', p.full_name, () => () => patientProfile(p.id), p.phone]));
        group('nav.doctors', docs.filter(d => dailyMatch(term, d.full_name, d.username, d.phone)).slice(0, 5).map(d =>
          ['steth', whoLabel(d), () => () => { location.hash = '#/doctors/' + d.id; }, d.phone]));
        if(!data[5].value) partners=null;
        if(founder) group('nav.partners',partnersFound.filter(p=>dailyMatch(term,p.full_name,p.username,p.phone)).slice(0,5).map(p=>
          ['users',p.full_name,()=>()=>founderPartnerProfile(p.id),p.phone]));
        group('nav.inbox', requests.filter(({r}) => dailyMatch(term, r.patient_name, r.phone, r.address)).slice(0, 5).map(item =>
          ['pin', item.r.patient_name, () => () => dailyAssign(item, liveRefresh), item.kind === 'ref' ? t('inbox.newReferral') : item.r.address]));
        group('day.planned', visits);
        group(founder ? 'nav.sessions' : 'portal.mine', sessions);
        showLinks();
        status.textContent = data.some(r => r.status === 'rejected') ? t('day.partial') : results.childElementCount ? '' : t('sessions.noMatch');
      }, 240);
    };
  }, { onClose: () => clearTimeout(timer) });
}


async function dailyAssign(item, done) {
  const owner = state.user, page = document.getElementById('main');
  if (!isFounder()) return;
  try {
    if (item.kind === 'ref') return await assignReferralModal(item.r, done);
    const [doctors, areas] = await Promise.all([listDoctors(), listAreas()]);
    if (owner === state.user && page.isConnected) await assignModal(item.r, doctors, areas, done);
  } catch (err) { toast(friendly(err)); }
}

async function wireActionCenter(main, { unclosed, quiet, lastSeen, visits }) {
  const box = main.querySelector('#daily-center');
  if (!box || !box.isConnected || !isFounder()) return;
  box.innerHTML = skeleton('list', 2);
  const reload = () => { if (box.isConnected) overviewPage(main); };
  let inbox;
  try { inbox = await inboxItems(); } catch { inbox = null; }
  if (!box.isConnected) return;
  const tabs = [
    ['pin', 'day.intake', inbox, 'inbox.empty'],
    ['clock', 'day.overdue', unclosed, 'day.noOverdue'],
    ['cal', 'day.today', visits, 'day.noVisits'],
    ['steth', 'day.follow', quiet, 'ov.allActive'],
  ];
  let selected = tabs.findIndex(([, , list]) => !list || list.length);
  if (selected < 0) selected = 0;
  box.innerHTML = `<div class="daily-title"><h2>${t('day.center')}</h2><a href="#/inbox">${t('nav.inbox')} ${icon('back')}</a></div>
    <div data-care-queue></div>
    <div class="daily-tabs" role="group" aria-label="${t('day.center')}">${tabs.map(([ic, label, list], i) =>
      `<button type="button" aria-controls="daily-list" data-tab="${i}">${icon(ic)}<span>${t(label)}</span><b>${list?.length ?? '—'}</b></button>`).join('')}</div>
    <div class="daily-attention small muted"></div>
    <div id="daily-list" aria-live="polite"></div>`;
  careQueue(box.querySelector('[data-care-queue]'));
  const panel = box.querySelector('#daily-list');
  const buttons = [...box.querySelectorAll('[data-tab]')];
  const tickers = [];
  const draw = (limit = 4) => {
    tickers.length = 0;
    const attention = () => {
      const n = inbox?.filter(item => item.kind === 'ref' || needsFounders(item.r)).length;
      box.querySelector('.daily-attention').textContent = selected === 0 && n ? t('ux.urgent', {n}) : '';
    };
    attention(); tickers.push(attention);
    buttons.forEach((b, i) => b.setAttribute('aria-pressed', i === selected));
    const [, , list, empty] = tabs[selected];
    if (!list) {
      panel.innerHTML = `<p class="error">${t('day.inboxError')} <button class="link">${t('outbox.retry')}</button></p>`;
      panel.querySelector('button').onclick = reload;
      return;
    }
    const sub = ['', 'ov.unclosedHelp', '', 'ov.attentionSub'][selected];
    panel.innerHTML = sub ? `<p class="small muted">${t(sub)}</p>` : '';
    if (!list.length) {
      panel.insertAdjacentHTML('beforeend', `<p class="daily-empty">${icon('check')} ${t(empty)}</p>`);
      return;
    }
    for (const item of list.slice(0, limit)) {
      const row = document.createElement('div');
      row.className = 'daily-row';
      let name, detail, label, action, refresh;
      if (selected === 0) {
        const { kind, r, at } = item;
        name = r.patient_name;
        refresh = () => {
          const urgent = kind === 'ref' || needsFounders(r);
          const flag = kind === 'ref' ? t('day.referral') : urgent ? t('day.urgent') : t('day.wait');
          const reason = kind === 'ref' ? r.partner?.full_name : requestReason(r);
          detail = [reason, r.address, ago(at)].filter(Boolean);
          const tag = row.querySelector('.daily-tag');
          tag.classList.toggle('urgent', urgent);
          if (tag.textContent !== flag) tag.textContent = flag;
          const description = row.querySelector('.daily-meta .small');
          const html = detail.map(v => '<bdi>' + esc(v) + '</bdi>').join(' · ');
          if (description.innerHTML !== html) description.innerHTML = html;
        };
        label = 'inbox.assign';
        action = () => dailyAssign(item, reload);
      } else if (selected === 3) {
        name = item.d.full_name;
        detail = [t('ov.seen', { a: ago(lastSeen.get(item.d.id)) }), item.days === null ? t('ov.never') : t('ov.daysAgo', { n: item.days })];
        label = 'remind.btn';
        action = btn => remindDoctor(item.d, item.days, btn);
      } else {
        name = item.patient_name;
        detail = [fmtDate(item.appt_date), item.appt_time && fmtClock(item.appt_time), item.doctor_name].filter(Boolean);
        label = 'common.open';
        action = async () => {
          const people = await listTreaters();
          if (row.isConnected && !document.querySelector('.modal-bg')) visitModal(item, reload, people);
        };
      }
      const who = selected === 3 ? `<a href="#/doctors/${esc(item.d.id)}">${esc(name)}</a>` : esc(name);
      row.innerHTML = `<div class="daily-meta"><strong><bdi>${who}</bdi></strong>
        ${refresh ? '<span class="daily-tag"></span>' : ''}
        <div class="small muted"></div></div>
        <button type="button" class="btn ghost sm">${t(label)}</button>`;
      if (refresh) { refresh(); tickers.push(refresh); }
      else row.querySelector('.daily-meta .small').innerHTML = detail.map(v => '<bdi>' + esc(v) + '</bdi>').join(' · ');
      const btn = row.querySelector('button');
      btn.onclick = async () => {
        if (btn.disabled) return;
        btn.disabled = true;
        try { await action(btn); } catch (err) { toast(friendly(err)); }
        finally { if (!btn.classList.contains('sent')) btn.disabled = false; }
      };
      panel.appendChild(row);
    }
    if (list.length > limit) {
      panel.insertAdjacentHTML('beforeend', `<button type="button" class="link daily-more">${t('day.showMore', { n: list.length - limit })}</button>`);
      panel.lastElementChild.onclick = () => draw(list.length);
    }
  };
  // Reuse the one-minute alert check to keep wait times and escalations current.
  box.addEventListener('daily-tick', () => tickers.forEach(refresh => refresh()));
  buttons.forEach((b, i) => b.onclick = () => { selected = i; draw(); });
  draw();
}

// Save only structured choices. Never persist patient names, search terms, notes or results.
function savedViews(main, page, capture, apply) {
  const key = 'nt_views_' + page + '_' + state.user.id;
  const slot = document.createElement('div');
  slot.className = 'daily-views no-print';
  (main.querySelector('.filter-body') || main.querySelector('.toolbar')).after(slot);
  const read = () => {
    const values = JSON.parse(localStorage.getItem(key) || '[]');
    if (!Array.isArray(values) || values.some(v => !v || typeof v !== 'object')) throw Error();
    return values;
  };
  function describe(v) {
    const doc = main.querySelector(page === 'schedule' ? '#sdoc' : '#doc');
    const name = [...doc.options].find(o => o.value === (v.doctorId || ''))?.textContent;
    if (!name) return null;
    const detail = page === 'schedule' ? t(v.cancelled ? 'sched.showCancelled' : 'day.active')
      : [v.period ? t('day.' + v.period) : [fmtDate(v.from), fmtDate(v.to)].join(' – '),
        t(v.view === 'list' ? 'sessions.oneList' : 'sessions.byDoctor')].join(' · ');
    return name + ' · ' + detail;
  }
  const change = mutator => {
    try {
      const values = read(), before = values.length;
      if (!mutator(values)) return;
      localStorage.setItem(key, JSON.stringify(values));
      draw();
      if (values.length > before) toast(t('day.saved'));
    } catch { toast(t('day.storage')); }
  };
  function draw() {
    slot.innerHTML = `<button type="button" class="daily-chip" data-save-view>${icon('bookmark')}${t('day.saveView')}</button>`;
    slot.querySelector('button').onclick = () => change(values => {
      const next = capture();
      if (!next) return false;
      if (values.some(x => JSON.stringify(x) === JSON.stringify(next))) { toast(t('day.exists')); return false; }
      values.push(next);
      return true;
    });
    let values;
    try { values = read(); } catch { slot.insertAdjacentHTML('beforeend', `<span class="small muted">${t('day.storage')}</span>`); return; }
    if (!values.length) return;
    const show = document.createElement('button');
    show.type = 'button'; show.className = 'daily-chip'; show.dataset.views = '';
    show.textContent = t('day.savedViews', { n: values.length });
    show.onclick = () => modal(`${dailyTitle('day.views')}<p class="small muted">${t('day.viewHelp')}</p><div data-views-list></div>`, (m, close) => {
      const list = m.querySelector('[data-views-list]');
      for (const v of values) {
        const name = describe(v), row = document.createElement('div');
        row.className = 'daily-row';
        row.innerHTML = `<button class="link" type="button" ${name ? '' : 'disabled'}>${esc(name || t('day.missing'))}</button>
          <button class="btn ghost sm" type="button">${t('day.remove')}</button>`;
        row.firstElementChild.onclick = () => { close(); apply(v); };
        row.lastElementChild.onclick = () => change(all => {
          const index = all.findIndex(x => JSON.stringify(x) === JSON.stringify(v));
          if (index >= 0) all.splice(index, 1);
          row.remove(); if (!list.childElementCount) close();
          return true;
        });
        list.appendChild(row);
      }
    });
    slot.appendChild(show);
  }
  draw();
  return slot;
}

function wireSessionViews(main, filters, setView, load) {
  const f = id => main.querySelector('#' + id);
  const range = period => {
    const td = today();
    return { from: period === 'today' ? td : period === 'week' ? weekStart(td) : ['month', 'sinceMonth'].includes(period) ? monthStartOf(td) : '',
      to: period === 'today' ? td : period === 'week' ? addDays(weekStart(td), 6) : period === 'month' ? monthEnd(td.slice(0, 7)) : '' };
  };
  let period = 'sinceMonth';
  const setDates = v => {
    period = v.period || '';
    const dates = period ? range(period) : v;
    f('from').value = dates.from; f('to').value = dates.to;
    f('rangehint').hidden = true;
    presets.forEach(b => b.setAttribute('aria-pressed', b.dataset.range === period));
    live.dirty = true;
    load();
  };
  const slot = savedViews(main, 'sessions', () => {
    const { doctorId, from, to, q } = filters();
    if (q.trim()) { toast(t('day.private')); return null; }
    if (from && to && from > to) { toast(t('day.dates')); return null; }
    return { doctorId, view: state.sessionsView, ...(period ? { period } : { from, to }) };
  }, v => {
    f('doc').value = v.doctorId || ''; f('q').value = '';
    state.sessionsView = v.view === 'list' ? 'list' : 'grouped';
    setView(); setDates(v);
  });
  const presets = ['today', 'week', 'month', 'all'].map(key => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'daily-chip'; b.dataset.range = key;
    b.textContent = t('day.' + key);
    b.onclick = () => setDates({ period: key });
    return b;
  });
  const ranges = document.createElement('div');
  ranges.className = 'daily-presets';
  ranges.append(...presets);
  slot.before(ranges);
  const reset = () => { period = ''; presets.forEach(b => b.setAttribute('aria-pressed', 'false')); };
  for (const key of ['from','to']) f(key).addEventListener('change', reset);
  f('alltime').addEventListener('click', reset);
}

function wireScheduleViews(main, load) {
  const doc = main.querySelector('#sdoc'), cancelled = main.querySelector('#showcx');
  savedViews(main, 'schedule', () => ({ doctorId: doc.value, cancelled: cancelled.checked }), v => {
    doc.value = v.doctorId;
    state.schedDoctor = doc.value || null;
    state.schedShowCancelled = cancelled.checked = !!v.cancelled;
    live.dirty = true;
    load();
  });
}
