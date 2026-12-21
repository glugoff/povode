type YandexSatelliteMap={
 destroy():void;getCenter():Coord;getZoom():number;
 setCenter(center:Coord,zoom:number,options:object):PromiseLike<unknown>;
 container:{fitToViewport():void};
};
type YandexSatelliteAPI={
 ready(done:()=>void,failed:()=>void):unknown;
 Map:new(container:HTMLElement,state:object,options?:object)=>YandexSatelliteMap;
};
const satelliteHost=window as Window&{ymaps?:YandexSatelliteAPI};
function loadSatelliteAPI(key:string):Promise<YandexSatelliteAPI>{
 return new Promise((resolve,reject)=>{
  const present=satelliteHost.ymaps;
  const script=present?null:document.createElement('script');
  let ended=false;
  const timer=window.setTimeout(fail,12000);
  function fail(){
   if(ended)return;
   ended=true;window.clearTimeout(timer);script?.remove();
   reject(new Error('Satellite API unavailable'));
  }
  function ready(){
   const api=satelliteHost.ymaps;
   if(!api){fail();return}
   try{api.ready(()=>{
    if(ended)return;
    ended=true;window.clearTimeout(timer);resolve(api);
   },fail)}catch{fail()}
  }
  if(!script){ready();return}
  const url=new URL('https://api-maps.yandex.ru/2.1/');
  url.search=new URLSearchParams({lang:'ru_RU',apikey:key}).toString();
  script.src=url.href;
  script.referrerPolicy='strict-origin-when-cross-origin';
  script.onload=ready;script.onerror=fail;
  document.head.append(script);
 });
}
// Render the licensed native map beneath the ORIGINAL Leaflet editing layers.
 // Yandex uses ellipsoidal Mercator; reproject every existing Leaflet layer
 // when switching, so clicks, routes and draggable markers match the imagery.
function bindSatelliteLayer(key:string,map:any,osmBasemap:any){
 const button=byId('satellite-layer') as HTMLButtonElement;
 const container=byId('satellite-map'),shell=byId('satellite-view'),hint=byId('satellite-status');
 map.getContainer().prepend(shell);
 L.DomEvent.disableClickPropagation(shell);
 L.DomEvent.disableScrollPropagation(shell);
 let phase:'osm'|'loading'|'satellite'='osm';
 let revision=0,instance:YandexSatelliteMap|null=null,frame=0,noticeTimer=0;
 const normalCRS=map.options.crs,normalZoomAnimation=map._zoomAnimated;
 let lastView='',projectionChanging=false;
 function setPhase(next:typeof phase){
  phase=next;button.dataset.active=String(next==='satellite');
  button.setAttribute('aria-pressed',String(next==='satellite'));
  button.setAttribute('aria-label',next==='satellite'?'Вернуться к карте OpenStreetMap':'Показать спутник Яндекса');
  button.title=next==='satellite'?'Вернуться к карте OpenStreetMap':'Спутник Яндекса';
  button.toggleAttribute('aria-busy',next==='loading');
  document.body.classList.toggle('has-satellite-layer',next==='satellite');
 }
 function message(value:string,temporary=false){
  window.clearTimeout(noticeTimer);hint.textContent=value;hint.hidden=!value;
  if(temporary)noticeTimer=window.setTimeout(()=>message(''),5500);
 }
 function changeCRS(crs:any,animated:boolean){
  map.stop();
  const center=map.getCenter(),zoom=map.getZoom();
  projectionChanging=true;
  try{map.options.crs=crs;map._zoomAnimated=animated;
   map.setView(center,zoom,{reset:true,animate:false});
  }finally{projectionChanging=false}
 }
 function sync(){
  if(!instance||phase!=='satellite')return;
  const c=map.getCenter(),z=map.getZoom(),view=[c.lat,c.lng,z].join(',');
  if(view===lastView)return;
  lastView=view;
  try{
   instance.setCenter([c.lat,c.lng],z,{duration:0,checkZoomRange:false}).then(()=>{},()=>{});
  }catch{}
 }
 function scheduleSync(){
  if(!frame)frame=requestAnimationFrame(()=>{frame=0;sync()});
 }
 function resize(){instance?.container.fitToViewport();lastView='';scheduleSync()}
 function returnToOSM(){
  ++revision;cancelAnimationFrame(frame);frame=0;lastView='';
  map.off('move zoom viewreset',scheduleSync);map.off('resize',resize);
  try{instance?.destroy()}catch{}finally{
   instance=null;container.replaceChildren();shell.hidden=true;
   if(map.options.crs!==normalCRS)changeCRS(normalCRS,normalZoomAnimation);
   if(!map.hasLayer(osmBasemap))osmBasemap.addTo(map);
   setPhase('osm');message('');
  }
 }
 setPhase('osm');
 async function setEnabled(enabled:boolean){
  if(!enabled){if(phase!=='osm')returnToOSM();return}
  if(phase!=='osm')return;
  const current=++revision;setPhase('loading');message('Загружаю спутник…');
  try{
   const api=await loadSatelliteAPI(key);
   if(revision!==current)return;
   map.stop();
   const c=map.getCenter(),z=map.getZoom();
   shell.hidden=false;
   instance=new api.Map(container,{center:[c.lat,c.lng],zoom:z,type:'yandex#satellite',controls:[],behaviors:[]},
    {suppressMapOpenBlock:false,yandexMapAutoSwitch:false,minZoom:2,maxZoom:19});
   map.removeLayer(osmBasemap);
   changeCRS(L.CRS.EPSG3395,false);
   setPhase('satellite');message('');
   map.on('move zoom viewreset',scheduleSync);map.on('resize',resize);
   resize();sync();
  }catch{
   if(revision!==current)return;
   returnToOSM();message('Спутник не загрузился. Карта OSM осталась открыта.',true);
  }
 }
 button.onclick=()=>void setEnabled(phase==='osm');
 return {setEnabled,isSelected:()=>phase!=='osm',isChangingProjection:()=>projectionChanging};
}
