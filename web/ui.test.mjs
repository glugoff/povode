
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join,extname} from 'node:path';
import {tmpdir} from 'node:os';

const chrome=process.env.CHROME || (process.platform==='win32'?'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe':'chromium');
const version=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8')).version;
const wait=ms=>new Promise(r=>setTimeout(r,ms));
let pageURL=process.env.UI_URL;
const types={'.html':'text/html; charset=utf-8','.js':'application/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png'};
let testSnapshot;
const versions=new Map();
const shortPattern=/#r=[A-Za-z0-9_-]{16}$/;
const optionsFor=async link=>new URLSearchParams(process.env.UI_URL?
 (await (await fetch(new URL('/api/shared/'+new URL(link).hash.slice(3),link))).json()).options:
 versions.get(new URL(link).hash.slice(3)).options);
const testServer=createServer(async(req,res)=>{
 const pathname=new URL(req.url,'http://localhost').pathname;
 if(pathname==='/api/snap'){
  res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({Lat:55.779,Lon:49.103,DistanceM:453,Found:true,LimitM:500}));return;
 }
 if(pathname==='/api/route'){
  res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({
   Route:[[55.7865763,48.9850545],[55.7865178,49.0273284]],DistanceM:2640,Source:'Водный атлас OSM',GridM:0,SnappedA:316,SnappedB:25
  }));return;
 }
 if(pathname==='/api/road'&&req.method==='POST'){
  let body='';for await(const chunk of req)body+=chunk;
  const data=JSON.parse(body), points=(data.points??[data.a,data.b]).map(p=>[p.lat,p.lng]);
  const fitFixture=data.a?.lat===55.95;
  if(fitFixture)await wait(850);
  const route=fitFixture?[points[0],[55.99,49.29],points[1]]:points;
  res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({route,distanceM:3200,points}));return;
 }
 if(pathname==='/api/shared'&&req.method==='POST'){
  let body='';for await(const chunk of req)body+=chunk;
  testSnapshot=JSON.parse(body);
  const id=createHash('sha256').update(body).digest('base64url').slice(0,16);
  versions.set(id,testSnapshot);
  res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({id,optionsStored:!!testSnapshot.options}));return;
 }
 if(pathname.startsWith('/api/shared/')&&versions.has(pathname.slice(12))){
  res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(versions.get(pathname.slice(12))));return;
 }
 const staticPath=pathname==='/'?'index.html':pathname.slice(1);
 if(!/^[a-zA-Z0-9./-]+$/.test(staticPath)||staticPath.split('/').includes('..')){res.writeHead(400).end();return}
 try{
  const b=await readFile(new URL('./dist/'+staticPath,import.meta.url));
  res.writeHead(200,{'Content-Type':types[extname(staticPath)]||'application/octet-stream'}).end(b);
 }catch{res.writeHead(404).end()}
});
if(!pageURL){
 await new Promise(r=>testServer.listen(0,'127.0.0.1',r));
 pageURL='http://'+(process.env.UI_SATELLITE==='1'?'localhost':'127.0.0.1')+':'+testServer.address().port+'/';
}
const profile=await mkdtemp(join(tmpdir(),'povode-ui-'));
const browser=spawn(chrome,['--headless=new',...(process.platform==='linux'?['--no-sandbox']:[]),'--disable-gpu','--disable-background-networking','--disable-extensions','--no-first-run','--remote-debugging-port=0','--host-resolver-rules=MAP tile.openstreetmap.org ~NOTFOUND','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:'ignore'});
try{
 let port;
 for(let i=0;!port&&i<100;i++){try{port=(await readFile(join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0]}catch{await wait(80)}}
 assert.ok(port,'Chromium started');
 const tabs=await fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json());
 const sock=new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl);
 await new Promise((ok,no)=>{sock.addEventListener('open',ok,{once:true});sock.addEventListener('error',no,{once:true})});
 try{
  let seq=0;
  let sharedGets=0, routeGets=0;
  const calls=new Map();
  sock.onmessage=e=>{const o=JSON.parse(e.data);calls.get(o.id)?.(o);if(o.method==="Network.requestWillBeSent"){const p=new URL(o.params.request.url).pathname;if(p.startsWith("/api/shared/"))sharedGets++;if(p==="/api/route")routeGets++}};
  const satelliteResponses=new Set();
  let satelliteImages=0;
  if(process.env.UI_SATELLITE_LIVE==='1'){
   const onMessage=sock.onmessage;
   sock.onmessage=e=>{
    onMessage(e);
    const {method,params}=JSON.parse(e.data);
    if(method==='Network.responseReceived'){
     const r=params.response,u=new URL(r.url);
     if((r.status===200||r.status===304)&&r.mimeType.startsWith('image/')&&/(^|[.])yandex[.](ru|net|com)$/.test(u.hostname)&&/tile|satellite|core-sat/.test(u.hostname+u.pathname))satelliteResponses.add(params.requestId);
    }else if(method==='Network.loadingFinished'&&satelliteResponses.delete(params.requestId))satelliteImages++;
   };
  }
  const rpc=(method,params={})=>new Promise((ok,no)=>{
   const id=++seq;const t=setTimeout(()=>{calls.delete(id);no(Error('Timed out: '+method))},10000);
   calls.set(id,o=>{clearTimeout(t);calls.delete(id);o.error?no(Error(o.error.message)):ok(o.result)});
   sock.send(JSON.stringify({id,method,params}));
  });
  const run=async expression=>{
   const o=await rpc('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
   if(o.exceptionDetails)throw Error(o.exceptionDetails.exception?.description||o.exceptionDetails.text);
   return o.result.value;
  };
  const tap=async(sel,mobile)=>{
   if(mobile&&await run('(()=>{const el=document.querySelector('+JSON.stringify(sel)+');return !!el?.closest(\'#route-details\') && routePanel.dataset.collapsed===\'true\'})()'))await tap('#route-details-toggle',mobile);
   const [x,y]=await run("(()=>{const e=document.querySelector("+JSON.stringify(sel)+");if(e.closest('#trip-dialog,#route-details,#object-dialog,#about-dialog,#map-reset-dialog'))e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()");
   if(mobile){
    await rpc('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
    await rpc('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
   }else{
    for(const type of ['mousePressed','mouseReleased'])await rpc('Input.dispatchMouseEvent',{type,x,y,button:'left',clickCount:1});
   }
  };
  const resetRoute=async(selector,mobile)=>{
   await tap(selector,mobile);
   await until("byId('map-reset-dialog').open");
   await tap('#map-reset-confirm',mobile);
   await until("!mapResetPending");
  };
  const until=async expression=>{
   for(let i=0;i<75;i++){if(await run(expression))return;await wait(100)}
   assert.fail('Condition not reached: '+expression);
  };
  await rpc('Network.enable');
  for(const [width,height,mobile] of [[1280,780,false],[390,844,true],[320,568,true]]){
   await rpc('Page.navigate',{url:'about:blank'});
   await rpc('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:mobile?2:1,mobile});
   await rpc('Emulation.setTouchEmulationEnabled',{enabled:mobile});
   await rpc('Page.navigate',{url:pageURL});
   await until('typeof map !== "undefined" && !!document.querySelector(".leaflet-control-zoom-in")');
   if(process.env.UI_SATELLITE_LIVE==='1'){
    assert.equal(await run("typeof ymaps==='undefined' && !byId('satellite-layer').hidden && !document.querySelector('#satellite-key')"),true);
    if(new URL(pageURL).hash==="#r=satellitePreview")await until("!!snapshot && mapMarks.length===1 && tracks.length===1");
    const hadSnapshot=await run("!!snapshot");
    assert.equal(await run("byId('about').getBoundingClientRect().bottom<byId('trip-settings').getBoundingClientRect().top && byId('trip-settings').getBoundingClientRect().bottom<byId('satellite-layer').getBoundingClientRect().top && byId('satellite-layer').getBoundingClientRect().bottom<document.querySelector('.leaflet-control-zoom-in').getBoundingClientRect().top"),true,"layer is third under Settings");
    const priorSatelliteImages=satelliteImages;
    await tap('#satellite-layer',mobile);
    for(let i=0;i<100;i++){
     if(await run("byId('satellite-layer').getAttribute('aria-pressed')==='true' || byId('satellite-status').textContent.includes('не загрузился')"))break;
     await wait(150);
    }
    assert.equal(await run("byId('satellite-layer').getAttribute('aria-pressed')==='true' && !byId('map').inert"),true,'Yandex SDK initialized on localhost with the configured browser key');
    for(let i=0;i<100&&satelliteImages===priorSatelliteImages;i++)await wait(150);
    assert.ok(satelliteImages>priorSatelliteImages,'Yandex satellite image downloaded successfully');
    const check=await run(`(()=>{
     const c=[55.81,49.02], z=12, a=map.options.crs.latLngToPoint(L.latLng(c),z),b=ymaps.projection.wgs84Mercator.toGlobalPixels(c,z);
     const controls=['#about','#trip-settings','#locate','#quick-water','#quick-road','#quick-marks','#quick-tracks',...(!byId('share').hidden?['#share']:[]),'.leaflet-control-zoom-in','.leaflet-control-zoom-out'];
     return {projectionError:Math.hypot(a.x-b[0],a.y-b[1]),missing:controls.filter(sel=>{
      const e=document.querySelector(sel),r=e.getBoundingClientRect();
      return !r.width||!r.height||!e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
     }),backgroundHit:document.elementFromPoint(innerWidth/2,85)?.className.toString().slice(0,120),attribution:[...byId('satellite-map').querySelectorAll('a')].filter(e=>e.getBoundingClientRect().width>0).map(e=>({label:e.textContent?.trim().slice(0,80),hit:e.contains(document.elementFromPoint(e.getBoundingClientRect().x+2,e.getBoundingClientRect().y+2))}))}
    })()`);
    console.log(width+'x'+height+' live diagnostic: '+JSON.stringify(check));
    assert.ok(check.projectionError<1,'same ellipsoidal pixel projection');
    assert.deepEqual(check.missing,[],'all existing controls visible and clickable');
    await tap('#trip-settings',mobile);
    await until("tripDialog.open");
    await run("tripDialog.close()");
    await tap('#quick-tracks',mobile);
    await until("trackDrawingArmed");
    const count=await run('tracks.length');
    const tapMap=async(x,y)=>{
     if(mobile){
      await rpc('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
      await rpc('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
     }else for(const type of ['mousePressed','mouseReleased'])await rpc('Input.dispatchMouseEvent',{type,x,y,button:'left',clickCount:1});
    };
    await tapMap(Math.round(width/2),80);
    await until("drawingTrack?.parts[0]?.length===1");
    await tapMap(Math.round(width/2+30),125);
    await until("drawingTrack?.parts[0]?.length===2");
    await tap('#track-draw',mobile);
    await until("!trackDrawingArmed");
    assert.equal(await run('tracks.length'),count+1);
    if(process.env.UI_SATELLITE_SHARE==='1'){
     await run("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{write:async i=>{window.satLink=await (await i[0].getType('text/plain')).text()}}});true");
     await tap('#share',mobile);
     await until("!!window.satLink && !byId('share').hasAttribute('aria-busy')");
     const link=await run('satLink');
     assert.match(link,shortPattern);
     assert.equal((await optionsFor(link)).get('satellite'),'1');
     const prior=satelliteImages;
     await rpc('Page.navigate',{url:'about:blank'});
     await rpc('Page.navigate',{url:link});
     await until("typeof tracks!=='undefined' && tracks.length>0 && byId('satellite-layer').dataset.active==='true'");
     for(let i=0;i<100&&satelliteImages===prior;i++)await wait(150);
     assert.ok(satelliteImages>prior,'shared link loads actual satellite images');
     console.log(width+'x'+height+': public short share reopens with satellite automatically');
    }
    await tap('#satellite-layer',mobile);
    await until("byId('satellite-view').hidden && !byId('map').inert");
    assert.equal(await run("!!snapshot"),hadSnapshot);
    assert.equal(await run('tracks.length'),count+1);
    console.log(width+'x'+height+': live images, original tools, drawing and persistence across toggle OK');
    continue;
   }
   if(process.env.UI_SATELLITE==='1'){
    assert.equal(await run("!byId('satellite-layer').hidden && !window.ymaps"),true);
    assert.equal(await run("byId('about').getBoundingClientRect().bottom<byId('trip-settings').getBoundingClientRect().top && byId('trip-settings').getBoundingClientRect().bottom<byId('satellite-layer').getBoundingClientRect().top && byId('satellite-layer').getBoundingClientRect().bottom<document.querySelector('.leaflet-control-zoom-in').getBoundingClientRect().top"),true);
    await run(`(()=>{
     window.satLog=[];window.satFailure=true;
     window.ymaps={
      ready:(done,fail)=>satFailure?fail():done(),
      Map:class {
       constructor(el,state,options){satLog.push(['map',state,options,el.clientWidth,el.clientHeight]);this.center=state.center;this.zoom=state.zoom;window.satInstance=this;this.container={fitToViewport(){}}}
       getCenter(){return this.center} getZoom(){return this.zoom}
       setCenter(c,z){this.center=c;this.zoom=z;return Promise.resolve()}
       destroy(){satLog.push(['destroy'])}
      }
     };
     point('a',{lat:55.81,lng:49.02});
     window.satBefore=[location.href,map.getCenter(),map.getZoom(),mapMode,pins.a];
    })()`);
    await tap('#satellite-layer',mobile);
    await until("byId('satellite-status').textContent.includes('OSM') && byId('satellite-view').hidden && map.hasLayer(osmBasemap)");
    await run("window.satFailure=false");
    await tap('#satellite-layer',mobile);
    await until("byId('satellite-layer').getAttribute('aria-pressed')==='true' && !map.hasLayer(osmBasemap)");
    const rendered=await run('satLog');
    assert.equal(rendered[0][1].type,'yandex#satellite');
    assert.equal(rendered[0][2].suppressMapOpenBlock,false);
    assert.deepEqual(rendered[0].slice(3),[width,height]);
    assert.equal(await run("map.options.crs===L.CRS.EPSG3395 && pins.a===satBefore[4] && !byId('map').inert && getComputedStyle(document.querySelector('.panel')).visibility==='visible'"),true);
    await tap('#trip-settings',mobile);
    await until("tripDialog.open");
    await run("tripDialog.close()");
    await run("void map.setView([56.5,50],12,{animate:false})");
    await until("satInstance.center[0]===56.5 && satInstance.zoom===12");
    await tap('#satellite-layer',mobile);
    await until("byId('satellite-view').hidden && map.hasLayer(osmBasemap) && satLog.at(-1)[0]==='destroy'");
    assert.equal(await run("map.options.crs===L.CRS.EPSG3857 && map.getCenter().equals(L.latLng(56.5,50)) && map.getZoom()===12 && mapMode===satBefore[3] && pins.a===satBefore[4]"),true);
    await run("drawSnapshot({a:[55.81,49.02],b:[55.82,49.03],route:[[55.81,49.02],[55.82,49.03]],distanceM:2000,locks:[]});true");
    const save=async()=>{
     await run("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{write:async i=>{window.satLink=await (await i[0].getType('text/plain')).text()}}});window.satLink='';true");
     await tap('#share',mobile);
     await until("!!window.satLink && !byId('share').hasAttribute('aria-busy')");
     return run('satLink');
    };
    const osmLink=await save();
    assert.match(osmLink,shortPattern);
    assert.equal((await optionsFor(osmLink)).has('satellite'),false);
    await tap('#satellite-layer',mobile);
    await until("byId('satellite-layer').dataset.active==='true'");
    const satelliteLink=await save();
    assert.match(satelliteLink,shortPattern);
    assert.notEqual(satelliteLink,osmLink);
    assert.equal((await optionsFor(satelliteLink)).get('satellite'),'1');
    assert.equal(await save(),satelliteLink);
    const stub=await rpc('Page.addScriptToEvaluateOnNewDocument',{source:"window.ymaps={ready:done=>done(),Map:class{constructor(el,state){this.center=state.center;this.zoom=state.zoom;this.container={fitToViewport(){}}}setCenter(c,z){this.center=c;this.zoom=z;return Promise.resolve()}destroy(){}}}"});
    for(const url of [satelliteLink,osmLink]){
     await rpc('Page.navigate',{url:'about:blank'});
     await rpc('Page.navigate',{url});
     await until("typeof snapshot!=='undefined' && !!snapshot && typeof satelliteLayer!=='undefined'");
     await until("byId('satellite-layer').dataset.active==='"+String(url===satelliteLink)+"'");
     assert.equal(await run("map.options.crs==="+(url===satelliteLink?'L.CRS.EPSG3395':'L.CRS.EPSG3857')),true);
     assert.equal(await run("snapshot.distanceM"),2000);
     assert.equal(await save(),url,'unchanged reopened snapshot keeps its short link');
    }
    await rpc('Page.removeScriptToEvaluateOnNewDocument',{identifier:stub.identifier});
    console.log(width+'x'+height+': satellite projection, existing controls, short share round trip, legacy OSM and fallback OK');
    continue;
   }
   assert.equal(await run("document.querySelector('.brand,.fine')===null"),true);
   assert.deepEqual(await run("[...byId('route-details').querySelectorAll(':scope > section')].map(e=>e.id)"),['water-panel','road-panel','fuel-total','marks-controls','tracks-panel'],'routes and calculations precede the marks and tracks sections');
   assert.equal(await run("document.querySelector('#status').textContent"),'');
   assert.equal(await run("byId('share').hidden && [...document.querySelectorAll('button')].filter(e=>e.getAttribute('aria-label')?.startsWith('Поделиться')).length===1 && byId('share').parentElement.classList.contains('quick-modes')"),true,'share is one global control, hidden on a blank map');
   assert.equal(await run("getComputedStyle(document.querySelector('#clear')).display"),'none');
   const panelWidth=()=>run("document.querySelector('.panel').getBoundingClientRect().width");
   const idleWidth=await panelWidth();
   assert.equal(await run("byId('pick-b').getClientRects().length"),0,'water B is initially hidden');
   assert.ok(idleWidth<=230,'idle panel tightly fits visible buttons: '+idleWidth);
   assert.ok(await run("document.querySelector('.panel').getBoundingClientRect().right-Math.max(...['#quick-water','#quick-road','#quick-marks','#quick-tracks'].map(s=>document.querySelector(s).getBoundingClientRect().right))<=16"),'no surplus to the right of the buttons');
   assert.deepEqual(await run("[...document.querySelectorAll('.quick-modes button:not([hidden])')].map(e=>[e.id,e.getAttribute('aria-pressed'),e.clientWidth,e.clientHeight])"),['quick-water','quick-road','quick-marks','quick-tracks'].map(id=>[id,id==='quick-water'?'true':'false',44,44]));
   assert.equal(await run("mapMode==='water' && active==='a' && !points.a && !byId('water-panel').hidden"),true,'fresh map starts ready to place water A');
   assert.equal(await run("byId('quick-road').querySelector('svg path').getAttribute('d').includes('M8.5 20v-2') && byId('quick-road').querySelector('svg').getAttribute('stroke-width')===byId('quick-water').querySelector('svg').getAttribute('stroke-width')"),true,'curved road has dashed markings and matches the water glyph stroke width');
   assert.equal(await run("document.querySelector('#locate').getBoundingClientRect().width===document.querySelector('#locate').getBoundingClientRect().height"),true);
   assert.equal(await run("document.body.scrollWidth <= innerWidth"),true);
   const rightControls=await run(`['#about','#trip-settings','.leaflet-control-zoom-in','.leaflet-control-zoom-out','#locate'].map(sel=>{
    const button=document.querySelector(sel), r=button.getBoundingClientRect(), face=getComputedStyle(button,'::before');
    const hits=document.elementFromPoint(r.left+1,r.top+1)?.closest(sel)===button &&
     document.elementFromPoint(r.right-1,r.bottom-1)?.closest(sel)===button;
    return {sel,width:r.width,height:r.height,faceWidth:face.width,faceHeight:face.height,top:r.top,bottom:r.bottom,right:r.right,hits};
   })`);
   if(mobile){
    for(const c of rightControls){
     assert.deepEqual([c.width,c.height,c.faceWidth,c.faceHeight,c.hits],[44,44,'36px','36px',true],'small visible face; whole button is tappable: '+c.sel);
     assert.equal(c.right,rightControls[0].right,'right controls line up');
    }
    for(let i=1;i<rightControls.length;i++){
     const gap=rightControls[i].top-rightControls[i-1].bottom;
     assert.ok(gap>=0&&gap<=3,'touch targets do not overlap and have minimal gaps');
    }
   }else{
    assert.deepEqual(rightControls.map(c=>[c.width,c.height]),[[44,44],[44,44],[40,39],[40,39],[44,44]],'desktop control sizes stay the same');
    assert.ok(rightControls.every(c=>c.faceWidth==='auto'),'mobile coating is not used on desktop');
   }
   assert.equal(await run("document.querySelector('#about').getBoundingClientRect().bottom <= document.querySelector('.leaflet-control-zoom-in').getBoundingClientRect().top"),true);
   assert.equal(await run("document.querySelector('.leaflet-control-attribution a[href*=openstreetmap]')!==null"),true);
   assert.equal(await run("(async()=>{const r=await fetch(document.querySelector('link[rel=icon]').href);return r.ok&&r.headers.get('content-type').includes('image/svg+xml')})()"),true);
   await tap('#about',mobile);
   assert.equal(await run("document.querySelector('#about-dialog').open && !points.a && !points.b"),true);
   assert.match(await run('document.title'),/Измерить расстояние по реке/);
   assert.deepEqual(await run("[byId('support-link').href, byId('support-link').target, byId('support-link').rel]"),['https://pay.cloudtips.ru/p/212c9c0a','_blank','noopener noreferrer']);
   assert.equal(await run("(()=>{const b=byId('support-link'), card=b.closest('.about-support'), p=card.querySelector('p'), r=b.getBoundingClientRect();return Math.abs(r.left-p.getBoundingClientRect().left)<1 && r.height>=44 && p.querySelectorAll('br').length===1 && p.innerText.split(String.fromCharCode(10)).length===2})()"),true,'support button lines up with its two-line description');
   assert.equal(await run("!aboutDialog.querySelector('a[href=\\\"/splav.html\\\"]') && !document.getElementById('guide-dialog')"),true,'standalone guide is not shown in the info dialog');
   const help=await run("document.querySelector('#about-dialog').innerText");
   assert.deepEqual(await run("[...aboutDialog.querySelectorAll('.about-overview h2')].map(e=>e.textContent)"),['По воде в два клика','Что ещё можно сделать','Как отправить карту']);
   assert.match(help,/от истока одной малой реки до истока другой через водохранилище/u);
   assert.match(help,/Плотины и шлюзы при расчёте не учитываются/u);
   assert.match(help,/короткая ссылка со всеми нанесёнными объектами/u);
   assert.equal(await run("(()=>{const d=aboutDialog,a=d.querySelector('.about-author');return a.innerText.includes('Авдеев Михаил')&&a.compareDocumentPosition(d.querySelector('.about-contact'))===4&&d.scrollWidth<=d.clientWidth})()"),true,'author and contacts stay ordered without horizontal overflow');
   assert.equal(await run("document.querySelector('#about-dialog a[href^=mailto]').getAttribute('href')"),'mailto:glugoff@gmail.com');
   assert.equal(await run("!aboutDialog.querySelector('.about-help').open && !aboutDialog.querySelector('.about-help p').getClientRects().length"),true,'full help is collapsed by default');
   for(const term of ['500 м','GeoJSON','Как поделиться'])assert.ok(!help.includes(term),'hidden help must not crowd the info screen: '+term);
   await tap('.about-help summary',mobile);
   const fullHelp=await run("aboutDialog.querySelector('.about-help').innerText");
   for(const term of ['Как пользоваться','Волги и Камы','500 м','Топливо и время в пути','GeoJSON','Как поделиться','не лоция'])assert.ok(fullHelp.includes(term),term);
   await tap('.about-help summary',mobile);
   assert.deepEqual(await run("[...aboutDialog.querySelectorAll('footer .about-contact a')].map(a=>[a.textContent,a.getAttribute('href'),!!a.getClientRects().length])"),[['glugoff@gmail.com','mailto:glugoff@gmail.com',true],['@glugoff','https://t.me/glugoff',true]],'email and Telegram are visible in the author footer');
   assert.equal(await run("!aboutDialog.querySelector('#about-feedback') && aboutDialog.lastElementChild.tagName==='FOOTER'"),true,'footer contacts replace the collapsible section');
   assert.equal(await run("(()=>{const b=aboutDialog.querySelector('.about-close').getBoundingClientRect(),s=aboutDialog.querySelector('.about-close svg').getBoundingClientRect();return Math.abs(b.x+b.width/2-s.x-s.width/2)<.5&&Math.abs(b.y+b.height/2-s.y-s.height/2)<.5})()"),true,'info close icon is centered');
   for(const term of ['Подробная справка','Волги и Камы','не для навигации','Поддержать проект',version,'Что изменилось'])assert.ok(help.includes(term),term);
   assert.equal(await run("(()=>{const r=document.querySelector('dialog').getBoundingClientRect();return r.x>=0&&r.y>=0&&r.right<=innerWidth&&r.bottom<=innerHeight})()"),true);
   if(mobile) await tap('#about-dialog .about-close',mobile);
   else for(const type of ['keyDown','keyUp'])await rpc('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
   await until("!document.querySelector('#about-dialog').open && document.activeElement.id==='about'");
   assert.equal(await run("byId('about').getBoundingClientRect().bottom<=tripButton.getBoundingClientRect().top && tripButton.getBoundingClientRect().bottom<=document.querySelector('.leaflet-control-zoom-in').getBoundingClientRect().top"),true);

   const zoom=await run('map.getZoom()');await tap('.leaflet-control-zoom-in',mobile);await until('map.getZoom()==='+String(zoom+1));
   await tap('#trip-settings',mobile);
   await until("tripDialog.open && tripButton.getAttribute('aria-expanded')==='true'");
   assert.equal(await run("(()=>{const r=tripDialog.getBoundingClientRect();return r.x>=0&&r.y>=0&&r.right<=innerWidth&&r.bottom<=innerHeight})()"),true);
   assert.equal(await run("byId('water-options').hidden && byId('road-options').hidden && !fuelRate.getClientRects().length && !byId('road-fuel-rate').getClientRects().length"),true,'both sections start unchecked and collapsed');
   await tap('#water-calc-enabled',mobile);
   assert.equal(await run("!byId('water-options').hidden && byId('road-options').hidden"),true,'the two sections expand independently');
   await tap('#road-calc-enabled',mobile);
   assert.equal(await run("!byId('road-options').hidden && !!byId('road-fuel-rate').getClientRects().length"),true);
   assert.equal(await run("(()=>{const body=byId('trip-scroll'), footer=byId('trip-apply'), header=byId('trip-title'), box=tripDialog.getBoundingClientRect(), h=header.getBoundingClientRect().top, f=footer.getBoundingClientRect().top;body.scrollTop=body.scrollHeight;const scrolled=body.scrollHeight<=body.clientHeight||body.scrollTop>0;const same=h===header.getBoundingClientRect().top&&f===footer.getBoundingClientRect().top;body.scrollTop=0;return scrolled&&same&&getComputedStyle(tripDialog).overflowY==='hidden'&&body.getBoundingClientRect().right<box.right&&footer.getBoundingClientRect().bottom<=box.bottom})()"),true,'scrollbar stays inset, title and actions stay visible');
   await tap('#road-calc-enabled',mobile);
   assert.equal(await run("fuelRate.disabled && fuelRate.placeholder==='Например, 30' && fuelRate.value==='' && speed.disabled && byId('trip-summary').hidden"),true);
   assert.equal(await run("!tripDialog.textContent.includes('Для расчёта точки отправляются') && !!document.querySelector('.road-credit a')"),true);
   assert.equal(await run("(()=>{const group=tripDialog.querySelector('.trip-water'),field=fuelRate.closest('label'),r=group.getBoundingClientRect(),box=fuelRate.getBoundingClientRect();return getComputedStyle(group).borderRadius==='11px' && getComputedStyle(field).gridTemplateColumns.split(' ').length===2 && box.left>=r.left && box.right<=r.right})()"),true,'rounded groups and fields fit at this viewport');
   assert.equal(await run("(()=>{const b=tripDialog.querySelector('.about-close').getBoundingClientRect();const s=tripDialog.querySelector('.about-close svg').getBoundingClientRect();return Math.abs(b.x+b.width/2-s.x-s.width/2)<.5&&Math.abs(b.y+b.height/2-s.y-s.height/2)<.5})()"),true,'close icon is centered');
   for(const [id,toggle] of [['#trip-fuel-rate','#trip-fuel-on'],['#trip-speed','#trip-time-on']]){
    assert.equal(await run("(()=>{const f=document.querySelector("+JSON.stringify(id)+");const r=f.getBoundingClientRect();const style=getComputedStyle(f);return style.pointerEvents==='none'&&style.caretColor==='rgba(0, 0, 0, 0)'&&document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)!==f})()"),true,'disabled input has no visible caret or hit target');
    await tap(id,mobile);
    await until("document.activeElement===document.querySelector("+JSON.stringify(id)+") && document.querySelector("+JSON.stringify(toggle)+").checked");
    assert.equal(await run("tripButton.dataset.active==='false' && tripLinkParams().toString()===''"),true,'tap only enables the draft');
    assert.equal(await run("document.querySelector("+JSON.stringify(id)+").value"),id==='#trip-fuel-rate'?'30':'20');
    await tap(toggle,mobile);
    assert.equal(await run("document.querySelector("+JSON.stringify(id)+").disabled && !document.querySelector("+JSON.stringify(toggle)+").checked"),true,'checkbox can turn off the setting again');
   }
   await tap('#trip-dialog .about-close',mobile);
   await until("!tripDialog.open && tripButton.getAttribute('aria-expanded')==='false' && document.activeElement===tripButton");
   await tap('#trip-settings',mobile);
   assert.equal(await run("byId('water-options').hidden && !waterCalcInput.checked"),true,'closing does not apply the master switch');
   await tap('#water-calc-enabled',mobile);
   await tap('#trip-fuel-on',mobile);
   assert.equal(await run("tripButton.dataset.active==='false' && !fuelRate.disabled && byId('trip-summary').hidden"),true);
   assert.equal(await run("fuelRate.value==='30' && byId('trip-fuel-price').value==='65'"),true,'checking fuel fills rate and price');
   assert.equal(await run("!tripDialog.textContent.includes('необязательно')"),true);
   await tap('#trip-fuel-rate',mobile);
   await until('document.activeElement===fuelRate');
   assert.notEqual(await run("getComputedStyle(fuelRate).caretColor"),'rgba(0, 0, 0, 0)','enabled input accepts focus and shows its caret');
   await tap('#trip-time-on',mobile);
   assert.equal(await run("speed.value"),'20','checking time fills the speed');
   const input=(id,value)=>run("(()=>{const el=byId("+JSON.stringify(id)+");el.value="+JSON.stringify(value)+";el.dispatchEvent(new Event('input'));return true})()");
   await input('trip-fuel-rate','12,5');
   await input('trip-fuel-price','');
   await input('trip-speed','0');
   assert.equal(await run("speed.getAttribute('aria-invalid')==='true' && !byId('trip-hint').hidden"),true);
   await tap('#trip-ok',mobile);
   assert.equal(await run("tripDialog.open && document.activeElement===speed && tripButton.dataset.active==='false'"),true,'invalid draft is not applied');
   await input('trip-speed','12');
   await tap('#trip-ok',mobile);
   await until("!tripDialog.open && tripButton.getAttribute('aria-expanded')==='false' && document.activeElement===tripButton");
   assert.equal(await run("byId('trip-summary').hidden"),true,'nothing to estimate before routing');
   assert.equal(await run("mapMode==='water' && active==='a' && !byId('water-panel').hidden"),true);
   await run("map.fire('click',{latlng:L.latLng(55.778,49.103)});true");
   assert.equal(await run("getComputedStyle(document.querySelector('#clear')).display"),'none');
   const afterAWidth=await panelWidth();
   assert.equal(await run("byId('pick-b').getClientRects().length"),1,'placing water A reveals B');
   await run("finishDrag('a',pins.a)");
   assert.equal(await run("notice.hidden && notice.textContent==='' && points.a.lat!==55.778"),true,'snap moves A quietly');
   assert.equal(await panelWidth(),afterAWidth,'instructions wrap without widening the panel');
   await run("point('a',{lat:55.7865763,lng:48.9850545});point('b',{lat:55.7865178,lng:49.0273284});placingRoutePoint=false;window.routeDone=route();true");
   await until('!result.hidden && line?.getLayers().length===2');
   if(mobile){
    assert.equal(await run("routePanel.dataset.collapsed==='true' && !byId('overview-water').hidden && byId('overview-road').hidden && !routeDetails.getClientRects().length"),true);
    assert.match(await run("byId('overview-water').textContent"),/^По воде · /);
    await tap('#route-details-toggle',mobile);
   }else assert.equal(await run("!routeDetailsToggle.getClientRects().length && !!byId('share').getClientRects().length"),true);
   assert.equal(await run("document.querySelector('#clear').hidden"),false);
   assert.ok(await panelWidth()>=idleWidth,'finished panel expands to fit Reset and Share');
   assert.equal(await run("document.querySelector('.panel').getBoundingClientRect().right<=innerWidth && document.querySelector('#share').getBoundingClientRect().right<=document.querySelector('.panel').getBoundingClientRect().right"),true);
   const shareStyle=await run("(()=>{const s=byId('share'),t=byId('quick-tracks'),style=getComputedStyle(s),a=s.getBoundingClientRect(),b=t.getBoundingClientRect();return {gap:a.left-b.right,vertical:a.top-b.top,width:a.width,color:style.color,background:style.backgroundColor}})()");
   assert.ok(shareStyle.gap>=12&&Math.abs(shareStyle.vertical)<1&&shareStyle.width===44&&shareStyle.color==='rgb(255, 255, 255)'&&['rgb(7, 93, 102)','rgb(6, 73, 82)'].includes(shareStyle.background),'share has a distinct dark fill and gap while staying on the same row: '+JSON.stringify(shareStyle));
   assert.equal(await run("notice.hidden && notice.textContent===''") ,true,'no successful snap notice');
   assert.match(await run("document.querySelector('#distance').textContent"),/(км| м)$/);
   assert.equal(await run("!result.textContent.includes('по воде') && byId('distance-double').hidden"),true);
   assert.equal(await run("document.querySelector('#status').textContent"),'','no source or grid subtitle after successful route');


   const withEstimatesWidth=await panelWidth();
   assert.equal(await run("!byId('trip-summary').hidden && !byId('trip-fuel-row').hidden && !byId('trip-time-row').hidden"),true);
   const meters=await run('snapshot.distanceM');
   const fuel=meters/1000*12.5/100;
   const expectedFuel=fuel>0&&fuel<.5?'< 1 л':Math.round(fuel)+' л';
   const minutes=meters/1000/12*60;
   const rounded=Math.round(minutes), hours=Math.floor(rounded/60), remainder=rounded%60;
   const expectedTime=minutes>0&&rounded===0?'< 1 мин':hours?new Intl.NumberFormat('ru').format(hours)+' ч'+(remainder?' '+remainder+' мин':''):rounded+' мин';
   assert.equal(await run("byId('trip-fuel-value').textContent"),expectedFuel);
   assert.equal(await run("byId('trip-time-value').textContent"),expectedTime);
   if(!process.env.UI_URL){assert.equal(expectedFuel,'< 1 л');assert.equal(expectedTime,'13 мин')}
   const countBeforeTripSettings=routeGets;
   const baseDistance=await run("byId('distance').textContent");
   const number=new Intl.NumberFormat('ru',{maximumFractionDigits:0});
   const expectedDistance2=meters*2>=1000?new Intl.NumberFormat('ru',{maximumFractionDigits:1}).format(meters*2/1000)+' км':meters*2+' м';
   const expectedFuel2=fuel*2>0&&fuel*2<.5?'< 1 л':number.format(fuel*2)+' л';
   const m2=Math.round(minutes*2), h2=Math.floor(m2/60), r2=m2%60;
   const expectedTime2=minutes*2>0&&m2===0?'< 1 мин':h2?number.format(h2)+' ч'+(r2?' '+r2+' мин':''):m2+' мин';
   const doubles=()=>run("['distance-double','trip-fuel-double','trip-time-double'].map(id=>byId(id).hidden?null:byId(id).textContent)");
   const expectedDoubles=[expectedDistance2,expectedFuel2,expectedTime2];
   if(!process.env.UI_URL)assert.deepEqual([baseDistance,expectedDistance2,expectedFuel,expectedFuel2],['2,6 км','5,3 км','< 1 л','1 л'],'round trips are calculated before rounding');
   assert.deepEqual(await run("[tripDistance(1449.6),tripDistance(1450),tripRubles(.1),tripRubles(1.5),tripDuration(.7)]"),['1,4 км','1,5 км','< 1 ₽','2 ₽','1 мин'],'distance and estimates round only for display');
   await tap('#trip-settings',mobile);
   await tap('#trip-double',mobile);
   assert.deepEqual(await doubles(),[null,null,null],'doubling is not applied until OK');
   await tap('#trip-dialog .about-close',mobile);
   await until("!tripDialog.open && tripButton.getAttribute('aria-expanded')==='false'");
   assert.equal(await run("!tripDouble.checked"),true,'closing cancels the draft checkbox');
   await tap('#trip-round',mobile);
   await until("!byId('distance-double').hidden && byId('trip-round').getAttribute('aria-pressed')==='true'");
   await tap('#trip-settings',mobile);
   assert.equal(await run("tripDouble.checked && !roadDoubleInput.checked"),true,'quick water toggle syncs to its checkbox');
   await tap('#trip-dialog .about-close',mobile);
   await until("!tripDialog.open");
   assert.deepEqual(await doubles(),expectedDoubles);
   const typography=await run(`['distance','trip-fuel-value','trip-time-value','distance-double','trip-fuel-double','trip-time-double'].map(id=>{
    const el=byId(id), style=getComputedStyle(el), box=el.getBoundingClientRect();
    return {size:parseFloat(style.fontSize),weight:Number(style.fontWeight),visible:box.width>0&&box.right<=innerWidth};
   })`);
   assert.ok(typography.every(t=>t.visible),'no value overflows the viewport');
   for(let i=0;i<3;i++){assert.ok(typography[i+3].size>typography[i].size);assert.ok(typography[i+3].weight>typography[i].weight)}
   assert.equal(await run("!byId('trip-round').hidden && getComputedStyle(byId('distance')).order==='1'"),true);
   assert.equal(await run("byId('distance').textContent"),baseDistance);
   assert.equal(await run("document.body.scrollWidth <= innerWidth && byId('share').getBoundingClientRect().right<=innerWidth"),true);
   await tap('#trip-settings',mobile);
   await tap('#trip-double',mobile);
   await tap('#trip-ok',mobile);
   await until("!tripDialog.open && byId('distance-double').hidden");
   assert.equal(await run("byId('trip-round').getAttribute('aria-pressed')"),'false','settings sync back to the quick toggle');
   await tap('#trip-settings',mobile);
   await input('trip-fuel-rate','50');
   await tap('#trip-time-on',mobile);
   assert.equal(await run("tripLinkParams().toString()"),'fuel=12.5&speed=12','unconfirmed draft is not shared');
   assert.equal(await run("byId('trip-fuel-value').textContent"),expectedFuel,'unconfirmed changes leave the result alone');
   await tap('#trip-dialog .about-close',mobile);
   await until("!tripDialog.open && tripButton.getAttribute('aria-expanded')==='false'");
   assert.equal(await run("fuelOn.checked && timeOn.checked && fuelRate.value==='12,5'"),true,'close discards both values and toggles');
   assert.equal(await run("tripLinkParams().toString()"),'fuel=12.5&speed=12');
   if(!mobile){
    await tap('#trip-settings',false);
    await input('trip-speed','24');
    for(const type of ['keyDown','keyUp'])await rpc('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await until("!tripDialog.open && tripButton.getAttribute('aria-expanded')==='false'");
    assert.equal(await run("speed.value"),'12','Escape discards the draft');
   }
   await tap('#trip-settings',mobile);
   await tap('#trip-fuel-on',mobile);
   assert.equal(await run("!byId('trip-fuel-row').hidden"),true,'toggling only edits the draft');
   await tap('#trip-ok',mobile);
   await until("!tripDialog.open && tripButton.getAttribute('aria-expanded')==='false' && byId('trip-fuel-row').hidden && !byId('trip-time-row').hidden");
   await tap('#trip-reset',mobile);
   assert.equal(await run("!fuelOn.checked && !timeOn.checked && byId('trip-summary').hidden && tripButton.dataset.active==='false' && !result.hidden && snapshot!==null"),true);
   assert.equal(await panelWidth(),withEstimatesWidth,'trip estimates do not widen the panel');
   assert.equal(routeGets,countBeforeTripSettings,'editing estimates does not recalculate the route');

   if(process.env.UI_SHARE==='1'){
    const shape=await run("JSON.stringify([snapshot.route,snapshot.a,snapshot.b,snapshot.distanceM])");
    await run("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{write:async items=>{const blob=await items[0].getType('text/plain');window.copiedShare=await blob.text()}}})");
    const copy=async()=>{
     await run("window.copiedShare=''");
     await tap('#share',mobile);
     await until("!!window.copiedShare && !byId('share').hasAttribute('aria-busy')");
     return run("window.copiedShare");
    };
    const legacy=await copy();
    assert.match(legacy,/#r=[A-Za-z0-9_-]{16}$/);
    await tap('#trip-settings',mobile);
    await tap('#water-calc-enabled',mobile);
    await tap('#trip-fuel-on',mobile);
    assert.equal(await run("byId('trip-fuel-price').value"),'65');
    await input('trip-fuel-price','');
    await tap('#trip-ok',mobile);
    const fuelOnly=await copy();
    assert.match(fuelOnly,shortPattern);
    assert.notEqual(fuelOnly,legacy);
    assert.equal((await optionsFor(fuelOnly)).get('fuel'),'12.5');
    assert.equal((await optionsFor(fuelOnly)).has('fuelPrice'),false,'a cleared price does not block saving and is not shared');
    assert.equal(await copy(),fuelOnly,'identical shares match');
    await tap('#trip-settings',mobile);
    await tap('#trip-time-on',mobile);
    await tap('#trip-ok',mobile);
    const base=await copy();
    assert.match(base,shortPattern);
    assert.notEqual(base,fuelOnly);
    assert.equal((await optionsFor(base)).get('speed'),'12');
    await tap('#trip-settings',mobile);
    assert.equal(await run("byId('trip-cost-row').hidden"),true,'price is optional');
    await input('trip-fuel-price','-1');
    await tap('#trip-ok',mobile);
    assert.equal(await run("tripDialog.open && byId('trip-fuel-price').getAttribute('aria-invalid')==='true'"),true);
    await input('trip-fuel-price','60,5');
    await tap('#trip-double',mobile);
    await tap('#trip-ok',mobile);
    await until("!tripDialog.open && tripButton.getAttribute('aria-expanded')==='false'");
    const beforeRuler=routeGets;
    assert.equal(await run("getComputedStyle(byId('quick-tracks')).color"),await run("getComputedStyle(aboutButton).color"));
    await tap('#quick-tracks',mobile);
    assert.equal(await run("!byId('tracks-panel').hidden && trackDrawingArmed && drawingTrack===null && document.activeElement===byId('track-draw')"),true,'tracks arms and focuses drawing without creating an empty track');
    assert.equal(await run("byId('quick-tracks').getAttribute('aria-pressed')"),'true');
    assert.equal(await run("getComputedStyle(byId('quick-tracks')).color"),'rgb(116, 54, 163)');
    assert.equal(await run("getComputedStyle(byId('quick-tracks')).backgroundColor"),'rgb(241, 229, 250)');
    if(mobile){
     const surface=sel=>run("(()=>{const e=document.querySelector("+JSON.stringify(sel)+"),b=getComputedStyle(e),f=getComputedStyle(e,'::before');return [b.backgroundColor,b.boxShadow,b.borderTopWidth,f.backgroundColor,f.borderRadius]})()");
     assert.deepEqual(await surface('#trip-settings'),['rgba(0, 0, 0, 0)','none','0px','rgb(213, 239, 235)','8px']);
    }
    const mapTap=async(x,y)=>{
     if(mobile){
      await rpc('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
      await rpc('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
     }else{
      for(const type of ['mousePressed','mouseReleased'])await rpc('Input.dispatchMouseEvent',{type,x,y,button:'left',clickCount:1});
     }
    };
    await mapTap(45,90); await until('tracks[0].parts[0].length===1');
    await mapTap(140,90); await until('tracks[0].parts[0].length===2');
    await mapTap(140,170); await until('tracks[0].parts[0].length===3');
    const ruler=await run("tracks[0].parts[0].map(p=>p.join(',')).join(';')");
    const rulerLabel=await run("document.querySelector('.track-total').textContent");
    assert.match(rulerLabel,/^[0-9][0-9\s]*(?:,[0-9])? (?:км|м)$/u);
    assert.equal(await run("document.querySelectorAll('.track-total').length"),1);
    await tap('#trip-settings',mobile);
    assert.equal(await run("!tripDialog.querySelector('#track-each') && !tripDialog.querySelector('#marks-enabled')"),true,'track and marker settings no longer live in the trip dialog');
    await tap('#trip-dialog .about-close',mobile);
    assert.equal(await run("document.querySelectorAll('.track-total').length"),1,'closing without OK discards the draft');
    await tap('#track-intermediate',mobile);
    assert.equal(await run("trackEach && byId('track-intermediate').checked"),true,'panel toggle applies immediately');
    const labels=await run("[...document.querySelectorAll('.track-total')].map(e=>e.textContent)");
    const expected=await run("(()=>{let sum=0;return tracks[0].parts[0].map((p,i)=>{if(i)sum+=map.distance(tracks[0].parts[0][i-1],p);return sum<1000?Math.round(sum)+' м':new Intl.NumberFormat('ru',{maximumFractionDigits:1}).format(sum/1000)+' км'})})()");
    assert.deepEqual(labels,expected.slice(1));
    assert.equal(labels[1],rulerLabel);
    await tap('#track-intermediate',mobile);
    assert.equal(await run("!trackEach && !byId('track-intermediate').checked && document.querySelectorAll('.track-total').length===1"),true,'only the endpoint remains when intermediate distances are off');
    await tap('#track-intermediate',mobile);
    assert.equal(await run("JSON.stringify([snapshot.route,snapshot.a,snapshot.b,snapshot.distanceM])"),shape);
    assert.equal(routeGets,beforeRuler,'ruler taps do not recalculate water routing');
    assert.deepEqual(await run("readCoordinateList('1,2;91,0')"),[]);
    const shared=await copy();
    assert.match(shared,shortPattern);
    assert.deepEqual(Object.fromEntries(await optionsFor(shared)),{fuel:'12.5',speed:'12',fuelPrice:'60.5',double:'1',tracks:JSON.stringify([['Трек 1',1,[ruler.split(';').map(p=>p.split(',').map(Number))],await run('tracks[0].preset')]]),trackEach:'1'});
    sharedGets=0;routeGets=0;
    // A new navigation with no cookies and a cold JS context must load the same snapshot.
    await rpc('Network.clearBrowserCookies');
    await rpc('Page.navigate',{url:'about:blank'});
    await until("location.href==='about:blank'");
    await rpc('Page.navigate',{url:shared});
    await until('location.hash.startsWith("#r=") && typeof snapshot !== "undefined" && snapshot!==null');
    assert.equal(await run("JSON.stringify([snapshot.route,snapshot.a,snapshot.b,snapshot.distanceM])"),shape);
    assert.deepEqual(await run("[...document.querySelectorAll('.track-total')].map(e=>e.textContent)"),labels);
    assert.equal(await run("tracks[0].parts[0].map(p=>p.join(',')).join(';')"),ruler);
    assert.equal(sharedGets,1,'route loaded by its published ID');
    assert.equal(routeGets,0,'shared routes must not be recomputed');
    assert.equal(await run("mapMode!=='tracks' && !trackDrawingArmed && !byId('track-intermediate-row').hidden && byId('track-draw').hidden && !byId('trip-dialog').querySelector('#track-intermediate')"),true,'a shared water route with a track shows its toggle without entering drawing mode');
    await tap('#track-intermediate',mobile);
    assert.equal(await run("!trackEach && !trackDrawingArmed && !!snapshot && tracks.length===1 && document.querySelectorAll('.track-total').length===1"),true,'turning off intermediate distances preserves the shared track, its final distance, and the water route');
    await tap('#track-intermediate',mobile);
    assert.deepEqual(await run("[...document.querySelectorAll('.track-total')].map(e=>e.textContent)"),labels);
    assert.deepEqual(await doubles(),expectedDoubles,'shared link restores ×2 and all values');
    assert.equal(await run("fuelOn.checked && timeOn.checked && fuelRate.value==='12,5' && speed.value==='12' && tripButton.dataset.active==='true'"),true);
    assert.equal(await run("byId('trip-fuel-value').textContent"),expectedFuel);
    assert.equal(await run("byId('trip-time-value').textContent"),expectedTime);
    assert.equal(await run("byId('trip-fuel-price').value"),'60,5');
    const fuelCost=meters/1000*12.5/100*60.5;
    assert.equal(await run("byId('trip-cost-value').textContent"),number.format(fuelCost)+' ₽');
    assert.equal(await run("byId('trip-cost-double').textContent"),number.format(fuelCost*2)+' ₽');
    await run("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{write:()=>Promise.reject(new Error('denied'))}})");
    await tap('#share',mobile);
    await until("document.querySelector('#link-dialog').open");
    assert.equal(await run("document.querySelector('#share-link').value"),shared);
    await tap('#link-dialog button',mobile);
    await until("!document.querySelector('#link-dialog').open");
    await tap('#trip-settings',mobile);
    await tap('#trip-reset-draft',mobile);
    assert.equal(await run("!fuelOn.checked && !timeOn.checked && !tripDouble.checked && !waterCalcInput.checked && !roadCalcInput.checked && !fuelRate.value && !speed.value"),true);
    await tap('#trip-dialog .about-close',mobile);
    assert.equal(await run("trackEach && appliedDouble && appliedTrip.fuel.enabled && appliedTrip.speed.enabled"),true,'reset draft is discarded without OK');
    await tap('#trip-settings',mobile);
    await tap('#trip-reset-draft',mobile);
    await tap('#trip-ok',mobile);
    assert.equal(await run("trackEach && !appliedDouble && !appliedTrip.fuel.enabled && !appliedTrip.speed.enabled && !!snapshot && tracks[0].parts[0].length===3 && document.querySelectorAll('.track-total').length===2"),true,'reset preserves tracks, track labels and the route while clearing estimates');
    assert.equal(await run("!drawingTrack && tracks[0].parts[0].length===3"),true,'opening shared ruler geometry does not turn on measurement');
    if(await run("mapMode!=='tracks'"))await tap('#quick-tracks',mobile);
    await tap('#track-list .track-delete',mobile);
    assert.equal(await run("!drawingTrack && tracks.length===0 && !document.querySelector('.track-total') && !!snapshot"),true);
    await tap('#quick-tracks',mobile);
    await rpc('Page.navigate',{url:'about:blank'});
    await until("location.href==='about:blank'");
    await rpc('Page.navigate',{url:legacy});
    await until('location.hash.startsWith("#r=") && typeof snapshot !== "undefined" && snapshot!==null');
    assert.equal(await run("!fuelOn.checked && !timeOn.checked && byId('trip-summary').hidden"),true,'old links still open without settings');
    await rpc('Page.navigate',{url:'about:blank'});
    await until("location.href==='about:blank'");
    await rpc('Page.navigate',{url:legacy+'&fuel=-1&speed=12&double=1'});
    await until('location.hash.endsWith("&double=1") && typeof snapshot !== "undefined" && snapshot!==null');
    assert.equal(await run("!fuelOn.checked && timeOn.checked && byId('trip-fuel-row').hidden && !byId('trip-time-row').hidden"),true,'invalid settings are ignored independently');
    assert.deepEqual(await doubles(),[expectedDoubles[0],null,expectedDoubles[2]]);
   }
   if(!process.env.UI_URL){
    assert.equal(await run("!roadEnabled && byId('road-panel').hidden"),true,'roads default off');
    const water=await run("JSON.stringify(snapshot)");
    await tap('#trip-settings',mobile);
    assert.deepEqual(await run("[...tripDialog.querySelectorAll('legend')].map(e=>e.textContent)"),['По воде','По дорогам']);
    assert.equal(await run("[...tripDialog.querySelectorAll('.trip-group')].every(g=>{const h=g.querySelector('legend'),t=g.querySelector('.trip-toggle'),a=getComputedStyle(h),b=getComputedStyle(t),r=h.getBoundingClientRect(),s=t.getBoundingClientRect();return parseFloat(a.fontSize)>parseFloat(b.fontSize)&&Number(a.fontWeight)>Number(b.fontWeight)&&s.left>r.left&&s.height>=44})"),true,'section headings are larger and options are indented with full touch targets');
    await tap('#road-calc-enabled',mobile);
    await tap('#road-fuel-on',mobile);
    await tap('#trip-ok',mobile);
    await until("!tripDialog.open");
    assert.equal(await run("!roadEnabled && byId('road-panel').hidden && roadCalcEnabled && appliedRoadTrip.fuel.enabled"),true,'road estimates can be configured independently of the map tool');
    assert.equal(await run("tripLinkParams().get('roadFuel')"),'10','preconfigured road estimates can be shared before a road route exists');
    await tap('#trip-settings',mobile);
    await tap('#road-calc-enabled',mobile);
    await tap('#trip-ok',mobile);
    await until("!tripDialog.open");
    assert.equal(await run("!roadCalcEnabled && !tripLinkParams().has('roadFuel')"),true,'turning off a section removes its estimates from sharing');
    await tap('#quick-road',mobile);
    assert.equal(await run("roadEnabled && !byId('road-panel').hidden && roadActive==='a'"),true);
    const selected=()=>run("[...document.querySelectorAll('.route-key[aria-pressed=true]')].map(e=>e.id)");
    assert.deepEqual(await selected(),['road-a']);
    assert.equal(await run("byId('road-b').getClientRects().length"),0,'road B is initially hidden');
    await tap('#pick-b',mobile);
    assert.deepEqual(await selected(),['pick-b']);
    await tap('#quick-road',mobile);
    assert.deepEqual(await selected(),['road-a']);
    await tap('#road-a',mobile);
    assert.deepEqual(await selected(),[]);
    await run("map.fire('click',{latlng:L.latLng(55.8,49.1)});true");
    assert.equal(await run("!roadPoints.a && active===null"),true);
    await tap('#road-a',mobile);
    await run("window.roadNativeFetch=window.fetch;window.roadCalls=0;window.fetch=(url,options)=>{if(url!=='/api/road')return roadNativeFetch(url,options);window.roadCalls++;window.roadBody=JSON.parse(options.body);return Promise.resolve(new Response(JSON.stringify({route:[[55.8,49.1],[55.807,49.102],[55.811,49.105],[55.81,49.11]],distanceM:1700,points:[[55.8,49.1],[55.81,49.11]]})))};map.fire('click',{latlng:L.latLng(55.8,49.1)});true");
    assert.equal(await run("roadActive==='b' && byId('road-b').getClientRects().length===1"),true,'placing road A reveals and selects B');
    assert.equal(await run("window.roadCalls"),0);
    await run("map.fire('click',{latlng:L.latLng(55.81,49.11)});true");
    await until("!byId('road-distance').hidden && roadLine.getLayers().length===2");
    assert.deepEqual(await run("window.roadBody"),{a:{lat:55.8,lng:49.1},b:{lat:55.81,lng:49.11}});
    assert.equal(await run("roadMeters===1700 && roadLine.getLayers().every(p=>p.options.smoothFactor===0 && p.getLatLngs().length===4)"),true,'both strokes preserve road bends without changing the engine distance');
    assert.equal(await run("JSON.stringify(snapshot)"),water,'road calculation does not change the water route');
    const waterTrip=await run("JSON.stringify([appliedTrip,appliedDouble])");
    assert.equal(await run("byId('road-trip-summary').hidden"),true);
    await tap('#road-trip-round',mobile);
    assert.equal(await run("appliedRoadDouble && roadDoubleInput.checked && byId('road-distance-double').textContent==='3,4 км' && byId('road-trip-round').getAttribute('aria-pressed')==='true'"),true);
    assert.equal(await run("JSON.stringify([appliedTrip,appliedDouble])"),waterTrip);
    await tap('#trip-settings',mobile);
    assert.equal(await run("roadDoubleInput.checked"),true,'quick road toggle syncs to its checkbox');
    await tap('#road-double',mobile);
    await tap('#trip-ok',mobile);
    assert.equal(await run("byId('road-distance-double').hidden && byId('road-trip-round').getAttribute('aria-pressed')==='false'"),true);
    if(mobile)await tap('#route-details-toggle',mobile);
    await tap('#trip-settings',mobile);
    await tap('#road-fuel-on',mobile);
    assert.equal(await run("byId('road-fuel-rate').value==='10' && byId('road-trip-fuel-price').value==='65' && byId('road-fuel-on').checked"),true);
    await input('road-fuel-rate','9');
    await tap('#road-fuel-rate',mobile);
    assert.equal(await run("byId('road-fuel-rate').value"),'9','an existing value is not replaced');
    await input('road-fuel-rate','10');
    await input('road-trip-fuel-price','65');
    await tap('#road-time-on',mobile);
    assert.equal(await run("byId('road-speed').value"),'60','checking road time fills its speed');
    await tap('#road-double',mobile);
    await tap('#trip-ok',mobile);
    const roadValues=()=>run("['road-trip-fuel-value','road-trip-time-value','road-distance-double','road-trip-fuel-double','road-trip-time-double'].map(id=>byId(id).textContent)");
    assert.deepEqual(await roadValues(),['< 1 л','2 мин','3,4 км','< 1 л','3 мин']);
    assert.equal(await run("byId('road-trip-cost-value').textContent"),'11 ₽');
    assert.equal(await run("byId('road-trip-cost-double').textContent"),'22 ₽');
    assert.equal(await run("byId('fuel-total-value').textContent"),'22 ₽');
    assert.equal(await run("byId('fuel-total-note').textContent"),'Учтено топливо только для дорог.');
    assert.equal(await run("byId('trip-cost-row').hidden && appliedFuelPrice===''"),true,'road fuel price stays independent');
    assert.equal(await run("JSON.stringify([appliedTrip,appliedDouble])"),waterTrip);
    assert.equal(await run("window.roadCalls"),1,'changing road estimates does not recalculate the route');
    if(mobile){
     assert.equal(await run("!routeDetails.getClientRects().length && !byId('overview-road').hidden && !byId('overview-water').hidden"),true);
     assert.equal(await run("byId('overview-road').textContent"),'По дорогам · 3,4 км туда-обратно');
     const compactHeight=await run('routePanel.clientHeight');
     await tap('#route-details-toggle',mobile);
     assert.equal(await run("routeDetailsToggle.getAttribute('aria-expanded')==='true' && getComputedStyle(routeDetails).overflowY==='auto' && routePanel.clientHeight<=innerHeight*.48 && routePanel.getBoundingClientRect().right<byId('locate').getBoundingClientRect().left"),true);
     await tap('#route-details-toggle',mobile);
     assert.equal(await run('routePanel.clientHeight'),compactHeight);
    }
    await tap('#road-trip-reset',mobile);
    assert.equal(await run("byId('road-trip-summary').hidden && byId('road-distance-double').hidden && !!roadLine && !!snapshot && byId('fuel-total').hidden"),true);
    assert.equal(await run("JSON.stringify([appliedTrip,appliedDouble])"),waterTrip);

    assert.equal(await run("document.querySelector('.water-heading').textContent"),'По воде');
    assert.equal(await run("document.querySelector('.road-heading').textContent"),'По дорогам');
    await tap('#road-add',mobile);
    assert.deepEqual(await run("[...document.querySelectorAll('#road-panel .route-key')].map(e=>e.id)"),['road-a','road-b','road-c','road-add']);
    const roadColors=()=>run("roadKeys.map(k=>[getComputedStyle(byId('road-'+k).querySelector('.letter')).backgroundColor,roadPins[k]?getComputedStyle(roadPins[k].getElement().querySelector('.map-point')).backgroundColor:null])");
    const start='rgb(255, 242, 214)', via='rgb(255, 223, 175)', end='rgb(248, 204, 173)';
    assert.deepEqual(await roadColors(),[[start,start],[via,via],[end,null]]);
    await run("window.fetch=(url,options)=>{if(url!=='/api/road')return roadNativeFetch(url,options);window.roadCalls++;window.roadBody=JSON.parse(options.body);const vertices=roadBody.points.map(p=>[p.lat,p.lng]);return Promise.resolve(new Response(JSON.stringify({route:vertices,distanceM:3200,points:vertices})))};map.fire('click',{latlng:L.latLng(55.82,49.12)});true");
    await until("!byId('road-distance').hidden && byId('road-distance').textContent==='3,2 км' && roadMeters===3200");
    assert.deepEqual(await run("window.roadBody"),{points:[{lat:55.8,lng:49.1},{lat:55.81,lng:49.11},{lat:55.82,lng:49.12}]});
    assert.deepEqual(await roadColors(),[[start,start],[via,via],[end,end]]);
    assert.equal(await run("window.roadCalls"),2,'one API call per complete road route');
    assert.equal(await run("JSON.stringify(snapshot)"),water);

    if(process.env.UI_SHARE==='1'){
     await tap('#trip-settings',mobile);
     if(!await run('waterCalcInput.checked'))await tap('#water-calc-enabled',mobile);
     if(!await run('roadCalcInput.checked'))await tap('#road-calc-enabled',mobile);
     await tap('#trip-fuel-rate',mobile);
     await input('trip-fuel-rate','12');
     await input('trip-fuel-price','55');
     if(!await run('tripDouble.checked'))await tap('#trip-double',mobile);
     await tap('#road-fuel-rate',mobile);
     await tap('#road-speed',mobile);
     await tap('#road-double',mobile);
     await tap('#trip-ok',mobile);
     await tap('#quick-tracks',mobile);
     await tap('#track-draw',mobile);
     await run("addTrackPoint({lat:55.8,lng:49.1});addTrackPoint({lat:55.81,lng:49.11});true");
     if(!await run('trackEach'))await tap('#track-intermediate',mobile);
     const copyRoute=async sel=>{
      await run("window.combinedLink='';Object.defineProperty(navigator,'clipboard',{configurable:true,value:{write:async i=>{window.combinedLink=await (await i[0].getType('text/plain')).text()}}});true");
      await tap(sel,mobile);
      await until("!!window.combinedLink");
      return run("window.combinedLink");
     };
     const mixed=await copyRoute('#share');
     assert.match(mixed,shortPattern);
     const params=await optionsFor(mixed);
     assert.equal(params.get('roadVia'),'55.8,49.1;55.81,49.11;55.82,49.12');
     for(const [key,value] of Object.entries({fuel:'12',fuelPrice:'55',double:'1',roads:'1',roadFuel:'10',roadFuelPrice:'65',roadSpeed:'60',roadDouble:'1',trackEach:'1'}))assert.equal(params.get(key),value,key);
     await resetRoute('#clear',mobile);
     assert.equal(await run("!snapshot && !byId('share').hidden"),true);
     const roadOnly=await copyRoute('#share');
     assert.match(roadOnly,shortPattern);
     assert.equal((await optionsFor(roadOnly)).get('roadVia'),params.get('roadVia'));
     assert.notEqual(roadOnly,mixed);
     for(const shared of [roadOnly,mixed]){
      await rpc('Page.navigate',{url:'about:blank'});
      await until("location.href==='about:blank'");
      await rpc('Page.navigate',{url:shared});
      await until("typeof roadMeters!=='undefined' && roadMeters===3200");
      assert.deepEqual(await run("roadKeys"),['a','b','c']);
      assert.equal(await run("!!snapshot"),shared===mixed);
      assert.equal(await run("byId('fuel-total-value').textContent"),shared===mixed?'76 ₽':'42 ₽');
      assert.equal(await run("byId('fuel-total-note').hidden"),true);
      assert.equal(await run("byId('overview-fuel-total').hidden"),false);
      assert.equal(await run("byId('road-trip-cost-double').textContent"),'42 ₽');
      assert.equal(await run("!drawingTrack && trackEach && tracks[0].parts[0].length===2"),true);
      assert.equal(await run("appliedTrip.fuel.value==='12' && appliedFuelPrice==='55' && appliedDouble"),true);
     }
     if(await run("mapMode!=='tracks'"))await tap('#quick-tracks',mobile);
     await tap('#track-list .track-delete',mobile);
     await tap('#quick-tracks',mobile);
     await tap('#trip-reset',mobile);
     await tap('#road-trip-reset',mobile);
    }
    assert.equal(await run("!byId('road-remove').hidden"),true);
    assert.equal(await run("roadLine.getLayers()[0]._path.classList.contains('leaflet-interactive') && roadLine.getLayers()[0].options.bubblingMouseEvents===false"),true);
    await run("focusMapMode('water');pick('b');placingRoutePoint=true;window.waterBeforeRoadStroke=JSON.stringify(points);roadLine.getLayers()[0].fire('click',{latlng:L.latLng(55.805,49.105)});true");
    await until("roadKeys.length===4 && !!roadLine");
    assert.equal(await run("mapMode==='road' && JSON.stringify(points)===window.waterBeforeRoadStroke"),true,'a road line tap adds to roads even when a water point is selected');
    assert.deepEqual(await run("roadKeys.map(k=>[Number(roadPoints[k].lat.toFixed(5)),Number(roadPoints[k].lng.toFixed(5))])"),[[55.8,49.1],[55.805,49.105],[55.81,49.11],[55.82,49.12]]);
    assert.deepEqual(await selected(),['road-b']);
    assert.equal(await run("roadPins.b.getElement().querySelector('.map-point').dataset.selected==='true' && document.querySelectorAll('.map-point[data-selected=true]').length===1"),true);
    await tap('#road-remove',mobile);
    await until("roadKeys.length===3 && !!roadLine");
    assert.equal(await run("roadPoints.c.lat"),55.81);
    await tap('#road-add',mobile);
    await tap('#road-add',mobile);
    await run("map.fire('click',{latlng:L.latLng(55.84,49.14)});true");
    assert.equal(await run("roadKeys.length===5 && !!roadLine && roadCompleteCount===3 && !!roadPoints.e"),true);
    await tap('#quick-tracks',mobile);
    assert.equal(await run("roadKeys.length===3 && !!roadLine && !roadPoints.e && !byId('road-panel').hidden"),true,'switching removes unfinished road extensions but preserves the route');
    await run("focusMapMode('road');true");
    await tap('#road-clear',mobile);
    assert.equal(await run("byId('map-reset-dialog').open && byId('map-reset-title').textContent==='Сбросить маршрут по дорогам?' && !!roadLine && !!snapshot && document.activeElement===byId('map-reset-cancel')"),true,'opening road confirmation leaves both routes alone');
    await tap('#map-reset-cancel',mobile);
    await until("!mapResetPending");
    assert.equal(await run("!!roadLine && !!snapshot && mapMode==='road' && byId('quick-road').getAttribute('aria-pressed')==='true' && document.activeElement===byId('road-clear')"),true,'cancel leaves road route and returns focus');
    await resetRoute('#road-clear',mobile);
    assert.equal(await run("mapMode===null && roadActive===null && byId('quick-road').getAttribute('aria-pressed')==='false' && document.activeElement===byId('map')"),true,'road reset leaves no active drawing tool');
    await run("map.fire('click',{latlng:L.latLng(55.8,49.12)});true");
    assert.equal(await run("byId('road-b').getClientRects().length"),0,'road reset hides B again');
    assert.equal(await run("!roadPoints.a && !roadPoints.b && !roadPoints.c && roadKeys.length===2 && !roadLine && byId('road-distance').hidden && !!snapshot"),true);
    await tap('#trip-settings',mobile);
    if(await run('roadCalcInput.checked'))await tap('#road-calc-enabled',mobile);
    await tap('#trip-ok',mobile);
    await until("!tripDialog.open");
    assert.equal(await run("roadEnabled && !roadCalcEnabled && !!snapshot"),true,'disabling the road calculations does not disable a map tool');
    await run("setRoadEnabled(false);true");
    await run("if(window.roadNativeFetch)window.fetch=window.roadNativeFetch;true");
   }
   await run("focusMapMode('water');true");
   await tap('#clear',mobile);
   assert.equal(await run("byId('map-reset-dialog').open && byId('map-reset-title').textContent==='Сбросить маршрут по воде?' && !!snapshot && document.activeElement===byId('map-reset-cancel')"),true,'water reset needs confirmation');
   for(const type of ['keyDown','keyUp'])await rpc('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
   await until("!mapResetPending");
   assert.equal(await run("!!snapshot && !!line && mapMode==='water' && byId('quick-water').getAttribute('aria-pressed')==='true' && document.activeElement===byId('clear')"),true,'Escape preserves the water route');
   await resetRoute('#clear',mobile);
   assert.equal(await run("mapMode===null && active===null && byId('quick-water').getAttribute('aria-pressed')==='false' && document.activeElement===byId('map')"),true,'water reset leaves no active drawing tool');
   await run("map.fire('click',{latlng:L.latLng(55.8,49.12)});true");
   assert.equal(await run("!points.a && !points.b && result.hidden && document.querySelector('#share').hidden && document.querySelector('#clear').hidden && location.hash==='' "),true);
   assert.ok(await panelWidth()<=idleWidth+18,'panel shrinks again after Reset');
   if(!process.env.UI_URL){
    assert.deepEqual(await run("[...document.querySelectorAll('#water-panel > .tabs .route-key:not([hidden])')].map(e=>e.id==='add-point'?'+':e.textContent)"),['A','+']);
    await run("point('a',{lat:55.77,lng:49.02});point('b',{lat:55.79,lng:49.08});window.legs=[];window.realFetch=window.fetch;window.fetch=(url,options)=>{const u=new URL(url,location.href);if(u.pathname!=='/api/route')return realFetch(url,options);const q=u.searchParams;const coords=['alat','alon','blat','blon'].map(k=>Number(q.get(k)));legs.push(coords);return Promise.resolve(new Response(JSON.stringify({Route:[coords.slice(0,2),coords.slice(2)],DistanceM:1250,Locks:['test']})))};route()");
    assert.equal(await run("snapshot.distanceM"),1250);
    const colors=()=>run("keys.map(k=>[getComputedStyle(byId('pick-'+k).querySelector('.letter')).backgroundColor,pins[k]?getComputedStyle(pins[k].getElement().querySelector('.map-point')).backgroundColor:null])");
    const startColor='rgb(35, 112, 57)', endColor='rgb(159, 71, 28)', viaColor='rgb(64, 91, 139)';
    assert.deepEqual(await colors(),[[startColor,startColor],[endColor,endColor]]);
    await tap('#quick-tracks',mobile);
    await tap('#track-draw',mobile);
    await run("addTrackPoint({lat:55.8,lng:49.05});addTrackPoint({lat:55.81,lng:49.06});window.legs=[]");
    await tap('#add-point',mobile);
    assert.deepEqual(await run("[...document.querySelectorAll('#water-panel > .tabs .route-key')].map(e=>e.id==='add-point'?'+':e.textContent)"),['A','B','C','+']);
    assert.equal(await run("byId('pick-c').getAttribute('aria-pressed')"),'true');
    assert.deepEqual(await colors(),[[startColor,startColor],[viaColor,viaColor],[endColor,null]]);
    await run("map.fire('click',{latlng:L.latLng(55.85,49.12)});true");
    await until("snapshot?.distanceM===2500");
    assert.deepEqual(await run("legs"),[[55.77,49.02,55.79,49.08],[55.79,49.08,55.85,49.12]]);
    assert.equal(await run("tracks[0].parts[0].length===2 && !drawingTrack && mapMode==='water'"),true,'switching to water stops ruler input without clearing the ruler');
    await tap('#add-point',mobile);
    await run("map.fire('click',{latlng:L.latLng(55.9,49.17)});true");
    await until("snapshot?.distanceM===3750");
    assert.equal(await run("pins.d.getElement().textContent"),'D');
    const fourColors=[[startColor,startColor],[viaColor,viaColor],[viaColor,viaColor],[endColor,endColor]];
    assert.deepEqual(await colors(),fourColors);
    assert.deepEqual(await run("[...document.querySelectorAll('#water-panel > .tabs .route-key')].map(e=>e.id)"),['pick-a','pick-b','pick-c','pick-d','add-point']);
    assert.equal(await run("(()=>{const b=byId('add-point').getBoundingClientRect(),p=byId('add-point').querySelector('path').getBoundingClientRect();return Math.abs(b.left+b.width/2-p.left-p.width/2)<.1&&Math.abs(b.top+b.height/2-p.top-p.height/2)<.1})()"),true,'the plus strokes are centered in the button');
    assert.deepEqual(await run("snapshot.via"),[[55.79,49.08],[55.85,49.12]]);
    assert.deepEqual(await run("snapshot.locks"),['test']);
    await run("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{write:async items=>{const blob=await items[0].getType('text/plain');window.multiLink=await blob.text()}}})");
    await tap('#share',mobile);
    await until("!!window.multiLink && !byId('share').hasAttribute('aria-busy')");
    const url=await run("window.multiLink");
    assert.match(url,shortPattern);
    assert.equal((await optionsFor(url)).get('via'),'55.79,49.08;55.85,49.12');
    assert.equal(testSnapshot.via,undefined,'old server payload format is preserved');
    routeGets=0;
    await rpc('Page.navigate',{url:'about:blank'});
    await until("location.href==='about:blank'");
    await rpc('Page.navigate',{url});
    await until("typeof snapshot!=='undefined' && snapshot?.distanceM===3750");
    assert.deepEqual(await colors(),fourColors);
    assert.deepEqual(await run("keys.map(k=>[k,points[k].lat,points[k].lng])"),[['a',55.77,49.02],['b',55.79,49.08],['c',55.85,49.12],['d',55.9,49.17]]);
    assert.equal(routeGets,0,'restoring intermediate stops does not reroute');
    assert.equal(await run("tracks[0].parts[0].length"),2);
    assert.equal(await run("document.body.scrollWidth <= innerWidth"),true);
    assert.equal(await run("line.getLayers()[0]._path.classList.contains('leaflet-interactive') && !line.getLayers()[0].options.bubblingMouseEvents"),true);
    await tap('#quick-tracks',mobile);
    await tap('#track-draw',mobile);
    await run("line.getLayers()[0].fire('click',{latlng:L.latLng(55.78,49.05)});true");
    assert.equal(await run("keys.length===4 && drawingTrack.parts[0].length===1"),true,'drawing mode takes priority over clicking the route');
    await tap('#quick-tracks',mobile);
    assert.equal(await run("tracks.length"),1,'leaving discards a one-point draft only');
    assert.equal(await run("mapMode===null && active===null"),true,'no mode or waypoint selected before tapping a route');
    await run("window.baseFetch=window.fetch;window.fetch=(url,options)=>{const u=new URL(url,location.href);if(u.pathname!=='/api/route')return baseFetch(url,options);const q=u.searchParams;const coords=['alat','alon','blat','blon'].map(k=>Number(q.get(k)));return Promise.resolve(new Response(JSON.stringify({Route:[coords.slice(0,2),coords.slice(2)],DistanceM:1250})))};map.setView([55.78,49.05],12,{animate:false});map.panBy([0,105],{animate:false});true");
    const [lineX,lineY]=await run("(()=>{const p=map.latLngToContainerPoint([55.78,49.05]),r=map.getContainer().getBoundingClientRect();return [p.x+r.x,p.y+r.y]})()");
    if(mobile){
     await rpc('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:lineX,y:lineY}]});
     await rpc('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    }else{
     for(const type of ['mousePressed','mouseReleased'])await rpc('Input.dispatchMouseEvent',{type,x:lineX,y:lineY,button:'left',clickCount:1});
    }
    await until("keys.length===5 && snapshot?.distanceM===5000");
    assert.deepEqual(await run("keys.filter(k=>k!=='b').map(k=>[k,points[k].lat,points[k].lng])"),[['a',55.77,49.02],['c',55.79,49.08],['d',55.85,49.12],['e',55.9,49.17]]);
    assert.ok(await run("map.distance(points.b,{lat:55.78,lng:49.05})<40"));
    assert.equal(await run("document.querySelectorAll('.route-key[aria-pressed=true]').length===1 && byId('pick-b').getAttribute('aria-pressed')==='true'"),true);
    await tap('#remove-point',mobile);
    await until("keys.length===4 && snapshot?.distanceM===3750");
    assert.equal(await run("snapshot.b[0]"),55.85);
    for(const n of [3,2]){
     await tap('#remove-point',mobile);
     await until("keys.length==="+n+" && !!snapshot");
    }
    assert.equal(await run("byId('remove-point').hidden"),true);
    await run("window.fetch=window.baseFetch;focusMapMode('tracks');true");
    await resetRoute('#clear',mobile);
    assert.deepEqual(await run("keys"),['a','b']);
    assert.equal(await run("mapMode===null && !drawingTrack"),true);
   }

   if(!process.env.UI_URL){
    await run("focusMapMode('water');point('a',{lat:55.77,lng:49.02});point('b',{lat:55.79,lng:49.08});appendPoint();point('c',{lat:55.85,lng:49.12});pick(null);window.deleteFetch=window.fetch;window.deleteLegs=[];window.fetch=(url,options)=>{const u=new URL(url,location.href);if(u.pathname!=='/api/route')return deleteFetch(url,options);const q=u.searchParams;const coords=['alat','alon','blat','blon'].map(k=>Number(q.get(k)));deleteLegs.push(coords);return Promise.resolve(new Response(JSON.stringify({Route:[coords.slice(0,2),coords.slice(2)],DistanceM:1250})))};route(false,true)");
    const deleteWaterPoint=async k=>{
     await run("map.setView(points."+k+",13,{animate:false});map.panBy([0,72],{animate:false});true");
     await tap('.div-point[title="Перетащи точку '+k.toUpperCase()+'"]',mobile);
     await until("!!document.querySelector('.water-point-delete')");
     await until("(()=>{const e=document.querySelector('.water-point-delete');if(!e)return false;const r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()");
     await tap('.water-point-delete',mobile);
     await until('!selectedWaterPoint');
    };
    assert.equal(await run("pins.b.dragging.enabled()"),true,'water markers still support dragging');
    await deleteWaterPoint('b');
    await until("snapshot?.distanceM===1250");
    assert.deepEqual(await run("keys.map(k=>[k,points[k].lat,points[k].lng])"),[['a',55.77,49.02],['b',55.85,49.12]],'deleting the middle point reconnects the original endpoints');
    assert.deepEqual(await run("deleteLegs.at(-1)"),[55.77,49.02,55.85,49.12]);
    assert.equal(await run("pins.b.getElement().querySelector('.map-point').dataset.role"),'finish');
    await deleteWaterPoint('a');
    assert.equal(await run("points.a.lat===55.85 && points.a.lng===49.12 && !points.b && !line && !snapshot && result.hidden && active==='b'"),true,'deleting the start keeps the other stop and allows adding B');
    assert.equal(await run("deleteLegs.length"),3,'a lone point never sends a route request');
    await deleteWaterPoint('a');
    assert.equal(await run("!pins.a && !points.a && byId('pick-b').hidden && active==='a'"),true,'deleting the last pin returns to an empty water draft');
    await run("window.fetch=window.deleteFetch;focusMapMode(null);true");
   }

   if(!process.env.UI_URL){
    await run("point('a',{lat:0,lng:0});point('b',{lat:0,lng:1});window.nativeFetch=window.fetch;window.fetch=()=>new Promise(resolve=>window.failRoute=()=>resolve(new Response(JSON.stringify({error:'Нет водного пути'}),{status:422})));window.badRoute=route();true");
    assert.equal(await run("getComputedStyle(document.querySelector('#clear')).display"),'none','reset hidden while route is running');
    await run("window.failRoute();window.badRoute");
    assert.equal(await run("getComputedStyle(document.querySelector('#clear')).display"),'none','reset hidden after failed route');
    assert.equal(await run("document.querySelector('#status').textContent"),'Нет водного пути');
    await run("window.fetch=window.nativeFetch;clear();true");
   }
   if(!process.env.UI_URL){
    assert.equal(await run("!marksEnabled && byId('marks-controls').hidden && byId('road-panel').hidden"),true);
    const actionColors=await run("['add-point','road-add','remove-point','road-remove'].map(id=>{const el=byId(id);return [getComputedStyle(el).color,getComputedStyle(el).backgroundColor,getComputedStyle(el.firstElementChild).backgroundColor]})");
    for(const [color,background,chip] of actionColors){
     assert.equal(color,'rgb(87, 87, 87)','add and remove glyphs are neutral gray in every mode');
     assert.equal(background,'rgb(240, 240, 240)','add and remove buttons have a common gray surface');
     assert.equal(chip,'rgba(0, 0, 0, 0)','no colored point chip behind an action icon');
    }
    await tap('#quick-road',mobile);
    assert.equal(await run("roadEnabled && !byId('road-panel').hidden && byId('quick-road').getAttribute('aria-pressed')==='true'"),true);
    await tap('#quick-road',mobile);
    assert.equal(await run("roadEnabled && mapMode===null && byId('road-panel').hidden"),true);
    await tap('#quick-marks',mobile);
    assert.equal(await run("marksEnabled && !byId('marks-controls').hidden && byId('quick-marks').getAttribute('aria-pressed')==='true'"),true);
    const markControls=()=>run("[...byId('marks-controls').querySelectorAll('.mark-choice')].filter(e=>e.getClientRects().length).map(e=>e.id)");
    assert.deepEqual(await markControls(),['mark-add'],'the empty marks section has only Add');
    assert.equal(await run("markPlacing && markTarget===null && byId('mark-add').getAttribute('aria-pressed')==='true' && document.activeElement===byId('mark-add')"),true,'opening marks immediately focuses plus and arms placement');
    await tap('#mark-add',mobile);
    assert.equal(await run("markPlacing"),false,'tapping the selected plus cancels placement');
    await tap('#quick-marks',mobile);
    assert.equal(await run("mapMode==='marks' && markPlacing && markTarget===null && document.activeElement===byId('mark-add')"),true,'the mode icon rearms Add after cancellation');
    await run("map.fire('click',{latlng:L.latLng(55.8,49.12)});true");
    assert.equal(await run("byId('object-dialog').open && mapMarks.length===0 && !snapshot"),true);
    await input('object-name','<b>Лагерь</b>');
    await tap('#object-save',mobile);
    await until("!byId('object-dialog').open && mapMarks.length===1");
    assert.deepEqual(await markControls(),['mark-add','mark-1']);
    assert.equal(await run("byId('mark-stops').querySelector('.track-edit')!==null && byId('mark-stops').querySelector('.track-delete')!==null && !byId('marks-controls').querySelector('input[type=file]')"),true,'marks use editable list rows like tracks, without file upload');
    const placed=await run("JSON.stringify(mapMarks[0])");
    assert.equal(await run("isMarkColor(mapMarks[0].color)"),true,'a new mark starts with a color from the palette');
    assert.equal(await run("!markPlacing && markTarget===null && byId('mark-1').getAttribute('aria-pressed')==='false'"),true,'saving clears the marker selection');
    await run("map.fire('click',{latlng:L.latLng(55.84,49.16)});true");
    assert.equal(await run("JSON.stringify(mapMarks[0])"),placed,'a bare map tap leaves the new marker in place');
    assert.equal(await run("document.querySelector('.map-note-label').textContent"),'<b>Лагерь</b>');
    assert.equal(await run("byId('mark-labels').checked && !byId('mark-labels-row').hidden"),true,'labels are visible by default');
    await tap('#mark-labels',mobile);
    assert.equal(await run("markLabelsHidden && !document.querySelector('.map-note-label') && markPins.size===1 && byId('mark-1').textContent.includes('Лагерь')"),true,'hide labels leaves map pins and editable list rows');
    await tap('#mark-labels',mobile);
    assert.equal(await run("!markLabelsHidden && document.querySelector('.map-note-label').textContent"),'<b>Лагерь</b>','show restores the text');
    assert.equal(await run("(()=>{const r=document.querySelector('.map-note-label').getBoundingClientRect();return r.width>65&&r.height<38})()"),true,'short marker labels are horizontal');
    assert.equal(await run("(()=>{const original=mapMarks[0].label;mapMarks[0].label='Длинная подпись для проверки переноса слов на карте';renderMapMarks();const r=document.querySelector('.map-note-label').getBoundingClientRect();mapMarks[0].label=original;renderMapMarks();return r.width<=160&&r.width>65&&r.height>=38})()"),true,'long marker labels wrap at the width limit');
    assert.equal(await run("!document.querySelector('.map-note-label b') && !points.a && !roadPoints.a"),true);
    await tap('#trip-settings',mobile);
    await tap('#trip-reset-draft',mobile);
    await tap('#trip-ok',mobile);
    await until("!tripDialog.open");
    assert.equal(await run("marksEnabled && !byId('marks-controls').hidden && mapMarks.length===1 && !!document.querySelector('.map-note-label')"),true,'resetting settings does not hide or remove marks');
    await tap('#quick-marks',mobile);
    assert.equal(await run("markPlacing && markTarget===null && mapMarks.length===1"),true,'entering with existing marks still selects Add without moving them');
    await run("marksLayer.getLayers()[0].getTooltip().getElement().click();true");
    assert.equal(await run("byId('object-dialog').open && !byId('object-delete').hidden"),true);
    const markTone=()=>run("getComputedStyle(byId('mark-1').querySelector('.track-dot')).backgroundColor");
    const initialTone=await markTone();
    await tap('#object-color-toggle',mobile);
    assert.equal(await run("!byId('object-palette').hidden && byId('object-palette').querySelectorAll('button').length===7 && byId('object-color-'+mapMarks[0].color).getAttribute('aria-pressed')==='true'"),true);
    const anotherMarkColor=(await run("mapMarks[0].color"))==='red'?'green':'red';
    await tap('#object-color-'+anotherMarkColor,mobile);
    assert.equal(await run("objectEditorColor"),anotherMarkColor);
    await tap('#object-dialog .about-close',mobile);
    await until("!byId('object-dialog').open");
    assert.equal(await markTone(),initialTone,'closing without Save does not recolor the mark');
    await run("marksLayer.getLayers()[0].getTooltip().getElement().click();true");
    await tap('#object-color-toggle',mobile);
    await tap('#object-color-blue',mobile);
    assert.equal(await run("!!objectEditorDraft && objectEditorColor==='blue' && byId('object-palette').hidden"),true);
    await input('object-name','Стоянка');
    await tap('#object-save',mobile);
    await until("!byId('object-dialog').open");
    assert.equal(await run("mapMarks[0].color"),'blue');
    await until("mapMarks[0].label==='Стоянка' && mapMarks[0].color==='blue'");
    assert.equal(await markTone(),'rgb(49, 90, 147)');
    assert.equal(await run("getComputedStyle(markPins.get(mapMarks[0]).getElement().querySelector('.map-note-dot')).backgroundColor"),await markTone(),'the map and panel use the same custom color');
    await run("marksLayer.getLayers()[0].fire('click');true");
    assert.equal(await run("!byId('object-dialog').open"),true,'the marker icon is not the edit control');
    await run("const pin=marksLayer.getLayers()[0];pin.fire('dragstart');pin.setLatLng([55.81,49.13]);pin.fire('dragend');true");
    assert.equal(await run("mapMarks[0].lat===55.81 && !markPlacing && markTarget===null"),true,'dragging a marker does not leave it armed for a map click');
    await tap('#mark-add',mobile);
    await run("map.fire('click',{latlng:L.latLng(55.84,49.12)});true");
    await input('object-name','Вторая метка');
    await tap('#object-save',mobile);
    await until("mapMarks.length===2 && !byId('object-dialog').open");
    assert.equal(await run("mapMarks.every(m=>isMarkColor(m.color)) && mapMarks[0].color!==mapMarks[1].color"),true,'the next mark gets a different palette color');
    assert.equal(await run("(()=>{const chips=[...document.querySelectorAll('#mark-stops .track-dot')].map(e=>getComputedStyle(e).backgroundColor), dots=[...markPins.values()].map(p=>getComputedStyle(p.getElement().querySelector('.map-note-dot')).backgroundColor); return new Set(chips).size===2 && chips.join(',')===dots.join(',')})()"),true,'each marker has a distinct color shared with its button');
    await tap('#mark-1',mobile);
    assert.deepEqual(await run("[...document.querySelectorAll('.route-key[aria-pressed=true],.mark-choice[aria-pressed=true]')].map(e=>e.id)"),['mark-1']);
    await tap('#mark-stops .track-edit',mobile);
    assert.equal(await run("byId('object-dialog').open && byId('object-name').value==='Стоянка' && byId('object-name').maxLength===60"),true,'a selected mark opens the common editor by pencil');
    await tap('#object-dialog .about-close',mobile);
    await until("!byId('object-dialog').open");
    await tap('#mark-1',mobile);
    await run("map.fire('click',{latlng:L.latLng(55.82,49.14)});true");
    assert.deepEqual(await run("mapMarks.map(m=>m.lat)"),[55.82,55.84]);
    await tap('#mark-1',mobile);
    await run("map.fire('click',{latlng:L.latLng(55.85,49.15)});true");
    assert.equal(await run("!markPlacing && active===null && mapMarks[0].lat===55.82"),true);
    await tap('#quick-road',mobile);
    assert.deepEqual(await run("[...document.querySelectorAll('.route-key[aria-pressed=true],.mark-choice[aria-pressed=true]')].map(e=>e.id)"),['road-a']);
    await run("map.fire('click',{latlng:L.latLng(55.81,49.11)});true");
    assert.equal(await run("roadPoints.a.lat===55.81 && mapMarks[0].lat===55.82"),true);
    await tap('#quick-water',mobile);
    await run("map.fire('click',{latlng:L.latLng(55.78,49.02)});true");
    assert.equal(await run("points.a.lat===55.78 && byId('pick-b').getClientRects().length===1 && !roadPoints.b && mapMarks[1].lat===55.84"),true);
    await tap('#pick-b',mobile);
    await run("map.fire('click',{latlng:L.latLng(55.85,49.15)});true");
    assert.equal(await run("active===null && !points.b"),true);
    await tap('#quick-road',mobile);
    const previousMark=await run("JSON.stringify(mapMarks[0])");
    await tap('#mark-stops li:last-child .track-delete',mobile);
    await until("mapMarks.length===1 && !byId('object-dialog').open");
    assert.equal(await run("JSON.stringify(mapMarks[0])"),previousMark,'deleting the last row preserves the other mark');
    if(process.env.UI_SHARE==='1'){
     await run("point('a',{lat:55.7865763,lng:48.9850545});point('b',{lat:55.7865178,lng:49.0273284});route()");
     await until("!!snapshot");
     await run("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{write:async i=>{window.withMarks=await (await i[0].getType('text/plain')).text()}}});true");
     await tap('#share',mobile);
     await until("!!window.withMarks");
     const url=await run("window.withMarks");
     assert.match(url,shortPattern);
     const params=await optionsFor(url);
     assert.deepEqual(JSON.parse(params.get('markers')),[[55.82,49.14,'Стоянка','blue']]);
     assert.equal(params.get('marks'),'1');
     await rpc('Page.navigate',{url:'about:blank'});
     await until("location.href==='about:blank'");
     await rpc('Page.navigate',{url});
     await until("typeof marksEnabled !== 'undefined' && marksEnabled && !!snapshot && mapMarks.length===1");
     assert.equal(await run("document.querySelector('.map-note-label').textContent"),'Стоянка');
     assert.equal(await markTone(),'rgb(49, 90, 147)','share restores the chosen color');
    }
    await run("marksLayer.getLayers()[0].getTooltip().getElement().click();true");
    await tap('#object-delete',mobile);
    await until("mapMarks.length===0 && !byId('object-dialog').open");
    if(mobile && await run("routePanel.dataset.collapsed==='true'"))await tap('#route-details-toggle',mobile);
    assert.equal(await run("byId('mark-stops').children.length"),0,'no rows remain after deleting the last mark');
    if(await run("byId('marks-controls').hidden"))await tap('#quick-marks',mobile);
    assert.deepEqual(await markControls(),['mark-add'],'deleting the last mark leaves just Add');
   }
   if(!process.env.UI_URL){
    await rpc('Page.navigate',{url:'about:blank'});
    await until("location.href==='about:blank'");
    await rpc('Page.navigate',{url:pageURL});
    await until("typeof tracks!=='undefined' && !!byId('quick-tracks').getClientRects().length");
    await run("map.fire('click',{latlng:L.latLng(55.8,49.1)});true");
    assert.equal(await run("!!points.a && !!pins.a"),true);
    await tap('#quick-tracks',mobile);
    assert.equal(await run("!points.a && !pins.a && byId('water-panel').hidden"),true,'switching away removes a lone water point');
    await tap('#quick-road',mobile);
    await run("map.fire('click',{latlng:L.latLng(55.8,49.1)});true");
    assert.equal(await run("!!roadPoints.a && !!roadPins.a"),true);
    await tap('#quick-marks',mobile);
    assert.equal(await run("!roadPoints.a && !roadPins.a && byId('road-panel').hidden"),true,'switching away removes a lone road point');
    await run("map.fire('click',{latlng:L.latLng(55.84,49.15)});true");
    await input('object-name','Точка');
    await tap('#object-save',mobile);
    await until("mapMarks.length===1 && !byId('object-dialog').open");
    let marksOnlyLink, hiddenMarksLink;
    if(process.env.UI_SHARE==='1'){
     await run("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{write:async i=>{window.marksOnlyLink=await (await i[0].getType('text/plain')).text()}}});true");
     await tap('#share',mobile);
     await until("!!window.marksOnlyLink");
     marksOnlyLink=await run("window.marksOnlyLink");
     const options=await optionsFor(marksOnlyLink);
     assert.equal(options.get('marks'),'1');
     assert.equal(JSON.parse(options.get('markers')).length,1);
     assert.equal(options.has('tracks')||options.has('roadVia')||options.has('hideMarkLabels'),false);
     await tap('#mark-labels',mobile);
     await run("window.marksOnlyLink='';true");
     await tap('#share',mobile);
     await until("!!window.marksOnlyLink");
     hiddenMarksLink=await run("window.marksOnlyLink");
     assert.notEqual(hiddenMarksLink,marksOnlyLink);
     assert.equal((await optionsFor(hiddenMarksLink)).get('hideMarkLabels'),'1');
     await tap('#mark-labels',mobile);
    }
    await tap('#quick-tracks',mobile);
    assert.equal(await run("!byId('marks-controls').hidden && !!markPins.get(mapMarks[0])"),true,'a saved mark remains visible outside marks mode');
    await tap('#track-draw',mobile);
    await run("map.fire('click',{latlng:L.latLng(55.8,49.1)});map.fire('click',{latlng:L.latLng(55.81,49.11)});map.setView([55.805,49.105],14,{animate:false});map.panBy([0,105],{animate:false});true");
    await tap('.track-hit',mobile);
    await until("drawingTrack?.parts[0].length===3");
    assert.equal(await run("trackDrawingArmed && drawingTrack.parts[0][2].join(',')==='55.81,49.11' && Math.abs(drawingTrack.parts[0][1][0]-55.805)<.0002"),true,'tapping the draft stroke inserts a point before the original endpoint');
    await run("map.fire('click',{latlng:L.latLng(55.82,49.11)});true");
    assert.equal(await run("drawingTrack.parts[0][3].join(',')==='55.82,49.11'"),true,'tapping empty map still appends after insertion');
    await tap('#track-undo',mobile);
    await tap('#track-undo',mobile);
    assert.deepEqual(await run("drawingTrack.parts[0]"),[[55.8,49.1],[55.81,49.11]],'undo removes the last additions in time order, even a point inserted in the middle');
    await tap('.track-hit',mobile);
    await until("drawingTrack?.parts[0].length===3");
    await tap('.track-node[title="Перетащить точку 2"]',mobile);
    await until("!!document.querySelector('.track-point-delete')");
    await until("(()=>{const e=document.querySelector('.track-point-delete');if(!e)return false;const r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()");
    await tap('.track-point-delete',mobile);
    await until('!selectedTrackPoint && drawingTrack.parts[0].length===2');
    assert.deepEqual(await run("drawingTrack.parts[0]"),[[55.8,49.1],[55.81,49.11]],'deleting a draft node leaves drawing active');
    await run("addTrackPoint({lat:55.82,lng:49.11});true");
    await tap('#track-undo',mobile);
    assert.equal(await run("drawingPointOrder.length===2 && !selectedTrackPoint && drawingTrack.parts[0].length===2"),true,'undo still works after explicit deletion');
    await tap('#track-draw',mobile);
    await tap('#track-draw',mobile);
    await run("addTrackPoint({lat:55.82,lng:49.12});addTrackPoint({lat:55.83,lng:49.13});true");
    await tap('#track-draw',mobile);
    assert.deepEqual(await run("tracks.map(t=>[t.manual,t.parts[0].length])"),[[true,2],[true,2]],'two manual tracks, with undo on the first');
    await run("map.setView([55.8,49.1],14,{animate:false});map.panBy([0,105],{animate:false});window.beforeDragLength=tracks[0].meters;true");
    const [nodeX,nodeY]=await run("(()=>{const n=tracks[0].layer.getLayers().find(l=>l.options?.trackVertex===0),r=n.getElement().getBoundingClientRect();return [Math.round(r.x+r.width/2),Math.round(r.y+r.height/2)]})()");
    if(mobile){
     await rpc('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:nodeX,y:nodeY}]});
     for(const delta of [15,30,45])await rpc('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:nodeX-delta,y:nodeY+delta/3}]});
     await rpc('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    }else{
     await rpc('Input.dispatchMouseEvent',{type:'mousePressed',x:nodeX,y:nodeY,button:'left',buttons:1,clickCount:1});
     for(const delta of [15,30,45])await rpc('Input.dispatchMouseEvent',{type:'mouseMoved',x:nodeX-delta,y:nodeY+delta/3,button:'left',buttons:1});
     await rpc('Input.dispatchMouseEvent',{type:'mouseReleased',x:nodeX-45,y:nodeY+15,button:'left',buttons:0,clickCount:1});
    }
    await until("Math.abs(tracks[0].meters-beforeDragLength)>10");
    assert.equal(await run("tracks[0].parts[0][1].join(',')==='55.81,49.11' && !byId('object-dialog').open"),true,'only the dragged vertex moves');
    const beforeTrackClick=await run("tracks[0].parts[0].length");
    await tap('.track-hit',mobile);
    await until("tracks[0].parts[0].length===3");
    assert.equal(await run("!byId('object-dialog').open && tracks[0].parts[0].length"),beforeTrackClick+1,'a track stroke inserts a point without opening the editor');
    assert.equal(await run("tracks[0].parts[0][2].join(',')==='55.81,49.11' && tracks[0].layer.getLayers().filter(l=>Number.isInteger(l.options?.trackVertex)).length===3"),true,'insertion preserves the endpoint and adds a draggable node');
    await run("tracks[0].layer.getLayers().find(l=>l.options?.trackVertex===1).getElement().id='selected-test-track-node';true");
    await tap('#selected-test-track-node',mobile);
    assert.equal(await run("tracks[0].parts[0].length===3 && !byId('object-dialog').open && !!selectedTrackPoint && !!document.querySelector('.track-point-delete')"),true,'tapping a node shows only its delete action');
    await tap('#selected-test-track-node',mobile);
    await until('!selectedTrackPoint');
    assert.equal(await run("!selectedTrackPoint && tracks[0].parts[0].length===3"),true,'tapping the selected node again dismisses the action');
    await tap('#selected-test-track-node',mobile);
    await until("(()=>{const e=document.querySelector('.track-point-delete');if(!e)return false;const r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()");
    await tap('.track-point-delete',mobile);
    await until('!selectedTrackPoint && tracks[0].parts[0].length===2');
    assert.equal(await run("tracks[0].parts[0].length===2 && tracks[0].parts[0][1].join(',')==='55.81,49.11' && !selectedTrackPoint"),true,'only the selected point is removed from a saved track');
    await run("tracks[0].layer.getLayers().find(l=>l.options?.trackVertex===1).getElement().id='selected-test-track-node';true");
    await tap('#selected-test-track-node',mobile);
    assert.equal(await run("!selectedTrackPoint && tracks[0].parts[0].length===2"),true,'a saved segment cannot lose either of its last two nodes');
    const gpx='<gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><name>Segments</name><trkseg><trkpt lat="55.8" lon="49.1"/><trkpt lat="55.81" lon="49.11"/></trkseg><trkseg><trkpt lat="56.8" lon="50.1"/><trkpt lat="56.81" lon="50.11"/></trkseg></trk></gpx>';
    const kml='<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2"><Document><Placemark><name>Line</name><LineString><coordinates>49.1,55.8,7 49.11,55.81,8</coordinates></LineString></Placemark><Placemark><name>Recorded</name><gx:Track><gx:coord>49.12 55.82 7</gx:coord><gx:coord>49.13 55.83 8</gx:coord></gx:Track></Placemark></Document></kml>';
    const geo=JSON.stringify({type:'FeatureCollection',features:[{type:'Feature',properties:{name:'<b>JSON</b>'},geometry:{type:'MultiLineString',coordinates:[[[49.12,55.82],[49.13,55.83]],[[49.92,55.92],[49.93,55.93]]]}}]});
    const files=[['test.gpx',gpx],['test.kml',kml],['test.geojson',geo],['invalid.gpx','<!DOCTYPE x><gpx/>']];
    await run("(()=>{const dt=new DataTransfer();for(const [name,data] of "+JSON.stringify(files)+")dt.items.add(new File([data],name));const el=byId('track-files');el.files=dt.files;el.dispatchEvent(new Event('change'));return true})()");
    await until("tracks.length===6 && !importingTracks");
    assert.equal(await run("tracks.every((t,i)=>isMarkColor(t.preset) && t.color===markPalette[t.preset].tone && (i===0||t.preset!==tracks[i-1].preset))"),true,'drawn and imported tracks receive palette colors without adjacent repeats');
    assert.deepEqual(await run("tracks.slice(2).map(t=>[t.name,t.parts.length])"),[['Segments',2],['Line',1],['Recorded',1],['<b>JSON</b>',2]]);
    assert.equal(await run("document.querySelector('#track-list b')===null && byId('track-status').textContent.includes('invalid.gpx')"),true);
    assert.ok(await run("tracks[2].meters>2000 && tracks[2].meters<3000"),'disconnected GPX segments do not add a jump to distance');
    assert.deepEqual(await run("tracks[3].parts[0][0]"),[55.8,49.1],'longitude-first formats are decoded correctly');
    await run("(()=>{map.setView([56.805,50.105],14,{animate:false});const t=tracks[2],p=t.parts[1];t.layer.getLayers().filter(l=>l.options?.className==='track-hit')[1].fire('click',{latlng:L.latLng(56.805,50.105)});const n=t.layer.getLayers().find(l=>l.options?.trackPart===p&&l.options?.trackVertex===1);n.setLatLng([56.806,50.102]);n.fire('dragend');return true})()");
    assert.deepEqual(await run("tracks[2].parts.map(p=>p.map(c=>c.map(x=>+x.toFixed(5))))"),[[[55.8,49.1],[55.81,49.11]],[[56.8,50.1],[56.806,50.102],[56.81,50.11]]],'inserting and dragging on an imported track changes only the clicked segment');
    assert.equal(await run("!byId('object-dialog').open"),true);
    await tap('#quick-tracks',mobile);
    assert.equal(await run("!byId('tracks-panel').hidden && byId('track-draw').hidden && tracks.length===6 && byId('track-list').children.length===6"),true,'leaving mode keeps finished tracks in the panel but hides drawing controls');
    await tap('#quick-water',mobile);
    await run("point('a',{lat:55.7865763,lng:48.9850545});point('b',{lat:55.7865178,lng:49.0273284});placingRoutePoint=false;route()");
    await until("!!snapshot");
    await tap('#add-point',mobile);
    await tap('#add-point',mobile);
    await run("map.fire('click',{latlng:L.latLng(55.85,49.12)});true");
    assert.equal(await run("keys.length===4 && points.c===null && !!points.d && !!snapshot"),true,'unfinished extra stops keep the calculated route visible');
    await tap('#quick-tracks',mobile);
    assert.equal(await run("keys.length===2 && !!snapshot && !!line && !byId('water-panel').hidden"),true,'an unfinished extra stop is discarded without clearing the finished route');
    await resetRoute('#clear',mobile);
    await tap('#quick-tracks',mobile);
    await tap('#track-list .track-delete',mobile);
    assert.equal(await run("tracks.length===5 && tracks[0].name==='Трек 2'"),true,'a single track can be removed without clearing the others');
    await tap('#track-list .track-edit',mobile);
    const originalTrackColor=await run("tracks[0].preset");
    await input('object-name','Не сохранять');
    await tap('#object-color-toggle',mobile);
    await tap('#object-color-red',mobile);
    await tap('#object-dialog .about-close',mobile);
    await until("!byId('object-dialog').open");
    assert.deepEqual(await run("[tracks[0].name,tracks[0].preset]"),['Трек 2',originalTrackColor],'closing discards both name and color');
    await tap('#track-list .track-edit',mobile);
    assert.deepEqual(await run("[byId('object-dialog').open,byId('object-title').textContent,byId('object-name').value]"),[true,'Редактировать трек','Трек 2']);
    await input('object-name','Пеший трек');
    await tap('#object-color-toggle',mobile);
    await tap('#object-color-blue',mobile);
    assert.equal(await run("!!objectEditorDraft && objectEditorColor==='blue' && byId('object-name').value==='Пеший трек'"),true);
    await tap('#object-save',mobile);
    await until("!byId('object-dialog').open && tracks[0].name==='Пеший трек'");
    assert.equal(await run("tracks[0].preset==='blue' && tracks[0].layer.getLayers().some(l=>l.options?.weight===4 && l.options.color==='#315a93')"),true,'the line uses the selected color');
    assert.equal(await run("document.querySelector('#track-list .track-label').textContent"),'Пеший трек');
    if(process.env.UI_SHARE==='1'){
     await run("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{write:async i=>{window.trackLink=await (await i[0].getType('text/plain')).text()}}});true");
     await tap('#share',mobile);
     await until("!!window.trackLink");
     const trackLink=await run("window.trackLink");
     assert.match(trackLink,shortPattern);
     const sentTracks=JSON.parse((await optionsFor(trackLink)).get('tracks'));
     assert.equal(sentTracks.length,5);
     assert.equal(sentTracks[0][0],'Пеший трек');
     assert.equal(sentTracks[0][3],'blue');
     assert.deepEqual(sentTracks.find(t=>t[0]==='Segments')[2][1][1],[56.806,50.102],'the shared snapshot contains the edited imported node');
     await rpc('Page.navigate',{url:'about:blank'});
     await until("location.href==='about:blank'");
     await rpc('Page.navigate',{url:trackLink});
     await until("typeof tracks!=='undefined' && tracks.length===5");
     assert.equal(await run("mapMode==='tracks' && !trackDrawingArmed && drawingTrack===null && !snapshot && !roadLine"),true,'tracks-only links reopen without arming drawing');
     assert.equal(await run("tracks[0].name==='Пеший трек' && tracks[0].color==='#315a93'"),true,'shared links keep track edits');
     assert.deepEqual(await run("tracks.map(t=>t.preset)"),sentTracks.map(t=>t[3]),'sharing keeps the assigned colors instead of rolling again');
     assert.deepEqual(await run("tracks.find(t=>t.name==='Segments').parts[1][1]"),[56.806,50.102],'a fresh session restores the edited imported node');
     const oldId='oldLine123456789';
     versions.set(oldId,{a:[55.78,49.01],b:[55.79,49.02],route:[[55.78,49.01],[55.79,49.02]],distanceM:2000,locks:[],options:{line:'55.8,49.1;55.81,49.11',rulerEach:'1'}});
     await rpc('Page.navigate',{url:'about:blank'});
     await until("location.href==='about:blank'");
     await rpc('Page.navigate',{url:pageURL+'#r='+oldId});
     await until("typeof snapshot!=='undefined' && !!snapshot");
     assert.equal(await run("tracks.length===1 && tracks[0].name==='Линейка' && !tracks[0].preset && trackEach && !drawingTrack"),true,'legacy ruler links become a saved track');
     await rpc('Page.navigate',{url:'about:blank'});
     await until("location.href==='about:blank'");
     await rpc('Page.navigate',{url:marksOnlyLink});
     await until("typeof marksEnabled!=='undefined' && mapMarks.length===1 && !!markPins.get(mapMarks[0])");
     assert.equal(await run("!snapshot && !roadLine && tracks.length===0 && !byId('share').hidden && document.querySelectorAll('.map-note-label').length===1"),true,'existing mark-only links still show labels');
     await rpc('Page.navigate',{url:'about:blank'});
     await until("location.href==='about:blank'");
     await rpc('Page.navigate',{url:hiddenMarksLink});
     await until("typeof marksEnabled!=='undefined' && mapMarks.length===1 && !!markPins.get(mapMarks[0])");
     assert.equal(await run("markLabelsHidden && !byId('mark-labels').checked && !document.querySelector('.map-note-label')"),true,'a fresh session restores the shared hidden labels');
     assert.equal(await run("byId('tracks-clear').hidden && !byId('marks-clear').hidden"),true,'reset buttons only show for populated sections');
     await run("mapMarks.push({lat:55.82,lng:49.12,label:'Second mark'});renderMapMarks();window.confirm=()=>{throw Error('Unexpected browser confirmation')};true");
     await tap('#marks-clear',mobile);
     assert.equal(await run("byId('map-reset-dialog').open && byId('map-reset-title').textContent==='Удалить все метки?' && document.activeElement===byId('map-reset-cancel')"),true,'custom confirmation opens and focuses the safe action');
     await tap('#map-reset-cancel',mobile);
     await until("!byId('map-reset-dialog').open && !mapResetPending");
     assert.equal(await run("mapMarks.length===2 && markPins.size===2 && document.activeElement===byId('marks-clear')"),true,'cancelling bulk reset leaves both marks and returns focus');
     await run("paintTrack(createTrack({name:'Imported',parts:[[[55.8,49.1],[55.81,49.11]]],manual:false}));paintTrack(createTrack({name:'Drawn',parts:[[[55.81,49.11],[55.82,49.12]]],manual:true}));renderTrackList();true");
     assert.equal(await run("['clear','road-clear','marks-clear','tracks-clear'].every(id=>{const el=byId(id);return getComputedStyle(el).backgroundColor===(el.matches(':hover:not(:disabled)')?'rgb(228, 243, 239)':'rgb(237, 243, 242)')})"),true,'all four map resets use the same resting and hover colors');
     await tap('#marks-clear',mobile);
     await tap('#map-reset-confirm',mobile);
     await until("!mapResetPending && mapMarks.length===0");
     assert.equal(await run("mapMarks.length===0 && markPins.size===0 && byId('marks-clear').hidden && tracks.length===2 && !byId('share').hidden"),true,'reset clears marks but preserves tracks');
     await tap('#quick-tracks',mobile);
     await run("addTrackPoint({lat:55.83,lng:49.13});window.removedTrackLayers=tracks.map(t=>t.layer);true");
     await tap('#tracks-clear',mobile);
     assert.equal(await run("byId('map-reset-dialog').open && byId('map-reset-title').textContent==='Удалить все треки?'"),true,'track reset reuses the dialog with its own heading');
     for(const type of ['keyDown','keyUp'])await rpc('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
     await until("!byId('map-reset-dialog').open && !mapResetPending");
     assert.equal(await run("tracks.length===3 && !!drawingTrack"),true,'Escape preserves tracks and the draft');
     await tap('#tracks-clear',mobile);
     await tap('#map-reset-confirm',mobile);
     await until("!mapResetPending && tracks.length===0");
     assert.equal(await run("tracks.length===0 && !drawingTrack && !trackDrawingArmed && removedTrackLayers.every(layer=>!map.hasLayer(layer)) && byId('tracks-clear').hidden && byId('share').hidden"),true,'reset clears imported, drawn and in-progress tracks with no active drawing');
     assert.equal(await run("location.href"),hiddenMarksLink,'bulk reset does not replace the original shared URL');
     await run("(()=>{map.setView([55.8,49.164],17,{animate:false});const p=Array.from({length:600},(_,i)=>[55.8,49.1+i*.0002]);const t=createTrack({name:'Dense',parts:[p],manual:false});paintTrack(t);return true})()");
     assert.equal(await run("tracks[0].layer.getLayers().filter(l=>Number.isInteger(l.options?.trackVertex)).length"),0,'dense imports do not render all edit handles');
     await run("tracks[0].layer.getLayers().find(l=>l.options?.className==='track-hit').fire('click',{latlng:L.latLng(55.8,49.1639)});true");
     assert.deepEqual(await run("[tracks[0].parts[0].length,tracks[0].layer.getLayers().filter(l=>Number.isInteger(l.options?.trackVertex)).length]"),[601,7],'a long track exposes only nearby draggable points after insertion');
     if(!process.env.UI_URL){
      const fitId='fitMap-123456789';
      versions.set(fitId,{a:[55.8,49.12],b:[55.79,49.16],route:[[55.8,49.12],[55.79,49.16]],distanceM:2000,locks:[],options:{
       roads:'1',roadVia:'55.95,49.15;55.92,49.14',marks:'1',markers:JSON.stringify([[55.74,49.32,'Причал']]),
       tracks:JSON.stringify([['Трек',1,[[[55.78,49.03],[55.81,49.04]]]]])
      }});
      const reopen=async()=>{
       await rpc('Page.navigate',{url:'about:blank'});
       await until("location.href==='about:blank'");
       await rpc('Page.navigate',{url:pageURL+'#r='+fitId});
       await until("typeof snapshot!=='undefined' && !!snapshot && tracks.length===1 && mapMarks.length===1");
      };
      await reopen();
      await until("!!roadLine && !roadPending");
      const extent=await run(`(()=>{
       const px=[[55.8,49.12],[55.79,49.16],[55.95,49.15],[55.92,49.14],[55.99,49.29],[55.74,49.32],[55.78,49.03],[55.81,49.04]].map(p=>map.latLngToContainerPoint(p));
       const frame=map.getContainer().getBoundingClientRect(), panel=routePanel.getBoundingClientRect();
       const controls=map.getContainer().querySelector('.leaflet-top.leaflet-right').getBoundingClientRect();
       const right=frame.width-Math.min(frame.width*.28,Math.max(28,frame.right-controls.left+12));
       const above=panel.top-frame.top-18, beside=panel.right-frame.left+22;
       const xs=px.map(p=>p.x), ys=px.map(p=>p.y);
       const left=Math.min(...xs),bottom=Math.max(...ys),spanX=Math.max(...xs)-left,spanY=bottom-Math.min(...ys);
       const fitsAbove=bottom<=above+3, fitsBeside=left>=beside-3;
       return {inside:px.every(p=>p.x>=25&&p.x<=right+3&&p.y>=41&&p.y<=frame.height-25)&&(fitsAbove||fitsBeside),
        heightFraction:spanY/frame.height, use:Math.max(spanX/(right-(fitsBeside&&!fitsAbove?beside:28)),spanY/((fitsAbove?above:frame.height-28)-44))};
      })()`);
      assert.ok(extent.inside,'shared map fits water, the full road line, track and marker without overlap');
      assert.ok(extent.use>.81,'share opens at a tight zoom without clipping');
      if(!mobile)assert.ok(extent.heightFraction>.64,'desktop uses the full height beside its panel, not just the gap above');
      await reopen();
      assert.equal(await run("!!roadPending"),true,'the shared road is still loading');
      await run("map.setView([56.5,50],12,{animate:false});true");
      await until("!!roadLine && !roadPending");
      assert.equal(await run("map.getCenter().equals(L.latLng(56.5,50)) && map.getZoom()===12"),true,'late road response does not jump after the viewer moves the map');
     }
    }
   }
   console.log(width+'x'+height+': info, close/focus, zoom, favicon, route, trip estimates and reset OK');
  }
 }finally{sock.close()}
}finally{
 browser.kill();
 testServer.close();
 await wait(450);
 await rm(profile,{recursive:true,force:true,maxRetries:4,retryDelay:150}).catch(()=>{});
}
