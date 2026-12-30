'use strict';
// Live alerts, checked every minute while someone is logged in (and right away when the tab comes back):
//  * Doctors: open patients they can take (their nearest doctor was full) → a notice on every page + a
//    count on "My map".
//  * Founders: patient requests nobody took within 2 hours (or outside every area) → a RED alert on every
//    page + a count on "Coverage map". The same list is under the map.
// A short pop-up (toast) appears when the number goes up. Shared helpers come from core.js / coverage.js.

const ALERT_EVERY_MS = 60 * 1000;
const alertState = { timer: 0, items: [], lastCount: null, forUser: null, visits: [], lastVisits: null };
const seenKey = () => 'nt_visits_seen_' + state.user.id;
function visitsSeenAt() {
  try { const v = localStorage.getItem(seenKey()); if (v) return v; localStorage.setItem(seenKey(), new Date().toISOString()); } catch { /* private mode */ }
  return new Date().toISOString(); // first time on this device: start from now, don't flood with old visits
}
function markVisitsSeen() {
  try { localStorage.setItem(seenKey(), new Date().toISOString()); } catch { /* fine */ }
  alertState.visits = []; alertState.lastVisits = 0;
}
async function fetchNewVisits() {
  return check(await sb.from('appointments').select('id, patient_name, appt_date, appt_time, created_by').eq('doctor_id', state.user.id)
    .eq('status', 'planned').gt('created_at', visitsSeenAt()).order('appt_date')).filter(a => a.created_by !== state.user.id);
}

async function fetchAlerts() {
  if (!state.user) return [];
  if (state.user.role === 'doctor') return check(await sb.rpc('open_requests_for_me'));
  const open = await allPages(() => sb.from('patient_requests').select('id, patient_name, reason, opened_at, status, preferred_date').eq('status', 'open').order('id'));
  return open.filter(needsFounders);
}

function drawAlerts() {
  const slot = document.getElementById('alerts');
  const doctor = state.user?.role === 'doctor', items = alertState.items, n = items.length;
  // Count bubble on the menu item.
  const navKey = doctor ? 'requests' : 'coverage';
  document.querySelectorAll(`.nav[href="#/${navKey}"] .nav-badge, .tab[href="#/${navKey}"] .nav-badge`).forEach(b => b.remove());
  if (n) document.querySelectorAll(`.nav[href="#/${navKey}"], .tab[href="#/${navKey}"]`).forEach(a => a.insertAdjacentHTML('beforeend', `<span class="nav-badge ${doctor ? '' : 'red'}">${n}</span>`));
  // Doctors: new visits booked for them (count on "My schedule"; cleared by opening it).
  document.querySelectorAll('.nav[href="#/schedule"] .nav-badge.new-visits, .tab[href="#/schedule"] .nav-badge.new-visits').forEach(b => b.remove());
  const nv = doctor ? alertState.visits.length : 0;
  if (nv) document.querySelectorAll('.nav[href="#/schedule"], .tab[href="#/schedule"]').forEach(a => a.insertAdjacentHTML('beforeend', `<span class="nav-badge new-visits">${nv}</span>`));
  syncGroupBadges();
  if (!slot) return;
  if (nv && !location.hash.startsWith('#/schedule')) {
    const v = alertState.visits;
    slot.innerHTML = `<a class="alert-bar info" href="#/schedule" role="status"><span class="alert-ico" aria-hidden="true">${icon('cal')}</span>
      <span><b>${t('alert.newVisits', { n: nv })}</b><br><span class="small">${v.slice(0, 3).map(a => `<bdi>${esc(a.patient_name)}</bdi> · ${fmtDay(a.appt_date, { weekday: 'short', day: 'numeric', month: 'short' })}`).join(' · ')}</span></span>
      <span class="btn sm">${t('alert.newVisitsBtn')}</span></a>`;
    return;
  }
  const onPage = location.hash.startsWith(`#/${navKey}`);
  if (!n || onPage) { slot.innerHTML = ''; return; }
  const names = items.slice(0, 3).map(r => `<bdi>${esc(r.patient_name)}</bdi>`).join(' · ');
  slot.innerHTML = doctor
    ? `<a class="alert-bar info" href="#/requests" role="status"><span class="alert-ico" aria-hidden="true">${icon('bell')}</span>
        <span><b>${t('alert.doctor', { n })}</b><br><span class="small">${names}${items[0]?.km != null ? ` · ${t('open.km', { km: items[0].km })}` : ''}</span></span>
        <span class="btn sm">${t('alert.doctorBtn')}</span></a>`
    : `<a class="alert-bar danger" href="#/coverage" role="alert"><span class="alert-ico" aria-hidden="true">${icon('warn')}</span>
        <span><b>${t('alert.founders', { n })}</b><br><span class="small">${names}</span></span>
        <span class="btn sm btn-red">${t('alert.foundersBtn')}</span></a>`;
}

async function refreshAlerts() {
  if (!state.user) return;
  const who = state.user.id;
  let items;
  try { items = await fetchAlerts(); } catch { return; } // offline etc.: keep what we had
  if (state.user?.id !== who) return;
  const grew = alertState.lastCount !== null && items.length > alertState.lastCount;
  alertState.items = items; alertState.lastCount = items.length;
  if (state.user.role === 'doctor') {
    if (location.hash.startsWith('#/schedule')) markVisitsSeen();
    else {
      try {
        const v = await fetchNewVisits();
        if (state.user?.id !== who) return;
        // (no toast here: the doctor gets a notification pop-up for each new visit)
        alertState.visits = v; alertState.lastVisits = v.length;
      } catch { /* keep what we had */ }
    }
  }
  drawAlerts();
  document.getElementById('daily-center')?.dispatchEvent(new Event('daily-tick'));
  if (grew) toast(state.user.role === 'doctor' ? t('alert.doctorNew') : t('alert.foundersNew'));
}

function startAlerts() {
  if (alertState.forUser === state.user?.id && alertState.timer) { drawAlerts(); return; }
  stopAlerts();
  if (!state.user) return;
  alertState.forUser = state.user.id;
  refreshAlerts();
  alertState.timer = setInterval(refreshAlerts, ALERT_EVERY_MS);
}
function stopAlerts() {
  clearInterval(alertState.timer);
  Object.assign(alertState, { timer: 0, items: [], lastCount: null, forUser: null, visits: [], lastVisits: null });
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && alertState.timer) refreshAlerts(); });

// A closed menu group shows the total of the counts inside it (red if any of them is red).
function syncGroupBadges() {
  document.querySelectorAll('.nav-group').forEach(g => {
    g.querySelector('.nav-sum .nav-badge')?.remove();
    const bs = [...g.querySelectorAll('.nav-sub .nav-badge')];
    const n = bs.reduce((a, b) => a + (parseInt(b.textContent, 10) || 0), 0);
    if (n) g.querySelector('.nav-sum').insertAdjacentHTML('beforeend', `<span class="nav-badge ${bs.some(b => b.classList.contains('red')) ? 'red' : ''} sum-badge">${n}</span>`);
  });
}
