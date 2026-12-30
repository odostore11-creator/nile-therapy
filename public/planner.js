'use strict';
// Times are clinic-local. Keep Saturday first in the UI and Sunday at index zero in storage.
const workDays = [6, 0, 1, 2, 3, 4, 5];
const weekDay = d => toUTC(d).getUTCDay();
const workDayLabel = i => fmtDay(addDays('2026-01-04', i), { weekday: 'short' });
const inMinutes = value => value ? +value.slice(0,2) * 60 + +value.slice(3,5) : null;
const planUsers = () => allPages(() => sb.from('doctor_schedules').select('*').order('doctor_id'));
const scheduleFor = async id => check(await sb.from('doctor_schedules').select('*').eq('doctor_id',id).maybeSingle());
const onLeave = (rule, day) => rule?.leave_ranges.some(([start,end]) => start <= day && day <= end);
function workLabel(rule, day) {
  if (!rule) return t('plan.unset');
  if (onLeave(rule, day)) return t('plan.leave');
  const times = rule.hours[weekDay(day)];
  return times ? times.map(fmtClock).join(' – ') : t('plan.off');
}

// Only count a linked visit once. Untimed visits still count against the daily limit.
function planningStops(visits, sessions) {
  const linked = new Set(visits.map(v => v.session_id).filter(Boolean));
  return [...visits.filter(v => v.status !== 'cancelled'),
    ...sessions.filter(s => !linked.has(s.id)).map(s => ({ ...s, appt_date: s.session_date,
      appt_time: s.session_time, status: 'done', logged: true }))];
}
function slotIssue(rule, day, time, duration, stops) {
  const shift = rule?.hours[weekDay(day)];
  const start = inMinutes(time), minutes = +duration || 45, buffer = rule?.travel_min || 0;
  if (onLeave(rule, day)) return 'leave';
  if (rule && !shift) return 'off';
  if (shift && ((start ?? inMinutes(shift[0])) < inMinutes(shift[0]) ||
    (start ?? inMinutes(shift[0])) + minutes > inMinutes(shift[1]))) return 'outside';
  if (stops.length >= DAILY_LIMIT) return 'full';
  if (start === null) return '';
  const end = start + minutes;
  if (end > 1440) return 'outside';
  let issue = '';
  for (const other of stops) {
    const at = inMinutes(other.appt_time);
    if (at === null) continue;
    const until = at + (+other.duration_min || 45);
    if (start < until && end > at) return 'overlap';
    if (start < until + buffer && end + buffer > at) issue = 'travel';
  }
  return issue;
}
function seriesDates(start, days, interval, count) {
  if (!start || !days.length || !days.every(i => workDays.includes(i)) || ![1,2].includes(interval) || !Number.isInteger(count) || count < 2 || count > 52) return [];
  const dates = [], base = weekStart(start);
  for (let w = 0; w <= count && dates.length < count; w++) {
    for (const i of workDays) {
      const day = addDays(base, w * interval * 7 + (i + 1) % 7);
      if (day >= start && days.includes(i)) dates.push(day);
      if (dates.length === count) break;
    }
  }
  return dates;
}

function availabilityModal(doctors, selected, reload) {
  const owner = state.user, founder = isFounder();
  const people = founder ? doctors.filter(d => d.active) : [owner];
  if (!people.length) return toast(t('doctors.none'));
  modal(`${dailyTitle('plan.hours')}
    ${founder ? `<div class="field"><label>${t('form.doctor')}</label><select data-person>${people.map(d =>
      `<option value="${esc(d.id)}" ${selected === d.id ? 'selected' : ''}>${esc(whoLabel(d))}</option>`).join('')}</select></div>` : ''}
    <div data-hours></div>`, (m, close) => {
    m.classList.add('work-modal');
    const box = m.querySelector('[data-hours]'), pick = m.querySelector('[data-person]');
    let seq = 0, dirty = false, currentId = pick?.value;
    const discard = () => !dirty || confirmAction({title:t('ux.discard'), confirm:t('ux.leave')});
    m.guardClose = async done => { if (await discard()) done(); };
    box.addEventListener('input', () => { dirty = true; });
    const show = async () => {
      const n = ++seq, id = pick?.value || owner.id;
      box.innerHTML = skeleton('list',2);
      let rule;
      try { rule = await scheduleFor(id); } catch {
        if (n === seq) box.innerHTML = `<p class="error">${t('plan.failed')}</p>`;
        return;
      }
      if (n !== seq || !m.isConnected || owner !== state.user) return;
      const person = people.find(d => d.id === id);
      const hint = !rule ? `<p class="muted small">${t('plan.unset')} · ${esc(person?.availability || t('plan.unsetHelp'))}</p>` : '';
      if (!founder) {
        box.innerHTML = hint + (!rule ? '' : workDays.map(i => `<div class="work-line"><b>${workDayLabel(i)}</b>
          <span>${rule.hours[i]?.map(fmtClock).join(' – ') || t('plan.off')}</span></div>`).join('') +
          `<p>${t('plan.buffer')} · ${rule.travel_min}</p><h3>${t('plan.leave')}</h3>` +
          (rule.leave_ranges.map(([a,b]) => `<p>${fmtDate(a)} – ${fmtDate(b)}</p>`).join('') || t('plan.none')));
        return;
      }
      box.innerHTML = `${hint}<form data-hours-form>
        <p class="small muted">${t('plan.hoursHelp')}</p>
        ${workDays.map(i => {
          const pair = rule ? rule.hours[i] : null;
          return `<div class="work-line" data-weekday="${i}">
            <label><input type="checkbox" ${pair ? 'checked' : ''}> ${workDayLabel(i)}</label>
            ${[0,1].map(k => `<input aria-label="${workDayLabel(i)} · ${t(k ? 'plan.end' : 'plan.start')}" type="time" required value="${pair?.[k] || (k ? '17:00' : '09:00')}">`).join('')}</div>`;
        }).join('')}
        <div class="field"><label>${t('plan.buffer')}</label><input name="buffer" type="number" min="0" max="180" required inputmode="numeric" value="${rule?.travel_min ?? 0}"></div>
        <div class="work-line"><b>${t('plan.leave')}</b><button type="button" class="btn ghost sm" data-add-leave>${icon('plus')} ${t('plan.addLeave')}</button></div>
        <div data-leave-list></div><div class="error" role="alert"></div>
        <div class="actions"><button type="button" class="btn ghost" data-close>${t('common.cancel')}</button><button class="btn">${t('common.save')}</button></div>
      </form>`;
      const form = box.querySelector('form'), leave = form.querySelector('[data-leave-list]');
      form.querySelectorAll('[data-weekday]').forEach(row => {
        const checkDay = row.querySelector('[type=checkbox]');
        checkDay.onchange = () => row.querySelectorAll('[type=time]').forEach(f => f.disabled = !checkDay.checked);
        checkDay.onchange();
      });
      const add = ([start,end] = ['','']) => {
        const row = document.createElement('div');
        row.className = 'work-line leave-line';
        row.innerHTML = `<input type="date" required aria-label="${t('plan.start')}" value="${esc(start)}">
          <input type="date" required aria-label="${t('plan.end')}" value="${esc(end)}">
          <button type="button" class="daily-chip" aria-label="${t('day.remove')}">${icon('x')}</button>`;
        row.querySelector('button').onclick = () => { dirty = true; row.remove(); };
        leave.append(row);
      };
      rule?.leave_ranges.forEach(add);
      form.querySelector('[data-add-leave]').onclick = () => { dirty = true; add(); };
      onSubmit(form,async () => {
        if (n !== seq || !m.isConnected || owner !== state.user) return;
        const hours = Array(7).fill(null);
        for (const row of form.querySelectorAll('[data-weekday]')) {
          if (!row.querySelector('[type=checkbox]').checked) continue;
          const pair = [...row.querySelectorAll('input[type=time]')].map(f => f.value);
          if (pair[0] >= pair[1]) throw Error(t('plan.invalidHours'));
          hours[+row.dataset.weekday] = pair;
        }
        const leave_ranges = [...leave.children].map(r => [...r.querySelectorAll('input')].map(f => f.value));
        if (leave_ranges.some(([a,b]) => a>b)) throw Error(t('plan.invalidLeave'));
        const values = { hours, leave_ranges, travel_min: Number(form.elements.buffer.value) };
        if (!await confirmAction({ title: whoLabel(person), message: t(hours.some(Boolean) ? 'plan.confirmHours' : 'plan.allOff'), confirm: t('common.save'), danger: !hours.some(Boolean) })) return;
        if (!m.isConnected || owner !== state.user || seq !== n) return;
        pick.disabled = true;
        try {
          const q = sb.from('doctor_schedules');
          const result = await (rule ? q.update(values).eq('doctor_id',id).eq('updated_at',rule.updated_at)
            : q.insert({doctor_id:id,...values})).select('doctor_id');
          if (result.error?.code === '23505' || !check(result)?.length) throw Error(t('plan.changed'));
          if (m.isConnected && owner === state.user) { close(); toast(t('plan.updated')); reload(); }
        } finally { pick.disabled = false; }
      });
    };
    if (pick) pick.onchange = async () => {
      const next = pick.value;
      pick.value = currentId;
      if (!await discard() || !m.isConnected) return;
      currentId = pick.value = next;
      dirty = false;
      show();
    };
    show();
  });
}

// Review every date before sending one atomic multi-row insert. Never silently skip a visit.
function wireVisitPlanning(form, appt) {
  const owner = state.user, founder = isFounder(), seriesId = newRef();
  const panel = document.createElement('div');
  panel.className = 'visit-plan';
  panel.innerHTML = `${founder && !appt ? `<label class="repeat-toggle"><input type="checkbox" data-repeat> ${t('plan.repeat')}</label>
    <fieldset hidden disabled class="repeat-spec"><legend>${t('plan.days')}</legend>
      <div class="repeat-days">${workDays.map(i => `<label><input type="checkbox" value="${i}"><span>${workDayLabel(i)}</span></label>`).join('')}</div>
      <div class="grid2"><div class="field"><label>${t('plan.frequency')}</label><select data-interval><option value="1">${t('plan.weekly')}</option><option value="2">${t('plan.biweekly')}</option></select></div>
      <div class="field"><label>${t('plan.count')}</label><input type="number" required min="2" max="52" value="6" data-count></div></div>
      <p class="small muted">${t('plan.repeatHelp')}</p></fieldset>` : ''}
    <div class="slot-check" role="status"></div>`;
  form.querySelector('.grid3').after(panel);
  const note = panel.querySelector('.slot-check'), toggle = panel.querySelector('[data-repeat]'), fields = panel.querySelector('fieldset');
  const date = form.elements.session_date, submit = form.querySelector('button:not([type=button])'), normal = submit.textContent;
  const active = () => owner === state.user && form.isConnected;
  let seq = 0, timer;
  const read = () => {
    const doc = founder ? form.elements.doctor_id.value : owner.id;
    const time = form.elements.session_time.value, duration = +form.elements.duration_min.value;
    const days = [...panel.querySelectorAll('.repeat-days input:checked')].map(x => +x.value);
    const dates = toggle?.checked ? seriesDates(date.value, days, +panel.querySelector('[data-interval]').value,
      +panel.querySelector('[data-count]').value) : [date.value];
    return { doc, dates, time, duration };
  };
  const inspect = async ({doc, dates, time, duration}) => {
    const range = { from: dates[0], to: dates.at(-1), doctorId: doc };
    const [rule, visits, sessions] = await Promise.all([scheduleFor(doc),
      listAppointments({...range, statuses:['planned','done']}), listSessions(range)]);
    const stops = planningStops(visits.filter(a => a.id !== appt?.id), sessions);
    return dates.map(day => {
      const dayStops = stops.filter(s => s.appt_date === day);
      const issue = slotIssue(rule,day,time,duration,dayStops);
      return { day, issue, stops: dayStops, n: dayStops.length, hours: workLabel(rule,day), untimed: dayStops.some(a => !a.appt_time) };
    });
  };
  const draw = async n => {
    const options = read();
    if (!date.value || !options.doc || !options.dates.length) return;
    try {
      const rows = await inspect(options);
      if (!active() || n !== seq) return;
      const conflicts = rows.filter(x => x.issue);
      note.classList.toggle('warning', !!conflicts.length);
      if (toggle?.checked) {
        note.innerHTML = `<b>${t('plan.checked',{n:rows.length,blocked:conflicts.length})}</b>
          <div class="repeat-dates">${rows.map(x => `<div class="${x.issue ? 'issue' : ''}"><span>${fmtDay(x.day,{weekday:'short',day:'numeric',month:'short',year:'numeric'})}</span>
          <b>${t('plan.'+(x.issue || (x.untimed ? 'untimed' : 'clear')))}</b></div>`).join('')}</div>`;
      } else {
        const row = rows[0];
        note.textContent = [t('book.load',{n:row.n,limit:DAILY_LIMIT}),row.hours,
          row.issue && t('plan.'+row.issue), row.untimed && t('plan.untimed')].filter(Boolean).join(' · ');
        if (row.stops.length) {
          const details = document.createElement('div');
          details.className = 'small';
          details.textContent = row.stops.sort((a,b) => (a.appt_time || '99').localeCompare(b.appt_time || '99'))
            .map(a => (a.appt_time ? fmtClock(a.appt_time) : t('sched.anyTime')) + ' \u2068' + a.patient_name + '\u2069').join(' · ');
          note.append(details);
        }
      }
    } catch { if (active() && n === seq) note.textContent = t('plan.failed'); }
  };
  const refresh = () => {
    clearTimeout(timer);
    note.replaceChildren();
    const error = form.querySelector('.error');
    if (error?.textContent === t('plan.resolve')) error.textContent = '';
    const n = ++seq;
    timer = setTimeout(() => { if (active()) draw(n); },220);
  };
  let chosen = false;
  if (toggle) {
    fields.querySelector('.repeat-days').addEventListener('input', () => { chosen = true; });
    const selectStart = () => {
      if (chosen || !toggle.checked || !date.value) return;
      fields.querySelectorAll('.repeat-days input').forEach(f => { f.checked = Number(f.value) === weekDay(date.value); });
    };
    date.addEventListener('change', selectStart);
    toggle.onchange = () => {
      fields.hidden = fields.disabled = !toggle.checked;
      selectStart();
      submit.textContent = toggle.checked ? t('plan.review') : normal;
      refresh();
    };
    fields.addEventListener('input',refresh);
  }
  for (const k of ['doctor_id','session_date','session_time','duration_min']) form.elements[k]?.addEventListener('change',refresh);
  refresh();

  const book = async b => {
    const opts = read(), repeat = toggle?.checked;
    if (!opts.doc || !opts.dates.length) throw Error(t('plan.pickDays'));
    if (repeat && (!opts.time || !opts.duration || !b.patient_id || date.value < today())) throw Error(t('plan.require'));
    if (repeat && (b.phone_edited || b.condition_edited)) throw Error(t('plan.details'));
    let rows;
    try { rows = await inspect(opts); } catch { throw Error(t('plan.failed')); }
    if (!active()) return false;
    if (JSON.stringify(opts) !== JSON.stringify(read()) || JSON.stringify(b) !== JSON.stringify(formData(form))) throw Error(t('plan.changed'));
    if (!repeat) {
      if (rows[0].issue && !await confirmAction({ title:t('plan.warning'), message:t('plan.'+rows[0].issue),
        confirm:t('plan.override') })) return false;
      if (!active()) return false;
      await saveAppointment(appt?.id,b,founder || !appt ? opts.doc : null);
      return true;
    }
    if (rows.some(r => r.issue)) { refresh(); throw Error(t('plan.resolve')); }
    const p = (await listPatients(true)).find(x => String(x.id) === b.patient_id);
    if (!active()) return false;
    if (!p || nameKey(p.full_name) !== nameKey(b.patient_name)) throw Error(t('plan.require'));
    const payload = apptPayload(b);
    const ok = await confirmAction({title:t('plan.confirm',{n:rows.length}), confirm:t('plan.bookAll'),danger:false,
      message:[p.full_name, form.elements.doctor_id.selectedOptions[0].textContent,fmtClock(opts.time),
        rows.map(x=>fmtDate(x.day)).join(' · '), rows.some(r=>r.untimed) ? t('plan.untimed') : ''].filter(Boolean).join(' — ')});
    if (!ok || !active()) return false;
    const result = await sb.from('appointments').insert(rows.map((r,i) => ({
      ...payload, doctor_id:opts.doc, patient_id:p.id, patient_name:p.full_name, appt_date:r.day,
      ...('zone_code' in b ? {zone_code:b.zone_code || null} : {}), series_ref:seriesId, series_position:i+1
    }))).select('id');
    if (result.error?.code === '23505') throw Error(t('plan.duplicate'));
    if (result.error?.message === 'Visit series conflict') throw Error(t('plan.resolve'));
    if (check(result)?.length !== rows.length) throw Error(t('plan.changed'));
    return true;
  };
  if (toggle) {
    const days = [...fields.querySelectorAll('.repeat-days input')];
    const interval = fields.querySelector('[data-interval]'), count = fields.querySelector('[data-count]');
    book.draft = {
      read: () => ({ repeat:toggle.checked, days:days.filter(el=>el.checked).map(el=>el.value),
        interval:interval.value, count:count.value }),
      restore: data => {
        if (data?.repeat && Array.isArray(data.days)) {
          chosen = true;
          toggle.checked = true;
          days.forEach(el => el.checked = data.days.includes(el.value));
          interval.value = data.interval;
          count.value = data.count;
        }
        toggle.onchange();
      }
    };
    form.addEventListener('reset', () => queueMicrotask(() => { chosen = false; toggle.onchange(); }));
  }
  return book;
}

function futureVisit(a) {
  return a.appt_date > new Date().toLocaleDateString('en-CA', {timeZone:'Africa/Cairo'});
}
function stageLabel(a) {
  if (a.status === 'cancelled' && a.visit_stage === 'no_show') return t('plan.no_show');
  if (a.status === 'planned' && a.visit_stage && a.visit_stage !== 'planned') return t('plan.'+a.visit_stage);
  return t('sched.status.'+a.status);
}
function visitTags(a) {
  const stage = stageLabel(a);
  return `${a.series_ref ? `<span class="visit-series">${icon('cal')} ${t('plan.series',{n:a.series_position})}</span>` : ''}
    ${stage !== t('sched.status.'+a.status) ? `<span class="visit-step">${esc(stage)}</span>` : ''}`;
}
function wireVisitStage(m, a, close, reload) {
  const owner = state.user, box = m.querySelector('[data-progress]');
  if (!box) return;
  const current = a.visit_stage || 'planned';
  box.innerHTML = `<div class="field"><label>${t('plan.stage')}</label><select>${(futureVisit(a) ? ['planned','confirmed'] : ['planned','confirmed','en_route','arrived','no_show'])
    .map(s=>`<option value="${s}" ${s===current?'selected':''}>${s==='planned'?t('sched.status.planned'):t('plan.'+s)}</option>`).join('')}</select></div>
    <button class="btn ghost" type="button" disabled>${t('plan.update')}</button>`;
  const picker=box.querySelector('select'), save=box.querySelector('button');
  picker.onchange = () => { save.disabled = picker.value === current; };
  save.onclick = async () => {
    const stage = picker.value, missed = stage === 'no_show';
    save.disabled = picker.disabled = true;
    try {
      if (missed && !await confirmAction({title:t('plan.no_show'),message:t('plan.missedHelp'),confirm:t('plan.missedBtn')})) return;
      if (!m.isConnected || owner !== state.user) return;
      if (completionQueued(a.id)) throw Error(t('today.waiting'));
      let q = sb.from('appointments').update({visit_stage:stage,...(missed ? {status:'cancelled'} : {})})
        .eq('id',a.id).eq('status','planned').eq('doctor_id',a.doctor_id).eq('visit_stage',current);
      q = a.updated_at ? q.eq('updated_at',a.updated_at) : q.is('updated_at',null);
      if (!check(await q.select('id')).length) throw Error(t('plan.changed'));
      if (m.isConnected && owner === state.user) { close(); toast(t('plan.updated')); reload(); }
    } catch (e) { m.querySelector('.error').textContent = e.message; }
    finally { save.disabled = picker.disabled = false; }
  };
}

function travelLeg(from, to) {
  const a = coordsFromText(from?.location_url), b = coordsFromText(to?.location_url);
  if (!a || !b) return null;
  return Math.round(kmBetween([a.lat,a.lng],[b.lat,b.lng])*10)/10;
}

function routeModal(people, selected, start, stops, rules, openVisit) {
  const base = start<=today() && today()<=addDays(start,6) ? today() : start;
  const first = selected || stops.find(x=>x.appt_date===base && x.status==='planned')?.doctor_id || stops.find(x=>x.appt_date===base)?.doctor_id || stops[0]?.doctor_id || people[0]?.id;
  modal(`${dailyTitle('plan.route')}<div class="grid2">
    <div class="field"><label>${t('form.doctor')}</label><select data-route-doc>${people.map(d =>
      `<option value="${esc(d.id)}" ${first===d.id?'selected':''}>${esc(whoLabel(d))}</option>`).join('')}</select></div>
    <div class="field"><label>${t('form.date')}</label><select data-route-day>${Array.from({length:7},(_,i)=>{
      const day = addDays(start,i);
      return `<option value="${day}" ${base===day?'selected':''}>${fmtDay(day,{weekday:'short',day:'numeric',month:'short'})}</option>`;
    }).join('')}</select></div></div><div data-stops></div>`, (m,close)=>{
    const doc=m.querySelector('[data-route-doc]'), day=m.querySelector('[data-route-day]'), box=m.querySelector('[data-stops]');
    function draw() {
      const rule = rules?.find(r=>r.doctor_id===doc.value);
      const list=stops.filter(a=>a.doctor_id===doc.value && a.appt_date===day.value)
        .sort((a,b)=>(a.appt_time||'99').localeCompare(b.appt_time||'99'));
      box.innerHTML=`<div class="route-info"><b>${t('book.load',{n:list.length,limit:DAILY_LIMIT})}</b>
        <span>${rules ? workLabel(rule,day.value) : t('plan.failed')}</span>
        ${rule ? `<span>${t('plan.buffer')} · ${rule.travel_min}</span>` : ''}</div>
        ${!list.length ? `<p class="muted">${t('plan.empty')}</p>` : ''}
        ${list.map((a,i)=>{
          const prev=list[i-1], km=travelLeg(prev,a);
          const gap=prev?.appt_time && a.appt_time ? inMinutes(a.appt_time)-inMinutes(prev.appt_time)-(+prev.duration_min||45) : null;
          const leg = gap === null ? '' : `<div class="route-gap ${gap<(rule?.travel_min||0)?'issue':''}">${icon('clock')}
            ${gap<0 ? t('plan.overlap') : t('plan.gap',{n:gap})} · ${km===null?t('plan.unknown'):t('plan.direct',{n:km})}</div>`;
          const info=`<span class="route-index">${i+1}</span><span><strong dir="auto">${esc(a.patient_name)}</strong>
            <small><bdi>${esc(a.location||'—')}</bdi> · ${stageLabel(a)}</small></span>
            <b>${a.appt_time ? fmtClock(a.appt_time) : t('sched.anyTime')}</b>`;
          return leg+(a.logged ? `<div class="route-stop">${info}</div>` : `<button type="button" class="route-stop" data-stop="${i}">${info}</button>`);
        }).join('')}
        <p class="muted small">${t('plan.routeHelp')}</p>`;
      box.querySelectorAll('[data-stop]').forEach(b=>b.onclick=()=>{close();openVisit(list[b.dataset.stop]);});
    }
    doc.onchange=day.onchange=draw;
    draw();
  });
}

function planningBar(slot, doctors, founder, from, visits, sessions, rules, reload) {
  const people = founder ? doctors : [state.user], selected=founder ? state.schedDoctor : state.user.id;
  const stops=planningStops(visits,sessions), planned=visits.filter(a=>a.status==='planned');
  const warnings = new Map();
  for(const a of planned){
    const others=stops.filter(x=>x!==a && x.appt_date===a.appt_date && x.doctor_id===a.doctor_id);
    const issue=slotIssue(rules?.find(r=>r.doctor_id===a.doctor_id),a.appt_date,a.appt_time,a.duration_min,others);
    if(issue)warnings.set(a.id,issue);
  }
  slot.innerHTML=`<div class="work-summary"><span>${icon('cal')} ${t('plan.planned',{n:planned.length})}</span>
    ${warnings.size ? `<button type="button" class="work-issues" data-issues>${icon('warn')} ${t('plan.conflicts',{n:warnings.size})}</button>` : ''}
    ${!rules ? `<span class="issue">${t('plan.failed')}</span>` : ''}
    <div><button class="btn ghost sm" data-hours-btn>${icon('clock')} ${t('plan.hours')}</button>
      <button class="btn ghost sm" data-route>${icon('map')} ${t('plan.route')}</button></div></div>`;
  const openVisit = a => visitModal(a,reload,doctors);
  slot.querySelector('[data-hours-btn]').onclick=()=>availabilityModal(people,selected,reload);
  slot.querySelector('[data-route]').onclick=()=>routeModal(people,selected,from,stops,rules,openVisit);
  const warn=slot.querySelector('[data-issues]');
  if(warn) warn.onclick=()=>modal(`${dailyTitle('plan.checkVisits')}
    <div class="care-queue-list">${planned.filter(a=>warnings.has(a.id)).map(a=>`<button type="button" data-issue="${a.id}">
      <span><strong dir="auto">${esc(a.patient_name)}</strong><small>${fmtDate(a.appt_date)} · ${a.appt_time?fmtClock(a.appt_time):t('sched.anyTime')} · <bdi>${esc(a.doctor_name)}</bdi></small></span>
      <span class="care-pill overdue">${t('plan.'+warnings.get(a.id))}</span></button>`).join('')}</div>`,
    (m,close)=>m.querySelectorAll('[data-issue]').forEach(b=>b.onclick=()=>{close();openVisit(planned.find(x=>x.id==b.dataset.issue));}));
  return warnings;
}

// Rank manual assignment by available time, then known distances. Never geocode a patient's address here.
function assignmentFit(r, id, stops, rules) {
  if (!rules) return { issue:'failed', leg:null };
  const list=stops.filter(a=>a.doctor_id===id && (a.logged || a.id!==r.appointment_id));
  const issue=slotIssue(rules.find(x=>x.doctor_id===id),r.preferred_date,r.preferred_time,r.duration_min,list);
  const prev=list.filter(a=>a.appt_time && inMinutes(a.appt_time)<inMinutes(r.preferred_time)).sort((a,b)=>b.appt_time.localeCompare(a.appt_time))[0];
  const leg=hasPin(r) ? travelLeg(prev,{location_url:Number(r.lat).toFixed(6)+','+Number(r.lng).toFixed(6)}) : null;
  return {issue,leg};
}
