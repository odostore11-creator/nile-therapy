// Exercise the portal's Auth boundary using synthetic sessions only.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

let currentLevel = 'aal1', problem = null, submitted;
const auth = {
  mfa: {
    getAuthenticatorAssuranceLevel: async () => ({data:{currentLevel}, error:problem}),
    challengeAndVerify: async input => { submitted = input; return {error:problem}; },
  },
  updateUser: async input => { submitted = input; return {error:problem}; },
};
const ctx = vm.createContext({ sb:{auth}, t:key=>key });
vm.runInContext(readFileSync(new URL('../public/security.js',import.meta.url),'utf8'),ctx);
const app = {id:'a', status:'verified', factor_type:'totp'};
const user = {factors:[app]};
assert.equal(await ctx.needsCode({}),false);
assert.equal(await ctx.needsCode({factors:[{...app,status:'unverified'}]}),false);
assert.equal(await ctx.needsCode(user),true);
currentLevel = 'aal2';
assert.equal(await ctx.needsCode(user),false);
problem = {status:429};
assert.equal(await ctx.needsCode(user),true);
const form = {elements:{code:{value:'123456'},factor:{value:'a'}}};
await assert.rejects(ctx.verifyApp(form,[app]),/err.tooMany/);
problem = null;
for (const digits of ['123456','١٢٣٤٥٦','۱۲۳۴۵۶']) {
  form.elements.code.value = digits;
  await ctx.verifyApp(form,[app]);
  assert.equal(submitted.code,'123456');
  assert.equal(submitted.factorId,'a');
  assert.equal(form.elements.code.value,'');
}
form.elements.factor.value = 'different';
form.elements.code.value = '123456';
await assert.rejects(ctx.verifyApp(form,[app]),/sec.bad/);
for (const [error,expected] of [
  [{code:'weak_password',reasons:['pwned']}, /sec.blocked/],
  [{code:'weak_password',reasons:['length']}, /sec.weak/],
  [{code:'invalid_credentials'}, /err.pwWrong/],
  [{code:'same_password'}, /sec.unchanged/],
  [{status:429}, /err.tooMany/],
]) {
  problem = error;
  await assert.rejects(ctx.changeProtectedPassword('old','new'), expected);
}
problem = null;
await ctx.changeProtectedPassword('old','new');
assert.equal(submitted.current_password,'old');
assert.equal(submitted.password,'new');
console.log('Security preview checks passed for session levels, factors, code formats and password responses.');
