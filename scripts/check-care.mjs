// Run without a browser or remote services. The SQL suite separately checks database policies.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const context = vm.createContext({ document: { documentElement: {} }, state: { user: {} } });
for (const file of ['i18n', 'planner', 'care']) {
  vm.runInContext(readFileSync(new URL('../public/' + file + '.js', import.meta.url), 'utf8'), context);
}
const plan = { kind: 'plan', patient_id: 10, doctor_id: 'one', start_date: '2026-12-01', session_target: 3 };
const first = { id: 1, patient_id: 10, doctor_id: 'one', session_date: plan.start_date, session_time: '10:00' };
const second = { ...first, id: 2, session_date: '2026-12-04' };
const sessions = [first, second, { ...first, id: 3, doctor_id: 'two' }, { ...first, id: 4, patient_id: 11 },
  { ...first, id: 5, session_date: '2026-11-30' }, { ...first, id: 6, session_date: '2026-12-05' }];
const count = p => ({ ...context.careProgress(p, sessions, '2026-12-04') });
assert.deepEqual(count(plan), { used: 2, left: 1, percent: 67 });
assert.deepEqual(count({ ...plan, session_target: 1 }), { used: 2, left: 0, percent: 100 });
assert.deepEqual(count({ ...plan, doctor_id: 'none' }), { used: 0, left: 3, percent: 0 });

for (const lang of ['ar','en']) {
  context.setLang(lang);
  const visits = [
    { session_id: 1, status: 'done', appt_date: first.session_date },
    { status: 'cancelled', appt_date: '2026-12-02' },
    { status: 'planned', appt_date: '2026-12-07' },
  ];
  const events = context.careTimeline([first, second], visits, [{created_at:'2026-11-27'}], [{created_at:'2026-11-25'}],
    [{kind:'followup',created_at:'2026-12-03',closed_on:'2026-12-06',title:'Demo',outcome:'Outcome'}]);
  assert.equal(events.length, 8);
  assert.equal(events[0].date, '2026-12-07');
  assert.equal(events[1].detail[1], 'Outcome');
  assert.equal(events.at(-1).label, context.t('day.referral'));
  assert.equal(events.filter(e => e.date === first.session_date).length, 1);
  assert(events.every(e => !e.label.includes('care.')));
}
for (const role of ['partner', 'tech']) {
  context.state.user.role = role;
  context.patientProfile(10); // must return before opening a dialog or querying patient data
}
console.log('Package totals, date boundaries, timeline links, languages and restricted roles passed.');
