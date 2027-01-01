'use strict';

const patientFiles = {
  list: (pid, archived) => allPages(() => sb.from('patient_documents')
    .select('id,title,mime,bytes,created_at,archived').eq('patient_id',pid).eq('archived',archived)
    .order('created_at',{ascending:false}).order('id')),
  async change(pid, doc) {
    return check(await sb.from('patient_documents').update({archived:!doc.archived})
      .eq('patient_id',pid).eq('id',doc.id).eq('archived',doc.archived).select('id').single());
  },
  async transfer(pid, action, fields) {
    const body = new FormData();
    body.set('patient',String(pid));
    body.set('action',action);
    for (const [k,v] of Object.entries(fields)) body.set(k,v);
    const {data,error} = await sb.functions.invoke('patient-documents',{body});
    if (error) throw error;
    return data;
  }
};

function patientDocuments(slot, pid, owner) {
  const founder = owner.role === 'admin';
  const valid = () => slot.isConnected && state.user === owner;
  if (!valid() || !(founder || owner.role === 'doctor')) return;
  const excel='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const types = {[excel]:'xlsx','application/pdf':'pdf','image/jpeg':'jpg','image/png':'png'};
  const size = n => n < 1048576 ? Math.ceil(n/1024)+' '+t('docs.kb') : (n/1048576).toFixed(1)+' '+t('docs.mb');
  let archived = false, busy = false;
  slot.innerHTML = `<div class="care-section"><h3>${t('docs.title')}</h3>
    <input type="file" hidden accept="application/pdf,image/png,image/jpeg,.xlsx,${excel}">
    <button class="btn sm" data-file-add>${icon('plus')} ${t('docs.add')}</button></div>
    <p class="small muted">${t('docs.help')}</p>
    <div data-file-form></div><div role="alert" class="error"></div>
    ${founder ? `<div class="file-filter"><button class="btn ghost sm">${t('docs.current')}</button>
    <button class="btn ghost sm">${t('docs.past')}</button></div>` : ''}
    <div data-file-list aria-live="polite"></div>`;
  const input = slot.querySelector('input'), form = slot.querySelector('[data-file-form]');
  const alert = slot.querySelector('[role=alert]'), list = slot.querySelector('[data-file-list]');
  const filters = slot.querySelectorAll('.file-filter button');
  function lock(on) {
    busy = on;
    slot.querySelectorAll('button,input').forEach(b => b.disabled = on);
  }
  async function run(fn) {
    if (busy || !valid()) return;
    alert.textContent = '';
    lock(true);
    try {
      if (!navigator.onLine) throw Error();
      await fn();
    } catch(e) {
      if (valid()) alert.textContent = t(!navigator.onLine ? 'docs.offline' :
        [400,413,415].includes(e.context?.status) ? 'docs.invalid' : 'docs.error');
    } finally { if (valid()) lock(false); }
  }
  async function refresh() {
    filters.forEach((b,i) => b.setAttribute('aria-pressed', Boolean(i) === archived));
    list.innerHTML = skeleton('list',2);
    let rows;
    try { rows = await patientFiles.list(pid, archived); }
    catch(e) {
      if (valid()) {
        list.innerHTML = `<button class="btn ghost sm">${t('outbox.retry')}</button>`;
        list.firstChild.onclick = () => run(refresh);
      }
      throw e;
    }
    if (!valid()) return;
    list.innerHTML = rows.map(d => `<div class="file-entry">
      <span class="file-format" dir="ltr">${types[d.mime].toUpperCase()}</span>
      <div><strong dir="auto">${esc(d.title)}</strong><div class="small muted">${fmtDate(new Date(d.created_at).toLocaleDateString('sv-SE',{timeZone:'Africa/Cairo'}))} · ${size(d.bytes)}</div></div>
      <div><button class="btn sm ghost" data-get>${t('docs.get')}</button>
      ${founder ? `<button class="btn sm ghost" data-archive>${t(archived?'docs.restore':'docs.archive')}</button>` : ''}</div></div>`).join('')
      || `<p class="muted">${t('docs.none')}</p>`;
    list.querySelectorAll('.file-entry').forEach((row,i) => {
      const doc = rows[i];
      row.querySelector('[data-get]').onclick = () => run(async () => {
        const blob = await patientFiles.transfer(pid,'download',{id:doc.id});
        if (!valid()) return;
        if (!(blob instanceof Blob) || blob.size !== doc.bytes) throw Error();
        const a = document.createElement('a');
        a.download = doc.title.replace(/[\\/:*?"<>|]/g,'_')+'.'+types[doc.mime];
        a.href = URL.createObjectURL(blob);
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      });
      if (founder) row.querySelector('[data-archive]').onclick = () => run(async () => {
        if (!await confirmAction({title:doc.title,message:t(archived?'docs.unhide':'docs.confirm'),
          confirm:t(archived?'docs.restore':'docs.archive'),danger:false}) || !valid()) return;
        await patientFiles.change(pid,doc);
        if (valid()) await refresh();
      });
    });
  }
  filters.forEach((b,i) => b.onclick = () => run(() => { archived = Boolean(i); return refresh(); }));
  slot.querySelector('[data-file-add]').onclick = () => { input.value = ''; input.click(); };
  input.onchange = () => {
    let file = input.files[0];
    if (!file || busy || !valid()) return;
    form.replaceChildren();
    alert.textContent = '';
    if (/\.xlsx$/i.test(file.name) && ['', 'application/octet-stream','application/zip'].includes(file.type))
      file = new File([file],file.name,{type:excel});
    if ((file.type===excel && !/\.xlsx$/i.test(file.name)) || !Object.hasOwn(types,file.type) || !file.size || file.size>5242880) {
      alert.textContent = t('docs.invalid'); return;
    }
    form.innerHTML = `<form><label>${t('docs.name')}<input required maxlength="100" dir="auto"></label>
      <span class="small muted"><bdi>${esc(file.name)}</bdi> · ${size(file.size)}</span>
      <div class="actions"><button type="button" class="btn ghost sm">${t('common.cancel')}</button>
      <button type="submit" class="btn sm">${t('docs.add')}</button></div></form>`;
    const title = form.querySelector('input'), save = form.querySelector('[type=submit]');
    title.value = file.name.replace(/\.[^.]+$/,'').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,100);
    title.focus();
    form.querySelector('button').onclick = () => { form.replaceChildren(); input.value=''; };
    form.firstChild.onsubmit = e => {
      e.preventDefault();
      if (!title.value.trim()) { title.value=''; title.reportValidity(); return; }
      run(async () => {
        save.textContent = t('docs.saving');
        try { await patientFiles.transfer(pid,'upload',{file,title:title.value.trim()}); }
        finally { save.textContent = t('docs.add'); }
        if (!valid()) return;
        form.replaceChildren(); input.value=''; archived=false;
        toast(t('docs.saved'));
        await refresh();
      });
    };
  };
  run(refresh);
}
