'use strict';
// Founder Overview (home page) and the printable Monthly report.
// Charts are plain HTML/CSS bars: one hue for single series; session types use the logo's
// coral / river blue / leaf green (checked for color-blind separation), always with labels.
// Uses helpers from app.js and schedule.js at call time.

const TYPE_ORDER = ['Home visit', 'Online', 'Clinic'];
const fmtNum = n => Number(n).toLocaleString(locale(), { maximumFractionDigits: 1 });
const pctOf = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const isOnline = s => s.session_type === 'Online' || /video|فيديو|zoom|online/i.test(s.location);
const inRange = (list, from, to, key = 'session_date') => list.filter(s => s[key] >= from && s[key] <= to);
const monthStartOf = d => d.slice(0, 8) + '01';
const shiftMonth = (ym, n) => { const d = new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7) - 1 + n, 1)); return d.toISOString().slice(0, 7); };
const monthEnd = ym => addDays(shiftMonth(ym, 1) + '-01', -1);

function delta(now, before, label = t('ov.vsBefore')) {
  if (!before && !now) return '';
  if (!before) return `<span class="delta up">▲ ${t('ov.new')}</span>`;
  const d = Math.round(((now - before) / before) * 100);
  if (d === 0) return `<span class="delta">= ${t('ov.same')}</span>`;
  return `<span class="delta ${d > 0 ? 'up' : 'down'}" title="${esc(label)}">${d > 0 ? '▲' : '▼'} <bdi dir="ltr">${Math.abs(d)}%</bdi> <span class="delta-label">${label}</span></span>`;
}
const kpi = (n, label, extra = '') => `<div class="stat"><div class="n"${typeof n === 'number' ? ` data-n="${n}"` : ''}>${n}</div><div class="l">${label}</div>${extra ? `<div class="kpi-extra">${extra}</div>` : ''}</div>`;

// Vertical bars over time. Up to 14 bars every bar shows its number; with more (daily charts) only the latest and the
// highest do, so the numbers don't crowd. Every bar has a tooltip.
function columnChart(points, caption) {
  const max = Math.max(1, ...points.map(p => p.value));
  const top = points.reduce((a, p, i) => (p.value > points[a].value ? i : a), 0);
  const all = points.length <= 14;
  return `<figure class="colchart-wrap">
    <div class="colchart" role="img" aria-label="${esc(caption)}">${points.map((p, i) => `
      <div class="col ${p.current ? 'current' : ''}" title="${esc(p.title)}">
        <span class="v">${(all && p.value) || i === points.length - 1 || i === top ? fmtNum(p.value) : ''}</span>
        <span class="bar" style="height:${Math.max(p.value ? 3 : 0, (p.value / max) * 100)}%"></span>
        <span class="x ${points.length > 6 && i !== points.length - 1 && (i % 3 || points.length - 1 - i < 3) ? 'skip-phone' : ''}">${points.length > 14 && i % 5 && i !== points.length - 1 ? '' : esc(p.label)}</span>
      </div>`).join('')}</div>
    <details class="as-table"><summary>${t('ov.showNumbers')}</summary>
      <table><tbody>${points.map(p => `<tr><td>${esc(p.title.split(':')[0])}</td><td>${fmtNum(p.value)}</td></tr>`).join('')}</tbody></table>
    </details>
  </figure>`;
}

// Horizontal ranked bars with the value written at the end.
function barList(rows, empty) {
  if (!rows.length) return `<p class="muted small">${empty}</p>`;
  const max = Math.max(1, ...rows.map(r => r.value));
  return `<div class="barlist">${rows.map(r => `
    <div class="bl-row" title="${esc(r.label)}: ${fmtNum(r.value)}">
      <span class="bl-label" dir="auto">${r.href ? `<a href="${r.href}">${esc(r.label)}</a>` : esc(r.label)}</span>
      <span class="bl-track"><span class="bl-bar" style="width:${(r.value / max) * 100}%"></span></span>
      <span class="bl-v">${fmtNum(r.value)}</span>
    </div>`).join('')}</div>`;
}

// One 100% bar split by session type, plus a legend with counts and percentages.
function typeSplit(sessions) {
  const total = sessions.length;
  if (!total) return `<p class="muted small">${t('ov.noData')}</p>`;
  const counts = TYPE_ORDER.map(k => [k, sessions.filter(s => s.session_type === k).length]);
  const other = total - counts.reduce((a, [, n]) => a + n, 0);
  if (other) counts.push(['', other]);
  return `<div class="stack" role="img" aria-label="${esc(counts.map(([k, n]) => `${k ? typeLabel(k) : t('ov.other')} ${n}`).join(', '))}">
      ${counts.filter(([, n]) => n).map(([k, n]) => `<span class="seg-${typeClass(k) || (k ? 'clinic' : 'other')}" style="flex-grow:${n}" title="${esc(k ? typeLabel(k) : t('ov.other'))}: ${n}"></span>`).join('')}
    </div>
    <ul class="legend">${counts.map(([k, n]) => `<li><i class="sw seg-${typeClass(k) || (k ? 'clinic' : 'other')}"></i>${esc(k ? typeLabel(k) : t('ov.other'))}<b>${n}</b><span class="muted"><bdi dir="ltr">${pctOf(n, total)}%</bdi></span></li>`).join('')}</ul>`;
}

function topAreas(sessions, n = 5) {
  const by = new Map();
  for (const s of sessions) if (!isOnline(s) && s.location) by.set(s.location, (by.get(s.location) || 0) + 1);
  return [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([label, value]) => ({ label, value }));
}

// ---------- Overview ----------
async function overviewPage(main) {
  main.innerHTML = skeleton('page');
  const td = today(), wk = weekStart(td), ms = monthStartOf(td), lastMs = shiftMonth(td.slice(0, 7), -1) + '-01';
  const from12 = addDays(wk, -7 * 11);
  let doctors, sessions, upcoming, unclosed, seen;
  try {
    [doctors, sessions, upcoming, unclosed, seen] = await Promise.all([
      listDoctors(), listSessions({ from: from12 < lastMs ? from12 : lastMs }),
      listAppointments({ from: td, to: addDays(td, 6), statuses: ['planned'] }),
      listAppointments({ from: addDays(td, -30), to: addDays(td, -1), statuses: ['planned'] }),
      sb.rpc('doctor_activity').then(r => r.data || []).catch(() => []), // last login, for the "no sessions" list
    ]);
  } catch (err) { main.innerHTML = `<div class="card empty">${esc(err.message)}</div>`; return; }

  const dayIdx = daysBetween(wk, td);
  const thisWeek = inRange(sessions, wk, td), lastWeekSoFar = inRange(sessions, addDays(wk, -7), addDays(wk, -7 + dayIdx));
  const thisMonth = inRange(sessions, ms, td);
  const lastMonthSoFar = inRange(sessions, lastMs, [addDays(lastMs, daysBetween(ms, td)), monthEnd(lastMs.slice(0, 7))].sort()[0]);
  const active = doctors.filter(d => d.active);
  const activeThisWeek = new Set(thisWeek.map(s => s.doctor_id));

  const weeks = Array.from({ length: 12 }, (_, i) => {
    const s = addDays(from12, i * 7), e = addDays(s, 6), v = inRange(sessions, s, e).length;
    return { value: v, current: s === wk, label: fmtDay(s, { day: 'numeric', month: 'short' }),
      title: `${t('ov.weekOf', { d: fmtDay(s, { day: 'numeric', month: 'short' }) })}: ${v}` };
  });
  const perDoctor = active.map(d => ({ label: d.full_name, value: thisMonth.filter(s => s.doctor_id === d.id).length, href: `#/doctors/${d.id}` }))
    .sort((a, b) => b.value - a.value);
  // Doctors with work to log but nothing logged for 7+ days. A new doctor with no sessions ever and no visits booked has
  // nothing to log yet, so they aren't listed. Each row also shows the last login, so "no sessions" isn't read as "never logged in".
  const lastSeen = new Map(seen.map(a => [a.id, a.last_seen || a.last_sign_in]));
  const hasVisits = new Set([...upcoming, ...unclosed].map(a => a.doctor_id));
  const quiet = active.map(d => ({ d, days: d.stats.last_session ? daysBetween(d.stats.last_session, td) : null }))
    .filter(x => (x.days === null && hasVisits.has(x.d.id)) || x.days >= 7).sort((a, b) => (b.days ?? 1e9) - (a.days ?? 1e9));

  const first = state.user.full_name.replace(/^(Dr\.?|د\.)\s*/i, '').split(' ')[0];
  const nothingYet = !doctors.some(d => d.stats.total > 0) && !upcoming.length;
  main.innerHTML = `
    <section class="band overview-head">
      <div class="head">
        <div class="band-who">${avatarHtml(state.user)}<div><h1 dir="auto">${esc(t('ov.hello', { name: first }))}</h1><p class="muted">${t('ov.title')} · ${fmtDay(td, { weekday: 'long', day: 'numeric', month: 'long' })}</p></div></div>
        <div class="band-actions"><a class="btn" href="#/schedule">${t('ov.toSchedule')}</a><a class="btn ghost" href="#/report">${t('ov.toReport')}</a></div>
      </div>
    </section>
    ${nothingYet ? firstDayCard(doctors.length) : ''}
    <section class="card daily-center" id="daily-center"></section>
    <div class="stats ov-totals">
        ${kpi(thisWeek.length, t('ov.kpi.week'), delta(thisWeek.length, lastWeekSoFar.length))}
        ${kpi(thisMonth.length, t('ov.kpi.month'), delta(thisMonth.length, lastMonthSoFar.length))}
        ${kpi(`<bdi dir="ltr">${active.filter(d => activeThisWeek.has(d.id)).length} / ${active.length}</bdi>`, t('ov.kpi.active'))}
        ${kpi(upcoming.length, t('ov.kpi.upcoming'))}
    </div>
    <div class="ov-grid">
      <section class="card ov-wide"><h2 class="card-title">${t('ov.coming')}</h2>
        ${upcoming.length ? `<div class="table-wrap cards"><table><thead><tr><th>${t('th.date')}</th><th>${t('th.doctor')}</th><th>${t('th.patient')}</th><th>${t('th.type')}</th><th>${t('th.location')}</th></tr></thead><tbody>
          ${upcoming.slice(0, 12).map(a => `<tr><td class="c-date" style="white-space:nowrap">${fmtDay(a.appt_date, { weekday: 'short', day: 'numeric', month: 'short' })}<span class="muted small c-time">${esc(a.appt_time)}</span></td>
            <td class="c-doctor" dir="auto">${esc(a.doctor_name)}</td><td class="c-patient" dir="auto"><strong>${esc(a.patient_name)}</strong></td>
            <td class="c-type">${a.session_type ? `<span class="pill ${typeClass(a.session_type)}">${esc(typeLabel(a.session_type))}</span>` : ''}</td><td class="c-loc"><bdi>${esc(a.location)}</bdi></td></tr>`).join('')}
          </tbody></table></div>${upcoming.length > 12 ? `<p class="muted small">${t('ov.more', { n: upcoming.length - 12 })}</p>` : ''}`
          : `<p class="muted small">${t('ov.nothingBooked')} <a href="#/schedule">${t('ov.toSchedule')}</a></p>`}
      </section>
      <section class="card ov-wide"><h2 class="card-title">${t('ov.weekly')}</h2><p class="muted small">${t('ov.weeklySub')}</p>${columnChart(weeks, t('ov.weekly'))}</section>
      <section class="card"><h2 class="card-title">${t('ov.byDoctor')}</h2><p class="muted small">${t('ov.thisMonthSub')}</p>${barList(perDoctor, t('ov.noData'))}</section>
      <section class="card"><h2 class="card-title">${t('ov.types')}</h2><p class="muted small">${t('ov.thisMonthSub')}</p>${typeSplit(thisMonth)}
        <h3 class="sub-title">${t('ov.areas')}</h3>${barList(topAreas(thisMonth), t('ov.noData'))}</section>
    </div>`;
  main.querySelectorAll('.band .n[data-n]').forEach(el => countUp(el, +el.dataset.n));
  wireActionCenter(main, { unclosed, quiet, lastSeen, visits: upcoming.filter(a => a.appt_date === td) });
}

// Shown on the Overview until anything has been logged or booked.
function firstDayCard(doctorCount) {
  const step = (n, done, href, title, sub) => `<li class="${done ? 'done' : ''}"><span class="step-n">${done ? '✓' : n}</span>
    <span><a href="${href}"><b>${t(title)}</b></a><br><span class="muted small">${t(sub)}</span></span></li>`;
  return `<section class="card first-day">
    <h2>${t('first.title')}</h2><p class="muted">${t('first.sub')}</p>
    <ol class="steps">
      ${step(1, doctorCount > 0, '#/doctors', 'first.step1', 'first.step1sub')}
      ${step(2, false, '#/schedule', 'first.step2', 'first.step2sub')}
      ${step(3, false, '#/sessions', 'first.step3', 'first.step3sub')}
    </ol></section>`;
}

// ---------- reminding a doctor (opens WhatsApp with a ready message; nothing is sent automatically) ----------
function waNumber(phone) {
  let d = String(phone || '').replace(/[^\d+]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  else if (d.startsWith('00')) d = d.slice(2);
  else if (/^0\d{10}$/.test(d)) d = '20' + d.slice(1); // Egyptian mobile 01xxxxxxxxx -> 201xxxxxxxxx
  return /^\d{8,15}$/.test(d) ? d : null;
}
// Remind = a notification in the doctor's portal (bell + pop-up). WhatsApp stays available on the doctor's page.
async function remindDoctor(d, days, btn) {
  if (!d) return;
  if (btn) btn.disabled = true;
  try {
    const { data, error } = await sb.rpc('remind_doctor', { p_doctor: d.id, p_days: days ?? null });
    if (error) throw error;
    toast(data ? t('remind.sent', { name: d.full_name }) : t('remind.already'));
    if (btn) { btn.innerHTML = `${icon('check')} ${esc(t('remind.done'))}`; btn.classList.add('sent'); return; }
  } catch (err) { toast(friendly(err)); }
  if (btn) btn.disabled = false;
}
function remindWhatsApp(d, days) {
  const name = String(d.full_name || '').replace(/^(Dr\.?|د\.)\s*/i, '').split(' ')[0];
  const text = days === null || days === '' ? t('remind.never', { name }) : t('remind.days', { name, n: days });
  const num = waNumber(d.phone);
  if (num) { window.open(`https://wa.me/${num}?text=${encodeURIComponent(text)}`, '_blank', 'noopener'); return; }
  navigator.clipboard?.writeText(text);
  toast(t('remind.copied'));
}

// ---------- Monthly report ----------
// Compare days within the displayed period. Keep quiet months on the low end.
function dailyTrend(days, start) {
  const max = Math.max(1, ...days.map(d => d.value));
  const selected = days.at(-1).current ? days.length - 1 : days.findIndex(d => d.value === max);
  const bars = days.map(({ value, label, current }, i) => {
    const date = fmtDay(addDays(start, i), { weekday: 'short', day: 'numeric', month: 'short' });
    const detail = esc(`${date} · ${t('rep.sessions')}: ${value}`);
    const level = value < 2 ? value : 2 + Math.floor(6 * (value - 2) / (Math.max(10, max) - 2));
    return `<button type="button" class="trend-day" aria-label="${detail}" tabindex="${i === selected ? 0 : -1}"
      ${current ? 'aria-current="date"' : ''} style="--fill:var(--level-${level});--height:${value / max * 100}%">
      <span class="trend-bar"><b>${value}</b></span><span class="trend-date">${label}</span></button>`;
  });
  return `<div class="day-trend" role="group" aria-label="${t('rep.daily')}">
    <div class="trend-readout">
      <button type="button" aria-label="${t('rep.prevDay')}">‹</button>
      <span aria-live="polite"></span>
      <button type="button" aria-label="${t('rep.nextDay')}">›</button>
    </div>
    <div class="trend-grid${max >= 100 ? ' trend-wide' : ''}" style="--days:${days.length};--half:${Math.ceil(days.length/2)};--third:${Math.ceil(days.length/3)}">${bars.join('')}</div>
  </div>`;
}

function wireDailyTrend(main) {
  const chart = main.querySelector('.day-trend');
  if (!chart) return;
  const bars = [...chart.querySelectorAll('.trend-day')];
  const [prev, next] = chart.querySelectorAll('.trend-readout button');
  const detail = chart.querySelector('.trend-readout span');
  const direction = getComputedStyle(chart).direction === 'rtl' ? -1 : 1;
  let index = bars.findIndex(b => b.tabIndex === 0);
  function select(i) {
    bars[index].tabIndex = -1;
    index = (i + bars.length) % bars.length;
    bars[index].tabIndex = 0;
    detail.textContent = bars[index].getAttribute('aria-label');
  }
  select(index);
  prev.onclick = () => select(index - 1);
  next.onclick = () => select(index + 1);
  bars.forEach((bar, i) => {
    bar.onpointerenter = e => { if (e.pointerType === 'mouse') select(i); };
    bar.onclick = bar.onfocus = () => select(i);
    bar.onkeydown = e => {
      const target = { ArrowLeft: i - direction, ArrowRight: i + direction, Home: 0, End: bars.length - 1 }[e.key];
      if (target == null) return;
      e.preventDefault();
      bars[(target + bars.length) % bars.length].focus();
    };
  });
}

async function reportPage(main, arg) {
  const td = today();
  const ym = /^\d{4}-\d{2}$/.test(arg || '') ? arg : td.slice(0, 7);
  const start = ym + '-01', end = ym === td.slice(0, 7) ? td : monthEnd(ym), prev = shiftMonth(ym, -1);
  main.innerHTML = skeleton('page');
  let doctors, all, firsts;
  try {
    [doctors, all, firsts] = await Promise.all([listTreaters(), listSessions({ from: prev + '-01', to: end }),
      sb.rpc('patient_first_seen', { p_from: start, p_to: end }).then(check)]);
  }
  catch (err) { main.innerHTML = `<div class="card empty">${esc(err.message)}</div>`; return; }

  const m = inRange(all, start, end);
  // For the current (unfinished) month, compare with last month up to the same day.
  const partial = end !== monthEnd(ym);
  const pEnd = partial ? [addDays(prev + '-01', daysBetween(start, td)), monthEnd(prev)].sort()[0] : monthEnd(prev);
  const p = inRange(all, prev + '-01', pEnd);
  // Same patient key as the database: the patient's id, or the cleaned-up name for old rows.
  const pkey = s => (s.patient_id ? 'p' + s.patient_id : 'n' + nameKey(s.patient_name));
  const firstSeen = new Map(firsts.map(x => [x.patient_key, x.first_date]));
  const nameOf = new Map(m.map(s => [pkey(s), s.patient_name]));
  const patients = new Set(m.map(pkey));
  const newPatients = [...patients].filter(k => firstSeen.get(k) >= start).map(k => nameOf.get(k));
  const hours = m.reduce((a, s) => a + (s.duration_min || 0), 0) / 60;
  const rows = doctors.map(d => {
    const ds = m.filter(s => s.doctor_id === d.id);
    return { d, n: ds.length, patients: new Set(ds.map(pkey)).size, hours: ds.reduce((a, s) => a + (s.duration_min || 0), 0) / 60,
      types: TYPE_ORDER.map(k => ds.filter(s => s.session_type === k).length), last: ds.reduce((a, s) => (s.session_date > a ? s.session_date : a), '') };
  }).filter(r => r.n || (r.d.active && r.d.role === 'doctor')).sort((a, b) => b.n - a.n); // founders show only in months they treated someone
  const days = Array.from({ length: daysBetween(start, end) + 1 }, (_, i) => {
    const day = addDays(start, i), v = m.filter(s => s.session_date === day).length;
    return { value: v, current: day === td, label: String(i + 1), title: `${fmtDay(day, { weekday: 'short', day: 'numeric', month: 'short' })}: ${v}` };
  });
  const monthName = toUTC(start).toLocaleDateString(locale(), { month: 'long', year: 'numeric', timeZone: 'UTC' });

  // Use the same period boundaries, unique patient keys and figures in HTML and Excel.
  const period = (first, last) => last === monthEnd(first.slice(0, 7))
    ? fmtDay(first, { month: 'long', year: 'numeric' }) : first === last ? fmtDate(last) : t('rep.range', { from: fmtDay(first, { day: 'numeric', month: 'short' }), to: fmtDate(last) });
  const current = period(start, end), previous = period(prev + '-01', pEnd);
  const beforePatients = new Set(p.map(pkey)).size;
  const countDoctors = list => new Set(list.map(s => s.doctor_id)).size;
  const average = (n, people) => people ? n / people : null;
  const metrics = [
    [t('rep.sessions'), m.length, p.length],
    [t('rep.patients'), patients.size, beforePatients],
    [t('rep.hours'), hours, p.reduce((a,s) => a + (s.duration_min || 0), 0) / 60],
    [t('rep.activeDoctors'), countDoctors(m), countDoctors(p)],
    [t('rep.perPatient'), average(m.length, patients.size), average(p.length, beforePatients)],
  ];
  const headline = !m.length ? t('rep.empty', { month: monthName }) :
    t(!p.length ? 'rep.first' : m.length === p.length ? 'rep.flat' : m.length > p.length ? 'rep.more' : 'rep.less',
      { count: fmtNum(m.length), before: fmtNum(p.length), pct: fmtNum(Math.abs(m.length - p.length) * 100 / (p.length || 1)) });
  const high = Math.max(...days.map(d => d.value));
  const peaks = days.filter(d => d.value === high);
  const peak = !high ? '' : peaks.length === 1
    ? t('rep.peak', { count: high, date: fmtDate(addDays(start, days.indexOf(peaks[0]))) })
    : t('rep.tied', { count: high, days: peaks.length });
  const missing = m.filter(s => s.duration_min == null).length;
  const note = missing ? t('rep.missing', { count: missing }) : '';
  const comparison = t('rep.compare', { current, previous });
  const report = { current, previous, metrics, headline, note, peak, monthName, newCount: newPatients.length };
  const metricHtml = ([label, value, before]) => {
    const prior = before == null ? '' : `<span class="rep-diff">${t('rep.was', { n: fmtNum(before) })}</span>`;
    return kpi(value == null ? '—' : fmtNum(value), label, prior);
  };

  main.innerHTML = `
    <div class="rep-tools no-print">
      <div class="field"><label for="month">${t('rep.month')}</label><input id="month" type="month" value="${ym}" max="${td.slice(0, 7)}"></div>
      <button class="btn ghost" id="excel">${t('rep.excel')}</button><button class="btn" id="print">${t('rep.print')}</button>
    </div>
    <article class="report card">
      <header class="rep-head"><span class="rep-mark"><img src="logo-mark.png" alt="" width="44" height="44"></span>
        <div class="rep-titles"><p class="rep-kicker" dir="ltr"><b>Nile Therapy</b> · niletherapy.org</p>
          <h1>${t('rep.title')} · ${monthName}</h1>
          <p class="muted small">${t('rep.generated', { date: fmtDate(td), name: esc(state.user.full_name) })}</p></div>
      </header>
      <section class="rep-insight">
        <h2>${headline}</h2><p class="muted">${comparison}</p>
        <div class="stats rep-kpis">${metrics.map(metricHtml).join('')}${kpi(newPatients.length, t('rep.newPatients'), patients.size ? t('rep.share', { n: pctOf(newPatients.length, patients.size) }) : '')}</div>
        ${note ? `<p class="muted small">${note}</p>` : ''}
      </section>
      ${m.length ? `<section class="rep-trend"><h2 class="rep-section">${t('rep.daily')}</h2>
        <p class="small muted">${peak}</p>${dailyTrend(days, start)}${columnChart(days, t('rep.daily'))}</section>` : ''}
      <h2 class="rep-section">${t('rep.byDoctor')}</h2>
      <div class="table-wrap"><table class="rep-table"><thead><tr><th>${t('th.doctor')}</th><th>${t('rep.sessions')}</th><th>${t('rep.patients')}</th><th>${t('rep.hours')}</th>
        ${TYPE_ORDER.map(k => `<th>${esc(typeLabel(k))}</th>`).join('')}<th>${t('profile.last')}</th></tr></thead><tbody>
        ${rows.map(r => `<tr><td dir="auto">${esc(r.d.full_name)}${r.d.active ? '' : ` <span class="pill off">${t('doctors.inactive')}</span>`}</td><td><b>${r.n}</b></td><td>${r.patients}</td><td>${fmtNum(r.hours)}</td>
          ${r.types.map(n => `<td>${n}</td>`).join('')}<td style="white-space:nowrap">${r.last ? fmtDate(r.last) : '—'}</td></tr>`).join('')}
        <tr class="total"><td>${t('rep.total')}</td><td><b>${m.length}</b></td><td>${patients.size}</td><td>${fmtNum(hours)}</td>
          ${TYPE_ORDER.map(k => `<td>${m.filter(s => s.session_type === k).length}</td>`).join('')}<td></td></tr>
      </tbody></table></div>
      <p class="rep-note small muted">${t('rep.unique')}</p>
      <div class="rep-cols">
        <section><h2 class="rep-section">${t('ov.types')}</h2>${typeSplit(m)}</section>
        <section><h2 class="rep-section">${t('ov.areas')}</h2>${barList(topAreas(m, 6), t('ov.noData'))}</section>
      </div>

      ${newPatients.length ? `<h2 class="rep-section">${t('rep.newList')}</h2><div class="chips">${newPatients.map(n => `<span class="chip"><bdi>${esc(n)}</bdi></span>`).join('')}</div>` : ''}
      <footer class="rep-foot"><span>${t('rep.footer')}</span><span dir="ltr">niletherapyport.site</span></footer>
    </article>`;

  wireDailyTrend(main);
  main.querySelector('#month').onchange = e => { if (e.target.value) location.hash = `#/report/${e.target.value}`; };
  main.querySelector('#print').onclick = () => window.print();
  main.querySelector('#excel').onclick = () => {
    try {
      excelExport.report(ym, rows, m, patients.size, hours, {
        ...report, days, newPatients, areas: topAreas(m, 6),
        prepared: t('rep.generated', { date: fmtDate(td), name: state.user.full_name }),
      });
    }
    catch { toast(t('excel.error')); }
  };
}
