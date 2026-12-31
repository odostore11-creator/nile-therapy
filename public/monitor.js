'use strict';
// Read-only snapshots. Never infer delivery from a push claim or a successful cron invocation.
const monitorJobs = ['nile-notify-email','visits-open-reminder','doctor-week-summary',
  'change-log-retention','messages-retention','notifications-retention'];
const monitorIssues = new Set(['failed','late','missing','paused','unknown','unconfigured','empty','review']);
function monitorChecks(data) {
  const now = Date.parse(data.checked);
  if (!Number.isFinite(now)) throw Error('Invalid snapshot');
  const expired = (time, hours) => !Number.isFinite(Date.parse(time)) || now-Date.parse(time)>hours*3600000;
  function outcome(state,success,start,limit) {
    if (state==='running' && expired(start, Math.min(2,limit))) return 'late';
    if (state==='ok' || state==='running') {
      if (!success) return state==='running' ? 'running' : 'empty';
      if (expired(success,limit)) return 'late';
    }
    return state;
  }
  const backups = ['daily','weekly'].map(key=>{
    const b = data[key];
    const state = ['unconfigured','empty','running','ok','failed'].includes(b?.state) ? b.state : 'unknown';
    return {key,state:outcome(state,b?.success,b?.latest,key==='daily'?36:192),success:b?.success,
      latest:b?.latest,detail:b?.success?t('mon.last')+' · '+monitorTime(b.success):t('mon.'+key+'Rule'),
      rule:t('mon.'+key+'Rule'),help:'backupHelp'};
  });
  const jobs = monitorJobs.map(key=>{
    const j = data.jobs?.[key];
    const period = key==='nile-notify-email'?'ten':key==='doctor-week-summary'?'week':'day';
    const state = !data.jobs?'unknown':!j?'missing':j.active===false?'paused':!j.state?'empty':
      ({succeeded:'ok',failed:'failed',running:'running',starting:'running',connecting:'running',sending:'running'})[j.state] || 'unknown';
    return {key,state:outcome(state,j?.success,j?.started,{ten:0.5,day:26,week:192}[period]),
      success:j?.success,latest:j?.finished||j?.started,detail:t('mon.'+period)+(j?.success?' · '+t('mon.last')+' '+ago(j.success):''),help:'jobHelp'};
  });
  const {email:e,push:p,inbox:i} = data;
  const notifications = [
    {key:'email',state:e.enabled==null?'unknown':e.failed||e.stuck?'review':!e.enabled?'paused':e.sent?'active':'quiet',
      success:e.success,detail:t('mon.mailSummary',e),help:'mailHelp',vars:e},
    {key:'push',state:p.delayed?'review':!p.devices||expired(p.success,24)?'quiet':'accepted',
      success:p.success,label:'lastPush',detail:t('mon.pushSummary',p),help:'pushHelp'},
    {key:'inbox',state:i.total?'active':'quiet',success:i.success,label:'lastInbox',
      detail:t('mon.inboxSummary',i),help:'inboxHelp'}
  ];
  return {backups,notifications,jobs};
}

function monitorTime(value) {
  if (!value || !Number.isFinite(Date.parse(value))) return t('mon.none');
  return new Intl.DateTimeFormat(LANG==='ar'?'ar-EG':'en-GB',{timeZone:'Africa/Cairo',
    day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(value));
}

async function techMonitorPage(main) {
  if (!isTech()) return;
  const owner = state.user;
  const issuesOnly = main.querySelector('[data-mon="issues"]')?.getAttribute('aria-pressed')==='true';
  main.innerHTML = `<div class="monitor">
    <header class="tc-head"><h1>${t('mon.title')}</h1><button type="button" class="btn ghost sm" disabled>${t('notes.refresh')}</button></header>
    <p class="muted small" role="status">${t('mon.refreshing')}</p>
    <div class="mon-content">${skeleton('rows',4)}</div></div>`;
  const panel = main.querySelector('.monitor');
  const current = () => panel.isConnected && state.user===owner && isTech();
  const refresh = panel.querySelector('button'), stamp = panel.querySelector('[role=status]');
  const content = panel.querySelector('.mon-content');
  refresh.onclick = () => techMonitorPage(main);
  try {
    const data = await callFunction('tech-monitor',{});
    if (!current()) return;
    const groups = monitorChecks(data);
    const rows = Object.values(groups).flat();
    const count = rows.filter(r=>monitorIssues.has(r.state)).length;
    stamp.textContent = t('mon.checked',{time:monitorTime(data.checked)});
    const row = r => {
      const attention = monitorIssues.has(r.state);
      const tone = attention?'warn':['quiet','running'].includes(r.state)?'neutral':'ok';
      const help = r.state==='unconfigured'?'linkHelp':r.state==='unknown'?'unknownHelp':r.help;
      return `<details class="mon-item mon-${tone}" ${attention?'data-issue':''}>
        <summary><span><b>${t('mon.'+r.key)}</b><small>${esc(r.detail)}</small></span>
          <span class="mon-state">${t('mon.'+r.state)}</span></summary>
        <div class="mon-details">
          ${r.latest&&r.latest!==r.success?`<div>${t('mon.latest')} · ${monitorTime(r.latest)}</div>`:''}
          <div>${r.rule && r.success ? r.rule : t('mon.'+(r.label||'last'))+' · '+monitorTime(r.success)}</div>
          <p>${esc(t('mon.'+help,r.vars))}</p>
          ${r.key==='email'?'<a href="#/emails">'+t('tabs.emails')+'</a>':''}
        </div></details>`;
    };
    content.innerHTML = `<div class="mon-filter" role="group" aria-label="${t('mon.title')}">
      <button type="button" data-mon="all">${t('mon.all')} · ${rows.length}</button>
      <button type="button" data-mon="issues">${t('mon.issues')} · ${count}</button></div>
      <p class="mon-clear" hidden>${icon('check')} ${t('mon.clear')}</p>
      ${Object.entries(groups).map(([group,items],idx)=>`<section class="card">
        <h2>${icon(['save','bell','clock'][idx])}${t('mon.'+group)}</h2>${items.map(row).join('')}</section>`).join('')}`;
    const filter = only => {
      panel.querySelectorAll('[data-mon]').forEach(b=>b.setAttribute('aria-pressed',String((b.dataset.mon==='issues')===only)));
      panel.querySelectorAll('section').forEach(section=>{
        section.hidden = only && !section.querySelector('[data-issue]');
        section.querySelectorAll('details').forEach(el=>el.hidden=only&&!el.hasAttribute('data-issue'));
      });
      panel.querySelector('.mon-clear').hidden = !only || count>0;
    };
    panel.querySelectorAll('[data-mon]').forEach(b=>b.onclick=()=>filter(b.dataset.mon==='issues'));
    filter(issuesOnly);
  } catch {
    if (!current()) return;
    stamp.textContent = t('mon.unavailable');
    refresh.textContent = t('sec.retry');
    content.replaceChildren();
  } finally { if (current()) refresh.disabled=false; }
}
