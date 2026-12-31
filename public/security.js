'use strict';
// Keep the session behind the code screen until the verified factor is satisfied.
// The optional_mfa migration also checks the caller on protected server requests.
let signInStep = null;
let passwordWarning = false;
const verifiedApps = user => (user.factors || []).filter(f => f.status === 'verified' && f.factor_type === 'totp');
const securityButton = (action, text, primary = false) =>
  `<button type="button" class="btn ${primary ? '' : 'ghost'}" data-sec="${action}">${esc(text)}</button>`;
const securityError = () => '<div class="error" role="alert"></div>';
const securityHelp = () => `<details><summary>${t('sec.lost')}</summary><p class="small">${t('sec.help')}</p></details>`;
function codeFields(apps, label = t('sec.verify')) {
  return `${apps.length > 1 ? '<div class="field"><label for="sec-factor">' + t('sec.choose') +
    '</label><select id="sec-factor" name="factor">' + apps.map((a,i) =>
      `<option value="${esc(a.id)}">${esc(a.friendly_name || t('sec.device') + ' ' + (i+1))}</option>`).join('') + '</select></div>' : ''}
    <div class="field"><label for="sec-code">${t('sec.code')}</label>
    <input id="sec-code" name="code" type="text" dir="ltr" inputmode="numeric" autocomplete="one-time-code" required maxlength="6" placeholder="000000"></div>
    ${securityError()}<button class="btn block" type="submit">${esc(label)}</button>`;
}
function authFailure(error) {
  if (/429|rate_limit|too_many/.test(String(error?.status) + error?.code)) return Error(t('err.tooMany'));
  if (/verification_failed|challenge_expired|invalid_code/.test(error?.code)) return Error(t('sec.bad'));
  return Error(t('sec.error'));
}
async function verifyApp(form, apps) {
  const code = form.elements.code.value.trim().replace(/[٠-٩۰-۹]/g, d => String(d.charCodeAt(0) & 15));
  const id = form.elements.factor?.value || apps[0].id;
  if (!/^[0-9]{6}$/.test(code) || !apps.some(f => f.id === id)) throw Error(t('sec.bad'));
  form.elements.code.value = '';
  const { error } = await sb.auth.mfa.challengeAndVerify({ factorId: id, code });
  if (error) throw authFailure(error);
}
async function needsCode(user) {
  const apps = verifiedApps(user);
  if (!apps.length && !(user.factors || []).some(f => f.status === 'verified')) return false;
  const { data, error } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
  if (!error && data?.currentLevel === 'aal2') return false;
  signInStep = { id: user.id, apps: error ? [] : apps };
  return true;
}
function renderCodeStep(form) {
  const step = signInStep;
  form.classList.add('sec-panel');
  form.innerHTML = `<h2>${t('sec.auth')}</h2><p class="muted">${t(step.apps.length ? 'sec.fresh' : 'sec.error')}</p>
    ${step.apps.length ? codeFields(step.apps) : securityError() + '<button class="btn block">' + t('sec.retry') + '</button>'}
    ${securityHelp()}${securityButton('exit',t('sec.exit'))}`;
  form.querySelector('input')?.focus({preventScroll:true});
  form.querySelector('[data-sec=exit]').onclick = async () => {
    if (form.dataset.busy) return;
    const {error} = await sb.auth.signOut({scope:'local'});
    if (error) { form.querySelector('.error').textContent = t('sec.error'); return; }
    signInStep = null; passwordWarning = false; render();
  };
  onSubmit(form, async () => {
    form.dataset.busy = '1';
    try {
      if (step.apps.length) await verifyApp(form, step.apps);
      if (signInStep !== step || !form.isConnected) return;
      const user = await loadMe();
      if (user?.id === step.id) { signInStep = null; state.user = user; render(); if (passwordWarning) toast(t('sec.advice')); }
      else if (signInStep !== step) render();
      else throw Error(t('sec.error'));
    } finally { delete form.dataset.busy; }
  });
}
async function changeProtectedPassword(current, password) {
  if (password === current) throw Error(t('sec.unchanged'));
  // Requires Supabase Auth's current-password check and leaked-password protection.
  // Signing in again here would replace an already verified MFA session with AAL1.
  const { error } = await sb.auth.updateUser({ current_password: current, password });
  if (!error) { passwordWarning = false; return; }
  if (error.code === 'weak_password') {
    const reasons = error.reasons || error.weak_password?.reasons || [];
    throw Error(t(reasons.includes('pwned') ? 'sec.blocked' : 'sec.weak'));
  }
  if (error.code === 'same_password') throw Error(t('sec.unchanged'));
  if (/invalid_credentials|current_password/.test(error.code)) throw Error(t('err.pwWrong'));
  throw authFailure(error);
}

// Only the pending enrollment created in this dialog can be discarded on close.
function securityModal() {
  const owner = state.user;
  let pending = null;
  const discard = async () => {
    const factorId = pending;
    pending = null;
    if (factorId && owner === state.user) {
      try {
        const { data } = await sb.auth.getUser();
        if (owner === state.user && data?.user?.id === owner.id &&
          data.user.factors?.some(f => f.id === factorId && f.status === 'unverified')) {
          await sb.auth.mfa.unenroll({factorId});
        }
      } catch { /* An unverified factor cannot require a code. */ }
    }
  };
  modal(`<h2>${t('sec.title')}</h2><div class="sec-panel"><p>${t('sec.busy')}</p></div>`, (m, close) => {
    const box = m.querySelector('.sec-panel');
    const here = () => m.isConnected && owner === state.user;
    let busy = false;
    m.guardClose = finish => { if (!busy) finish(); };
    function show(title, contents) {
      m.querySelector('h2').textContent = title;
      box.innerHTML = contents;
      m.scrollTop = 0;
      box.querySelector('input,button')?.focus({preventScroll:true});
    }
    async function run(task) {
      if (busy || !here()) return;
      busy = true;
      box.setAttribute('aria-busy','true');
      try { await task(); }
      catch (err) {
        if (here()) box.querySelector('.error').textContent = err.message || t('sec.error');
      } finally { busy = false; box.removeAttribute('aria-busy'); }
    }
    const cancel = `<button type="button" class="btn ghost" data-close>${t('common.cancel')}</button>`;
    async function refresh() {
      const { data, error } = await sb.auth.getUser().catch(() => ({error:true}));
      if (!here()) return;
      if (error || data?.user?.id !== owner.id) {
        show(t('sec.title'), `<p class="error" role="alert">${t('sec.error')}</p>${securityButton('retry',t('sec.retry'))}${cancel}`);
        box.querySelector('[data-sec=retry]').onclick = () => run(refresh);
        return;
      }
      const apps = verifiedApps(data.user);
      show(t('sec.title'), `<section class="sec-card">
        <div class="sec-line"><h3>${t('sec.auth')}</h3><span class="pill">${t(apps.length ? 'sec.on' : 'sec.off')}</span></div>
        <p class="small muted">${t(apps.length ? 'sec.recover' : 'sec.intro')}</p>
        ${apps.map((a,i) => `<div class="sec-line"><bdi>${esc(a.friendly_name || t('sec.device') + ' ' + (i+1))}</bdi>
          ${securityButton('remove'+i,t('sec.remove'))}</div>`).join('')}
        ${apps.length < 2 ? securityButton('add',t(apps.length ? 'sec.backup' : 'sec.setup'),true) : ''}</section>
        ${passwordWarning ? '<p role="alert">' + t('sec.advice') + '</p>' : ''}
        ${securityButton('pw',t('me.password'))}${securityHelp()}${securityError()}
        <button class="btn ghost" data-close>${t('common.done')}</button>`);
      box.querySelector('[data-sec=pw]').onclick = () => { close(); passwordModal(); };
      const add = box.querySelector('[data-sec=add]');
      if (add) add.onclick = () => {
        show(t('sec.setup'), `<p>${t('sec.warn')}</p><p class="small muted">${t('sec.safe')}</p>
          ${securityError()}${securityButton('start',t('sec.start'),true)}${cancel}`);
        box.querySelector('[data-sec=start]').onclick = () => run(async () => {
          const name = 'Nile · ' + newRef().slice(-5).toUpperCase();
          const {data:enrolled,error} = await sb.auth.mfa.enroll({factorType:'totp',issuer:'Nile Therapy',friendlyName:name});
          if (error) throw authFailure(error);
          pending = enrolled.id;
          if (!here()) return discard();
          show(t('sec.setup'), `<p class="small">${t('sec.scan')}</p>
            <img class="sec-qr" alt="${esc(t('sec.setup'))}" src="${esc(enrolled.totp.qr_code)}">
            <bdi>${esc(name)}</bdi>
            <details><summary>${t('sec.manual')}</summary><code dir="ltr">${esc(enrolled.totp.secret)}</code>
            <p class="small muted">${t('sec.private')}</p></details><form>${codeFields([enrolled])}</form>${cancel}`);
          const form = box.querySelector('form');
          onSubmit(form, () => run(async () => {
            const id = enrolled.id;
            pending = null; // Never remove a possibly verified factor after a lost response.
            try { await verifyApp(form,[enrolled]); }
            catch (e) {
              if (e.message === t('sec.bad')) pending = id;
              else { await refresh(); if (here()) box.querySelector('.error').textContent = t('sec.error'); return; }
              throw e;
            }
            if (here()) { toast(t('sec.done')); await refresh(); }
          }));
        });
      };
      apps.forEach((a,i) => {
        box.querySelector('[data-sec=remove'+i+']').onclick = () => {
          const last = apps.length === 1;
          const keep = last ? [a] : apps.filter(x => x.id !== a.id);
          show(t(last ? 'sec.disable' : 'sec.remove'), `<bdi>${esc(a.friendly_name || t('sec.device'))}</bdi>
            <p>${t(last ? 'sec.last' : 'sec.confirm')}</p>${last ? '<p>'+t('sec.fresh')+'</p>' : ''}
            <form>${codeFields(keep,t('sec.remove'))}</form>${cancel}`);
          const form = box.querySelector('form');
          onSubmit(form, () => run(async () => {
            await verifyApp(form,keep);
            if (!here()) return;
            const {error} = await sb.auth.mfa.unenroll({factorId:a.id});
            if (error) throw authFailure(error);
            await sb.auth.refreshSession();
            if (here()) { toast(t('sec.removed')); await refresh(); }
          }));
        };
      });
    }
    run(refresh);
  }, {onClose:discard});
}
