type RoadKey='a'|'b';
let roadEnabled=false;
let roadActive:RoadKey|null=null;
let roadPoints:Partial<Record<RoadKey,P>>={};
let roadPins:Partial<Record<RoadKey,any>>={};
let roadLine:any, roadPending:AbortController|null=null;
function pickRoad(k:RoadKey|null){
 roadActive=k;
 for(const key of ['a','b'])byId('road-'+key).setAttribute('aria-pressed',String(key===k));
 if(k){
  placingRoutePoint=true;
  byId('road-status').textContent='Укажи на карте дорожную точку '+k.toUpperCase();
 }
}
function invalidateRoad(){
 roadPending?.abort();roadPending=null;
 if(roadLine){map.removeLayer(roadLine);roadLine=null}
 byId('road-distance').hidden=true;
}
function clearRoad(){
 invalidateRoad();
 for(const marker of Object.values(roadPins))map.removeLayer(marker);
 roadPoints={};roadPins={};
 byId('road-clear').hidden=true;
 byId('road-status').textContent='';
}
function setRoadEnabled(on:boolean){
 if(on===roadEnabled)return;
 roadEnabled=on;
 byId('road-panel').hidden=!on;
 if(on)pickRoad('a');
 else{
  clearRoad();
  if(roadActive)placingRoutePoint=false;
  pickRoad(null);
 }
}
function placeRoad(k:RoadKey,p:P){
 if(!roadEnabled)return;
 invalidateRoad();
 roadPoints[k]=p;
 if(roadPins[k])map.removeLayer(roadPins[k]);
 const letter=k.toUpperCase();
 const marker=L.marker([p.lat,p.lng],{draggable:true,autoPan:true,alt:'Дороги: точка '+letter,title:'Дороги: точка '+letter,
  icon:L.divIcon({className:'div-point',html:'<span class="map-point road-letter">'+letter+'</span>',iconSize:[32,32],iconAnchor:[16,16]})}).addTo(map);
 roadPins[k]=marker;
 marker.on('dragstart',()=>{invalidateRoad();pickRoad(k)});
 marker.on('dragend',()=>{if(!roadEnabled||roadPins[k]!==marker)return;roadPoints[k]=map.wrapLatLng(marker.getLatLng());advanceRoad(k,false)});
 byId('road-clear').hidden=false;
 advanceRoad(k,true);
}
function advanceRoad(k:RoadKey,fit:boolean){
 const missing=!roadPoints.a?'a':!roadPoints.b?'b':null;
 if(missing){pickRoad(missing);return}
 pickRoad(k);placingRoutePoint=false;
 void calculateRoad(fit);
}
async function calculateRoad(fit:boolean){
 const {a,b}=roadPoints;if(!a||!b)return;
 const current=new AbortController();roadPending=current;
 const status=byId('road-status'), distance=byId('road-distance');
 status.textContent='Считаю расстояние по дорогам…';
 try{
  const precise=(p:P)=>({lat:Number(p.lat.toFixed(6)),lng:Number(p.lng.toFixed(6))});
  const res=await fetch('/api/road',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({a:precise(a),b:precise(b)}),signal:current.signal});
  if(roadPending!==current||!roadEnabled)return;
  const v=await res.json() as {route?:Coord[],distanceM?:number,points?:Coord[],error?:string};
  if(roadPending!==current||!roadEnabled)return;
  if(!res.ok||!v.route||v.route.length<2||typeof v.distanceM!=='number'||!Number.isFinite(v.distanceM))throw new Error(v.error||'Не удалось рассчитать расстояние по дорогам.');
  roadLine=L.featureGroup([
   L.polyline(v.route,{color:'#fff',weight:8,interactive:false}),
   L.polyline(v.route,{color:'#926015',weight:4,interactive:false})
  ]).addTo(map);
  if(v.points?.length===2){
   (['a','b'] as const).forEach((key,i)=>{
    const [lat,lng]=v.points![i];roadPoints[key]={lat,lng};roadPins[key]?.setLatLng([lat,lng]);
   });
  }
  distance.textContent=tripDistance(Math.round(v.distanceM));distance.hidden=false;status.textContent='';
  if(fit){
   const bounds=roadLine.getBounds();
   if(line)bounds.extend(line.getBounds());
   rulerPoints.forEach(p=>bounds.extend(p));
   map.fitBounds(bounds,{paddingTopLeft:[24,35],paddingBottomRight:[62,document.querySelector('.panel')!.clientHeight+60],maxZoom:16,animate:false});
  }
 }catch(e){if(roadPending===current&&!current.signal.aborted)status.textContent=e instanceof SyntaxError?'Дорожный сервис временно недоступен.':e instanceof Error?e.message:'Дорожный сервис временно недоступен.'}
 finally{if(roadPending===current)roadPending=null}
}
function bindRoadControls(){
 byId('road-a').onclick=()=>pickRoad('a');
 byId('road-b').onclick=()=>pickRoad('b');
 byId('road-clear').onclick=()=>{clearRoad();pickRoad('a');byId('road-a').focus({preventScroll:true})};
}
