/* BuggyGo ITS - API tiruan untuk GitHub Pages (tanpa server).
   Meniru server.js: aturan BR-01..BR-06 dan Ekstra tetap berlaku.
   Data disimpan di localStorage browser ini saja. */
(function(){
  const realFetch=window.fetch.bind(window);
  const KEY='buggygo_static_v1';
  const USERS=[{id:1,name:'Pak Budi',username:'driver1',password:'driver123',role:'driver'},{id:2,name:'Pak Andi',username:'driver2',password:'driver123',role:'driver'}];
  const VEHICLES=[{id:1,vehicle_code:'BG-01',plate_number:'L 1001 IT',status:'AVAILABLE'},{id:2,vehicle_code:'BG-02',plate_number:'L 1002 IT',status:'AVAILABLE'},{id:3,vehicle_code:'BG-03',plate_number:'L 1003 IT',status:'MAINTENANCE'}];
  const SPEED_KMH=15;
  let campus=null, state=null, sessions={};
  try{sessions=JSON.parse(sessionStorage.getItem(KEY+'_s')||'{}')}catch{}
  const saveSessions=()=>{try{sessionStorage.setItem(KEY+'_s',JSON.stringify(sessions))}catch{}};
  function load(){try{state=JSON.parse(localStorage.getItem(KEY)||'null')}catch{state=null}
    if(!state)state={trips:[],locs:[],nextTrip:1,nextLoc:1};}
  function save(){try{localStorage.setItem(KEY,JSON.stringify(state))}catch{}}
  const now=()=>new Date().toISOString();
  const json=(code,body)=>new Response(JSON.stringify(body),{status:code,headers:{'Content-Type':'application/json'}});
  const err=(code,msg)=>json(code,{error:msg});
  const km=(a,b,c,d)=>{const R=6371,t=x=>x*Math.PI/180,dl=t(c-a),dn=t(d-b);const h=Math.sin(dl/2)**2+Math.cos(t(a))*Math.cos(t(c))*Math.sin(dn/2)**2;return 2*R*Math.asin(Math.sqrt(h))};

  function routeData(id){
    const def=campus.routes.find(r=>r.id===id); if(!def)return null;
    return {id:def.id,name:def.name,color:def.color,code:def.code,title:def.title,geometry:def.geometry,distance_m:def.distance_m,source:def.source,
      stops:def.stops.map(s=>({id:s.id??null,name:s.name,lat:s.lat,lng:s.lng,stop_order:s.stop_order,distance_m:s.distance_m,landmark:s.landmark}))};
  }
  function projectOnRoute(pos,route){
    const path=route.geometry||[];let best={distance_m:Infinity,progress_m:0},cum=0;const cos=Math.cos(pos.lat*Math.PI/180);
    for(let i=1;i<path.length;i++){const a=path[i-1],b=path[i],dx=(b[1]-a[1])*cos,dy=b[0]-a[0],px=(pos.lng-a[1])*cos,py=pos.lat-a[0];
      const t=Math.max(0,Math.min(1,(px*dx+py*dy)/(dx*dx+dy*dy||1)));const len=km(a[0],a[1],b[0],b[1])*1000;
      const off=km(pos.lat,pos.lng,a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t)*1000;
      if(off<best.distance_m)best={distance_m:off,progress_m:cum+len*t};cum+=len;}
    return best;
  }
  const userFrom=h=>sessions[(h||'').replace('Bearer ','')];
  function checkVehicle(vid,except=0){
    const v=VEHICLES.find(x=>x.id===vid); if(!v)return [404,'Kendaraan tidak ditemukan'];
    if(v.status==='MAINTENANCE')return [409,'Kendaraan sedang dalam perawatan'];                       // BR-01
    if(state.trips.some(t=>t.vehicle_id===vid&&t.status==='ACTIVE'&&t.id!==except))return [409,'Kendaraan masih memiliki perjalanan aktif']; // BR-02
  }
  function driverOnly(h){const u=userFrom(h);if(!u)return [null,err(401,'Silakan login')];
    if(u.role!=='driver')return [null,err(403,'Hanya driver yang dapat memulai perjalanan')];return [u,null]}      // BR-05

  function handle(path,method,body,headers){
    const url=new URL(path,'http://x'),p=url.pathname.replace(/^\/api/,'');
    if(p==='/login'&&method==='POST'){const u=USERS.find(x=>x.username===body?.username&&x.password===(body?.password||''));
      if(!u)return err(401,'Username atau password salah');const token=crypto.randomUUID(),user={id:u.id,name:u.name,role:u.role};
      sessions[token]=user;saveSessions();return json(200,{token,user});}
    if(p==='/vehicles'&&method==='GET')return json(200,VEHICLES.map(v=>({...v,operational_status:v.status==='MAINTENANCE'?'MAINTENANCE':state.trips.some(t=>t.vehicle_id===v.id&&t.status==='ACTIVE')?'ACTIVE':'AVAILABLE'})));
    if(p==='/routes'&&method==='GET')return json(200,campus.routes.map(r=>routeData(r.id)));
    if(p==='/trips'&&method==='GET'){const did=url.searchParams.get('driver_id');
      return json(200,state.trips.filter(t=>!did||String(t.driver_id)===did).slice().reverse().map(t=>({...t,vehicle_code:VEHICLES.find(v=>v.id===t.vehicle_id).vehicle_code,route_name:routeData(t.route_id).name,location_count:state.locs.filter(l=>l.trip_id===t.id).length})));}
    if(p==='/live'&&method==='GET'){
      const out=state.trips.filter(t=>t.status==='ACTIVE').map(t=>{const v=VEHICLES.find(x=>x.id===t.vehicle_id),d=USERS.find(x=>x.id===t.driver_id);
        const o={trip_id:t.id,vehicle_id:t.vehicle_id,route_id:t.route_id,start_time:t.start_time,vehicle_code:v.vehicle_code,plate_number:v.plate_number,driver_name:d.name};
        const ls=state.locs.filter(l=>l.trip_id===t.id);o.position=ls.length?(({lat,lng,recorded_at,source,progress_m})=>({lat,lng,recorded_at,source,progress_m}))(ls[ls.length-1]):null;
        const route=routeData(t.route_id);o.etas=[];o.progress_pct=null;o.stale=false;o.off_route=false;
        if(!o.position||!route)return o;
        o.stale=(Date.now()-Date.parse(o.position.recorded_at))>60000;
        const pr=projectOnRoute(o.position,route);o.off_route=pr.distance_m>120;
        const progress=o.position.source==='SIMULATION'&&Number.isFinite(o.position.progress_m)?Math.max(0,Math.min(route.distance_m||0,o.position.progress_m)):pr.progress_m;
        if(route.distance_m)o.progress_pct=Math.round(Math.min(100,Math.max(0,progress/route.distance_m*100)));
        if(o.stale||o.off_route)return o;
        o.etas=route.stops.map(s=>{const rem=Number.isFinite(s.distance_m)?s.distance_m-progress:km(o.position.lat,o.position.lng,s.lat,s.lng)*1000;
          const status=rem<-35?'passed':Math.abs(rem)<=35?'arriving':'upcoming';
          return {stop_id:s.id,name:s.name,status,minutes:status==='passed'?null:status==='arriving'?0:Math.max(1,Math.ceil(Math.max(0,rem)/1000/SPEED_KMH*60))};});
        o.next_stop_id=o.etas.find(e=>e.status!=='passed')?.stop_id||null;return o;});
      return json(200,out);}
    if(p==='/trips'&&method==='POST'){const [u,e]=driverOnly(headers.Authorization);if(e)return e;
      const {vehicle_id,route_id}=body||{};
      if(!vehicle_id||!route_id)return err(400,'vehicle_id dan route_id wajib diisi');
      if(!routeData(+route_id))return err(404,'Rute tidak ditemukan');
      const bad=checkVehicle(+vehicle_id);if(bad)return err(bad[0],bad[1]);
      const t={id:state.nextTrip++,vehicle_id:+vehicle_id,driver_id:u.id,route_id:+route_id,start_time:now(),end_time:null,status:'ACTIVE'};
      state.trips.push(t);save();return json(201,t);}
    let m=p.match(/^\/trips\/(\d+)$/);
    if(m&&method==='PUT'){const [u,e]=driverOnly(headers.Authorization);if(e)return e;
      const t=state.trips.find(x=>x.id===+m[1]);if(!t)return err(404,'Perjalanan tidak ditemukan');
      if(t.driver_id!==u.id)return err(403,'Perjalanan ini milik driver lain');
      if(t.status==='COMPLETED')return err(409,'Perjalanan sudah selesai');
      const vid=body?.vehicle_id??t.vehicle_id,rid=body?.route_id??t.route_id,st=body?.status??t.status;
      if(!routeData(+rid))return err(404,'Rute tidak ditemukan');
      if(!['ACTIVE','COMPLETED'].includes(st))return err(400,'Status tidak valid');
      if(st==='ACTIVE'){const bad=checkVehicle(+vid,t.id);if(bad)return err(bad[0],bad[1]);}
      Object.assign(t,{vehicle_id:+vid,route_id:+rid,status:st,end_time:st==='COMPLETED'?now():null});save();return json(200,t);}
    if(m&&method==='DELETE'){const [u,e]=driverOnly(headers.Authorization);if(e)return e;
      const t=state.trips.find(x=>x.id===+m[1]);if(!t)return err(404,'Perjalanan tidak ditemukan');
      if(t.driver_id!==u.id)return err(403,'Perjalanan ini milik driver lain');
      if(state.locs.some(l=>l.trip_id===t.id))return err(409,'Perjalanan sudah punya riwayat lokasi GPS, tidak dapat dihapus'); // Ekstra
      state.trips=state.trips.filter(x=>x.id!==t.id);save();return json(200,{deleted:true});}
    m=p.match(/^\/trips\/(\d+)\/locations$/);
    if(m&&method==='POST'){const [u,e]=driverOnly(headers.Authorization);if(e)return e;
      const t=state.trips.find(x=>x.id===+m[1]);if(!t)return err(404,'Perjalanan tidak ditemukan');
      if(t.driver_id!==u.id)return err(403,'Perjalanan ini milik driver lain');
      if(t.status==='COMPLETED')return err(409,'Perjalanan sudah selesai, lokasi GPS ditolak');   // BR-06
      if(t.status!=='ACTIVE')return err(409,'Perjalanan tidak aktif, lokasi GPS ditolak');        // BR-03
      const {lat,lng,source,progress_m}=body||{};
      if(!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>90||Math.abs(lng)>180)return err(400,'Koordinat GPS tidak valid');
      const mode=source==='SIMULATION'?'SIMULATION':'GPS',route=routeData(t.route_id);
      const progress=mode==='SIMULATION'&&Number.isFinite(progress_m)&&route?.distance_m?Math.max(0,Math.min(route.distance_m,progress_m)):null;
      state.locs.push({id:state.nextLoc++,trip_id:t.id,lat,lng,recorded_at:now(),source:mode,progress_m:progress});
      if(state.locs.length>2000)state.locs=state.locs.slice(-1000);save();return json(201,{ok:true});}
    return err(404,'Endpoint tidak ditemukan');
  }

  const ready=realFetch('data/campus-routes.json').then(r=>r.json()).then(j=>{campus=j;load();});
  window.fetch=async function(input,init){
    const url=typeof input==='string'?input:input.url;
    if(!/^\/api(\/|$)/.test(url)&&!/^api\//.test(url))return realFetch(input,init);
    await ready;load(); // baca ulang agar tab lain ikut sinkron
    let body;try{body=init?.body?JSON.parse(init.body):undefined}catch{}
    return handle(url,(init?.method||'GET').toUpperCase(),body,init?.headers||{});
  };
})();
