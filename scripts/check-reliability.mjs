// Run with node scripts/check-reliability.mjs. No credentials, files or network services.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';

const store = new Map();
const storage = {
  getItem: key => store.get(key) ?? null,
  setItem: (key, value) => store.set(key, value),
  removeItem: key => store.delete(key),
};
const db = {};
const ctx = vm.createContext({
  HTMLInputElement: class {}, crypto: webcrypto, Event, localStorage: storage, navigator: { onLine: true },
  window: { NILE_CONFIG: {}, addEventListener() {}, dispatchEvent() {} },
  document: { documentElement: {}, getElementById: () => null, addEventListener() {} },
  supabase: { createClient: () => db }, MutationObserver: class { observe() {} },
});
const run = code => vm.runInContext(code, ctx);
for (const name of ['i18n','core','sessions','schedule','dashboard']) {
  run(readFileSync(new URL('../public/' + name + '.js', import.meta.url), 'utf8'));
}
run("toast = () => {}; state.user = {id:'first',role:'doctor'}");
let patients = [{id:1,full_name:'Example',phone:'000',condition:'Demo'}];
db.from = table => {
  assert.equal(table,'patients');
  return { select() { return this; }, order() { return this; }, range: async () => ({data:patients}) };
};
await ctx.listPatients();
assert.equal(await ctx.ensurePatient({patient_name:'Example',patient_phone:'',patient_condition:''}), 1);
patients = [];
run("state.user = {id:'second',role:'doctor'}");
assert.equal((await ctx.listPatients()).length,0);
const edit = ctx.sessionFormHtml({id:1,session_type:'Online',duration_min:null});
assert.match(edit,/name="session_type" value="Online"/);
assert.match(edit,/name="duration_min"[^>]+value=""/);

const visit = {kind:'complete',apptId:7,data:{patient_name:'Example',location:'Demo',session_type:'Online',session_date:'2026-05-01'}};
let status = 'done';
db.rpc = async () => ({error:{message:'This visit is already closed'}});
db.from = () => ({select(){return this;},eq(){return this;},maybeSingle:async()=>({data:{status,session_id:status==='done'?1:null}})});
for (const lang of ['ar','en']) {
  ctx.setLang(lang);
  for (status of ['done','cancelled']) {
    ctx.writeOutbox([visit]);
    await ctx.flushOutbox();
    assert.equal(ctx.readOutbox().length,status === 'done' ? 0 : 1);
  }
}
ctx.writeOutbox([]);
const write = storage.setItem;
storage.setItem = () => { throw new Error('full'); };
assert.throws(() => ctx.queueOutbox(visit));
storage.setItem = write;

let release;
ctx.addSession = () => new Promise(resolve => { release = resolve; });
const session = client_ref => ({kind:'session',data:{client_ref}});
ctx.queueOutbox(session('A'));
const pending = ctx.flushOutbox();
ctx.queueOutbox(session('B'));
run("state.user = {id:'third',role:'doctor'}");
ctx.queueOutbox(session('C'));
release();
await pending;
assert.equal(ctx.readOutbox()[0].data.client_ref,'C');
run("state.user = {id:'second',role:'doctor'}");
assert.equal(ctx.readOutbox().length,1);
assert.equal(ctx.readOutbox()[0].data.client_ref,'B');
console.log('Patient, edit, retry, storage and account-switch checks passed.');
