'use strict';
// Notes to the technical team: founders send requests from the Technical team card; the team reads and
// answers them on its own small page (the 'tech' account, which logs in from either login tab).
// Table tech_notes; RLS: founders insert/read (and withdraw their own until work starts), tech reads and
// updates status + reply only.

const NOTE_STATUSES = ['new', 'in_progress', 'done'];
const isTech = () => state.user?.role === 'tech';
const fmtWhen = ts => new Date(ts).toLocaleString(LANG === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

async function listTechNotes(noteId) {
  const query = () => sb.from('tech_notes').select('id, body, status, reply, created_at, updated_at, author_id, author:profiles!tech_notes_author_id_fkey(full_name)');
  if (noteId) return check(await query().eq('id', noteId));
  if (isTech()) return allPages(() => query().order('created_at', { ascending:false }).order('id'));
  return check(await query().order('created_at', { ascending:false }).limit(200));
}
async function sendTechNote(body) {
  const text = String(body || '').trim();
  if (!text) throw new Error(t('notes.err.empty'));
  if (text.length > 2000) throw new Error(t('notes.err.long'));
  check(await sb.from('tech_notes').insert({ body: text }).select('id'));
}
async function withdrawTechNote(id) {
  const rows = check(await sb.from('tech_notes').delete().eq('id', id).select('id'));
  if (!rows.length) throw new Error(t('notes.err.started'));
}
async function updateTechNote(id, patch) {
  const rows = check(await sb.from('tech_notes').update(patch).eq('id', id).select('id'));
  if (!rows.length) throw new Error(t('notes.err.save'));
}

const noteStatusPill = s => `<span class="tn-st tn-${s}">${t('notes.st.' + s)}</span>`;

// ---------- founders: "Send us a note" (from the Technical team card) ----------
function techNotesModal() {
  modal(`<h2>${t('notes.title')}</h2><p class="muted">${t('notes.sub')}</p>
    <form id="tn-form" class="tn-form">
      <textarea id="tn-body" aria-label="${esc(t('notes.placeholder'))}" name="body" rows="4" maxlength="2000" dir="auto" placeholder="${esc(t('notes.placeholder'))}" required></textarea>
      <p class="error" role="alert"></p>
      <div class="actions"><button type="button" class="btn ghost" data-close>${t('common.close')}</button><button class="btn">${t('notes.send')}</button></div>
    </form>
    <h3 class="tn-list-h">${t('notes.list')}</h3>
    <div id="tn-list" class="tn-list">${skeleton('list', 3)}</div>`, async m => {
    const listEl = m.querySelector('#tn-list');
    const load = async () => {
      try {
        const notes = await listTechNotes();
        listEl.innerHTML = notes.length ? notes.map(n => `<article class="tn-item">
          <div class="tn-meta">${noteStatusPill(n.status)}<span class="muted" dir="auto">${esc(n.author?.full_name || '')} · ${fmtWhen(n.created_at)}</span>
            ${n.status === 'new' && n.author_id === state.user.id ? `<button type="button" class="link tn-withdraw" data-id="${n.id}">${t('notes.withdraw')}</button>` : ''}</div>
          <p class="tn-body" dir="auto">${esc(n.body)}</p>
          ${n.reply ? `<p class="tn-reply" dir="auto"><b>${t('notes.replyFrom')}</b> ${esc(n.reply)}</p>` : ''}
        </article>`).join('') : `<p class="empty">${t('notes.none')}</p>`;
        listEl.querySelectorAll('.tn-withdraw').forEach(b => b.onclick = async () => {
          if (!await confirmAction({ title: t('notes.withdrawQ'), confirm: t('notes.withdraw') })) return;
          try { await withdrawTechNote(b.dataset.id); toast(t('notes.withdrawn')); load(); } catch (x) { toast(x.message); }
        });
      } catch (x) { listEl.innerHTML = `<p class="error">${esc(x.message)}</p>`; }
    };
    const onLive = e => { if (!listEl.isConnected) return document.removeEventListener('nt-live', onLive); if (e.detail.table === 'tech_notes') load(); };
    document.addEventListener('nt-live', onLive); // new replies show up while the box is open
    const form = m.querySelector('#tn-form');
    onSubmit(form, async () => {
      await sendTechNote(form.body.value);
      form.reset(); toast(t('notes.sent')); load();
    });
    load();
  });
}

// ---------- technical team: doctor logins (reset a password when a doctor asks) ----------
async function techDoctorsPage(main) {
  main.innerHTML = `<h1>${t('tabs.doctorLogins')}</h1><p class="muted">${t('tech.doctorsHelp')}</p><div id="dl">${skeleton('rows', 4)}</div>`;
  let list;
  try { list = await callFunction('admin-doctors', { action: 'doctor_logins' }); }
  catch (err) { main.querySelector('#dl').innerHTML = `<div class="card empty">${esc(err.message)}</div>`; return; }
  main.querySelector('#dl').innerHTML = list.length ? `<div class="card" style="padding:6px 16px">${list.map(d => `<div class="doc-area">
      <span></span><span><b dir="auto">${esc(d.full_name)}</b> <bdi dir="ltr" class="muted small">@${esc(d.username)}</bdi>${d.active ? '' : ` <span class="pill off">${t('doctors.inactive')}</span>`}</span>
      <button type="button" class="btn ghost sm" data-reset="${d.id}">${t('profile.reset')}</button></div>`).join('')}</div>` : `<div class="card empty">${t('doctors.none')}</div>`;
  main.querySelectorAll('[data-reset]').forEach(b => b.onclick = async () => {
    const d = list.find(x => x.id === b.dataset.reset);
    if (!await confirmAction({ title: t('confirm.reset', { name: d.full_name }), message: t('confirm.resetMsg'), confirm: t('profile.reset') })) return;
    try { showCredentials(t('profile.newPw'), await callFunction('admin-doctors', { action: 'reset_password', doctor_id: d.id })); }
    catch (err) { toast(err.message); }
  });
}

// ---------- technical team home ----------
// The control center uses existing technical-team permissions only.
async function techControlCenter(main) {
  if (!isTech()) return;
  const owner = state.user;
  const tools = [['monitor','target','mon.title'],['doctors','lock','tabs.doctorLogins'],['partners','users','nav.partners'],
    ['messages','chat','nav.messages'],['emails','send','tabs.emails'],['commission','file','tabs.commission']];
  main.innerHTML = `<div class="tc">
    <header class="tc-head"><div><h1>${t('tc.title')}</h1><span class="muted small" role="status">${t('tc.loading')}</span></div>
      <button class="btn ghost sm" type="button">${t('notes.refresh')}</button></header>
    <div class="tc-metrics">${['notes','errors','usage'].map((key,i)=>`<a class="card" href="#/${key}">
      <span>${t(['tc.open','tabs.errors','tc.hits'][i])}</span><strong>…</strong><small></small></a>`).join('')}</div>
    <section class="card" data-capture-rule></section>
    <div class="tc-body">
      <section class="card"><div class="tc-head"><h2>${t('tc.queue')}</h2><a href="#/notes">${t('tc.all')}</a></div>
        <p class="small muted">${t('tc.order')}</p><div class="tc-list">${skeleton('rows',3)}</div></section>
      <section class="card"><h2>${t('tc.tools')}</h2>
        ${tools.map(([path,glyph,key])=>`<a class="tc-link" href="#/${path}">${icon(glyph)}${t(key)}</a>`).join('')}
        <details><summary>${t('tc.recovery')}</summary><p>${t('tc.guide')}</p></details></section>
    </div></div>`;
  const panel = main.querySelector('.tc');
  sessionRulePanel(panel.querySelector('[data-capture-rule]'));
  panel.querySelector('.tc-metrics a').onclick = () => { state.tnFilter = 'open'; };
  panel.querySelector('.tc-body .tc-head a').onclick = () => { state.tnFilter = 'all'; };
  const current = () => panel.isConnected && owner === state.user && isTech();
  const refresh = panel.querySelector('button');
  refresh.onclick = () => techControlCenter(main);
  const metrics = panel.querySelectorAll('.tc-metrics a');
  const list = panel.querySelector('.tc-list');
  async function load(i, task) {
    const tile = metrics[i];
    try {
      const [number, detail] = await task();
      if (!current()) return;
      tile.querySelector('strong').textContent = fmtNum(number);
      tile.querySelector('small').textContent = detail;
      if (i === 1 && number) tile.classList.add('tc-alert');
    } catch {
      if (!current()) return;
      tile.querySelector('strong').textContent = '—';
      tile.querySelector('small').textContent = t('tc.failed');
      if (!i) list.textContent = t('tc.failed');
      refresh.textContent = t('sec.retry');
    }
  }
  await Promise.all([
    load(0, async () => {
      const notes = await allPages(() => sb.from('tech_notes').select('id,body,status,created_at')
        .in('status',['new','in_progress']).order('created_at').order('id'));
      const fresh = notes.filter(n => n.status === 'new');
      const queue = fresh.concat(notes.filter(n => n.status === 'in_progress'));
      if (current()) {
        document.title = (fresh.length ? '(' + fresh.length + ') ' : '') + 'Nile Therapy';
        list.innerHTML = queue.slice(0,5).map(n => `<a href="#/notes/${encodeURIComponent(n.id)}">
          <span class="tc-meta">${noteStatusPill(n.status)}<small>${ago(n.created_at)}</small></span>
          <span dir="auto">${esc(n.body)}</span></a>`).join('') || `<p>${t('notes.noneOpen')}</p>`;
      }
      return [queue.length,t('tc.new',{n:fresh.length})];
    }),
    load(1, async () => {
      const result = await sb.from('client_errors').select('id',{head:true,count:'exact'})
        .gte('created_at',new Date(Date.now()-864e5).toISOString());
      if (result.error || result.count == null) throw Error();
      return [result.count,t('errs.k.day')];
    }),
    load(2, async () => {
      const rows = await allPages(() => sb.rpc('usage_summary',{p_days:14}).order('day').order('role').order('page'));
      return [rows.reduce((sum,r) => sum + Number(r.hits),0),t('tc.days')];
    })
  ]);
  if (current()) panel.querySelector('[role=status]').textContent = t('tc.time',{
    time:new Date().toLocaleTimeString(LANG === 'ar'?'ar-EG':'en-GB',{hour:'2-digit',minute:'2-digit'})});
}
const techTab = () => (['monitor', 'notes', 'messages', 'partners', 'doctors', 'errors', 'usage', 'commission', 'emails'].includes(route()[0]) ? route()[0] : '');
function techShell() {
  $app.innerHTML = `<div class="tech-shell">
    <header class="tech-bar">
      <div class="brand"><span class="brand-mark"><img src="logo-mark.png" alt="" width="34" height="34"></span><span><b>Nile Therapy</b><small>${t('notes.techArea')}</small></span></div>
      <div class="row">${bellHtml()}${langButton()}<button type="button" class="btn ghost" id="pw">${t('sec.title')}</button><button type="button" class="btn ghost" id="out">${t('me.logout')}</button></div>
    </header>
    <nav class="p-tabs" aria-label="${esc(t('nav.menu'))}">${[['', t('tc.title')], ['monitor', t('mon.title')], ['notes', t('notes.techTitle')], ['messages', t('nav.messages')], ['partners', t('nav.partners')], ['doctors', t('tabs.doctorLogins')], ['errors', t('tabs.errors')], ['usage', t('tabs.usage')], ['commission', t('tabs.commission')], ['emails', t('tabs.emails')]].map(([k, l]) => `<a href="#/${k}" class="${k === techTab() ? 'on' : ''}" ${k === techTab() ? 'aria-current="page"' : ''}>${l}</a>`).join('')}</nav>
    <main class="tech-main" id="main"></main>
  </div>`;
  wireRoleTabs(); wireLangButtons(); wireBell(); startMessages();
  document.getElementById('pw').onclick = securityModal;
  document.getElementById('out').onclick = async () => {
    if (!await confirmAction({ title: t('confirm.logout'), confirm: t('me.logout') })) return;
    await pushForget(); state.user = null; location.hash = ''; await sb.auth.signOut({ scope: 'local' }); render();
  };
  const main = document.getElementById('main');
  const draw = { monitor: techMonitorPage, notes: techNotesPage, messages: el => messagesPage(el, route()[1]), partners: partnersPage, doctors: techDoctorsPage, errors: techErrorsPage, usage: techUsagePage, commission: techCommissionPage, emails: techEmailsPage }[techTab()] || techControlCenter;
  setLivePage('tech-' + (techTab() || 'control'), draw, main);
  trackVisit('tech-' + (techTab() || 'control'));
  startLive();
  draw(main);
}

async function techNotesPage(main) {
  const target = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(route()[1] || '') ? route()[1] : null;
  state.tnFilter ??= 'open';
  main.innerHTML = `<div class="head">
      <div><h1>${t('notes.techTitle')}</h1><p class="muted">${t('notes.techSub')}</p></div>
      <div class="seg" role="group" aria-label="${esc(t('notes.techTitle'))}">${['open', 'done', 'all'].map(f => `<button type="button" data-f="${f}">${t('notes.f.' + f)}</button>`).join('')}<button type="button" id="tn-refresh" title="${esc(t('notes.refresh'))}" aria-label="${esc(t('notes.refresh'))}">↻</button></div>
    </div>
    <div id="tn-board">${skeleton('list', 4)}</div>`;
  if (target) {
    main.querySelector('h1').textContent = t('tc.single');
    main.querySelector('.seg').outerHTML = '<a class="btn ghost sm" href="#/notes">' + t('tc.all') + '</a>';
  }
  const setF = () => main.querySelectorAll('[data-f]').forEach(b => { const on = b.dataset.f === state.tnFilter; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
  setF();
  const board = main.querySelector('#tn-board');
  const load = async () => {
    try {
      const all = await listTechNotes(target);
      const notes = target ? all : all.filter(n => state.tnFilter === 'all' || (state.tnFilter === 'done' ? n.status === 'done' : n.status !== 'done'));
      const openCount = all.filter(n => n.status === 'new').length;
      document.title = (openCount ? `(${openCount}) ` : '') + 'Nile Therapy';
      board.innerHTML = notes.length ? notes.map(n => `<form class="card tn-card" data-id="${n.id}">
          <div class="tn-meta">${noteStatusPill(n.status)}<b dir="auto">${esc(n.author?.full_name || '')}</b><span class="muted">${fmtWhen(n.created_at)}</span></div>
          <p class="tn-body" dir="auto">${esc(n.body)}</p>
          <div class="tn-edit">
            <label>${t('notes.status')}<select name="status">${NOTE_STATUSES.map(s => `<option value="${s}" ${s === n.status ? 'selected' : ''}>${t('notes.st.' + s)}</option>`).join('')}</select></label>
            <label class="tn-reply-f">${t('notes.reply')}<textarea name="reply" rows="2" maxlength="2000" dir="auto" placeholder="${esc(t('notes.replyHint'))}">${esc(n.reply)}</textarea></label>
          </div>
          <p class="error" role="alert"></p>
          <div class="actions"><button class="btn">${t('notes.save')}</button></div>
        </form>`).join('') : `<p class="empty">${t(target ? 'tc.gone' : state.tnFilter === 'done' ? 'notes.noneDone' : 'notes.noneOpen')}</p>`;
      board.querySelectorAll('.tn-card').forEach(f => onSubmit(f, async () => {
        const b = formData(f);
        await updateTechNote(f.dataset.id, { status: b.status, reply: String(b.reply || '').trim() });
        toast(t('notes.saved')); load();
      }));
    } catch (x) { board.innerHTML = `<p class="error">${esc(x.message)}</p>`; }
  };
  main.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { state.tnFilter = b.dataset.f; setF(); load(); });
  if (!target) main.querySelector('#tn-refresh').onclick = load;
  load();
}
