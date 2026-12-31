import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const now=Date.parse('2026-12-31T12:00:00Z');
const at=h=>new Date(now-h*36e5).toISOString();
const ctx=vm.createContext({t:k=>k,ago:()=>'',LANG:'en'});
vm.runInContext(fs.readFileSync(new URL('../public/monitor.js',import.meta.url),'utf8'),ctx);
const jobs={'nile-notify-email':{active:true,state:'succeeded',success:at(0.5)},
 'visits-open-reminder':{active:false},'doctor-week-summary':{active:true,state:'succeeded',success:at(193)}};
const data={checked:at(0),jobs,email:{enabled:true,failed:1},push:{devices:1,delayed:2},inbox:{total:0},
 daily:{state:'ok',success:at(36)},weekly:{state:'ok',success:at(192)}};
const states=group=>Array.from(ctx.monitorChecks(data)[group],r=>r.state);
assert.deepEqual(states('backups'),['ok','ok']);
data.daily.success=at(37);data.weekly.success=at(193);
assert.deepEqual(states('backups'),['late','late']);
assert.deepEqual(states('jobs'),['ok','paused','late','missing','missing','missing']);
assert.deepEqual(states('notifications'),['review','review','quiet']);
data.jobs=null;assert(states('jobs').every(s=>s==='unknown'));
console.log('Monitoring thresholds, job status and notification state checks passed.');
