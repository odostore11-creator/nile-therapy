'use strict';
// Planning overrides do not alter the polygons used by automatic booking.
const zoneLabel=z=>[z.code,z.name].filter(Boolean).join(' · ');
const zoneMatch=(z,term)=>dailyMatch(term,z.code,z.name,z.region,z.areas,...z.team.map(p=>p.name));
async function doctorZones(slot,doctor){
  const owner=state.user;
  if(!isFounder()||!slot)return;
  try{
    const zones=await callRpc('zone_planning',{});
    if(!slot.isConnected||state.user!==owner)return;
    const previous=zones.filter(z=>z.team.some(d=>d.id===doctor.id)).map(z=>z.code);
    slot.innerHTML=`<h3>${t('z.title')}</h3><p dir="auto">${esc(previous.join(' · ')||t('z.none'))}</p>
      <button class="btn ghost sm" data-manage>${t('z.manage')}</button>`;
    slot.querySelector('button').onclick=()=>modal(`${dailyTitle('z.manage')}<h3 dir="auto">${esc(doctor.full_name)}</h3>
      <p class="muted small">${t('z.hint')}</p><input type="search" aria-label="${t('z.search')}" placeholder="${t('z.search')}">
      <div class="zone-options">${zones.map((z,i)=>`<label><input type="checkbox" value="${i}" ${previous.includes(z.code)?'checked':''}><bdi>${esc(zoneLabel(z))}</bdi></label>`).join('')}</div>
      <button class="btn block" data-confirm>${t('common.save')}</button>`,(m,close)=>{
        m.classList.add('work-modal');
        const boxes=[...m.querySelectorAll('input[type=checkbox]')];
        m.querySelector('input').oninput=e=>boxes.forEach((b,i)=>b.parentElement.hidden=!zoneMatch(zones[i],dailyKey(e.target.value)));
        m.querySelector('[data-confirm]').onclick=async e=>{
          const btn=e.currentTarget;
          if(owner!==state.user||!isFounder())return;
          btn.disabled=true;
          try{
            await callRpc('assign_clinical_zones',{person:doctor.id,previous,codes:boxes.filter(b=>b.checked).map(b=>zones[b.value].code)});
            close(); if(owner===state.user){toast(t('z.saved'));doctorZones(slot,doctor);}
          }catch{toast(t('z.error'));btn.disabled=false;}
        };
      });
  }catch{slot.innerHTML=`<button class="link">${t('z.error')}</button>`;slot.firstChild.onclick=()=>doctorZones(slot,doctor);}
}

async function showZones(map,box){
  const owner=state.user;
  if(!isFounder())return;
  let zones;
  try{zones=await callRpc('zone_planning',{});}
  catch{box.innerHTML=`<button class="link">${t('z.error')}</button>`;box.firstChild.onclick=()=>showZones(map,box);return;}
  if(!box.isConnected||owner!==state.user)return;
  const layer=map&&L.layerGroup().addTo(map), shapes=new Map();
  if(map){
    map.createPane('golden');map.getPane('golden').style.zIndex=390;
    L.control.layers(null,{[t('z.title')]:layer},{collapsed:false}).addTo(map);
  }
  function paint(z){
    if(!map||!z.shape?.length)return;
    if(shapes.has(z.code))layer.removeLayer(shapes.get(z.code));
    const shape=L.geoJSON({type:'MultiPolygon',coordinates:z.shape},{pane:'golden',style:{color:'#a87900',weight:2,fillColor:'#e0b84c',fillOpacity:0.28}});
    shape.bindTooltip(`<b style="color:#714e00">${esc(z.code)}</b>`,{permanent:true,direction:'center',interactive:true});
    shape.on('click',()=>{if(!map.getContainer().classList.contains('drawing'))select(z);});
    shapes.set(z.code,shape.addTo(layer));
  }
  box.innerHTML=`<h2 class="card-title">${t('z.title')}</h2><input type="search" aria-label="${t('z.search')}" placeholder="${t('z.search')}">
    <div class="zone-choices">${zones.map(z=>`<button class="btn ghost sm" data-zone="${esc(z.code)}" aria-pressed="false">${esc(z.code)}</button>`).join('')}</div><section data-zone-info></section>`;
  const buttons=[...box.querySelectorAll('[data-zone]')],info=box.querySelector('[data-zone-info]');
  box.querySelector('input').oninput=e=>buttons.forEach((b,i)=>b.hidden=!zoneMatch(zones[i],dailyKey(e.target.value)));
  buttons.forEach((b,i)=>b.onclick=()=>select(zones[i]));
  zones.forEach(paint);
  function select(z){
    if(!isFounder()||state.user!==owner)return;
    buttons.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.zone===z.code)));
    shapes.forEach((s,key)=>s.setStyle({weight:key===z.code?4:2,fillOpacity:key===z.code?0.48:0.18}));
    const s=shapes.get(z.code);
    if(s&&s.getBounds().isValid()){
      if(!map.hasLayer(layer))layer.addTo(map);
      map.fitBounds(s.getBounds(),{padding:[16,16],maxZoom:16,animate:false});
    }
    info.innerHTML=`<h3 dir="auto">${esc(zoneLabel(z))}</h3>
      ${[z.region,z.areas,z.notes,z.independent?t('z.own'):'',z.links?.length?t('z.connected')+' · '+z.links.join(', '):'',
      z.max_minutes!=null?t('z.duration')+' · '+[z.min_minutes,z.max_minutes].filter(v=>v!=null).join('–'):''].filter(Boolean).map(x=>`<p dir="auto">${esc(x)}</p>`).join('')}
      <strong>${t('z.assigned')}</strong><p>${z.team.map(d=>`<a href="#/doctors/${esc(d.id)}"><bdi>${esc(d.name)}</bdi></a>`).join(' · ')||t('z.empty')}</p>
      <button class="btn sm" data-zone-edit>${t('z.edit')}</button><p class="muted small">${t('z.hint')}</p>`;
    info.querySelector('button').onclick=()=>editZone(z,shape=>{z.shape=shape;z.rev++;paint(z);select(z);});
    info.scrollIntoView({block:'nearest'});
  }
}

async function editZone(zone,done){
  const owner=state.user;
  try{await loadLeaflet();}catch{return toast(t('map.loadFailed'));}
  if(!isFounder()||state.user!==owner)return;
  let map;
  modal(`${dailyTitle('z.edit')}<strong dir="auto">${esc(zoneLabel(zone))}</strong>
    <p class="small muted">${t('z.help')}</p>
    <div class="zone-tools"><select aria-label="${t('z.part')}"></select>
    ${['z.new','z.delete','z.redraw','cov.undo'].map((k,i)=>`<button class="btn ghost sm" data-tool="${i}">${t(k)}</button>`).join('')}</div>
    <div class="map zone-map"></div>
    <div class="zone-tools" data-point hidden><label>${t('z.lat')}<input type="number" dir="ltr" step="any"></label><label>${t('z.lng')}<input type="number" dir="ltr" step="any"></label>
    <button class="btn sm ghost" data-move>${t('z.apply')}</button><button class="btn sm ghost" data-remove>${t('z.remove')}</button></div>
    <div class="zone-tools"><span data-count></span><button class="btn sm" data-save>${t('common.save')}</button></div><div role="alert"></div>`,(m,close)=>{
    m.classList.add('work-modal','zone-editor');
    const q=s=>m.querySelector(s),picker=q('select'),tools=m.querySelectorAll('[data-tool]');
    map=makeMap(q('.zone-map'));
    const layer=L.layerGroup().addTo(map),undo=[];
    let parts=zone.shape?.length?structuredClone(zone.shape):[[[]]],part=0,index=-1,busy=false;
    for(const poly of parts){
      const ring=poly[0];
      if(ring.length>1&&ring[0].join()===ring.at(-1).join())ring.pop();
    }
    const points=()=>parts[part][0];
    const xy=p=>[+p.lng.toFixed(6),+p.lat.toFixed(6)];
    const before=()=>{undo.push({parts:structuredClone(parts),part});if(undo.length>60)undo.shift();};
    m.guardClose=async exit=>{if(!busy&&(!undo.length||await confirmAction({title:t('z.discard'),message:t('z.hint'),confirm:t('common.close')})))exit();};
    const inputs=m.querySelectorAll('[data-point] input');
    function focus(i){
      index=i;q('[data-point]').hidden=i<0;
      if(i>=0){inputs[0].value=points()[i][1];inputs[1].value=points()[i][0];}
    }
    function draw(i=-1){
      layer.clearLayers();focus(i);
      picker.innerHTML=parts.map((_,n)=>`<option value="${n}">${t('z.part')} ${n+1}</option>`).join('');
      picker.value=String(part);
      tools[1].disabled=parts.length===1;tools[3].disabled=!undo.length;
      q('[data-save]').disabled=busy||parts.some(p=>p[0].length<3);
      q('[data-count]').textContent=points().length+' · '+t('cov.modeDots');
      for(const [n,poly] of parts.entries()){
        if(poly[0].length>1)L.polygon(poly.map(toLatLngs),{color:n===part?'#ae7100':'#697b8a',weight:2,interactive:false}).addTo(layer);
      }
      const pts=points();
      pts.forEach(([x,y],j)=>{
        const marker=L.marker([y,x],{draggable:true,icon:L.divIcon({className:'vertex',iconSize:[18,18]})}).addTo(layer);
        marker.on('click',()=>focus(j)).on('dragend',()=>{if(!busy){before();pts[j]=xy(marker.getLatLng());draw(j);}});
        if(pts.length<3)return;
        const [a,b]=pts[(j+1)%pts.length];
        const plus=L.marker([(y+b)/2,(x+a)/2],{draggable:true,title:t('cov.addCorner'),icon:L.divIcon({className:'vertex-mid',html:'+',iconSize:[16,16]})}).addTo(layer);
        plus.on('click dragend',()=>{if(!busy){before();pts.splice(j+1,0,xy(plus.getLatLng()));draw(j+1);}});
      });
    }
    const fit=()=>{if(points().length)map.fitBounds(L.latLngBounds(toLatLngs(points())),{padding:[30,30],maxZoom:18});};
    picker.onchange=()=>{part=+picker.value;draw();fit();};
    tools[0].onclick=()=>{before();parts.push([[]]);part=parts.length-1;draw();};
    tools[1].onclick=()=>{before();parts.splice(part,1);part=0;draw();fit();};
    tools[2].onclick=()=>{before();parts[part]=[[]];draw();};
    tools[3].onclick=()=>{({parts,part}=undo.pop());draw();};
    q('[data-remove]').onclick=()=>{before();points().splice(index,1);draw();};
    q('[data-move]').onclick=()=>{
      const [y,x]=Array.from(inputs,i=>i.valueAsNumber);
      if(!(Math.abs(x)<=180&&Math.abs(y)<=90))return toast(t('z.invalid'));
      before();points()[index]=[x,y];map.panTo([y,x]);draw(index);
    };
    map.on('click',e=>{if(!busy){before();points().push(xy(e.latlng));draw(points().length-1);}});
    q('[data-save]').onclick=async()=>{
      if(busy||state.user!==owner||!isFounder())return;
      const coords=structuredClone(parts);
      for(const poly of coords)poly[0].push(poly[0][0]);
      busy=true;m.inert=true;
      try{
        await callRpc('edit_zone_plan',{zone:zone.code,coords,expected:zone.rev});
        close();if(state.user===owner){done(coords);toast(t('z.saved'));}
      }catch{q('[role=alert]').textContent=t('z.invalid');}
      finally{busy=false;m.inert=false;}
    };
    draw();fit();
  },{onClose:()=>map?.remove()});
}
