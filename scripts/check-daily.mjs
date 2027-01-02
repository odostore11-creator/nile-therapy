// Offline regression checks for the daily toolbar. No credentials, database or browser required.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const calls = [];
let row = { id: 1, patient_name: 'Example', session_date: '2026-01-01' };
const context = vm.createContext({
  state: { user: { role: 'doctor', id: 'demo' } },
  isFounder: () => context.state.user.role === 'admin',
  document: { addEventListener() {}, documentElement: {} },
  window: { addEventListener() {} },
  fmtDate: date => date,
  check: result => result.data,
  sb: { from(table) {
    const query = {
      select(fields) { calls.push([table, fields]); return this; },
      eq(key, value) { calls.push([key, value]); return this; },
      order() { return this; },
      or(filter) { calls.push(['filter', filter]); return this; },
      range(start, end) { assert.deepEqual([start, end], [0, 4]); return { data: [row] }; },
      single() { return { data: row }; },
    };
    return query;
  } },
});
for (const name of ['i18n', 'daily']) {
  vm.runInContext(readFileSync(new URL('../public/' + name + '.js', import.meta.url), 'utf8'), context);
}
for (const lang of ['en', 'ar']) {
  context.setLang(lang);
  assert(context.dailyMatch(context.dailyKey('٠١٠٠١'), '010 01'));
  assert(context.dailyMatch(context.dailyKey('احمد'), 'أَحْمَد'));
  assert(context.dailyMatch('ahmed omar', 'Omar Ahmed'));
  assert(context.dailyMatch('احمد ساره', 'سَارة أحمد'));
  assert(context.dailyMatch('+٢٠ ١٠ ١٢٣٤٥٦٧٨', '010-12345678'));
  assert(context.dailyMatch('omar', 'Omar'));
  assert(!context.dailyMatch('مريم', 'أحمد'));
  assert.equal(context.dailyActions()[0][1], context.t('portal.log'));
}
assert.equal((await context.dailyRecords('sessions', '%,*', 'demo')).length, 0);
assert.equal(calls.length, 0);
for (const table of ['sessions', 'appointments']) {
  calls.length = 0;
  const [match] = await context.dailyRecords(table, 'Example', 'demo');
  await match[2]();
  assert.equal(calls.filter(([k, v]) => k === 'doctor_id' && v === 'demo').length, 2);
  assert(!JSON.stringify(calls).includes('session_fees'));
  if (table === 'appointments') assert(calls.some(([k, v]) => k === 'status' && v === 'planned'));
}
calls.length = 0;
context.state.user.role = 'admin';
assert.equal(context.dailyActions()[0][1], context.t('sched.bookTitle'));
const [match] = await context.dailyRecords('sessions', 'Example', null);
assert(!JSON.stringify(calls).includes('session_fees'));
await match[2]();
assert(JSON.stringify(calls).includes('session_fees'));
for (const role of ['partner', 'tech']) {
  context.state.user.role = role;
  context.dailySearch([]);
}
console.log('Daily search, role, fee and bilingual matching checks passed.');
