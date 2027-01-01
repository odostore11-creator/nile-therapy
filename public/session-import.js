'use strict';

// Read only the first worksheet in the portal's two-sheet template. Never evaluate workbook code.
async function readSessionTemplate(file) {
  const reject = () => { throw Error('template'); };
  if (!/\.xlsx$/i.test(file.name) || file.size>2097152 || file.size<22) reject();
  const data=new Uint8Array(await file.arrayBuffer()), view=new DataView(data.buffer);
  const u16=p=>view.getUint16(p,true), u32=p=>view.getUint32(p,true);
  const decoder=new TextDecoder('utf-8',{fatal:true}), parts=new Map();
  let end=data.length-22;
  while(end>0 && end>data.length-65558 && u32(end)!==0x06054b50) end--;
  if (u32(end)!==0x06054b50 || u16(end+10)>100 || u32(0)!==0x04034b50) reject();
  let p=u32(end+16);
  for(let i=0;i<u16(end+10);i++){
    if(u32(p)!==0x02014b50 || (u16(p+8)&1)) reject();
    const name=decoder.decode(data.subarray(p+46,p+46+u16(p+28)));
    if(parts.has(name) || /vbaProject|macrosheet/i.test(name)) reject();
    parts.set(name,p);
    p+=46+u16(p+28)+u16(p+30)+u16(p+32);
  }
  async function xml(name) {
    const pos=parts.get(name);
    if(pos===undefined) reject();
    const h=u32(pos+42), start=h+30+u16(h+26)+u16(h+28);
    const method=u16(pos+10), size=u32(pos+24);
    if(size>4194304 || ![0,8].includes(method) || u32(h)!==0x04034b50) reject();
    let bytes=data.subarray(start,start+u32(pos+20));
    if(method===8){
      const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      const reader=stream.getReader(), out=new Uint8Array(size);
      let used=0;
      try {
        while(true){
          const {value,done}=await reader.read();
          if(done) break;
          out.set(value,used); used+=value.length;
        }
      } finally { await reader.cancel(); }
      if(used!==size) reject();
      bytes=out;
    }
    if(bytes.length!==size) reject();
    const text=decoder.decode(bytes);
    if(/<!DOCTYPE|<!ENTITY/i.test(text)) reject();
    const doc=new DOMParser().parseFromString(text,'application/xml');
    if(doc.querySelector('parsererror')) reject();
    return doc;
  }
  const book=await xml('xl/workbook.xml');
  const sheet=book.querySelector('sheet'), rels=await xml('xl/_rels/workbook.xml.rels');
  const id=sheet?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','id');
  const target=Array.from(rels.querySelectorAll('Relationship')).find(r=>r.getAttribute('Id')===id)?.getAttribute('Target');
  if(!id || !/^(\/xl\/)?worksheets\/sheet1\.xml$/.test(target) ||
    /^(1|true)$/.test(book.querySelector('workbookPr')?.getAttribute('date1904'))) reject();
  const strings=node=>Array.from(node.querySelectorAll('t'),t=>t.textContent).join('');
  const shared=parts.has('xl/sharedStrings.xml') ? Array.from((await xml('xl/sharedStrings.xml')).querySelectorAll('si'),strings) : [];
  const sheetDoc=await xml('xl/worksheets/sheet1.xml');
  if(sheetDoc.querySelector('f, mergeCell') || sheetDoc.querySelectorAll('c').length>12000) reject();
  const rows=[];
  let previous=0;
  for(const row of sheetDoc.querySelectorAll('sheetData > row')){
    const n=Number(row.getAttribute('r')), values=Array(11).fill('');
    if(!Number.isSafeInteger(n) || n<=previous) reject();
    previous=n;
    const seen=new Set();
    for(const cell of row.children){
      if(cell.localName!=='c') continue;
      const ref=cell.getAttribute('r'), type=cell.getAttribute('t')||'n';
      let v=cell.querySelector('v')?.textContent||'';
      if(type==='inlineStr') v=strings(cell);
      if(type==='s') v=shared[Number(v)];
      if(v===undefined || !['n','s','inlineStr','str','d'].includes(type)) reject();
      if(!v.trim()) continue;
      if(!/^[A-K]\d+$/.test(ref) || Number(ref.slice(1))!==n || seen.has(ref)) reject();
      seen.add(ref);
      values[ref.charCodeAt(0)-65]=v.trim();
    }
    if(values.some(Boolean)) {
      if(row.getAttribute('hidden')==='1') reject();
      rows.push({n,values});
    }
  }
  const header=rows.shift();
  if(header?.n!==1 || !['en','ar'].some(l=>header.values.join('|')===STRINGS[l]['batch.headers']) ||
    !rows.length || rows.length>200) reject();
  return rows;
}

function inspectSessionRows(rows,patients,staff){
  const headers=t('batch.headers').split('|'), seen=new Set();
  const numeric=s=>s.replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632));
  for(const row of rows){
    const [name,doctor,day,hour,kind,location,minutes,price,commission,notes,id]=row.values;
    const matches=patients.filter(p=>nameKey(p.full_name)===nameKey(name) && (!id || String(p.id)===numeric(id)));
    const doctors=staff.filter(d=>d.active && doctor && (nameKey(d.full_name)===nameKey(doctor) || nameKey(d.username)===nameKey(doctor)));
    const errors=[];
    if(matches.length!==1) errors.push(t('batch.person'));
    if(doctors.length!==1) errors.push(t('batch.doctor'));
    let date=numeric(day), time=numeric(hour);
    if(/^\d{4,5}$/.test(date)) date=new Date((Number(date)-25569)*86400000).toISOString().slice(0,10);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0,10)!==date || date>today() || date<'1900-01-01') errors.push(headers[2]);
    if(/^0(?:\.\d+)?$/.test(time)){
      const m=Number(time)*1440;
      if(Math.abs(m-Math.round(m))<0.00001) time=String(Math.floor(Math.round(m)/60)).padStart(2,'0')+':'+String(Math.round(m)%60).padStart(2,'0');
    }
    if(/^\d:\d\d$/.test(time)) time='0'+time;
    if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) errors.push(headers[3]);
    const type=TYPE_ORDER.find(k=>['ar','en'].some(l=>nameKey(STRINGS[l]['type.'+k])===nameKey(kind)));
    if(!type) errors.push(headers[4]);
    if(!location || location.length>200) errors.push(headers[5]);
    if(!/^\d+$/.test(numeric(minutes)) || +numeric(minutes)<1 || +numeric(minutes)>600) errors.push(headers[6]);
    for(const [i,f] of [price,commission].entries()) if(f && (!/^\d+$/.test(numeric(f)) || +numeric(f)>1000000)) errors.push(headers[i+7]);
    if(notes.length>2000) errors.push(headers[9]);
    row.values[2]=date; row.values[3]=time;
    row.errors=errors;
    if(errors.length) continue;
    const pat=matches[0], doc=doctors[0];
    const key=[pat.id,doc.id,date,time].join('/');
    if(seen.has(key)) errors.push(t('batch.same'));
    seen.add(key);
    row.entry={doctor_id:doc.id,doctor_name:doc.full_name,patient_id:pat.id,patient_name:pat.full_name,
      session_date:date,session_time:time,session_type:type,location,duration_min:+numeric(minutes),
      price:price?+numeric(price):null,commission:commission?+numeric(commission):null,notes,client_ref:newRef()};
  }
}

function openSessionImport(refresh) {
  if(!isFounder()) return;
  const owner=state.user, headers=t('batch.headers').split('|');
  const help=[t('batch.guide1'),t('batch.guide2'),t('batch.guide3'),t('batch.guide4')];
  modal(`<div class="batch-box">
    <div class="batch-line"><h2>${t('batch.title')}</h2><button class="btn ghost sm" data-close>${t('common.close')}</button></div>
    <p>${t('batch.intro')}</p>
    <details><summary>${t('batch.guide')}</summary>${help.map(line=>'<p>'+line+'</p>').join('')}</details>
    <div class="batch-line"><button class="btn ghost" data-template>${t('batch.download')}</button>
      <input type="file" hidden accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet">
      <button class="btn" data-pick>${t('batch.pick')}</button></div>
    <div role="status"></div><div data-review></div>
    <div class="batch-footer" hidden><button class="btn" data-save></button></div>
  </div>`, (dialog,close)=>{
    const q=s=>dialog.querySelector(s), status=q('[role=status]'), review=q('[data-review]');
    const input=q('input'), save=q('[data-save]'), footer=q('.batch-footer');
    let busy=false, rows=[];
    const current=()=>dialog.isConnected && state.user===owner && isFounder();
    dialog.guardClose=done=>{if(!busy) done();};
    function lock(on){
      busy=on;
      dialog.querySelectorAll('button,input').forEach(el=>el.disabled=on);
    }
    function counts(){
      const n=rows.filter(r=>r.selected).length;
      save.textContent=t('batch.confirm',{n});
      save.disabled=!n;
      status.textContent=t('batch.summary',{n,bad:rows.length-n});
    }
    function draw(){
      review.innerHTML='<p class="muted small">'+t('batch.review')+'</p>'+rows.map((r,i)=>{
        const a=r.entry, label=t('batch.row',{n:r.n}), ok=!r.errors.length;
        const values=a?[a.patient_name,a.doctor_name,a.session_date,a.session_time,t('type.'+a.session_type),a.location,a.duration_min,a.price,a.commission,a.notes,a.patient_id]:r.values;
        return `<div class="batch-item">
          <label>${ok?'<input type="checkbox" data-index="'+i+'" '+(r.selected?'checked':'')+'>':''}
          <strong>${label}</strong><span class="${ok?'muted':'error'}">${esc(ok?t('batch.ready'):r.errors.join(' · '))}</span></label>
          <div><bdi>${esc(values[0])}</bdi> · <bdi>${esc(values[1])}</bdi></div>
          <details><summary><bdi dir="ltr">${esc(values[2])} &nbsp; ${esc(values[3])}</bdi> · ${esc(values[4])}</summary>
          ${values.map((v,j)=>j<5||v==null||v===''?'':'<div>'+headers[j]+' · <bdi>'+esc(String(v))+'</bdi></div>').join('')}</details></div>`;
      }).join('');
      review.querySelectorAll('[data-index]').forEach(box=>box.onchange=()=>{rows[+box.dataset.index].selected=box.checked;counts();});
      footer.hidden=false;
      counts();
    }
    async function verify(group,commit){
      if(!current() || !navigator.onLine) throw Error();
      const result=check(await sb.rpc('import_sessions',{entries:group.map(r=>r.entry),commit_batch:commit}));
      if(!Array.isArray(result?.duplicates)) throw Error();
      for(const pos of result.duplicates){
        group[pos-1].errors.push(t('batch.repeat'));
        group[pos-1].selected=false;
      }
      return result.saved;
    }
    q('[data-template]').onclick=()=>{
      if(!current()) return;
      try {excelExport.template(headers,TYPE_ORDER.map(k=>t('type.'+k)),[t('batch.intro'),...help]);}
      catch {status.textContent=t('excel.error');}
    };
    q('[data-pick]').onclick=()=>{input.value='';input.click();};
    input.onchange=async()=>{
      const file=input.files[0];
      if(!file || busy || !current()) return;
      lock(true); review.replaceChildren(); footer.hidden=true; rows=[];
      status.textContent=t('batch.busy');
      let parsed=false;
      try {
        rows=await readSessionTemplate(file);
        parsed=true;
        if(!current() || !navigator.onLine) throw Error();
        inspectSessionRows(rows,...await Promise.all([listPatients(true),listTreaters()]));
        const group=rows.filter(r=>r.entry && !r.errors.length);
        group.forEach(r=>r.selected=true);
        if(group.length) await verify(group,false);
        if(current()) draw();
      } catch {status.textContent=t(parsed?'batch.err':'batch.bad');}
      finally {lock(false);if(!footer.hidden) counts();}
    };
    save.onclick=async()=>{
      const selected=rows.filter(r=>r.selected && !r.errors.length);
      if(busy || !selected.length || !current()) return;
      lock(true); status.textContent=t('batch.busy');
      try {
        const saved=await verify(selected,true);
        if(!current()) return;
        if(saved===selected.length){
          close();toast(t('batch.done',{n:saved}));refresh();
        } else if(selected.some(r=>r.errors.length)) draw();
        else throw Error();
      } catch {
        footer.hidden=true;review.replaceChildren();status.textContent=t('batch.err');
      } finally {lock(false);if(!footer.hidden) counts();}
    };
  });
}
