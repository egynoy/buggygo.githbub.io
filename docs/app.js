'use strict';
const $=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
let token=sessionStorage.token||'',user=null;
try{user=JSON.parse(sessionStorage.user||'null')}catch{}
if(!user)token='';
let routes=[],live=[],vehicles=[],trips=[],watchId=null,simTimer=null,activeTripId=null,gpsMode='',lastSync=null,livePending=false;
let map=null,routeLayer=null,vehicleLayer=null,userLayer=null,mapKey='',tilesReady=false,allRoutes=false,selectedStop=null,followId=null,fleetOnlyActive=false,demo=false,demoTimer=null,demoStarted=0,demoTrips=[];
let markers=new Map(),stopMarkers=new Map(),ownLocation=null,connected=false;
const currentRoute=()=>routes.find(r=>String(r.id)===$('routeSel').value);
const routeTheme=r=>({color:r?.color||'#1859d6',ink:r?.code==='B'?'#182c43':'#fff'});
const labelRoute=r=>'Rute '+(r?.code||r?.name?.split(':')[0]?.replace('Rute ','')||'—');
const routeDescription=r=>r?.title||r?.name?.split(':').slice(1).join(':').trim()||r?.name||'';
const formatTime=v=>new Date(v).toLocaleString('id-ID',{dateStyle:'medium',timeStyle:'short'});
const shortDistance=m=>Number.isFinite(m)?(m>=1000?(m/1000).toLocaleString('id-ID',{maximumFractionDigits:1})+' km':Math.round(m)+' m'):'—';
const radar=(a,b)=>{const rad=Math.PI/180,dx=(b[1]-a[1])*rad,dy=(b[0]-a[0])*rad;const h=Math.sin(dy/2)**2+Math.cos(a[0]*rad)*Math.cos(b[0]*rad)*Math.sin(dx/2)**2;return 6371000*2*Math.asin(Math.sqrt(Math.max(0,Math.min(1,h))))};
const visibleLive=()=>demo?demoTrips:live;
const routeShape=r=>r?.geometry?.length?r.geometry:(r?.stops||[]).map(s=>[s.lat,s.lng]);
function pointAt(r,d){
  const path=routeShape(r);if(!path.length)return null;
  let travelled=0;
  for(let i=1;i<path.length;i++){const a=path[i-1],b=path[i],length=radar(a,b);if(travelled+length>=d||i===path.length-1){const t=Math.max(0,Math.min(1,(d-travelled)/(length||1)));return [a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t]}travelled+=length;}
  return path[0];
}
function distanceOf(r){return r.distance_m||routeShape(r).slice(1).reduce((d,p,i)=>d+radar(routeShape(r)[i],p),0)}
function toast(message,ok=false){const t=$('toast');t.textContent=message;t.className='show '+(ok?'success':'error');clearTimeout(t._h);t._h=setTimeout(()=>t.className='',4000)}
async function api(path,method='GET',body){const r=await fetch('/api'+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:body?JSON.stringify(body):undefined});const d=await r.json().catch(()=>({}));if(!r.ok){if(r.status===401&&path!='/login'&&token)logout();throw new Error(d.error||'Terjadi kesalahan. Coba lagi.')}return d}
const run=(fn,okMsg)=>async(...args)=>{try{await fn(...args);if(okMsg)toast(okMsg,true)}catch(e){toast(e.message||'Tidak dapat terhubung ke server.')}};
const busy=async(button,fn)=>{button.disabled=true;try{return await fn()}finally{button.disabled=false}};
function tab(student){$('viewM').classList.toggle('hide',!student);$('viewD').classList.toggle('hide',student);$('tabM').classList.toggle('on',student);$('tabD').classList.toggle('on',!student);$('tabM').setAttribute('aria-pressed',String(student));$('tabD').setAttribute('aria-pressed',String(!student));history.replaceState(null,'',student?'#mahasiswa':'#driver');if(student)requestAnimationFrame(()=>{map?.invalidateSize();renderMap(true);fitCurrentRoute()});else if($('expandMap').getAttribute('aria-pressed')==='true')setExpanded(false)}
$('tabM').onclick=()=>tab(true);$('brandHome').onclick=e=>{e.preventDefault();tab(true);window.scrollTo({top:0,behavior:'smooth'})};$('tabD').onclick=()=>{tab(false);if(token)loadDriver().catch(e=>toast(e.message))};
function syncStatus(ok){connected=ok;$('connection').className='sync-status '+(demo?'demo':ok?'good':'bad');$('connection').innerHTML='<span class="status-dot"></span> '+(demo?'Mode demo · simulasi':ok&&lastSync?'Live · '+lastSync.toLocaleTimeString('id-ID',{hour:'2-digit',minute:'2-digit',second:'2-digit'}):lastSync?'Koneksi terputus · data terakhir '+lastSync.toLocaleTimeString('id-ID',{hour:'2-digit',minute:'2-digit'}):'Koneksi terputus')}
// Geographical map. Leaflet and routes are local; only basemap tiles need internet.
function initMap(){
 if(!window.L){$('mapMode').textContent='Diagram geografis (peta interaktif tidak tersedia)';return}
 try{
  map=L.map('map',{zoomControl:false,scrollWheelZoom:false,minZoom:13,maxZoom:19,maxBounds:[[-7.315,112.76],[-7.25,112.83]],maxBoundsViscosity:.8}).setView([-7.28195,112.7945],16);
  $('map').classList.add('ready');$('schematic').classList.add('hide');
  L.control.zoom({position:'topright'}).addTo(map);L.control.scale({position:'bottomright',imperial:false}).addTo(map);
  routeLayer=L.layerGroup().addTo(map);vehicleLayer=L.layerGroup().addTo(map);userLayer=L.layerGroup().addTo(map);
  const tiles=L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',maxZoom:19});
  let loaded=0,failed=0;
  const updateMode=()=>{tilesReady=loaded>0;$('mapMode').textContent=tilesReady?'Peta © OSM · jalur rancangan':'Peta jalan tidak tersedia · geometri rute tetap aktif';$('mapMode').classList.toggle('basemap-online',tilesReady);};
  tiles.on('tileload',()=>{loaded++;updateMode()});tiles.on('tileerror',()=>{failed++;if(!loaded)updateMode()});tiles.on('loading',()=>{loaded=failed=0});tiles.on('load',updateMode);
  setTimeout(()=>{if(!tilesReady)updateMode()},4200);tiles.addTo(map);
  map.on('dragstart',()=>clearFollow());
 }catch(e){map=null;$('mapMode').textContent='Diagram geografis (peta interaktif tidak tersedia)';$('schematic').classList.remove('hide');$('map').classList.remove('ready')}
}
function mapRoutes(){return allRoutes?routes.filter(r=>!r.legacy||r.id===currentRoute()?.id):[currentRoute()].filter(Boolean)}
function fitCurrentRoute(){
 if(!map||$('viewM').classList.contains('hide'))return;
 const p=mapRoutes().flatMap(r=>routeShape(r));if(p.length)map.fitBounds(p,{paddingTopLeft:[45,68],paddingBottomRight:[45,48],maxZoom:17,animate:false});
}
function setExpanded(on){document.body.classList.toggle('map-expanded',on);$('expandMap').setAttribute('aria-pressed',String(on));$('expandMap').textContent=on?'×':'⛶';$('expandMap').setAttribute('aria-label',on?'Tutup peta besar':'Perbesar peta');requestAnimationFrame(()=>{map?.invalidateSize();fitCurrentRoute()})}
$('expandMap').onclick=()=>setExpanded($('expandMap').getAttribute('aria-pressed')!=='true');document.addEventListener('keydown',e=>{if(e.key==='Escape'&&$('expandMap').getAttribute('aria-pressed')==='true')setExpanded(false)});
function clearFollow(){followId=null;renderFollow()}
function renderFollow(){const b=$('followBadge');const t=followId&&visibleLive().find(t=>String(t.trip_id)===String(followId));if(b&&t&&b.textContent==='Mengikuti '+t.vehicle_code+' ×')return;if(b)b.remove();if(!t)return;const b2=document.createElement('button');b2.id='followBadge';b2.className='map-chip follow-chip';b2.textContent='Mengikuti '+t.vehicle_code+' ×';b2.onclick=clearFollow;$('mapRoute').after(b2)}
function chooseRoute(id,{fit=true,keepFollow=false,keepAll=false}={}){
 if(!routes.some(r=>String(r.id)===String(id)))return;
 $('routeSel').value=String(id);if(!keepFollow)clearFollow();selectedStop=null;
 if(!keepAll)allRoutes=false;
 renderRoutePicker();renderRoute();renderMap(true);if(fit)fitCurrentRoute();updateMapModeButtons();
}
function selectStop(stopId,routeId=currentRoute()?.id,center=true){
 if(String(currentRoute()?.id)!==String(routeId))chooseRoute(routeId,{fit:false,keepAll:allRoutes});
 selectedStop=Number(stopId);clearFollow();renderRoute();renderMap(true);
 const s=currentRoute()?.stops.find(s=>s.id===selectedStop);if(s&&center&&map){map.setView([s.lat,s.lng],Math.max(map.getZoom(),17),{animate:true});stopMarkers.get(currentRoute().id+'-'+s.id)?.openPopup()}
}
function focusVehicle(tripId){
 const t=visibleLive().find(x=>String(x.trip_id)===String(tripId));
 if(!t?.position){toast('Posisi GPS kendaraan belum tersedia.');return}
 chooseRoute(t.route_id,{fit:false,keepFollow:true});followId=t.trip_id;renderFollow();renderMap();
 if(map){map.setView([t.position.lat,t.position.lng],Math.max(map.getZoom(),17),{animate:true});markers.get(String(t.trip_id))?.openPopup()}
 document.querySelector('.map-card')?.scrollIntoView?.({behavior:'smooth',block:'start'});
}
function updateMapModeButtons(){$('mapSelected').classList.toggle('active',!allRoutes);$('mapAll').classList.toggle('active',allRoutes);$('mapSelected').setAttribute('aria-pressed',String(!allRoutes));$('mapAll').setAttribute('aria-pressed',String(allRoutes));$('mapRoute').innerHTML=allRoutes?'Semua rute kampus':'<span class="route-line"></span> '+esc(labelRoute(currentRoute()))}
$('mapSelected').onclick=()=>{allRoutes=false;clearFollow();updateMapModeButtons();renderMap(true);fitCurrentRoute()};
$('mapAll').onclick=()=>{allRoutes=true;clearFollow();updateMapModeButtons();renderMap(true);fitCurrentRoute()};
$('fitMap').onclick=()=>{clearFollow();fitCurrentRoute()};
$('locateStop').onclick=run(()=>busy($('locateStop'),()=>new Promise((resolve,reject)=>{
 if(!navigator.geolocation){reject(Error('Browser tidak mendukung lokasi.'));return}
 navigator.geolocation.getCurrentPosition(p=>{
  ownLocation=[p.coords.latitude,p.coords.longitude];
  const stops=routes.flatMap(r=>r.stops.map(s=>({...s,route_id:r.id,d:radar(ownLocation,[s.lat,s.lng])}))).sort((a,b)=>a.d-b.d);
  if(!stops.length){reject(Error('Data halte belum tersedia.'));return}
  const s=stops[0];selectStop(s.id,s.route_id,true);
  if(map&&userLayer){userLayer.clearLayers();if(s.d<3000){L.circleMarker(ownLocation,{radius:7,fillColor:'#1e70ed',fillOpacity:1,color:'white',weight:3}).bindTooltip('Lokasi Anda').addTo(userLayer);map.fitBounds([ownLocation,[s.lat,s.lng]],{padding:[60,60],maxZoom:17})}}
  toast('Halte terdekat: '+s.name+' · '+shortDistance(s.d)+' garis lurus',true);resolve()
 },()=>reject(Error('Izin lokasi ditolak atau lokasi tidak tersedia.')),{enableHighAccuracy:true,timeout:12000,maximumAge:30000})
})));
function stopPopup(s,r){const best=bestEta(s,r);return '<div class="popup-stop"><small>'+esc(labelRoute(r))+' · Halte '+s.stop_order+'</small><strong>'+esc(s.name)+'</strong><span>'+esc(etaLabel(best))+'</span></div>'}
function vehiclePopup(t){const r=routes.find(r=>r.id===t.route_id);return '<div class="popup-vehicle"><img src="assets/buggy-car.webp" alt=""><div><small>'+esc(t.position?.source==='SIMULATION'?'Simulasi GPS':t.stale?'GPS tidak mutakhir':'GPS perangkat')+'</small><strong>'+esc(t.vehicle_code)+'</strong><span>'+esc(labelRoute(r))+' · '+esc(routeDescription(r))+'</span></div></div>'}
function renderMap(force=false){
 const r=currentRoute();if(!r||$('viewM').classList.contains('hide'))return;
 const shown=mapRoutes(),here=visibleLive().filter(t=>shown.some(r=>r.id===t.route_id)&&t.position);
 if(!map){drawSchematic(shown,here);return}
 const key=shown.map(x=>x.id).join(',')+'-'+r.id+'-'+selectedStop;
 if(force||mapKey!==key){
   routeLayer.clearLayers();stopMarkers.clear();mapKey=key;
   for(const route of shown){
    const color=routeTheme(route).color,shape=routeShape(route);
    L.polyline(shape,{color:'white',weight:10,opacity:.92,interactive:false}).addTo(routeLayer);
    L.polyline(shape,{color,weight:6,opacity:.94,lineCap:'round',lineJoin:'round'}).on('click',()=>chooseRoute(route.id,{keepAll:allRoutes})).addTo(routeLayer);
    route.stops.forEach(s=>{
     const sel=route.id===r.id&&s.id===selectedStop;
     const icon=L.divIcon({html:'<span class="stop-pin '+(sel?'chosen':'')+'" style="--stop-color:'+color+'">'+esc(route.code||'')+s.stop_order+'</span>',className:'map-stop-marker',iconSize:[28,28],iconAnchor:[14,14]});
     const marker=L.marker([s.lat,s.lng],{icon,keyboard:true,title:s.name,zIndexOffset:sel?100:0}).bindTooltip(esc(s.name),{direction:'top',offset:[0,-12],className:'route-tooltip',permanent:!allRoutes}).bindPopup(stopPopup(s,route)).addTo(routeLayer);
     marker.on('click',()=>{selectStop(s.id,route.id,false);stopMarkers.get(route.id+'-'+s.id)?.openPopup()});
     stopMarkers.set(route.id+'-'+s.id,marker);
    });
   }
 }
 for(const route of shown)for(const s of route.stops){const marker=stopMarkers.get(route.id+'-'+s.id);if(marker?.isPopupOpen())marker.setPopupContent(stopPopup(s,route))}
 const ids=new Set(here.map(t=>String(t.trip_id)));
 for(const [id,marker] of markers){if(!ids.has(id)){vehicleLayer.removeLayer(marker);markers.delete(id)}}
 for(const t of here){
  const id=String(t.trip_id),coord=[t.position.lat,t.position.lng],sim=t.position.source==='SIMULATION',color=routeTheme(routes.find(r=>r.id===t.route_id)).color;
  let marker=markers.get(id);
  const html='<span class="buggy-map-marker '+(sim?'sim-marker':'')+' '+(t.stale?'stale-marker':'')+'" style="--marker-color:'+color+'"><img src="assets/buggy-car.webp" alt=""><b>'+esc(t.vehicle_code)+'</b></span>';
  const icon=L.divIcon({html,className:'leaflet-bus',iconSize:[74,53],iconAnchor:[37,45]});
  if(!marker){marker=L.marker(coord,{icon,zIndexOffset:400}).bindPopup(vehiclePopup(t)).addTo(vehicleLayer);marker.on('click',()=>{followId=t.trip_id;renderFollow()});markers.set(id,marker)}
  else{marker.setLatLng(coord);if(marker._buggyHtml!==html)marker.setIcon(icon);if(marker.isPopupOpen())marker.setPopupContent(vehiclePopup(t))}
  marker._buggyHtml=html;
 }
 if(followId){const t=here.find(t=>String(t.trip_id)===String(followId));if(t)map.panTo([t.position.lat,t.position.lng],{animate:false});else clearFollow()}
}
function drawSchematic(shown,here){
 const host=$('schematic'),canvas=$('routeCanvas'),labels=$('mapLabels'),w=host.clientWidth,h=host.clientHeight;
 if(!w||!h||!shown.length)return;
 const pts=shown.flatMap(routeShape),minLat=Math.min(...pts.map(p=>p[0])),maxLat=Math.max(...pts.map(p=>p[0])),minLng=Math.min(...pts.map(p=>p[1])),maxLng=Math.max(...pts.map(p=>p[1]));
 const scale=Math.min((w-100)/Math.max(.001,maxLng-minLng),(h-105)/Math.max(.001,maxLat-minLat));
 const project=p=>[(w-(maxLng-minLng)*scale)/2+(p[1]-minLng)*scale,(h-(maxLat-minLat)*scale)/2+(maxLat-p[0])*scale];
 const dpr=Math.min(devicePixelRatio||1,2);canvas.width=w*dpr;canvas.height=h*dpr;const ctx=canvas.getContext('2d');ctx.scale(dpr,dpr);labels.replaceChildren();
 for(const r of shown){const color=routeTheme(r).color;ctx.beginPath();routeShape(r).map(project).forEach(([x,y],i)=>i?ctx.lineTo(x,y):ctx.moveTo(x,y));ctx.strokeStyle=color;ctx.lineWidth=6;ctx.lineCap='round';ctx.lineJoin='round';ctx.stroke();r.stops.forEach(s=>{const [x,y]=project([s.lat,s.lng]);const b=document.createElement('button');b.className='map-stop-label';b.textContent=(r.code||'')+s.stop_order+' '+s.name;b.style.left=Math.max(4,Math.min(w-130,x+9))+'px';b.style.top=y+'px';b.onclick=()=>selectStop(s.id,r.id,false);labels.append(b)})}
 here.forEach(t=>{const [x,y]=project([t.position.lat,t.position.lng]);const b=document.createElement('button');b.className='map-buggy-label';b.textContent=t.vehicle_code;b.style.left=x+'px';b.style.top=y+'px';b.onclick=()=>focusVehicle(t.trip_id);labels.append(b)})
}
if(window.ResizeObserver)new ResizeObserver(()=>{if(!$('viewM').classList.contains('hide')){map?.invalidateSize();if(!map)drawSchematic(mapRoutes(),visibleLive())}}).observe(document.querySelector('.map-wrap'));
function bestEta(s,r){
 const list=visibleLive().filter(t=>t.route_id===r.id).flatMap(t=>(t.etas||[]).filter(e=>e.stop_id===s.id).map(e=>({...e,vehicle:t.vehicle_code,source:t.position?.source})));
 const active=list.filter(e=>e.minutes!==null&&Number.isFinite(e.minutes)&&e.status!=='passed').sort((a,b)=>a.minutes-b.minutes);
 return active[0]||list.find(e=>e.status==='passed')||null;
}
function etaLabel(best){return !best?'Belum ada ETA':best.status==='passed'?'Terlewati':best.minutes===0?'Tiba':'≈ '+best.minutes+' menit'}
function formatEta(best){return !best?'—':best.status==='passed'?'Lewat':best.minutes===0?'Tiba':best.minutes+' mnt'}
function renderRoutePicker(){const r=currentRoute();$('routePicker').innerHTML=routes.map(x=>'<button class="route-choice '+(x.id===r?.id?'chosen':'')+'" type="button" data-route="'+x.id+'" aria-pressed="'+(x.id===r?.id)+'" style="--choice-color:'+routeTheme(x).color+';--choice-ink:'+routeTheme(x).ink+'"><span class="choice-code">'+esc(x.code||'—')+'</span><span class="choice-text"><strong>'+esc(routeDescription(x))+'</strong><small>'+x.stops.length+' halte'+(x.distance_m?' · '+shortDistance(x.distance_m):'')+'</small></span><span class="choice-arrow" aria-hidden="true">›</span></button>').join('')}
$('routePicker').onclick=e=>{const b=e.target.closest('[data-route]');if(b)chooseRoute(b.dataset.route)};
$('routeSel').onchange=()=>chooseRoute($('routeSel').value);
function renderRoute(){
 const r=currentRoute();if(!r)return;
 const color=routeTheme(r);$('viewM').style.setProperty('--route-color',color.color);$('viewM').style.setProperty('--route-ink',color.ink);
 $('routeBadge').textContent=r.code||'—';$('routeName').textContent=routeDescription(r);
 const here=visibleLive().filter(t=>t.route_id===r.id);
 $('routeMeta').textContent=here.length+' buggy · '+(r.distance_m?shortDistance(r.distance_m)+' · ':'')+(r.legacy?'Rute lama':'Rute demo');
 updateMapModeButtons();
 const focus=document.activeElement?.dataset?.stop;
 $('stopList').innerHTML=r.stops.map((s,i)=>{
  const b=bestEta(s,r);const klass=b?.status==='passed'?'passed':b?.minutes===0?'now':b?'':'unavailable';
  return '<button type="button" class="stop-row '+(s.id===selectedStop?'selected':'')+'" data-stop="'+s.id+'" aria-pressed="'+(s.id===selectedStop)+'"><span class="stop-mark">'+(i+1)+'</span><span class="stop-name">'+esc(s.name)+'<small>'+(i===0?'Halte awal':i===r.stops.length-1?'Halte akhir':shortDistance(s.distance_m||0)+' dari awal')+'</small></span><span class="eta '+klass+'">'+formatEta(b)+'</span></button>'
 }).join('')+(!here.length?'<div class="route-alert"><span aria-hidden="true">●</span> Belum ada buggy aktif di rute ini.</div>':here.every(t=>!t.position||t.stale||t.off_route)?'<div class="route-alert"><span aria-hidden="true">●</span> Menunggu GPS yang valid di rute ini.</div>':'');
 if(focus)$('stopList').querySelector('[data-stop="'+focus+'"]')?.focus({preventScroll:true});
 const s=r.stops.find(s=>s.id===selectedStop);
 if(s){
  const b=bestEta(s,r);
  $('stopDetail').innerHTML='<span class="icon-tile"><span class="pin-icon" aria-hidden="true"></span></span><div><strong>'+esc(s.name)+'</strong><p>'+esc(labelRoute(r))+' · Halte '+s.stop_order+' · '+(b?.vehicle?esc(b.vehicle)+' · ':'')+esc(etaLabel(b))+'</p></div><div class="detail-eta '+(b?.minutes===0?'arrived':'')+'">'+esc(formatEta(b))+'</div>';
 }else $('stopDetail').innerHTML='<span class="icon-tile"><span class="pin-icon" aria-hidden="true"></span></span><div><strong>Pilih halte pada peta</strong><p>Lihat detail titik pemberhentian dan perkiraan buggy tiba.</p></div>';
 renderMap();
}
$('stopList').onclick=e=>{const b=e.target.closest('[data-stop]');if(b)selectStop(b.dataset.stop)};
function renderFleet(){
 const list=visibleLive();$('activeCount').textContent=list.length;$('activeLabel').textContent=demo?'Buggy simulasi':'Buggy aktif';$('availableCount').textContent=demo?'—':vehicles.filter(v=>v.operational_status==='AVAILABLE').length;
 const items=demo?list.map(t=>({vehicle_code:t.vehicle_code,plate_number:'Simulasi',operational_status:'ACTIVE',live:t})):vehicles.map(v=>({...v,live:list.find(t=>t.vehicle_id===v.id),operational_status:list.some(t=>t.vehicle_id===v.id)?'ACTIVE':v.status==='MAINTENANCE'?'MAINTENANCE':'AVAILABLE'}));
 const active=items.filter(v=>v.operational_status==='ACTIVE').length;
 $('fleetCount').textContent=active+'/'+items.length;$('fleetSubtitle').textContent=demo?'Kendaraan demo, bukan armada nyata':'Status seluruh kendaraan';
 const filtered=fleetOnlyActive?items.filter(x=>x.operational_status==='ACTIVE'):items;const focused=document.activeElement?.dataset?.track;
 $('liveList').innerHTML=filtered.length?filtered.map(v=>{
  const t=v.live,r=routes.find(r=>r.id===t?.route_id),st=v.operational_status;
  const status=st==='ACTIVE'?(t?.stale?'GPS lama':t?.position?.source==='SIMULATION'?'Simulasi':t?.position?'Beroperasi':'Menunggu GPS'):st==='MAINTENANCE'?'Perawatan':'Tersedia';
  const clickable=!!t?.position;
  return '<article class="fleet-item"><div class="fleet-main"><span class="vehicle-thumb"><img src="assets/buggy-car.webp" alt=""></span><div class="live-info"><strong>'+esc(v.vehicle_code)+'</strong><small>'+esc(v.plate_number)+(r?' · '+esc(labelRoute(r)):'')+'</small></div><span class="tag '+(st==='ACTIVE'?(t?.position&&!t.stale?'ACTIVE':'waiting'):st==='MAINTENANCE'?'maintenance':'available')+'">'+status+'</span></div>'+(t?'<div class="fleet-progress"><span>'+esc(r?routeDescription(r):'Rute')+'</span><span>'+ (Number.isFinite(t.progress_pct)?t.progress_pct+'%':'—')+'</span></div><div class="progress-track"><span style="width:'+Math.max(0,Math.min(100,t.progress_pct||0))+'%"></span></div><button type="button" class="text-button fleet-track" data-track="'+esc(t.trip_id)+'" '+(clickable?'':'disabled')+'>Lihat posisi <span aria-hidden="true">↗</span></button>':'')+'</article>'
 }).join(''):'<div class="empty-state"><span class="empty-icon"><span class="bus-icon" aria-hidden="true"></span></span><div><strong>Belum ada buggy aktif</strong>Armada akan muncul ketika perjalanan dimulai.</div></div>';
 if(focused){[...$('liveList').querySelectorAll('[data-track]')].find(b=>b.dataset.track===focused)?.focus({preventScroll:true})}
}
$('liveList').onclick=e=>{const b=e.target.closest('[data-track]');if(b&&!b.disabled)focusVehicle(b.dataset.track)};
function setFleetFilter(active){fleetOnlyActive=active;for(const [id,on] of [['fleetAll',!active],['fleetActive',active]]){$(id).classList.toggle('active',on);$(id).setAttribute('aria-pressed',String(on))}renderFleet()}
$('fleetAll').onclick=()=>setFleetFilter(false);$('fleetActive').onclick=()=>setFleetFilter(true);
function renderStudent(){renderFleet();renderRoute();renderFollow();syncStatus(connected)}
function updateDemo(){
 const seconds=(Date.now()-demoStarted)/1000;
 demoTrips=routes.filter(r=>!r.legacy&&r.stops.length).map((r,i)=>{
  const total=distanceOf(r),progress=((seconds*28+total*(.13+i*.12))%Math.max(total,1)),loc=pointAt(r,progress);
  const etas=r.stops.map(s=>{const remain=s.distance_m-progress,status=remain<-35?'passed':Math.abs(remain)<=35?'arriving':'upcoming';return{stop_id:s.id,status,minutes:status==='passed'?null:status==='arriving'?0:Math.max(1,Math.ceil(remain/1000/15*60))}});
 
return {
  trip_id: 'demo-' + r.id,
  route_id: r.id,
  vehicle_code: ['BTN 01', 'BTN 02', 'BANK JATIM 03'][i],
  plate_number: 'Simulasi',
  position: {
    lat: loc[0],
    lng: loc[1],
    source: 'SIMULATION',
    recorded_at: new Date().toISOString()
  },
  progress_pct: Math.round(progress / total * 100),
  etas
};
});

 renderStudent();
}
function toggleDemo(on){
 if(on&&!routes.some(r=>!r.legacy)){toast('Tunggu hingga data rute dimuat.');return}
 demo=on;clearFollow();clearInterval(demoTimer);$('demoToggle').setAttribute('aria-pressed',String(on));$('demoToggle').innerHTML=on?'■ Hentikan demo':'<span class="play-icon" aria-hidden="true">▶</span> Coba demo peta';$('demoHint').textContent=on?'Kendaraan bergerak mengikuti jalur demo':'Simulasi tanpa perlu login';$('demoBanner').classList.toggle('hide',!on);$('mapSim').classList.toggle('hide',!on);
 if(on){demoStarted=Date.now();updateDemo();demoTimer=setInterval(updateDemo,1200)}else{demoTrips=[];renderStudent()}
}
$('demoToggle').onclick=()=>toggleDemo(!demo);$('exitDemo').onclick=()=>toggleDemo(false);
async function loadLive(showError=false){
 if(livePending)return;livePending=true;
 try{const [l,v]=await Promise.all([api('/live'),api('/vehicles')]);live=l;vehicles=v;lastSync=new Date();connected=true;if(!demo)renderStudent();else syncStatus(true);if(user&&typeof updateDriverProgress==='function')updateDriverProgress()}
 catch(e){syncStatus(false);if(showError)throw e}
 finally{livePending=false}
}
async function loadRoutes(){
 routes=await api('/routes');const previous=$('routeSel').value;
 const opts=routes.map(r=>'<option value="'+r.id+'">'+esc(r.name)+'</option>').join('');
 $('routeSel').innerHTML=opts||'<option value="">Tidak ada rute</option>';$('routeSel').disabled=!routes.length;
 if(routes.some(r=>String(r.id)===previous))$('routeSel').value=previous;
 $('routeCount').textContent=routes.filter(r=>!r.legacy).length;$('stopCount').textContent=new Set(routes.filter(r=>!r.legacy).flatMap(r=>r.stops.map(s=>s.id))).size;$('rtSel').innerHTML=opts;
 renderRoutePicker();renderRoute();fitCurrentRoute();
}
$('refreshLive').onclick=run(()=>busy($('refreshLive'),async()=>{if(!routes.length)await loadRoutes();await loadLive(true);toast(demo?'Simulasi sedang berjalan.':'Data live telah diperbarui.',true)}));
$('mapInfoBtn').onclick=()=>{if($('mapInfo').showModal)$('mapInfo').showModal();else $('mapInfo').setAttribute('open','')};$('closeMapInfo').onclick=()=>{if($('mapInfo').close)$('mapInfo').close();else $('mapInfo').removeAttribute('open')};
// Driver
function showDriver(){
  const on=!!token && !!user;
  $('loginBox').classList.toggle('hide',on);
  $('driverWorkspace').classList.toggle('hide',!on);
  if(on)$('driverName').textContent=user.name+'.';
}
function logout(){
  stopGps();token='';user=null;trips=[];sessionStorage.removeItem('token');sessionStorage.removeItem('user');showDriver();
}
$('logoutBtn').onclick=()=>{logout();toast('Anda telah keluar.',true);};
$('loginForm').onsubmit=e=>{e.preventDefault();run(()=>busy($('loginBtn'),async()=>{
  const d=await api('/login','POST',{username:$('u').value.trim(),password:$('p').value});
  token=d.token;user=d.user;sessionStorage.token=token;sessionStorage.user=JSON.stringify(user);
  $('p').value='';showDriver();if(!routes.length)await loadRoutes();await loadDriver();
}),'Login berhasil')();};
$('togglePassword').onclick=()=>{const show=$('p').type==='password';$('p').type=show?'text':'password';$('togglePassword').textContent=show?'Sembunyi':'Lihat';$('togglePassword').setAttribute('aria-label',show?'Sembunyikan password':'Tampilkan password');$('togglePassword').setAttribute('aria-pressed',String(show));};
$('fillDemo').onclick=()=>{$('u').value='driver1';$('p').value='driver123';$('loginBtn').focus();};

function renderTrips(){
  $('totalTrips').textContent=trips.length;
  $('ongoingTrips').textContent=trips.filter(t=>t.status==='ACTIVE').length;
  $('finishedTrips').textContent=trips.filter(t=>t.status==='COMPLETED').length;
  $('tripList').innerHTML=trips.length?trips.map(t=>{
    const active=t.status==='ACTIVE', sharing=activeTripId===t.id, liveTrip=live.find(x=>x.trip_id===t.id);
    return '<article class="trip '+(active?'is-active':'')+'"><div class="trip-top"><div class="vehicle-thumb"><img src="assets/buggy-car.webp" alt=""></div><div class="trip-info"><strong>'+esc(t.vehicle_code)+'</strong><span class="mut">Perjalanan #'+t.id+'</span></div><span class="tag '+esc(t.status)+'">'+(active?'Sedang berjalan':'Selesai')+'</span></div><p class="trip-title">'+esc(t.route_name)+'</p><div class="trip-details"><div>Mulai<b>'+esc(formatTime(t.start_time))+'</b></div><div>'+ (t.end_time?'Selesai<b>'+esc(formatTime(t.end_time))+'</b>':'Titik GPS<b data-location-count="'+t.id+'">'+t.location_count+' titik</b>')+'</div>'+(t.end_time?'<div>Titik GPS<b data-location-count="'+t.id+'">'+t.location_count+' titik</b></div>':'')+'</div>'+
    (active?'<div class="gps-indicator '+(sharing?'':'waiting')+'">'+(sharing?'● '+(gpsMode==='sim'?'Simulasi GPS berjalan':'Berbagi GPS perangkat'):'● '+(t.location_count?'GPS belum dibagikan dari perangkat ini':'Menunggu GPS'))+'</div>':'')+
    (active?'<div class="driver-progress" data-trip-progress="'+t.id+'"><div class="fleet-progress"><span>Progres rute</span><b>'+(liveTrip?.progress_pct??0)+'%</b></div><div class="progress-track"><span style="width:'+(liveTrip?.progress_pct??0)+'%"></span></div><small>Menunggu posisi terbaru</small></div>':'')+'<div class="trip-actions">'+(active?'<button class="btn sm primary" data-a="gps" data-id="'+t.id+'">GPS perangkat</button><button class="btn sm alt" data-a="sim" data-id="'+t.id+'">Simulasi GPS</button>'+(sharing?'<button class="btn sm outline" data-a="pause" data-id="'+t.id+'">Hentikan GPS</button>':'')+'<button class="btn sm outline" data-a="track" data-id="'+t.id+'">Lihat peta</button><button class="btn sm danger" data-a="end" data-id="'+t.id+'">Akhiri</button>':'')+'<button class="btn sm danger" data-a="del" data-id="'+t.id+'" '+(t.location_count?'disabled title="Perjalanan dengan riwayat GPS tidak dapat dihapus"':'')+'>Hapus</button></div></article>';
  }).join(''):'<div class="empty-state"><div class="empty-icon"><span class="history-icon" aria-hidden="true">↺</span></div><div><strong>Belum ada perjalanan</strong>Mulai perjalanan baru menggunakan formulir mulai perjalanan.</div></div>';
}
async function loadDriver(){
  if(!user||!token)return;
  const userId=user.id,currentVehicle=$('vehSel').value,currentRt=$('rtSel').value;
  const [vehicles,driverTrips]=await Promise.all([api('/vehicles'),api('/trips?driver_id='+userId)]);
  if(user?.id!==userId)return;
  trips=driverTrips;
  $('vehSel').innerHTML=vehicles.map(v=>'<option value="'+v.id+'" '+(v.operational_status==='MAINTENANCE'||v.operational_status==='ACTIVE'?'disabled':'')+'>'+esc(v.vehicle_code)+' – '+esc(v.plate_number)+(v.operational_status==='MAINTENANCE'?' (perawatan)':v.operational_status==='ACTIVE'?' (beroperasi)':' — tersedia')+'</option>').join('');
  if(vehicles.some(v=>String(v.id)===currentVehicle&&v.operational_status==='AVAILABLE'))$('vehSel').value=currentVehicle;
  $('rtSel').innerHTML=routes.map(r=>'<option value="'+r.id+'">'+esc(r.name)+'</option>').join('');
  if(routes.some(r=>String(r.id)===currentRt))$('rtSel').value=currentRt;
  if(activeTripId&&!trips.some(t=>t.id===activeTripId&&t.status==='ACTIVE'))stopGps();
  renderTrips();updateDriverProgress();renderDriverRoute();
  $('driverUpdate').textContent='Diperbarui '+new Date().toLocaleTimeString('id-ID',{hour:'2-digit',minute:'2-digit'});
}
$('startForm').onsubmit=e=>{e.preventDefault();run(()=>busy($('startBtn'),async()=>{
  if(!$('vehSel').value||!$('rtSel').value)throw new Error('Pilih kendaraan dan rute terlebih dahulu.');
  await api('/trips','POST',{vehicle_id:+$('vehSel').value,route_id:+$('rtSel').value});
  await loadDriver();await loadLive();
}),'Perjalanan dimulai')();};
$('tripList').onclick=run(async e=>{
  const b=e.target.closest('button');if(!b||b.disabled)return;const id=+b.dataset.id,a=b.dataset.a;
  if(a==='track'){if(demo)toggleDemo(false);tab(true);const t=trips.find(x=>x.id===id);if(t)chooseRoute(t.route_id);requestAnimationFrame(()=>focusVehicle(id));return}
  await busy(b,async()=>{
    if(a==='end'){if(!confirm('Akhiri perjalanan #'+id+'?'))return;await api('/trips/'+id,'PUT',{status:'COMPLETED'});if(activeTripId===id)stopGps();toast('Perjalanan diakhiri',true);}
    if(a==='del'){if(!confirm('Hapus perjalanan #'+id+'?'))return;await api('/trips/'+id,'DELETE');if(activeTripId===id)stopGps();toast('Perjalanan dihapus',true);}
    if(a==='gps')startGps(id);
    if(a==='sim')await startSim(id);
    if(a==='pause'&&activeTripId===id){stopGps();toast('Berbagi lokasi dihentikan',true);}
    await loadDriver();await loadLive();
  });
});
async function send(id,lat,lng,source='GPS',progress_m=null){
  try{await api('/trips/'+id+'/locations','POST',{lat,lng,source,progress_m});const t=trips.find(x=>x.id===id);if(t){t.location_count++;const count=document.querySelector('[data-location-count="'+id+'"]');if(count)count.textContent=t.location_count+' titik';const remove=document.querySelector('button[data-a="del"][data-id="'+id+'"]');if(remove){remove.disabled=true;remove.title='Perjalanan dengan riwayat GPS tidak dapat dihapus';}}await loadLive();}
  catch(e){if(activeTripId===id)stopGps();renderTrips();toast(e.message);}
}
function stopGps(){
  if(watchId!=null)navigator.geolocation?.clearWatch(watchId);
  if(simTimer!=null)clearInterval(simTimer);
  watchId=simTimer=activeTripId=null;gpsMode='';
}
function startGps(id){
  stopGps();
  if(!navigator.geolocation){toast('Perangkat tidak mendukung GPS');return;}
  activeTripId=id;gpsMode='gps';
  let last=0;
  watchId=navigator.geolocation.watchPosition(p=>{if(Date.now()-last<5000)return;last=Date.now();send(id,p.coords.latitude,p.coords.longitude);},()=>{stopGps();renderTrips();toast('Izin lokasi ditolak atau GPS tidak tersedia.');},{enableHighAccuracy:true});
  toast('GPS perangkat diaktifkan',true);
}
function updateDriverProgress(){
 for(const el of document.querySelectorAll('[data-trip-progress]')){
  const t=live.find(x=>String(x.trip_id)===el.dataset.tripProgress),r=routes.find(r=>r.id===t?.route_id);
  const pct=t?.progress_pct??0;
  el.querySelector('b').textContent=pct+'%';el.querySelector('.progress-track span').style.width=pct+'%';
  const stop=r?.stops.find(s=>s.id===t?.next_stop_id);el.querySelector('small').textContent=t?.off_route?'Posisi di luar rute':t?.stale?'GPS tidak mutakhir':stop?'Halte berikutnya: '+stop.name:pct===100?'Halte akhir tercapai':'Menunggu posisi terbaru';
 }
}
function renderDriverRoute(){const r=routes.find(r=>String(r.id)===$('rtSel').value);$('driverRoutePreview').innerHTML=r?'<div class="route-summary"><span class="route-badge" style="background:'+routeTheme(r).color+';color:'+routeTheme(r).ink+'">'+esc(r.code||'—')+'</span><div class="route-name"><strong>'+esc(routeDescription(r))+'</strong><span>'+r.stops.length+' halte · '+shortDistance(r.distance_m)+'</span></div></div>':''}
$('rtSel').onchange=renderDriverRoute;
async function startSim(id){
 stopGps();const t=trips.find(x=>x.id===id),r=routes.find(x=>x.id===t?.route_id);
 if(!r?.stops?.length)throw Error('Rute tidak ditemukan');
 const total=distanceOf(r);activeTripId=id;gpsMode='sim';let progress=0;
 const tick=()=>{if(progress>total){stopGps();renderTrips();toast('Simulasi sampai halte akhir. Akhiri perjalanan jika selesai.',true);return}const loc=pointAt(r,progress);send(id,loc[0],loc[1],'SIMULATION',Math.min(total,progress));if(progress===total){progress=total+1}else progress=Math.min(total,progress+Math.max(20,total/38))};
 tick();simTimer=setInterval(tick,1500);toast('Simulasi GPS berjalan mengikuti geometri jalan.',true)
}
(async()=>{
  initMap();
  showDriver();
  if(location.hash==='#driver')tab(false);
  try{await loadRoutes();await loadLive();if(token)await loadDriver();}
  catch(e){syncStatus(false);toast(e.message||'Tidak dapat memuat data.');}
  setInterval(()=>loadLive(),4000);
})();
