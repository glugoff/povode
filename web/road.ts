type RoadKey=Key;
type RoadFit=boolean|(()=>void);
let roadKeys:RoadKey[]=['a','b'];
let roadEnabled=false;
let roadActive:RoadKey|null=null;
let roadPoints:Partial<Record<RoadKey,P>>={};
let roadPins:Partial<Record<RoadKey,any>>={};
let roadLine:any, roadPending:AbortController|null=null, roadMeters:number|null=null;
let roadCompleteCount=0;
function pickRoad(k:RoadKey|null){
 roadActive=k;
 if(k){
  cancelMarkPlacement();placingRoutePoint=true;
  byId('road-status').textContent='Укажи на карте дорожную точку '+k.toUpperCase();
 }
 paintPointSelection();
}
function roadRole(k:RoadKey){return k==='a'?'start':k===roadKeys[roadKeys.length-1]?'finish':'via'}
function refreshRoadRoles(){
 byId('road-remove').hidden=roadKeys.length<=2;
 for(const k of roadKeys){
  const role=roadRole(k);
  const label=byId('road-'+k).querySelector<HTMLElement>('.letter');
  const pin=roadPins[k]?.getElement()?.querySelector('.map-point');
  if(label)label.dataset.role=role;
  if(pin)pin.dataset.role=role;
 }
}
function addRoadPoint(){
 const k=routeKeys[roadKeys.length];
 if(!k)return;
 roadKeys.push(k);
 const button=document.createElement('button');button.type='button';button.id='road-'+k;button.className='route-key';
 button.setAttribute('aria-label','Дороги: точка '+k.toUpperCase());
 const label=document.createElement('span');label.className='letter';label.textContent=k.toUpperCase();button.append(label);
 button.onclick=()=>selectRoadPoint(k);
 byId('road-extra').append(button);
 (byId('road-add') as HTMLButtonElement).disabled=roadKeys.length===routeKeys.length;
 byId('road-clear').hidden=false;
 refreshRoadRoles();pickRoad(k);
}
function invalidateRoad(){
 setRouteDetails(true);
 roadPending?.abort();roadPending=null;
 if(roadLine){map.removeLayer(roadLine);roadLine=null}
 roadMeters=null;roadCompleteCount=0;byId('road-distance').hidden=true;updateTrip();
}
function discardRoadDraft(){
 const missing=roadKeys.findIndex(k=>!roadPoints[k]);
 if(roadMeters!==null){
  if(roadKeys.length>roadCompleteCount&&missing>=roadCompleteCount){
   for(const k of roadKeys.splice(roadCompleteCount)){if(roadPins[k])map.removeLayer(roadPins[k]);delete roadPins[k];delete roadPoints[k];byId('road-'+k).remove()}
   (byId('road-add') as HTMLButtonElement).disabled=false;refreshRoadRoles();
  }
 }else if((roadKeys.length>2||roadKeys.some(k=>roadPoints[k]))&&(missing>=0||!roadPending))clearRoad(false);
}
function clearRoad(clearLink=true){
 invalidateRoad();
 for(const marker of Object.values(roadPins))map.removeLayer(marker);
 roadPoints={};roadPins={};roadKeys=['a','b'];
 byId('road-extra').replaceChildren();(byId('road-add') as HTMLButtonElement).disabled=false;refreshRoadRoles();
 byId('road-clear').hidden=true;
 byId('road-status').textContent='';
 const params=new URLSearchParams(location.hash.slice(1));
 if(clearLink&&!snapshot&&(params.get('roads')==='1'||params.has('r')))history.replaceState(null,'',location.pathname+location.search);
}
function setRoadEnabled(on:boolean){
 if(on===roadEnabled)return;
 roadEnabled=on;
 byId('road-panel').hidden=!on;
 if(!on){
  clearRoad();
  if(roadActive)placingRoutePoint=false;
  pickRoad(null);
  if(mapMode==='road')focusMapMode(null);
 }
 paintPointSelection();
}
function markRoad(k:RoadKey,p:P){
 roadPoints[k]=p;
 if(roadPins[k])map.removeLayer(roadPins[k]);
 const letter=k.toUpperCase();
 const marker=L.marker([p.lat,p.lng],{draggable:true,autoPan:true,alt:'Дороги: точка '+letter,title:'Дороги: точка '+letter,
  icon:L.divIcon({className:'div-point',html:'<span class="map-point road-point" data-role="'+roadRole(k)+'">'+letter+'</span>',iconSize:[32,32],iconAnchor:[16,16]})}).addTo(map);
 roadPins[k]=marker;
 marker.on('dragstart',()=>{focusMapMode('road');invalidateRoad();pickRoad(k)});
 marker.on('dragend',()=>{if(!roadEnabled||roadPins[k]!==marker)return;roadPoints[k]=map.wrapLatLng(marker.getLatLng());advanceRoad(k,false)});
 byId('road-clear').hidden=false;
 paintPointSelection();
}
function placeRoad(k:RoadKey,p:P,fit:RoadFit=true){
 if(!roadEnabled)return;
 const extending=roadMeters!==null&&roadKeys.indexOf(k)>=roadCompleteCount&&roadKeys.some(key=>key!==k&&!roadPoints[key]);
 if(!extending)invalidateRoad();
 markRoad(k,p);advanceRoad(k,fit);
}
function removeRoadStop(){
 if(roadKeys.length<=2)return;
 invalidateRoad();
 const last=roadKeys.pop()!;
 if(roadPins[last])map.removeLayer(roadPins[last]);
 delete roadPins[last];delete roadPoints[last];byId('road-'+last).remove();
 (byId('road-add') as HTMLButtonElement).disabled=false;refreshRoadRoles();
 advanceRoad(roadKeys[roadKeys.length-1],false);
}
function insertRoadStop(p:P,path:Coord[]){
 const stops=roadKeys.map(k=>roadPoints[k]!);
 const loc=locateInsertion(path,stops,p);
 if(!loc)return;
 focusMapMode('road');invalidateRoad();stops.splice(loc.index,0,loc.stop);
 addRoadPoint();
 stops.forEach((v,i)=>markRoad(roadKeys[i],v));
 advanceRoad(roadKeys[loc.index],false);
}
function advanceRoad(k:RoadKey,fit:RoadFit){
 const missing=roadKeys.find(key=>!roadPoints[key]);
 if(missing){pickRoad(missing);return}
 pickRoad(k);placingRoutePoint=false;paintPointSelection();
 void calculateRoad(fit);
}
async function calculateRoad(fit:RoadFit){
 const requestKeys=roadKeys.slice();
 const points=requestKeys.map(key=>roadPoints[key]);if(points.some(p=>!p))return;
 const current=new AbortController();roadPending=current;
 const status=byId('road-status'), distance=byId('road-distance');
 status.textContent='Считаю расстояние по дорогам…';
 try{
  const precise=(p:P)=>({lat:Number(p.lat.toFixed(6)),lng:Number(p.lng.toFixed(6))});
  const waypoints=points.map(p=>precise(p!));
  const body=waypoints.length===2?{a:waypoints[0],b:waypoints[1]}:{points:waypoints};
  const res=await fetch('/api/road',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:current.signal});
  if(roadPending!==current||!roadEnabled)return;
  const v=await res.json() as {route?:Coord[],distanceM?:number,points?:Coord[],error?:string};
  if(roadPending!==current||!roadEnabled)return;
  if(!res.ok||!v.route||v.route.length<2||typeof v.distanceM!=='number'||!Number.isFinite(v.distanceM))throw new Error(v.error||'Не удалось рассчитать расстояние по дорогам.');
  const path=v.route;
  const outline=L.polyline(path,{color:'#fff',weight:8,bubblingMouseEvents:false,smoothFactor:0});
  outline.on('click',(e:any)=>onRouteStroke(e,p=>insertRoadStop(p,path),roadKeys.every(k=>!!roadPoints[k]),true));
  roadLine=L.featureGroup([
   outline,
   L.polyline(path,{color:'#926015',weight:4,interactive:false,smoothFactor:0})
  ]).addTo(map);
  if(v.points?.length===requestKeys.length){
   requestKeys.forEach((key,i)=>{
    const [lat,lng]=v.points![i];roadPoints[key]={lat,lng};roadPins[key]?.setLatLng([lat,lng]);
   });
  }
  roadCompleteCount=requestKeys.length;roadMeters=v.distanceM;distance.textContent=tripDistance(roadMeters);distance.hidden=false;status.textContent='';updateTrip();finishRoutePanel();
  if(fit===true){
   const bounds=roadLine.getBounds();
   if(line)bounds.extend(line.getBounds());
   tracks.forEach(t=>{if(t.layer.getBounds().isValid())bounds.extend(t.layer.getBounds())});
   map.fitBounds(bounds,{paddingTopLeft:[24,35],paddingBottomRight:[62,document.querySelector('.panel')!.clientHeight+60],maxZoom:16,animate:false});
  }
 }catch(e){if(roadPending===current&&!current.signal.aborted)status.textContent=e instanceof SyntaxError?'Дорожный сервис временно недоступен.':e instanceof Error?e.message:'Дорожный сервис временно недоступен.'}
 finally{
  if(roadPending===current){
   roadPending=null;
   if(typeof fit==='function')fit();
  }
 }
}
function selectRoadPoint(k:RoadKey){
 if(!deselectIfPressed(byId('road-'+k))){focusMapMode('road');pickRoad(k)}
}
function bindRoadControls(){
 byId('road-add').onclick=()=>{focusMapMode('road');addRoadPoint()};
 byId('road-remove').onclick=()=>{focusMapMode('road');removeRoadStop()};
 byId('road-a').onclick=()=>selectRoadPoint('a');
 byId('road-b').onclick=()=>selectRoadPoint('b');
 const reset=byId('road-clear');
 reset.onclick=()=>confirmMapReset('Сбросить маршрут по дорогам?',reset,()=>{focusMapMode(null);clearRoad();paintPointSelection();return byId('map')},true);
}
