'use strict';
// Files stay in memory until uploaded. Only the opaque key can enter the offline queue.
const sessionBucket='session-files';
const uploadRule=async args=>{
  const result=check(await sb.rpc('session_upload_rule',args||{}));
  if(typeof result!=='boolean')throw Error(t('capture.retry'));
  return result;
};
function captureFields(type){
  return `<div class="session-capture">
    ${type==='Online'?'':`<div class="field"><button type="button" data-gps class="btn ghost">${icon('pin')} ${t('form.useHere')}</button>
    <small class="muted" data-position role="status">${t('capture.need')}</small></div>`}
    <div class="field"><label>${t('capture.file')} <span class="muted small" data-policy>…</span></label>
    <div class="row"><button type="button" class="btn ghost sm" data-pick-file>${icon('plus')} ${t('capture.choose')}</button>
    <button type="button" class="link" hidden data-clear-file>${t('capture.remove')}</button></div>
    <input type="file" hidden accept="image/jpeg,image/png,image/webp,application/pdf" aria-label="${t('capture.file')}">
    <small class="muted">${t('capture.formats')}</small><small data-name dir="auto" role="status"></small>
    <img hidden alt="${t('capture.preview')}"></div></div>`;
}
function wireCapture(form){
  const box=form.querySelector('.session-capture');
  if(!box)return;
  const q=s=>box.querySelector(s),gps=q('[data-gps]'),owner=state.user.id;
  const input=q('input'),picture=q('img'),remove=q('[data-clear-file]'),pick=q('[data-pick-file]');
  let point='',generation=0,uploaded=null,file=null,validating=false,required;
  const current=()=>state.user?.id===owner&&form.isConnected;
  const policy=v=>{required=v;q('[data-policy]').textContent=t(v?'capture.required':'form.optional')};
  const cache='nt_session_upload_rule_'+owner;
  try{
    const last=localStorage.getItem(cache);
    if(last==='true'||last==='false')policy(last==='true');
  }catch{ /* offline setting not cached */ }
  let request=0;
  const refresh=async()=>{
    const turn=++request;
    try{
      const next=await uploadRule();
      if(turn!==request||!current())return;
      policy(next);
      try{localStorage.setItem(cache,String(next))}catch{ /* server still enforces the rule */ }
    }catch{if(required===undefined)q('[data-policy]').textContent=t('capture.retry')}
  };
  refresh();
  if(gps)gps.onclick=()=>{
    const n=++generation, hint=q('[data-position]');
    point='';gps.disabled=true;hint.textContent=t('form.locating');
    const fail=e=>{if(n!==generation)return;gps.disabled=false;hint.textContent=t(e?.code===1?'form.locDenied':'form.locFailed')};
    if(!navigator.geolocation)return fail();
    navigator.geolocation.getCurrentPosition(({coords})=>{
      if(n!==generation||!current())return;
      const {latitude:y,longitude:x}=coords;
      if(!(Math.abs(y)<=90&&Math.abs(x)<=180))return fail();
      point='https://www.google.com/maps?q='+y.toFixed(6)+','+x.toFixed(6);
      gps.disabled=false;hint.textContent='✓ '+t('form.located');
    },fail,{maximumAge:0,enableHighAccuracy:true,timeout:15000});
  };
  function clear(){
    file=uploaded=null;input.value='';picture.hidden=remove.hidden=true;
    picture.removeAttribute('src');q('[data-name]').textContent='';validating=false;
  }
  pick.onclick=()=>input.click();remove.onclick=clear;
  input.onchange=async()=>{
    const selected=input.files[0];if(!selected)return;
    clear();file=selected;validating=true;remove.hidden=false;
    try{
      if(!file.size||file.size>5242880)throw Error();
      const bytes=new Uint8Array(await selected.slice(0,12).arrayBuffer());
      if(file!==selected)return;
      const prefix=String.fromCharCode(...bytes);
      const ext=prefix.startsWith('%PDF-')?'pdf':prefix.startsWith('\xff\xd8\xff')?'jpg':
        prefix.startsWith('\x89PNG\r\n\x1a\n')?'png':prefix.startsWith('RIFF')&&prefix.slice(8)==='WEBP'?'webp':'';
      if(!ext||selected.type!==({pdf:'application/pdf',jpg:'image/jpeg',png:'image/png',webp:'image/webp'})[ext])throw Error();
      if(ext!=='pdf'){
        const src=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=reject;r.readAsDataURL(selected)});
        if(file!==selected)return;
        picture.src=src;await picture.decode();if(file!==selected)return;picture.hidden=false;
      }
      q('[data-name]').textContent=file.name;
      input.dataset.ext=ext;
    }catch{if(file===selected){clear();q('[data-name]').textContent=t('capture.invalid')}}
    finally{if(file===selected)validating=false}
  };
  form.addEventListener('reset',()=>{
    generation++;point='';clear();
    if(gps){gps.disabled=false;q('[data-position]').textContent=t('capture.need')}
    refresh();
  });
  form.capture=async b=>{
    if(!current())throw Error(t('err.login'));
    if(gps&&!point)throw Error(t('capture.need'));
    b.location_url=point;
    sessionPayload(b);checkFees(b);
    if(validating)throw Error(t('common.loading'));
    const selected=file;
    gps?.setAttribute('disabled','');pick.disabled=remove.disabled=true;
    try{
      if(navigator.onLine)await refresh();
      if(required===undefined&&!selected)throw Error(t('capture.retry'));
      if(!current())throw Error(t('err.login'));
      if(required&&!selected)throw Error(t('capture.missing'));
      if(selected&&!uploaded){
        const key=owner+'/'+newRef()+'.'+input.dataset.ext;
        const {error}=await sb.storage.from(sessionBucket).upload(key,selected,{upsert:false,contentType:selected.type,cacheControl:'0'});
        if(error||!current()||file!==selected)throw Error(t('capture.failed'));
        uploaded=key;
      }
      b.attachment=uploaded;
    }finally{if(gps)gps.disabled=false;pick.disabled=remove.disabled=false}
  };
}
async function savedAttachment(form,id){
  const owner=state.user.id;
  const slot=form.querySelector('[data-saved-file]');
  if(!slot)return;
  try{
    const row=check(await sb.from('session_attachments').select('object_key').eq('session_id',id).maybeSingle());
    if(!row||owner!==state.user?.id||!slot.isConnected)return;
    slot.innerHTML=`<button type="button" class="btn ghost sm">${t('capture.download')}</button>`;
    slot.firstChild.onclick=async()=>{
      try{
        if(state.user?.id!==owner)return;
        const file=check(await sb.storage.from(sessionBucket).download(row.object_key));
        if(state.user?.id!==owner)return;
        const a=document.createElement('a');a.download='session-'+id+'.'+row.object_key.split('.').pop();
        a.href=URL.createObjectURL(file);a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
      }catch{toast(t('capture.retry'))}
    };
  }catch{slot.textContent=t('capture.retry')}
}
async function sessionRulePanel(slot){
  if(!isTech())return;
  const owner=state.user;
  const current=()=>slot.isConnected&&state.user===owner&&isTech();
  try{
    let value=await uploadRule();if(!current())return;
    slot.innerHTML=`<label class="capture-toggle"><span>${t('capture.switch')}<small class="muted">${t('capture.explain')}</small></span><input type="checkbox" role="switch"></label>`;
    const input=slot.querySelector('input');input.checked=value;
    input.onchange=async()=>{
      if(!current())return;
      input.disabled=true;
      try{value=await uploadRule({wanted:input.checked,previous:value});if(current())toast(t('capture.saved'))}
      catch{if(current()){toast(t('capture.retry'));sessionRulePanel(slot)}}
      finally{input.checked=value;input.disabled=false}
    };
  }catch{slot.innerHTML=`<button class="link">${t('capture.retry')}</button>`;slot.firstChild.onclick=()=>sessionRulePanel(slot)}
}
