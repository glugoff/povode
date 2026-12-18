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
mapButton('about');
mapButton('trip-settings');
L.control.zoom({position:'topright',zoomInTitle:'Приблизить',zoomOutTitle:'Отдалить'}).addTo(map);
mapButton('locate');
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,maxNativeZoom:18,keepBuffer:4,updateWhenIdle:true,updateWhenZooming:false,className:'route-basemap',attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'}).addTo(map);
const rulerButton=byId('ruler');
const rulerLayer=L.layerGroup().addTo(map);
const rulerLimit=100;
type MapMode='water'|'road'|'marks'|'ruler';
let mapMode:MapMode|null=null;
let rulerActive=false, rulerEach=false, placingRoutePoint=false;
let rulerPoints:[number,number][]=[];
const rulerNumber=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
function drawRuler(){
 rulerLayer.clearLayers();
 if(!rulerPoints.length)return;
 L.polyline(rulerPoints,{color:'#7436a3',weight:4,dashArray:'8 6',interactive:false}).addTo(rulerLayer);
 let meters=0;
 rulerPoints.forEach((p,i)=>{
  if(i)meters+=map.distance(rulerPoints[i-1],p);
  const marker=L.circleMarker(p,{radius:5,color:'#fff',weight:2,fillColor:'#7436a3',fillOpacity:1,interactive:false}).addTo(rulerLayer);
  if(rulerEach||(i===rulerPoints.length-1&&i>0)){
   const label=meters<1000?rulerNumber.format(Math.round(meters))+' м':rulerNumber.format(meters/1000)+' км';
   marker.bindTooltip(label,{permanent:true,interactive:false,direction:'top',offset:[0,-6],className:'ruler-total'}).openTooltip();
  }
 });
}
function focusMapMode(mode:MapMode|null){
 if(mapMode===mode)return;
 mapMode=mode;active=null;roadActive=null;placingRoutePoint=false;
 cancelMarkPlacement();
 rulerActive=mode==='ruler';
 map.getContainer().classList.toggle('ruler-active',rulerActive);
 for(const id of ['status','road-status']){
  const hint=byId(id);
  if(/^(Укажи|Выбери) /.test(hint.textContent??''))hint.textContent='';
 }
 if(mode)setRouteDetails(true);
 paintPointSelection();
}
function setRuler(on:boolean){
 if(on)focusMapMode('ruler');
 else if(rulerActive){focusMapMode(null);rulerPoints=[];drawRuler()}
}
rulerButton.onclick=()=>setRuler(!rulerActive);
function addRulerPoint(p:P){
 if(rulerPoints.length>=rulerLimit)return;
 const next:[number,number]=[Number(p.lat.toFixed(5)),Number(p.lng.toFixed(5))];
 const prev=rulerPoints[rulerPoints.length-1];
 if(prev&&prev[0]===next[0]&&prev[1]===next[1])return;
 rulerPoints.push(next);drawRuler();
}
function readRuler(value:string|null):[number,number][] {
 if(!value||value.length>2400)return [];
 const pairs=value.split(';');
 if(pairs.length>rulerLimit)return [];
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
function paintPointSelection(){
 for(const [id,mode] of [['quick-water','water'],['quick-road','road'],['quick-marks','marks'],['ruler','ruler']])byId(id).setAttribute('aria-pressed',String(mode===mapMode));
 byId('water-panel').hidden=mapMode!=='water'&&!points.a&&keys.length===2;
 byId('road-panel').hidden=!roadEnabled||(mapMode!=='road'&&!roadPoints.a&&roadKeys.length===2);
 byId('marks-controls').hidden=!marksEnabled||(mapMode!=='marks'&&mapMarks.length===0);
 B.hidden=!points.a;
 byId('road-b').hidden=!roadPoints.a;
 const measuring=markPlacing||(rulerActive&&!placingRoutePoint);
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
function pick(k:Key){active=k;paintPointSelection()}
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
 pending?.abort();pending=null;resetSnapshot();removeLine();result.hidden=true;warn('');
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
 if(mapMode==='marks'){if(markPlacing)placeMapMark(map.wrapLatLng(e.latlng));return}
 const p=map.wrapLatLng(e.latlng);
 if(rulerActive&&!placingRoutePoint){addRulerPoint(p);return}
 const driving=Boolean(roadEnabled&&roadActive);
 if(mapMode!=='water'&&mapMode!=='road')return;
 if(!driving&&active===null)return;
 if(!complete||placingRoutePoint||road!==driving){map.fire('click',{latlng:e.latlng});return}
 insert(p);
}
function insertWaterStop(p:P,s:Snapshot,legEnds?:number[]){
 const stops=keys.map(k=>points[k]!);
 const loc=locateInsertion(s.route,stops,p,legEnds);
 if(!loc)return;
 invalidateWater();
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
 if(pins[k])map.removeLayer(pins[k]);
 points[k]=p;delete dragState[k];
 const name=k.toUpperCase();
 pins[k]=L.marker([p.lat,p.lng],{title:'Перетащи точку '+name,alt:'Точка '+name,draggable:true,autoPan:true,icon:L.divIcon({className:'div-point',html:'<span class="map-point" data-role="'+pointRole(k)+'">'+name+'</span>',iconSize:[32,32],iconAnchor:[16,16]})}).addTo(map)
 paintPointSelection();
 pins[k].on('dragstart',()=>{
  focusMapMode('water');cancelMarkPlacement();pickRoad(null);placingRoutePoint=true;pick(k);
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
function clear(){
 pending?.abort();pending=null;resetSnapshot();removeLine();result.hidden=true;warn('');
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
   const res=await fetchWhenReady('/api/route?'+args,current.signal,showBusy);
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
clearButton.onclick=()=>{focusMapMode('water');clear();A.focus({preventScroll:true})};
map.on('click',(e:any)=>{
 const p=map.wrapLatLng(e.latlng);
 if(mapMode==='marks'){if(markPlacing)placeMapMark(p);return}
 if(rulerActive&&!placingRoutePoint){addRulerPoint(p);return}
 if(mapMode==='road'){if(roadEnabled&&roadActive)placeRoad(roadActive,p);return}
 if(mapMode!=='water'||active===null)return;
 pending?.abort();pending=null;
 point(active,p);
 if(nextMissing()){resetSnapshot();removeLine();result.hidden=true;warn('');return}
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
const roadEnabledInput=byId('road-enabled') as HTMLInputElement;
const marksEnabledInput=byId('marks-enabled') as HTMLInputElement;
const rulerEachInput=byId('ruler-each') as HTMLInputElement;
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
const allTripFields=[...Object.values(tripFields),...Object.values(roadTripFields)];
const tripNumber=new Intl.NumberFormat('ru',{maximumFractionDigits:2});
function positiveDecimal(raw:string){
 const value=raw.trim().replace(',','.');
 if(value.length>12||!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value))return null;
 const n=Number(value);
 return n>0&&Number.isFinite(n)?n:null;
}
function validateTripFields(fields:typeof tripFields,hintId:string,submitting:boolean){
 let invalid:HTMLInputElement|undefined;
 for(const key of tripKeys){
  const {toggle,input}=fields[key];
  input.disabled=!toggle.checked;
  const bad=toggle.checked&&positiveDecimal(input.value)===null;
  if(bad&&(submitting||input.value.trim()))input.setAttribute('aria-invalid','true');
  else input.removeAttribute('aria-invalid');
  if(bad&&!invalid)invalid=input;
 }
 const hint=byId(hintId);
 hint.hidden=!invalid;
 hint.textContent=invalid?'Введи число больше нуля.':'';
 return invalid;
}
function reviewTripDraft(submitting=false){
 const water=validateTripFields(tripFields,'trip-hint',submitting);
 byId('road-options').hidden=!roadEnabledInput.checked;
 const road=roadEnabledInput.checked?validateTripFields(roadTripFields,'road-trip-hint',submitting):undefined;
 let badPrice:HTMLInputElement|undefined;
 for(const [input,toggle] of fuelPrices){
  const enabled=toggle.checked&&(input.id==='trip-fuel-price'||roadEnabledInput.checked);
  input.disabled=!enabled;
  const bad=enabled&&input.value.trim()!==''&&positiveDecimal(input.value)===null;
  if(bad){
   input.setAttribute('aria-invalid','true');
   badPrice??=input;
   const hint=byId(input.id==='trip-fuel-price'?'trip-hint':'road-trip-hint');
   if(hint.hidden){hint.hidden=false;hint.textContent='Введи цену больше нуля или оставь поле пустым.'}
  }else input.removeAttribute('aria-invalid');
 }
 return water||road||badPrice;
}
function resetTripDraft(){
 tripDouble.checked=appliedDouble;roadDoubleInput.checked=appliedRoadDouble;
 rulerEachInput.checked=rulerEach;roadEnabledInput.checked=roadEnabled;marksEnabledInput.checked=marksEnabled;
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
 return meters>=1000?tripNumber.format(meters/1000)+' км':meters+' м';
}
function tripLiters(liters:number){
 return liters>0&&liters<0.01?'< 0,01 л':tripNumber.format(liters)+' л';
}
function tripDuration(minutes:number){
 const total=Math.round(minutes), hours=Math.floor(total/60), rest=total%60;
 return minutes>0&&minutes<1?'< 1 мин':hours?tripNumber.format(hours)+' ч'+(rest?' '+rest+' мин':''):total+' мин';
}
function showTripDouble(id:string,value:string|null){
 const el=byId(id);
 el.hidden=value===null;
 el.textContent=value??'';
}
function tripRubles(value:number){return value>0&&value<0.01?'< 0,01 ₽':tripNumber.format(value)+' ₽'}
function renderTrip(prefix:string,meters:number|null,preferences:TripPreferences,double:boolean,priceValue:string){
 const fuel=preferences.fuel.enabled?positiveDecimal(preferences.fuel.value):null;
 const velocity=preferences.speed.enabled?positiveDecimal(preferences.speed.value):null;
 showTripDouble(prefix+'distance-double',double&&meters!==null?tripDistance(Math.round(meters*2)):null);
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
function finishRoutePanel(){
 if(!placingRoutePoint&&!markPlacing&&mapMode!=='marks')setRouteDetails(false);
}
function syncRouteOverview(){
 const water=snapshot?.distanceM??null, road=roadEnabled?roadMeters:null;
 for(const [id,label,meters,double] of [
  ['overview-water','По воде',water,appliedDouble],['overview-road','По дорогам',road,appliedRoadDouble]
 ] as const){
  const el=byId(id);
  el.hidden=meters===null;
  el.textContent=meters===null?'':label+' · '+tripDistance(Math.round(meters*(double?2:1)))+(double?' туда-обратно':'');
 }
 routeDetailsToggle.hidden=water===null&&road===null;
 byId('overview-credit').hidden=road===null;
 if(routeDetailsToggle.hidden)setRouteDetails(true);
}
function updateTrip(){
 tripButton.dataset.active=String(roadEnabled||marksEnabled||rulerEach||appliedDouble||appliedTrip.fuel.enabled||appliedTrip.speed.enabled);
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
 byId('road-share').hidden=!roadEnabled||roadMeters===null||snapshot!==null;
 syncRouteOverview();
}
for(const [button,road] of [['trip-round',false],['road-trip-round',true]] as const){
 byId(button).onclick=()=>{
  if(road){appliedRoadDouble=!appliedRoadDouble;roadDoubleInput.checked=appliedRoadDouble}
  else {appliedDouble=!appliedDouble;tripDouble.checked=appliedDouble}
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
 roadEnabledInput.checked=roadEnabled;updateTrip();
};
byId('quick-marks').onclick=()=>{
 if(mapMode==='marks'){focusMapMode(null);return}
 setMarksEnabled(true);focusMapMode('marks');marksEnabledInput.checked=marksEnabled;
 if(mapMarks.length<MARK_LIMIT){setMarkPlacement(true);byId('mark-add').focus({preventScroll:true})}
 updateTrip();
};
tripButton.onclick=()=>{resetTripDraft();tripDialog.showModal();byId('trip-scroll').scrollTop=0;tripButton.setAttribute('aria-expanded','true')};
tripDialog.addEventListener('close',()=>{if(tripDialog.open)return;resetTripDraft();tripButton.setAttribute('aria-expanded','false');tripButton.focus({preventScroll:true})});
roadEnabledInput.addEventListener('change',()=>reviewTripDraft());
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
 tripDouble.checked=false;roadDoubleInput.checked=false;rulerEachInput.checked=false;roadEnabledInput.checked=false;marksEnabledInput.checked=false;
 for(const {toggle,input} of allTripFields){toggle.checked=false;input.value=''}
 for(const [input] of fuelPrices)input.value='';
 reviewTripDraft();
};
byId('trip-apply').addEventListener('submit',event=>{
 const invalid=reviewTripDraft(true);
 if(invalid){event.preventDefault();invalid.focus();return}
 for(const key of tripKeys){
  for(const [fields,preferences] of [[tripFields,appliedTrip],[roadTripFields,appliedRoadTrip]] as const){
   const {toggle,input}=fields[key];
   preferences[key]={enabled:toggle.checked,value:input.value.trim()};
  }
 }
 appliedFuelPrice=fuelPrices[0][0].value.trim();appliedRoadFuelPrice=fuelPrices[1][0].value.trim();
 appliedDouble=tripDouble.checked;appliedRoadDouble=roadDoubleInput.checked;
 if(rulerEach!==rulerEachInput.checked){rulerEach=rulerEachInput.checked;drawRuler()}
 const enableRoad=!roadEnabled&&roadEnabledInput.checked, enableMarks=!marksEnabled&&marksEnabledInput.checked;
 setRoadEnabled(roadEnabledInput.checked);
 setMarksEnabled(marksEnabledInput.checked);
 if(enableRoad){focusMapMode('road');pickRoad('a')}
 else if(enableMarks)focusMapMode('marks');
 updateTrip();
});
byId('trip-reset').onclick=()=>{
 appliedDouble=false;
 for(const key of tripKeys)appliedTrip[key].enabled=false;
 resetTripDraft();updateTrip();tripButton.focus({preventScroll:true});
};
byId('road-trip-reset').onclick=()=>{
 appliedRoadDouble=false;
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
function resetSnapshot(){
 snapshot=null;savedLink=null;byId('share').hidden=true;clearButton.hidden=keys.length===2;shareToast();updateTrip();
 if(location.hash.startsWith('#r='))history.replaceState(null,'',location.pathname+location.search);
}
function drawSnapshot(s:Snapshot,legEnds?:number[]){
 const outline=L.polyline(s.route,{color:'#fff',opacity:.93,weight:9,bubblingMouseEvents:false,smoothFactor:0,lineJoin:'round',lineCap:'round'});
 outline.on('click',(e:any)=>onRouteStroke(e,p=>insertWaterStop(p,s,legEnds),keys.every(k=>!!points[k])));
 const stroke=L.polyline(s.route,{color:'#007d88',opacity:1,weight:5,interactive:false,smoothFactor:0,lineJoin:'round',lineCap:'round'});
 line=L.featureGroup([outline,stroke]).addTo(map);
 byId('distance').textContent=tripDistance(s.distanceM);
 snapshot=s;updateTrip();
 byId('share').hidden=false;clearButton.hidden=false;
 statusEl.textContent='';result.hidden=false;finishRoutePanel();
}
function fitRoute(){
 const bounds=line.getBounds();
 rulerPoints.forEach(p=>bounds.extend(p));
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
 if(roadEnabled){
  params.set('roads','1');
  writeTripParams(params,appliedRoadTrip,appliedRoadFuelPrice,appliedRoadDouble,'road');
  const stops=roadKeys.map(key=>roadPoints[key]);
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
 appliedRoadDouble=params.get('roads')==='1'&&params.get('roadDouble')==='1';
 rulerEach=params.get('rulerEach')==='1';
 appliedFuelPrice=decode('',appliedTrip);
 if(params.get('roads')==='1')appliedRoadFuelPrice=decode('road',appliedRoadTrip);
}
async function copyShare(trigger:HTMLElement){
 const s=snapshot;
 if((!s&&roadMeters===null)||sending)return;
 const currentRoad=roadLine;
 const stillCurrent=()=>snapshot===s&&roadLine===currentRoad;
 sending=true;shareTrigger=trigger;trigger.setAttribute('aria-busy','true');
 const trip=tripLinkParams();
 if(s?.via?.length)trip.set('via',s.via.map(p=>p.map(x=>Number(x.toFixed(5))).join(',')).join(';'));
 if(rulerPoints.length)trip.set('line',rulerPoints.map(p=>p.join(',')).join(';'));
 else if(rulerActive)trip.set('ruler','1');
 if(rulerEach)trip.set('rulerEach','1');
 if(marksEnabled){trip.set('marks','1');if(mapMarks.length)trip.set('markers',JSON.stringify(mapMarks.map(m=>[Number(m.lat.toFixed(5)),Number(m.lng.toFixed(5)),m.label,...(m.color?[m.color]:[])])))}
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
for(const id of ['share','road-share']){const button=byId(id);button.onclick=()=>void copyShare(button)}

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
  if(!shared.route){
   if(options.get('roads')!=='1')throw new Error('В ссылке нет маршрута.');
   statusEl.textContent='';
   restoreMapOptions(options);
   if(short)savedLink={options:options.toString(),url};
   return;
  }
  const s=shared as Snapshot;
  const via=readRuler(options.get('via'));
  s.via=via.length<=routeKeys.length-2?via:[];
  const stops=[s.a,...s.via,s.b];
  for(let i=2;i<stops.length;i++)appendPoint();
  stops.forEach(([lat,lng],i)=>point(keys[i],{lat,lng}));
  focusMapMode('water');pick(keys[keys.length-1]);
  restoreMapOptions(options);
  drawSnapshot(s);if(short)savedLink={options:options.toString(),url};
  if(s.locks.length)warn('Через шлюз: '+s.locks.join(', ')+'. Доступность не проверяется.');
  fitRoute();
 }catch(e){if(pending===current&&!current.signal.aborted)statusEl.textContent=e instanceof Error?e.message:'Не удалось открыть маршрут.'}
 finally{if(pending===current)pending=null}
}
function restoreMapOptions(params:URLSearchParams){
 restoreTripParams(params);
 if(params.get('roads')==='1'){
  setRoadEnabled(true);
  if(!points.a)focusMapMode('road');
  const stops=readRuler(params.get('roadVia'));
  if(stops.length>=2&&stops.length<=routeKeys.length){
   // Create all letter controls before placing the points, then route once.
   for(let i=2;i<stops.length;i++)addRoadPoint();
   stops.forEach(([lat,lng],i)=>placeRoad(roadKeys[i],{lat,lng}));
   if(mapMode!=='road'){roadActive=null;placingRoutePoint=false;paintPointSelection()}
  }else{
   pickRoad(null);placingRoutePoint=false;
   byId('road-status').textContent='';
  }
 }
 if(params.get('marks')==='1'){mapMarks=readMapMarks(params.get('markers'));setMarksEnabled(true)}
 if(!tripDialog.open)resetTripDraft();
 rulerPoints=readRuler(params.get('line'));
 if(rulerPoints.length||params.get('ruler')==='1'){setRuler(true);drawRuler()}
 updateTrip();
}
bindRoadControls();
bindMarksControls();
paintPointSelection();
void openShared();
