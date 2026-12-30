// Synthetic scheduling invariants. Run from the portal checkout with Node.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const ctx = vm.createContext({ document: { documentElement: {} } });
for (const file of ['i18n', 'schedule', 'coverage', 'planner']) {
  vm.runInContext(readFileSync(new URL('../public/' + file + '.js', import.meta.url), 'utf8'), ctx, { filename: file + '.js' });
}
const { slotIssue, seriesDates, planningStops, assignmentFit, stageLabel } = ctx;
const rule = { doctor_id:'one', hours: Array(7).fill(['09:00','17:00']), travel_min:20,
  leave_ranges:[['2027-01-05','2027-01-06']] };
rule.hours[5] = null;
const day = '2027-01-02', visit = { doctor_id:'one', id:1, appt_date:day, appt_time:'11:00',
  location_url:'https://maps.google.com/?q=30.003,31.25', duration_min:60 };
const check = (time, length=45) => slotIssue(rule,day,time,length,[visit]);
assert.equal(check('08:59'),'outside');
assert.equal(check('09:00'),'');
assert.equal(check('09:40',60),'');
assert.equal(check('09:41',60),'travel');
assert.equal(check('10:30',60),'overlap');
assert.equal(check('10:00',180),'overlap');
assert.equal(check('12:19'),'travel');
assert.equal(check('12:20'),'');
assert.equal(check('16:15'),'');
assert.equal(check('16:16'),'outside');
assert.equal(check(null),'');
assert.equal(slotIssue(null,day,'23:30',60,[]),'outside');
assert.equal(slotIssue(rule,day,null,45,Array(5).fill(visit)),'full');
assert.equal(slotIssue(rule,'2027-01-08',null,45,[]),'off');
for (const d of rule.leave_ranges[0]) assert.equal(slotIssue(rule,d,null,45,[]),'leave');
assert.equal(planningStops([{ ...visit, status:'done', session_id:2 }, { status:'cancelled' }],
  [{id:2},{id:3,session_date:day}]).length,2);
assert.deepEqual([...seriesDates('2026-12-30',[3,6],1,4)],['2026-12-30','2027-01-02','2027-01-06','2027-01-09']);
assert.deepEqual([...seriesDates('2026-12-30',[3,6],2,3)],['2026-12-30','2027-01-09','2027-01-13']);
assert.equal(seriesDates('2026-12-30',[0],1,52).length,52);
for(const count of [1,53,2.5]) assert.equal(seriesDates(day,[6],1,count).length,0);
const request = {preferred_date:day,preferred_time:'12:05',lat:30,lng:31.25};
const fit = assignmentFit(request,'one',[visit],[rule]);
assert.equal(fit.issue,'travel');
assert.equal(fit.leg,0.3);
assert.equal(assignmentFit({...request,lat:null},'one',[visit],[rule]).leg,null);
assert.equal(assignmentFit(request,'one',[visit],null).issue,'failed');
for (const lang of ['en','ar']) {
  vm.runInContext('LANG = "' + lang + '"',ctx);
  assert.equal(stageLabel({status:'cancelled',visit_stage:'no_show'}),ctx.t('plan.no_show'));
  assert.equal(stageLabel({status:'done',visit_stage:'arrived'}),ctx.t('sched.status.done'));
  for (const stage of ['confirmed','en_route','arrived']) {
    assert.equal(stageLabel({status:'planned',visit_stage:stage}),ctx.t('plan.'+stage));
  }
}
console.log('Planning checks passed for dates, overlap, buffers, leave, capacity, route distance and visit states.');
