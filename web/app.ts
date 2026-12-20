declare const L: any;
type P={lat:number,lng:number};
type Result={Route:[number,number][],DistanceM:number,Locks?:string[]};
const byId=(name:string)=>document.getElementById(name)!;
const statusEl=byId('status'), notice=byId('notice'), result=byId('result');
const A=byId('pick-a'), B=byId('pick-b'), clearButton=byId('clear');
const map=L.map('map',{zoomControl:false,worldCopyJump:true,fadeAnimation:false,minZoom:2}).setView([55.81,49.02],10);
function mapButton(id:string){
 const button=byId(id);
 const control=L.control({position:'topright'});
 control.onAdd=()=>{
  const container=L.DomUtil.create('div','map-control-holder');
  container.append(button);
  button.hidden=false;
  L.DomEvent.disableClickPropagation(container);
  L.DomEvent.disableScrollPropagation(container);
  return container;
 };
 control.addTo(map);
}
const aboutDialog=byId('about-dialog') as HTMLDialogElement;
const aboutButton=byId('about');
aboutButton.onclick=()=>aboutDialog.showModal();
aboutDialog.addEventListener('close',()=>aboutButton.focus({preventScroll:true}));
const guideLink=byId('open-guide') as HTMLAnchorElement;
const guideDialog=byId('guide-dialog') as HTMLDialogElement;
const guideContent=byId('guide-content'), guideStatus=byId('guide-status'), guideFallback=byId('guide-fallback');
guideLink.onclick=async event=>{
 if(event.defaultPrevented||event.button!==0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
 event.preventDefault();
 guideDialog.showModal();
 guideDialog.scrollTop=0;
 if(guideContent.childElementCount||guideContent.getAttribute('aria-busy')==='true')return;
 guideContent.setAttribute('aria-busy','true');
 guideFallback.hidden=true;
 guideStatus.hidden=false;guideStatus.textContent='Загружаю инструкцию…';
 try{
  const response=await fetch(guideLink.href,{mode:'same-origin',redirect:'error'});
  if(!response.ok)throw Error('guide');
  const page=new DOMParser().parseFromString(await response.text(),'text/html');
  const sections=page.querySelectorAll('main > section');
  if(!sections.length)throw Error('guide');
  // Copy only the text and simple formatting from the published guide page.
  const allowed=new Set(['SECTION','H2','P','OL','LI','STRONG']);
  function copyGuide(from:Node,to:Node){
   for(const node of from.childNodes){
    if(node.nodeType===Node.TEXT_NODE)to.appendChild(document.createTextNode(node.textContent??''));
    else if(node instanceof Element&&allowed.has(node.tagName)){
     const child=document.createElement(node.tagName.toLowerCase());
     copyGuide(node,child);to.appendChild(child);
    }
   }
  }
  for(const section of sections){
   const content=document.createElement('section');
   copyGuide(section,content);guideContent.append(content);
  }
  guideStatus.hidden=true;
 }catch{
  guideStatus.textContent='Не удалось загрузить инструкцию в окне.';
  guideFallback.hidden=false;
 }finally{guideContent.setAttribute('aria-busy','false')}
};
guideDialog.addEventListener('close',()=>{if(aboutDialog.open)guideLink.focus({preventScroll:true})});
mapButton('about');
mapButton('trip-settings');
L.control.zoom({position:'topright',zoomInTitle:'Приблизить',zoomOutTitle:'Отдалить'}).addTo(map);
mapButton('locate');
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,maxNativeZoom:18,keepBuffer:4,updateWhenIdle:true,updateWhenZooming:false,className:'route-basemap',attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'}).addTo(map);
type MapMode='water'|'road'|'marks'|'tracks';
let mapMode:MapMode|null=null;
let placingRoutePoint=false;
function focusMapMode(mode:MapMode|null){
 if(mapMode===mode)return;
 closeTrackPointAction();closeWaterPointAction();
 const previous=mapMode;
 if(previous==='tracks')finishTrack();
 mapMode=mode;active=null;roadActive=null;placingRoutePoint=false;
 if(previous==='water')discardWaterDraft();
 if(previous==='road')discardRoadDraft();
 cancelMarkPlacement();
 for(const id of ['status','road-status']){
  const hint=byId(id);
  if(/^(Укажи|Выбери) /.test(hint.textContent??''))hint.textContent='';
 }
 if(mode)setRouteDetails(true);
 paintPointSelection();
 if(mode)revealMapMode(mode);
}
function readCoordinateList(value:string|null):[number,number][] {
 if(!value||value.length>2400)return [];
 const pairs=value.split(';');
 if(pairs.length>100)return [];
 const output:[number,number][]=[];
 for(const pair of pairs){
  if(!/^-?\d{1,2}(?:\.\d{1,5})?,-?\d{1,3}(?:\.\d{1,5})?$/.test(pair))return [];
  const [lat,lng]=pair.split(',').map(Number);
  if(Math.abs(lat)>90||Math.abs(lng)>180)return [];
  output.push([lat,lng]);
 }
 return output;
}
const routeKeys=['a','b','c','d','e','f','g','h','i','j','k','l','m','n','o','p','q','r','s','t','u','v','w','x','y','z'] as const;
type Key=typeof routeKeys[number];
type Coord=[number,number];
const addButton=byId('add-point') as HTMLButtonElement, removeButton=byId('remove-point'), extraButtons=byId('extra-points');
let keys:Key[]=['a','b'];
let points:Partial<Record<Key,P|null>>={a:null,b:null};
function selectPoint(k:Key){
 if(deselectIfPressed(byId('pick-'+k)))return;
 focusMapMode('water');cancelMarkPlacement();pickRoad(null);placingRoutePoint=true;
 pick(k);statusEl.textContent='Укажи точку '+k.toUpperCase()+' на карте';
}
function pointRole(k:Key){return k==='a'?'start':k===keys[keys.length-1]?'finish':'via'}
function refreshPointRoles(){
 removeButton.hidden=keys.length<=2;
 for(const k of keys){
  const role=pointRole(k);
  const letter=byId('pick-'+k).querySelector<HTMLElement>('.letter');
  const pin=pins[k]?.getElement()?.querySelector('.map-point');
  if(letter)letter.dataset.role=role;
  if(pin)pin.dataset.role=role;
 }
}
function appendPoint(){
 const k=routeKeys[keys.length];
 if(!k)return;
 keys.push(k);points[k]=null;
 const button=document.createElement('button');
 button.type='button';button.id='pick-'+k;button.className='route-key';
 button.setAttribute('aria-label','Точка '+k.toUpperCase());
 const letter=document.createElement('span');
 letter.className='letter '+k;letter.textContent=k.toUpperCase();button.append(letter);
 button.onclick=()=>selectPoint(k);
 extraButtons.append(button);refreshPointRoles();
 addButton.disabled=keys.length===routeKeys.length;
 clearButton.hidden=false;
 return k;
}
function nextMissing(){
 const next=keys.find(k=>!points[k]);
 if(next){pick(next);statusEl.textContent='Выбери точку '+next.toUpperCase()+' на воде';return true}
 return false;
}
let pins:Partial<Record<Key,any>>={};let dragState:Partial<Record<Key,'ready'|'dry'|'checking'>>={};let active:Key|null=null;
let line:any;let pending:AbortController|null=null;
let selectedWaterPoint:{marker:any;popup:any}|null=null;
function paintPointSelection(){
 for(const [id,mode] of [['quick-water','water'],['quick-road','road'],['quick-marks','marks'],['quick-tracks','tracks']])byId(id).setAttribute('aria-pressed',String(mode===mapMode));
 byId('water-panel').hidden=mapMode!=='water'&&!points.a&&keys.length===2;
 byId('road-panel').hidden=!roadEnabled||(mapMode!=='road'&&!roadPoints.a&&roadKeys.length===2);
 byId('marks-controls').hidden=!marksEnabled||(mapMode!=='marks'&&mapMarks.length===0);
 B.hidden=!points.a;
 byId('road-b').hidden=!roadPoints.a;
 syncTracksPanel();
 const measuring=markPlacing||trackDrawingArmed;
 const roadKey=!measuring&&roadEnabled?roadActive:null;
 const waterKey=measuring||roadKey?null:active;
 for(const [group,markers,prefix,selected] of [[keys,pins,'pick-',waterKey],[roadKeys,roadPins,'road-',roadKey]] as const){
  for(const key of group){
   const on=key===selected;
   byId(prefix+key).setAttribute('aria-pressed',String(on));
   const pin=markers[key]?.getElement()?.querySelector('.map-point');
   if(pin)pin.dataset.selected=String(on);
  }
 }
}
function pick(k:Key|null){active=k;paintPointSelection()}
function deselectIfPressed(button:HTMLElement){
 if(button.getAttribute('aria-pressed')!=='true')return false;
 active=null;placingRoutePoint=false;
 cancelMarkPlacement();pickRoad(null);
 for(const id of ['status','road-status']){
  const hint=byId(id);
  if(/^(Укажи|Выбери) /.test(hint.textContent??''))hint.textContent='';
 }
 return true;
}
function invalidateWater(){
 closeWaterPointAction();pending?.abort();pending=null;resetSnapshot();removeLine();result.hidden=true;warn('');
}
function removeWaterStop(){
 if(keys.length<=2)return;
 cancelMarkPlacement();invalidateWater();
 const last=keys.pop()!;
 if(pins[last])map.removeLayer(pins[last]);
 delete pins[last];delete points[last];delete dragState[last];
 byId('pick-'+last).remove();
 addButton.disabled=false;refreshPointRoles();
 pickRoad(null);placingRoutePoint=false;pick(keys[keys.length-1]);
 if(nextMissing()){placingRoutePoint=true;paintPointSelection();return}
 void route(false,true);
}
function closeWaterPointAction(){
 const selection=selectedWaterPoint;
 if(selection)map.closePopup(selection.popup);
}
function removePlacedWaterPoint(key:Key,marker:any,keyboard:boolean){
 if(pins[key]!==marker)return;
 const kept=keys.flatMap(k=>k!==key&&points[k]?[{position:points[k]!,dry:dragState[k]==='dry'}]:[]);
 invalidateWater();
 for(const k of keys)if(pins[k])map.removeLayer(pins[k]);
 pins={};points={a:null,b:null};dragState={};keys=['a','b'];extraButtons.replaceChildren();
 addButton.disabled=false;active=null;placingRoutePoint=false;
 for(let i=2;i<kept.length;i++)appendPoint();
 kept.forEach(({position,dry},i)=>{
  point(keys[i],position);
  if(dry)dragState[keys[i]]='dry';
 });
 refreshPointRoles();
 clearButton.hidden=true;
 statusEl.textContent='';
 if(kept.length>=2){
  paintPointSelection();
  void route(false,true);
 }else if(mapMode==='water'){
  placingRoutePoint=true;nextMissing();
 }else paintPointSelection();
 if(keyboard){
  const next=kept.length?pins[keys[Math.min(routeKeys.indexOf(key),kept.length-1)]]?.getElement():null;
  (next??byId(mapMode==='water'?'pick-a':'quick-water')).focus({preventScroll:true});
 }
}
function showWaterPointAction(key:Key,marker:any,keyboard:boolean){
 const same=selectedWaterPoint?.marker===marker;
 closeWaterPointAction();closeTrackPointAction();
 if(same||pins[key]!==marker)return;
 const button=document.createElement('button');
 button.type='button';button.className='track-point-delete water-point-delete';button.textContent='Удалить точку';
 button.setAttribute('aria-label','Удалить точку '+key.toUpperCase());
 const popup=L.popup({className:'track-point-popup water-point-popup',closeButton:false,closeOnClick:false,autoPan:true,autoPanPadding:[16,16],offset:[0,-15]})
  .setLatLng(marker.getLatLng()).setContent(button);
 selectedWaterPoint={marker,popup};
 popup.on('remove',()=>{if(selectedWaterPoint?.popup===popup)selectedWaterPoint=null});
 button.onclick=e=>removePlacedWaterPoint(key,marker,e.detail===0);
 button.onkeydown=e=>{
  if(e.key==='Escape'){
   e.preventDefault();e.stopPropagation();closeWaterPointAction();
   marker.getElement()?.focus({preventScroll:true});
  }
 };
 popup.openOn(map);
 if(keyboard)button.focus({preventScroll:true});
}
map.on('dragstart',closeWaterPointAction);
map.getContainer().addEventListener('click',(event:MouseEvent)=>{
 if(!selectedWaterPoint||!(event.target instanceof Node))return;
 const {marker,popup}=selectedWaterPoint;
 if(!popup.getElement()?.contains(event.target)&&!marker.getElement()?.contains(event.target))closeWaterPointAction();
},true);
type Projected={x:number,y:number};
function nearestOnRoute(path:Projected[],target:Projected,after=0){
 let best=Infinity,position=after,point=path[Math.floor(after)];
 for(let i=Math.floor(after);i<path.length-1;i++){
  const a=path[i],b=path[i+1],dx=b.x-a.x,dy=b.y-a.y,len=dx*dx+dy*dy;
  const t=Math.max(Math.max(0,after-i),Math.min(1,len?((target.x-a.x)*dx+(target.y-a.y)*dy)/len:0));
  const p={x:a.x+t*dx,y:a.y+t*dy};
  const err=(target.x-p.x)**2+(target.y-p.y)**2;
  if(err<best){best=err;position=i+t;point=p}
 }
 return {position,point};
}
function locateInsertion(path:Coord[],stops:P[],p:P,legEnds?:number[]){
 if(path.length<2||stops.length<2||stops.length>=routeKeys.length)return null;
 const zoom=10;
 const projected=path.map(c=>map.project(c,zoom) as Projected);
 const hit=nearestOnRoute(projected,map.project(p,zoom));
 let last=0,index=1;
 for(;index<stops.length-1;index++){
  last=legEnds?.[index-1]??nearestOnRoute(projected,map.project(stops[index],zoom),last).position;
  if(hit.position<last)break;
 }
 const stop=map.wrapLatLng(map.unproject(L.point(hit.point.x,hit.point.y),zoom)) as P;
 if(map.distance(stop,stops[index-1])<1||map.distance(stop,stops[index])<1)return null;
 return {index,stop};
}
function onRouteStroke(e:any,insert:(p:P)=>void,complete:boolean,road=false){
 const p=map.wrapLatLng(e.latlng);
 if(markPlacing){placeMapMark(p);return}
 if(trackDrawingArmed){addTrackPoint(p);return}
 const mode=road?'road':'water';
 if(mapMode===mode&&placingRoutePoint){map.fire('click',{latlng:e.latlng});return}
 if(complete)insert(p);
}
function insertWaterStop(p:P,s:Snapshot,legEnds?:number[]){
 const stops=keys.map(k=>points[k]!);
 const loc=locateInsertion(s.route,stops,p,legEnds);
 if(!loc)return;
 focusMapMode('water');invalidateWater();
 stops.splice(loc.index,0,loc.stop);
 appendPoint();
 stops.forEach((v,i)=>point(keys[i],v));
 pickRoad(null);placingRoutePoint=false;pick(keys[loc.index]);
 void route(false,true);
}
function warn(s:string){notice.hidden=!s;notice.textContent=s}
function showBusy(){statusEl.textContent='Расчёт занят. Повторяю автоматически…'}
function removeLine(){if(line){map.removeLayer(line);line=null}}
function point(k:Key,p:P){
 if(selectedWaterPoint?.marker===pins[k])closeWaterPointAction();
 if(pins[k])map.removeLayer(pins[k]);
 points[k]=p;delete dragState[k];
 const name=k.toUpperCase();
 pins[k]=L.marker([p.lat,p.lng],{title:'Перетащи точку '+name,bubblingMouseEvents:false,alt:'Точка '+name,draggable:true,autoPan:true,icon:L.divIcon({className:'div-point',html:'<span class="map-point" data-role="'+pointRole(k)+'">'+name+'</span>',iconSize:[32,32],iconAnchor:[16,16]})}).addTo(map)
 paintPointSelection();
 pins[k].on('click',(e:any)=>showWaterPointAction(k,e.target,e.originalEvent instanceof KeyboardEvent));
 pins[k].on('dragstart',()=>{
  closeWaterPointAction();focusMapMode('water');cancelMarkPlacement();pickRoad(null);placingRoutePoint=true;pick(k);
  setRouteDetails(true);
  dragState[k]='checking';
  pending?.abort();pending=null;resetSnapshot();removeLine();result.hidden=true;warn('');
  statusEl.textContent='Перетащи точку '+name;
 });
 pins[k].on('dragend',(event:any)=>void finishDrag(k,event.target));
}
async function finishDrag(k:Key,marker:any){
 const p=map.wrapLatLng(marker.getLatLng());
 points[k]=p;
 pending?.abort();const current=new AbortController();pending=current;
 statusEl.textContent='Проверяю воду рядом с точкой…';
 try{
  const query=new URLSearchParams({lat:String(p.lat),lon:String(p.lng)});
  const res=await fetchWhenReady('/api/snap?'+query,current.signal,showBusy);
  const v=await res.json() as {Lat:number,Lon:number,Found:boolean,LimitM:number,error?:string};
  if(pending!==current||pins[k]!==marker)return;
  if(!res.ok)throw new Error(v.error||'Не удалось проверить ближайшую воду.');
  if(!v.Found){
   dragState[k]='dry';
   statusEl.textContent='В пределах '+v.LimitM+' м воды не найдено. Подвинь точку ближе.';
   return;
  }
  dragState[k]='ready';
  const target={lat:v.Lat,lng:v.Lon};points[k]=target;marker.setLatLng(target);
  if(!nextMissing()){
   placingRoutePoint=false;paintPointSelection();pending=null;
   await route(false,keys.length===2);
  }
 }catch(e){if(pending===current&&!current.signal.aborted){dragState[k]='ready';statusEl.textContent=e instanceof Error?e.message:'Не удалось проверить ближайшую воду.'}}
 finally{if(pending===current)pending=null}

}
function discardWaterDraft(){
 const missing=keys.findIndex(k=>!points[k]);
 if(snapshot){
  const keep=(snapshot.via?.length??0)+2;
  if(keys.length>keep&&missing>=keep){
   for(const k of keys.splice(keep)){if(pins[k])map.removeLayer(pins[k]);delete pins[k];delete points[k];delete dragState[k];byId('pick-'+k).remove()}
   addButton.disabled=false;refreshPointRoles();
  }
 }else if((keys.length>2||keys.some(k=>points[k]))&&(missing>=0||!pending))clear(false);
}
function clear(clearLink=true){
 closeWaterPointAction();pending?.abort();pending=null;resetSnapshot(clearLink);removeLine();result.hidden=true;warn('');
 for(const k of keys)if(pins[k])map.removeLayer(pins[k]);
 pins={};points={a:null,b:null};keys=['a','b'];extraButtons.replaceChildren();
 addButton.disabled=false;clearButton.hidden=true;refreshPointRoles();
 dragState={};placingRoutePoint=false;active=mapMode==='water'?'a':null;paintPointSelection();statusEl.textContent=''
}
async function route(fit=true,keepPins=false){
 if(keys.some(k=>!points[k]))return;
 const sequence=keys.slice(), placements=sequence.map(k=>points[k]!);
 if(Object.values(dragState).some(v=>v!=='ready')){resetSnapshot();removeLine();result.hidden=true;warn('');statusEl.textContent='Подвинь метку ближе к воде.';return}
 pending?.abort();const current=new AbortController();pending=current;
 setRouteDetails(true);resetSnapshot();removeLine();result.hidden=true;warn('');statusEl.textContent='Считаю маршрут по воде…';
 try{
  const path:Coord[]=[], stops:Coord[]=[], locks=new Set<string>(), legEnds:number[]=[];
  let total=0;
  for(let i=1;i<sequence.length;i++){
   const from=stops[i-1];
   const start=from?{lat:from[0],lng:from[1]}:placements[0], end=placements[i];
   const args=new URLSearchParams({alat:start.lat.toFixed(6),alon:map.wrapLatLng(start).lng.toFixed(6),blat:end.lat.toFixed(6),blon:map.wrapLatLng(end).lng.toFixed(6)});
   const leg=sequence[i-1].toUpperCase()+' → '+sequence[i].toUpperCase();
   if(sequence.length>2)statusEl.textContent='Считаю участок '+leg+'…';
   const res=await fetchWaterRoute('/api/route?'+args,current.signal,state=>{
    if(pending!==current)return;
    const label=sequence.length>2?'участок '+leg:'маршрут по воде';
    statusEl.textContent=(state==='queued'?'В очереди: ':'Считаю ')+label+'…';
   });
   const v=await res.json() as Result&{error?:string};
   if(pending!==current)return;
   if(!res.ok||!v.Route?.length||!Number.isFinite(v.DistanceM)){
    const msg=v.error||'Не удалось рассчитать маршрут.';
    throw new Error(sequence.length>2?leg+': '+msg:msg);
   }
   const first=v.Route[0], last=v.Route[v.Route.length-1];
   if(from&&map.distance(from,first)>5)throw new Error(leg+': не удалось состыковать участки. Подвинь точку '+sequence[i-1].toUpperCase()+' ближе к воде.');
   if(!from)stops.push(first);
   stops.push(last);
   for(const p of v.Route)if(!path.length||p[0]!==path[path.length-1][0]||p[1]!==path[path.length-1][1])path.push(p);
   legEnds.push(path.length-1);total+=v.DistanceM;
   v.Locks?.forEach(lock=>locks.add(lock));
  }
  if(path.length===1)path.push(path[0]);
  sequence.forEach((key,i)=>{
   if(!keepPins&&(sequence.length>2||dragState[key]!=='ready'))point(key,{lat:stops[i][0],lng:stops[i][1]});
  });
  const marked=sequence.map(k=>[points[k]!.lat,points[k]!.lng] as Coord);
  drawSnapshot({route:path,a:marked[0],b:marked[marked.length-1],via:marked.slice(1,-1),distanceM:Math.round(total),locks:[...locks]},legEnds);
  warn(locks.size?'Через шлюз: '+[...locks].join(', ')+'. Доступность не проверяется.':'');
  if(fit)fitRoute();
 }catch(e){if(current.signal.aborted||pending!==current)return;statusEl.textContent=e instanceof Error?e.message:'Не удалось рассчитать маршрут.'}
 finally{if(pending===current)pending=null}
}
A.onclick=()=>selectPoint('a');
B.onclick=()=>selectPoint('b');
addButton.onclick=()=>{const key=appendPoint();if(key)selectPoint(key)};
removeButton.onclick=()=>{focusMapMode('water');removeWaterStop()};
clearButton.onclick=()=>confirmMapReset('Сбросить маршрут по воде?',clearButton,()=>{focusMapMode(null);clear();return byId('map')},true);
map.on('click',(e:any)=>{
 const p=map.wrapLatLng(e.latlng);
 if(mapMode==='marks'){if(markPlacing)placeMapMark(p);return}
 if(trackDrawingArmed){addTrackPoint(p);return}
 if(mapMode==='road'){if(roadEnabled&&roadActive)placeRoad(roadActive,p);return}
 if(mapMode!=='water'||active===null)return;
 pending?.abort();pending=null;
 const extending=!!snapshot&&keys.indexOf(active)>=(snapshot.via?.length??0)+2;
 point(active,p);
 if(nextMissing()){if(!extending){resetSnapshot();removeLine();result.hidden=true;warn('')}return}
 placingRoutePoint=false;paintPointSelection();
 void route();
});
byId('locate').onclick=()=>{
 if(!navigator.geolocation){warn('Геолокация недоступна. Можно двигать карту вручную.');return}
 warn('');navigator.geolocation.getCurrentPosition(p=>{map.setView([p.coords.latitude,p.coords.longitude],10,{animate:false})},
 ()=>warn('Местоположение не определилось. Можно двигать карту вручную.'),{enableHighAccuracy:false,timeout:6500,maximumAge:120000});
};


type Snapshot={route:Coord[],a:Coord,b:Coord,via?:Coord[],distanceM:number,locks:string[]};
const idPattern=/^[A-Za-z0-9_-]{16}$/;
let snapshot:Snapshot|null=null, savedLink:{options:string,url:string}|null=null, sending=false;
let toastTimer:number|undefined;

const tripButton=byId('trip-settings'), tripDialog=byId('trip-dialog') as HTMLDialogElement;
const fuelOn=byId('trip-fuel-on') as HTMLInputElement, timeOn=byId('trip-time-on') as HTMLInputElement;
const fuelRate=byId('trip-fuel-rate') as HTMLInputElement, speed=byId('trip-speed') as HTMLInputElement;
const tripDouble=byId('trip-double') as HTMLInputElement;
const waterCalcInput=byId('water-calc-enabled') as HTMLInputElement;
const roadCalcInput=byId('road-calc-enabled') as HTMLInputElement;
let waterCalcEnabled=false,roadCalcEnabled=false;
let appliedDouble=false;
const roadDoubleInput=byId('road-double') as HTMLInputElement;
let appliedRoadDouble=false;
const tripKeys=['fuel','speed'] as const;
const tripFields={fuel:{toggle:fuelOn,input:fuelRate},speed:{toggle:timeOn,input:speed}};
type TripPreferences=Record<typeof tripKeys[number],{enabled:boolean,value:string}>;
function blankTrip():TripPreferences{return {fuel:{enabled:false,value:''},speed:{enabled:false,value:''}}}
let appliedTrip=blankTrip(), appliedRoadTrip=blankTrip();
const roadTripFields={
 fuel:{toggle:byId('road-fuel-on') as HTMLInputElement,input:byId('road-fuel-rate') as HTMLInputElement},
 speed:{toggle:byId('road-time-on') as HTMLInputElement,input:byId('road-speed') as HTMLInputElement}
};
const fuelPrices=[[byId('trip-fuel-price') as HTMLInputElement,fuelOn],[byId('road-trip-fuel-price') as HTMLInputElement,roadTripFields.fuel.toggle]] as const;
let appliedFuelPrice='', appliedRoadFuelPrice='';
const tripDraftSections=[
 {master:waterCalcInput,fields:tripFields,options:byId('water-options'),hint:byId('trip-hint'),price:fuelPrices[0][0]},
 {master:roadCalcInput,fields:roadTripFields,options:byId('road-options'),hint:byId('road-trip-hint'),price:fuelPrices[1][0]},
] as const;
const allTripFields=[...Object.values(tripFields),...Object.values(roadTripFields)];
const tripNumber=new Intl.NumberFormat('ru',{maximumFractionDigits:0});
const distanceKmNumber=new Intl.NumberFormat('ru',{maximumFractionDigits:1});
function positiveDecimal(raw:string){
 const value=raw.trim().replace(',','.');
 if(value.length>12||!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value))return null;
 const n=Number(value);
 return n>0&&Number.isFinite(n)?n:null;
}
function validateTripFields(fields:typeof tripFields,hint:HTMLElement,active:boolean,submitting:boolean){
 let invalid:HTMLInputElement|undefined;
 for(const key of tripKeys){
  const {toggle,input}=fields[key];
  input.disabled=!active||!toggle.checked;
  const bad=!input.disabled&&positiveDecimal(input.value)===null;
  if(bad&&(submitting||input.value.trim()))input.setAttribute('aria-invalid','true');
  else input.removeAttribute('aria-invalid');
  if(bad&&!invalid)invalid=input;
 }
 hint.hidden=!invalid;
 hint.textContent=invalid?'Введи число больше нуля.':'';
 return invalid;
}
function reviewTripDraft(submitting=false){
 let invalid:HTMLInputElement|undefined;
 for(const {master,fields,options,hint,price} of tripDraftSections){
  const active=master.checked;
  options.hidden=!active;
  const badField=validateTripFields(fields,hint,active,submitting);
  invalid??=badField;
  price.disabled=!active||!fields.fuel.toggle.checked;
  const badPrice=!price.disabled&&price.value.trim()!==''&&positiveDecimal(price.value)===null;
  if(badPrice){
   price.setAttribute('aria-invalid','true');invalid??=price;
   if(hint.hidden){hint.hidden=false;hint.textContent='Введи цену больше нуля или оставь поле пустым.'}
  }else price.removeAttribute('aria-invalid');
 }
 return invalid;
}
function resetTripDraft(){
 tripDouble.checked=appliedDouble;roadDoubleInput.checked=appliedRoadDouble;
 waterCalcInput.checked=waterCalcEnabled;roadCalcInput.checked=roadCalcEnabled;
 for(const [fields,preferences] of [[tripFields,appliedTrip],[roadTripFields,appliedRoadTrip]] as const){
  for(const key of tripKeys){
   const {toggle,input}=fields[key];
   toggle.checked=preferences[key].enabled;
   input.value=preferences[key].value;
  }
 }
 fuelPrices[0][0].value=appliedFuelPrice;fuelPrices[1][0].value=appliedRoadFuelPrice;
 reviewTripDraft();
}
function tripDistance(meters:number){
 return meters>=1000?distanceKmNumber.format(meters/1000)+' км':tripNumber.format(meters)+' м';
}
function tripAmount(value:number,unit:string){
 return (value>0&&value<0.5?'< 1':tripNumber.format(value))+' '+unit;
}
function tripLiters(liters:number){return tripAmount(liters,'л')}
function tripDuration(minutes:number){
 const total=Math.round(minutes), hours=Math.floor(total/60), rest=total%60;
 return minutes>0&&total===0?'< 1 мин':hours?tripNumber.format(hours)+' ч'+(rest?' '+rest+' мин':''):total+' мин';
}
function showTripDouble(id:string,value:string|null){
 const el=byId(id);
 el.hidden=value===null;
 el.textContent=value??'';
}
function tripRubles(value:number){return tripAmount(value,'₽')}
function renderTrip(prefix:string,meters:number|null,preferences:TripPreferences,double:boolean,priceValue:string){
 const fuel=preferences.fuel.enabled?positiveDecimal(preferences.fuel.value):null;
 const velocity=preferences.speed.enabled?positiveDecimal(preferences.speed.value):null;
 showTripDouble(prefix+'distance-double',double&&meters!==null?tripDistance(meters*2):null);
 const km=meters===null?null:meters/1000;
 const liters=km!==null&&fuel!==null?km*fuel/100:null;
 const minutes=km!==null&&velocity!==null?km/velocity*60:null;
 const unitPrice=positiveDecimal(priceValue);
 const cost=liters!==null&&unitPrice!==null?liters*unitPrice:null;
 const costRow=byId(prefix+'trip-cost-row');
 costRow.hidden=cost===null||!Number.isFinite(cost);
 const finalCost=cost===null?null:cost*(double?2:1);
 if(cost!==null&&!costRow.hidden)byId(prefix+'trip-cost-value').textContent=tripRubles(cost);
 showTripDouble(prefix+'trip-cost-double',double&&cost!==null&&Number.isFinite(cost*2)?tripRubles(cost*2):null);
 const fuelRow=byId(prefix+'trip-fuel-row'), timeRow=byId(prefix+'trip-time-row');
 fuelRow.hidden=liters===null||!Number.isFinite(liters);
 timeRow.hidden=minutes===null||!Number.isFinite(minutes)||minutes>Number.MAX_SAFE_INTEGER;
 if(liters!==null&&!fuelRow.hidden)byId(prefix+'trip-fuel-value').textContent=tripLiters(liters);
 if(minutes!==null&&!timeRow.hidden)byId(prefix+'trip-time-value').textContent=tripDuration(minutes);
 showTripDouble(prefix+'trip-fuel-double',double&&liters!==null&&Number.isFinite(liters*2)?tripLiters(liters*2):null);
 showTripDouble(prefix+'trip-time-double',double&&minutes!==null&&minutes*2<=Number.MAX_SAFE_INTEGER?tripDuration(minutes*2):null);
 byId(prefix+'trip-summary').hidden=fuelRow.hidden&&timeRow.hidden;
 const round=byId(prefix+'trip-round');
 round.hidden=meters===null;
 round.setAttribute('aria-pressed',String(double));
 return finalCost!==null&&Number.isFinite(finalCost)?finalCost:null;
}
const routePanel=document.querySelector<HTMLElement>('.panel')!;
const routeDetails=byId('route-details'), routeDetailsToggle=byId('route-details-toggle');
const compactRouteScreen=matchMedia('(max-width:600px), (hover:none) and (pointer:coarse) and (max-height:480px)');
function setRouteDetails(open:boolean){
 routePanel.dataset.collapsed=String(!open);
 routeDetailsToggle.setAttribute('aria-expanded',String(open));
 routeDetailsToggle.setAttribute('aria-label',open?'Свернуть детали маршрута':'Показать детали маршрута');
 if(!open&&routeDetails.contains(document.activeElement)&&compactRouteScreen.matches)routeDetailsToggle.focus({preventScroll:true});
}
routeDetailsToggle.onclick=()=>setRouteDetails(routePanel.dataset.collapsed==='true');
function revealMapMode(mode:MapMode){
 const id={water:'water-panel',road:'road-panel',marks:'marks-controls',tracks:'tracks-panel'}[mode];
 const top=byId(id).getBoundingClientRect().top-routeDetails.getBoundingClientRect().top;
 if(routeDetails.scrollHeight>routeDetails.clientHeight)routeDetails.scrollTop+=top;
}
function finishRoutePanel(){
 if(!placingRoutePoint&&!markPlacing&&mapMode!=='marks'&&mapMode!=='tracks')setRouteDetails(false);
}
function syncRouteOverview(){
 const water=snapshot?.distanceM??null, road=roadEnabled?roadMeters:null;
 for(const [id,label,meters,double] of [
  ['overview-water','По воде',water,appliedDouble],['overview-road','По дорогам',road,appliedRoadDouble]
 ] as const){
  const el=byId(id);
  el.hidden=meters===null;
  el.textContent=meters===null?'':label+' · '+tripDistance(meters*(double?2:1))+(double?' туда-обратно':'');
 }
 routeDetailsToggle.hidden=water===null&&road===null;
 byId('overview-credit').hidden=road===null;
 if(routeDetailsToggle.hidden)setRouteDetails(true);
}
function updateTrip(){
 tripButton.dataset.active=String(appliedDouble||appliedTrip.fuel.enabled||appliedTrip.speed.enabled||appliedRoadDouble||appliedRoadTrip.fuel.enabled||appliedRoadTrip.speed.enabled);
 const waterCost=renderTrip('',snapshot?.distanceM??null,appliedTrip,appliedDouble,appliedFuelPrice);
 const roadCost=renderTrip('road-',roadEnabled?roadMeters:null,appliedRoadTrip,appliedRoadDouble,appliedRoadFuelPrice);
 const total=(waterCost??0)+(roadCost??0);
 const show=(waterCost!==null||roadCost!==null)&&Number.isFinite(total);
 const partial=show&&snapshot!==null&&roadEnabled&&roadMeters!==null&&(waterCost===null||roadCost===null);
 byId('fuel-total').hidden=!show;
 byId('fuel-total-value').textContent=show?tripRubles(total):'';
 const note=byId('fuel-total-note');
 note.hidden=!partial;
 note.textContent=partial?'Учтено топливо только '+(waterCost===null?'для дорог.':'для воды.'):'';
 const compactTotal=byId('overview-fuel-total');
 compactTotal.hidden=!show;
 compactTotal.textContent=show?(partial?'Топливо ('+(waterCost===null?'дороги':'вода')+') · ':'Топливо · ')+tripRubles(total):'';
 updateShareButton();
 syncRouteOverview();
}
for(const [button,road] of [['trip-round',false],['road-trip-round',true]] as const){
 byId(button).onclick=()=>{
  if(road){appliedRoadDouble=!appliedRoadDouble;roadDoubleInput.checked=appliedRoadDouble;if(appliedRoadDouble)roadCalcEnabled=true}
  else {appliedDouble=!appliedDouble;tripDouble.checked=appliedDouble;if(appliedDouble)waterCalcEnabled=true}
  updateTrip();
 };
}
byId('quick-water').onclick=()=>{
 if(mapMode==='water'){focusMapMode(null);return}
 focusMapMode('water');const key=keys.find(k=>!points[k]);
 if(key)selectPoint(key);
};
byId('quick-road').onclick=()=>{
 if(mapMode==='road'){focusMapMode(null);return}
 setRoadEnabled(true);focusMapMode('road');const key=roadKeys.find(k=>!roadPoints[k]);
 if(key)pickRoad(key);
 updateTrip();
};
byId('quick-marks').onclick=()=>{
 if(mapMode==='marks'&&((markPlacing&&!markTarget)||mapMarks.length>=MARK_LIMIT)){focusMapMode(null);return}
 setMarksEnabled(true);focusMapMode('marks');
 if(mapMarks.length<MARK_LIMIT){setMarkPlacement(true);revealMapMode('marks');byId('mark-add').focus({preventScroll:true})}
 updateTrip();
};
tripButton.onclick=()=>{resetTripDraft();tripDialog.showModal();byId('trip-scroll').scrollTop=0;tripButton.setAttribute('aria-expanded','true')};
tripDialog.addEventListener('close',()=>{if(tripDialog.open)return;resetTripDraft();tripButton.setAttribute('aria-expanded','false');tripButton.focus({preventScroll:true})});
for(const {master} of tripDraftSections)master.addEventListener('change',()=>reviewTripDraft());
function fillTripDefault(input:HTMLInputElement){
 if(input.value.trim())return false;
 const value=input.placeholder.match(/[0-9]+(?:[,.][0-9]+)?/)?.[0];
 if(!value)return false;
 input.value=value;
 return true;
}
function fillTripGroupDefaults(toggle:HTMLInputElement){
 const rate=allTripFields.find(field=>field.toggle===toggle)?.input;
 const price=fuelPrices.find(([,fuelToggle])=>fuelToggle===toggle)?.[0];
 if(rate)fillTripDefault(rate);
 if(price)fillTripDefault(price);
}
for(const {toggle} of allTripFields)toggle.addEventListener('change',()=>{
 if(toggle.checked)fillTripGroupDefaults(toggle);
 reviewTripDraft();
});
for(const {toggle,input} of [...allTripFields,...fuelPrices.map(([input,toggle])=>({input,toggle}))]){
 input.addEventListener('input',()=>reviewTripDraft());
 input.closest('label')!.addEventListener('click',event=>{
  if(toggle.checked&&event.target!==input)return;
  // Disabled inputs pass taps through to their label. Enable the option first.
  const wasOff=!toggle.checked;
  if(wasOff){event.preventDefault();toggle.checked=true}
  const filled=fillTripDefault(input);
  if(wasOff)fillTripGroupDefaults(toggle);
  reviewTripDraft();
  input.focus();
  if(filled)input.select();
 });
}
byId('trip-reset-draft').onclick=()=>{
 tripDouble.checked=false;roadDoubleInput.checked=false;waterCalcInput.checked=false;roadCalcInput.checked=false;
 for(const {toggle,input} of allTripFields){toggle.checked=false;input.value=''}
 for(const [input] of fuelPrices)input.value='';
 reviewTripDraft();
};
byId('trip-apply').addEventListener('submit',event=>{
 const invalid=reviewTripDraft(true);
 if(invalid){event.preventDefault();invalid.focus();return}
 for(const key of tripKeys){
  for(const [fields,preferences,master] of [[tripFields,appliedTrip,waterCalcInput],[roadTripFields,appliedRoadTrip,roadCalcInput]] as const){
   const {toggle,input}=fields[key];
   preferences[key]={enabled:master.checked&&toggle.checked,value:input.value.trim()};
  }
 }
 appliedFuelPrice=fuelPrices[0][0].value.trim();appliedRoadFuelPrice=fuelPrices[1][0].value.trim();
 waterCalcEnabled=waterCalcInput.checked;roadCalcEnabled=roadCalcInput.checked;
 appliedDouble=waterCalcEnabled&&tripDouble.checked;appliedRoadDouble=roadCalcEnabled&&roadDoubleInput.checked;
 updateTrip();
});
byId('trip-reset').onclick=()=>{
 waterCalcEnabled=false;appliedDouble=false;
 for(const key of tripKeys)appliedTrip[key].enabled=false;
 resetTripDraft();updateTrip();tripButton.focus({preventScroll:true});
};
byId('road-trip-reset').onclick=()=>{
 roadCalcEnabled=false;appliedRoadDouble=false;
 for(const key of tripKeys)appliedRoadTrip[key].enabled=false;
 resetTripDraft();updateTrip();tripButton.focus({preventScroll:true});
};
updateTrip();

function shareToast(message=''){
 window.clearTimeout(toastTimer);
 const el=byId('share-toast');
 el.textContent=message;
 if(message)toastTimer=window.setTimeout(()=>{el.textContent=''},4500);
}
function resetSnapshot(clearLink=true){
 snapshot=null;savedLink=null;clearButton.hidden=keys.length===2;shareToast();updateTrip();
 if(clearLink&&location.hash.startsWith('#r='))history.replaceState(null,'',location.pathname+location.search);
}
function drawSnapshot(s:Snapshot,legEnds?:number[]){
 const outline=L.polyline(s.route,{color:'#fff',opacity:.93,weight:9,bubblingMouseEvents:false,smoothFactor:0,lineJoin:'round',lineCap:'round'});
 outline.on('click',(e:any)=>onRouteStroke(e,p=>insertWaterStop(p,s,legEnds),keys.every(k=>!!points[k])));
 const stroke=L.polyline(s.route,{color:'#007d88',opacity:1,weight:5,interactive:false,smoothFactor:0,lineJoin:'round',lineCap:'round'});
 line=L.featureGroup([outline,stroke]).addTo(map);
 byId('distance').textContent=tripDistance(s.distanceM);
 snapshot=s;updateTrip();
 clearButton.hidden=false;
 statusEl.textContent='';result.hidden=false;finishRoutePanel();
}
function fitRoute(){
 const bounds=line.getBounds();
 tracks.forEach(t=>{if(t.layer.getBounds().isValid())bounds.extend(t.layer.getBounds())});
 map.fitBounds(bounds,{paddingTopLeft:[24,35],paddingBottomRight:[62,document.querySelector('.panel')!.clientHeight+60],maxZoom:16,animate:false});
}
async function saveLink(s:Snapshot|null,params:URLSearchParams){
 params.sort();
 const optionsKey=params.toString();
 if(savedLink?.options===optionsKey&&snapshot===s)return savedLink.url;
 const options=Object.fromEntries(params);
 const stored=s?{route:s.route,a:s.a,b:s.b,distanceM:s.distanceM,locks:s.locks}:null;
 const res=await fetch('/api/shared',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...stored,...(optionsKey?{options}:{})})});
 const payload=await res.json() as {id?:string,code?:string,optionsStored?:boolean};
 if(!res.ok||!payload.id||!idPattern.test(payload.id)||(optionsKey&&!payload.optionsStored)){
  const messages:Record<string,string>={too_large:'Этот маршрут слишком длинный для ссылки.',store_full:'Хранилище ссылок заполнено.',save_busy:'Слишком много сохранений. Попробуй чуть позже.'};
  throw new Error(messages[payload.code||'']||'Не удалось сохранить ссылку. Попробуй ещё раз.');
 }
 const url=new URL('/',location.origin);url.hash='r='+payload.id;
 if(snapshot===s)savedLink={options:optionsKey,url:url.href};
 return url.href;
}
const linkDialog=byId('link-dialog') as HTMLDialogElement;
const linkField=byId('share-link') as HTMLInputElement;
linkField.onclick=()=>linkField.select();
let shareTrigger=byId('share');
linkDialog.addEventListener('close',()=>shareTrigger.focus({preventScroll:true}));
function writeTripParams(params:URLSearchParams,preferences:TripPreferences,price:string,double:boolean,prefix=''){
 const keyFor=(key:string)=>prefix?prefix+key[0].toUpperCase()+key.slice(1):key;
 for(const key of tripKeys){
  const {enabled,value}=preferences[key];
  if(enabled&&positiveDecimal(value)!==null)params.set(keyFor(key),value.replace(',','.'));
 }
 if(params.has(keyFor('fuel'))&&positiveDecimal(price)!==null)params.set(keyFor('fuelPrice'),price.replace(',','.'));
 if(double)params.set(keyFor('double'),'1');
}
function tripLinkParams(){
 const params=new URLSearchParams();
 writeTripParams(params,appliedTrip,appliedFuelPrice,appliedDouble);
 writeTripParams(params,appliedRoadTrip,appliedRoadFuelPrice,appliedRoadDouble,'road');
 if(roadEnabled){
  params.set('roads','1');
  const stops=roadKeys.slice(0,roadCompleteCount).map(key=>roadPoints[key]);
  if(roadMeters!==null&&stops.every(p=>p))params.set('roadVia',stops.map(p=>[p!.lat,p!.lng].map(x=>Number(x.toFixed(5))).join(',')).join(';'));
 }
 return params;
}
function restoreTripParams(params:URLSearchParams){
 const decode=(prefix:string,preferences:TripPreferences)=>{
  const keyFor=(key:string)=>prefix?prefix+key[0].toUpperCase()+key.slice(1):key;
  for(const key of tripKeys){
   const value=params.get(keyFor(key))??'';
   const enabled=positiveDecimal(value)!==null;
   preferences[key]={enabled,value:enabled?value.trim().replace('.',','):''};
  }
  const price=params.get(keyFor('fuelPrice'))??'';
  return preferences.fuel.enabled&&positiveDecimal(price)!==null?price.trim().replace('.',','):'';
 };
 appliedDouble=params.get('double')==='1';
 appliedRoadDouble=params.get('roadDouble')==='1';
 trackEach=params.get('trackEach')==='1'||params.get('rulerEach')==='1';
 appliedFuelPrice=decode('',appliedTrip);
 appliedRoadFuelPrice=decode('road',appliedRoadTrip);
 waterCalcEnabled=appliedDouble||appliedTrip.fuel.enabled||appliedTrip.speed.enabled;
 roadCalcEnabled=appliedRoadDouble||appliedRoadTrip.fuel.enabled||appliedRoadTrip.speed.enabled;
}
function hasShareableMap(){
 return !!snapshot||(roadEnabled&&roadMeters!==null)||hasShareableTracks()||(marksEnabled&&mapMarks.length>0);
}
function updateShareButton(){byId('share').hidden=!hasShareableMap()}
async function copyShare(trigger:HTMLElement){
 const s=snapshot;
 if(!hasShareableMap()||sending)return;
 const currentRoad=roadLine;
 const stillCurrent=()=>snapshot===s&&roadLine===currentRoad;
 const trip=tripLinkParams();
 try{const option=makeTracksOption();if(option)trip.set('tracks',option)}catch(e){shareToast(e instanceof Error?e.message:'Не удалось сохранить треки.');return}
 sending=true;shareTrigger=trigger;trigger.setAttribute('aria-busy','true');
 if(s?.via?.length)trip.set('via',s.via.map(p=>p.map(x=>Number(x.toFixed(5))).join(',')).join(';'));
 if(trackEach)trip.set('trackEach','1');
 if(marksEnabled){
  trip.set('marks','1');
  if(mapMarks.length){
   trip.set('markers',JSON.stringify(mapMarks.map(m=>[Number(m.lat.toFixed(5)),Number(m.lng.toFixed(5)),m.label,...(m.color?[m.color]:[])])));
   if(markLabelsHidden)trip.set('hideMarkLabels','1');
  }
 }
 const link=saveLink(s,trip);
 // Start the clipboard operation in the click handler for browsers that
 // require user activation even while the network response is pending.
 let copied:Promise<boolean>;
 if(navigator.clipboard?.write&&typeof ClipboardItem!=='undefined'){
  try{
   const data=link.then(url=>{
    if(!stillCurrent())throw new Error('Route changed');
    return new Blob([url],{type:'text/plain'});
   });
   data.catch(()=>{}); // A permission denial can occur before data is consumed.
   copied=navigator.clipboard.write([new ClipboardItem({'text/plain':data})]).then(()=>true,()=>false);
  }catch{copied=Promise.resolve(false)}
 }else{
  copied=link.then(async url=>{
   if(!stillCurrent()||!navigator.clipboard?.writeText)return false;
   await navigator.clipboard.writeText(url);return true;
  }).catch(()=>false);
 }
 try{
  const url=await link;
  const didCopy=await copied;
  if(!stillCurrent())return;
  if(didCopy){shareToast('Ссылка скопирована');return}
  linkField.value=url;
  linkDialog.showModal();linkField.focus();linkField.select();
 }catch(e){if(stillCurrent())shareToast(e instanceof Error?e.message:'Не удалось сохранить ссылку.')}
 finally{sending=false;trigger.removeAttribute('aria-busy')}
}
byId('share').onclick=()=>void copyShare(byId('share'));

function fitSharedScene(){
 const bounds=L.latLngBounds([]);
 for(const layer of [line,roadLine,...tracks.map(t=>t.layer)]){
  const area=layer?.getBounds();
  if(area?.isValid())bounds.extend(area);
 }
 for(const p of [...Object.values(points),...Object.values(roadPoints),...mapMarks]){
  if(p)bounds.extend([p.lat,p.lng]);
 }
 if(!bounds.isValid())return;
 const frame=map.getContainer().getBoundingClientRect();
 const panel=routePanel.getBoundingClientRect();
 const controls=map.getContainer().querySelector('.leaflet-top.leaflet-right')?.getBoundingClientRect();
 const right=frame.width-Math.min(frame.width*.28,Math.max(28,controls?frame.right-controls.left+12:28));
 const pad={left:28,top:44,right,bottom:frame.height-28};
 const panelRight=panel.right-frame.left+22;
 const panelTop=panel.top-frame.top-18;
 const candidates=[
  {...pad},
  {...pad,bottom:Math.min(pad.bottom,panelTop)},
  {...pad,left:Math.max(pad.left,panelRight)}
 ];
 // Try the space beside the panel as well as above it. A tall desktop
 // panel does not take away the height of the whole map.
 const oldSnap=map.options.zoomSnap;
 try{
  map.options.zoomSnap=.25;
  let best:{area:typeof pad;zoom:number}|null=null;
  for(const area of candidates){
   const w=area.right-area.left,h=area.bottom-area.top;
   if(w<64||h<64)continue;
   const zoom=Math.min(16,map.getBoundsZoom(bounds,false,[frame.width-w,frame.height-h]));
   const nw=map.project(bounds.getNorthWest(),zoom),se=map.project(bounds.getSouthEast(),zoom);
   const cx=(area.left+area.right)/2,cy=(area.top+area.bottom)/2;
   const spanX=se.x-nw.x,spanY=se.y-nw.y;
   if(spanX>w+.5||spanY>h+.5)continue;
   if(cx-spanX/2<panelRight&&cy+spanY/2>panelTop)continue;
   if(!best||zoom>best.zoom)best={area,zoom};
  }
  const area=best?.area??{...pad,bottom:Math.max(frame.height*.35,panelTop)};
  map.fitBounds(bounds,{paddingTopLeft:[area.left,area.top],paddingBottomRight:[frame.width-area.right,frame.height-area.bottom],maxZoom:16,animate:false});
 }finally{map.options.zoomSnap=oldSnap}
}
async function openShared(){
 const params=new URLSearchParams(location.hash.slice(1));
 if(!params.has('r')){
  if(params.get('roads')==='1')restoreMapOptions(params);
  return;
 }
 const id=params.get('r');
 if(!id||!idPattern.test(id)){statusEl.textContent='Некорректная ссылка на маршрут.';return}
 const current=new AbortController();pending=current;statusEl.textContent='Открываю сохранённый маршрут…';
 try{
  const res=await fetch('/api/shared/'+id,{signal:current.signal});
  if(!res.ok)throw new Error(res.status===404?'Сохранённый маршрут не найден.':'Не удалось открыть маршрут. Попробуй ещё раз.');
  const shared=await res.json() as Partial<Snapshot>&{options?:Record<string,string>};
  if(pending!==current)return;
  const options=shared.options!==undefined?new URLSearchParams(shared.options):new URLSearchParams(params);
  options.delete('r');options.sort();
  const url=new URL('/#r='+id,location.origin).href;
  const short=shared.options!==undefined||!options.toString();
  const s=shared.route?shared as Snapshot:null;
  if(s){
   const via=readCoordinateList(options.get('via'));
   s.via=via.length<=routeKeys.length-2?via:[];
   const stops=[s.a,...s.via,s.b];
   for(let i=2;i<stops.length;i++)appendPoint();
   stops.forEach(([lat,lng],i)=>point(keys[i],{lat,lng}));
  }else if(!options.has('roadVia')&&!options.has('tracks')&&!options.has('markers')&&!options.has('line')){
   throw new Error('В ссылке нет маршрутов, треков или меток.');
  }
  statusEl.textContent='';
  const openingHash=location.hash;
  const openingView={center:map.getCenter(),zoom:map.getZoom()};
  let viewChanged=false;
  const stopRefit=()=>{viewChanged=true};
  restoreMapOptions(options,()=>{
   map.off('movestart zoomstart',stopRefit);
   if(!viewChanged&&location.hash===openingHash&&map.getZoom()===openingView.zoom&&map.getCenter().equals(openingView.center))fitSharedScene();
  });
  if(s){
   drawSnapshot(s);
   if(s.locks.length)warn('Через шлюз: '+s.locks.join(', ')+'. Доступность не проверяется.');
  }else if(!options.has('roadVia')&&options.has('tracks')){
   focusMapMode('tracks');
  }
  if(short)savedLink={options:options.toString(),url};
  fitSharedScene();
  openingView.center=map.getCenter();openingView.zoom=map.getZoom();
  if(roadPending)map.once('movestart zoomstart',stopRefit);
 }catch(e){if(pending===current&&!current.signal.aborted)statusEl.textContent=e instanceof Error?e.message:'Не удалось открыть маршрут.'}
 finally{if(pending===current)pending=null}
}
function restoreMapOptions(params:URLSearchParams,fitRoad:RoadFit=true){
 restoreTripParams(params);
 if(params.get('roads')==='1'){
  setRoadEnabled(true);
  const stops=readCoordinateList(params.get('roadVia'));
  if(stops.length>=2&&stops.length<=routeKeys.length){
   // Create all letter controls before placing the points, then route once.
   for(let i=2;i<stops.length;i++)addRoadPoint();
   stops.forEach(([lat,lng],i)=>placeRoad(roadKeys[i],{lat,lng},fitRoad));
   if(mapMode!=='road'){roadActive=null;placingRoutePoint=false;paintPointSelection()}
  }else{
   pickRoad(null);placingRoutePoint=false;
   byId('road-status').textContent='';
  }
 }
 if(params.get('marks')==='1'){
  mapMarks=readMapMarks(params.get('markers'));markLabelsHidden=params.get('hideMarkLabels')==='1';
  if(marksEnabled)renderMapMarks();else setMarksEnabled(true);
 }
 if(!tripDialog.open)resetTripDraft();
 restoreTracks(params);
 updateTrip();
}
bindObjectEditor();
bindRoadControls();
bindMarksControls();
bindTracks();
// Only a fresh map starts ready to place A; shared links restore their own state.
if(!location.hash){
 focusMapMode('water');
 placingRoutePoint=true;
 pick('a');
}else{
 paintPointSelection();
}
void openShared();
