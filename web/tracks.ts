type MapTrack=TrackInput&{id:number;color:string;layer:any;meters:number;editWindow?:{part:TrackPart;index:number}};
const trackColors=['#7436a3','#b13d58','#35549c','#227049','#a6531f','#636128','#68439d','#375765'];
const automaticTrackColor=(id:number)=>trackColors[(id-1)%trackColors.length];
let tracks:MapTrack[]=[];
let trackId=0,drawingTrack:MapTrack|null=null,trackDrawingArmed=false,trackEach=false,importingTracks=false;
const drawingPointOrder:TrackPart=[];
let selectedTrackPoint:{track:MapTrack;node:any;popup:any}|null=null;
const SHORT_IMPORTED_TRACK=24,TRACK_EDIT_RADIUS=3;
const trackNumber=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
function trackDistance(m:number){return m<1000?trackNumber.format(Math.round(m))+' м':trackNumber.format(m/1000)+' км'}
function trackPointCount(items:TrackInput[]=tracks){return items.reduce((total,t)=>total+t.parts.reduce((n,p)=>n+p.length,0),0)}
function createTrack(input:TrackInput){
 const id=++trackId;
 const track:MapTrack={...input,id,color:input.preset?markPalette[input.preset].tone:automaticTrackColor(id),layer:L.featureGroup().addTo(map),meters:0};
 tracks.push(track);return track;
}
function createNewTrack(input:TrackInput){
 return createTrack({...input,preset:randomMapColor(tracks[tracks.length-1]?.preset)});
}
function updateTrackLength(track:MapTrack){
 const row=byId('track-list').querySelector('[data-track="'+track.id+'"] .track-length');
 if(row)row.textContent=trackDistance(track.meters);
}
function trackClickPlacesSomethingElse(track:MapTrack){return placingRoutePoint||markPlacing||(drawingTrack!==null&&drawingTrack!==track)}
function onTrackStroke(track:MapTrack,part:TrackPart,p:P,focusNode=false){
 if(trackClickPlacesSomethingElse(track)){
  map.fire('click',{latlng:p});return;
 }
 const zoom=map.getZoom();
 const target=map.project(p,zoom) as Projected;
 const projected=part.map(c=>map.project(c,zoom) as Projected);
 const {position}=nearestOnRoute(projected,target);
 const after=Math.max(1,Math.min(part.length-1,Math.floor(position)+1));
 const existing=[after-1,after].find(i=>Math.hypot(projected[i].x-target.x,projected[i].y-target.y)<=6);
 const index=existing??after;
 if(existing===undefined){
  if(trackPointCount()>=TRACK_POINTS_LIMIT||(track.manual&&trackPointCount([track])>=500)){
   shareToast('Достигнут лимит точек трека.');return;
  }
  const point=map.wrapLatLng(p);
  const coord:[number,number]=[point.lat,point.lng];
  part.splice(index,0,coord);
  if(drawingTrack===track)drawingPointOrder.push(coord);
 }
 if(!track.manual)track.editWindow={part,index};
 paintTrack(track);
 if(focusNode){
  const node=track.layer.getLayers().find((layer:any)=>layer.options?.trackPart===part&&layer.options?.trackVertex===index);
  node?.getElement()?.focus({preventScroll:true});
 }
}
function closeTrackPointAction(){
 const selection=selectedTrackPoint;
 if(selection)map.closePopup(selection.popup);
}
function showTrackPointAction(track:MapTrack,part:TrackPart,point:[number,number],node:any,keyboard=false){
 const same=selectedTrackPoint?.node===node;
 closeTrackPointAction();
 if(same||(drawingTrack!==track&&part.length<=2))return;
 const undoFocus=node.getElement() as HTMLElement|null;
 const button=document.createElement('button');
 button.type='button';button.className='track-point-delete';button.textContent='Удалить точку';
 const popup=L.popup({className:'track-point-popup',closeButton:false,closeOnClick:false,autoPan:true,autoPanPadding:[16,16],offset:[0,-12]})
  .setLatLng(node.getLatLng()).setContent(button);
 selectedTrackPoint={track,node,popup};
 undoFocus?.classList.add('is-selected-track-node');
 popup.on('remove',()=>{
  undoFocus?.classList.remove('is-selected-track-node');
  if(selectedTrackPoint?.popup===popup)selectedTrackPoint=null;
 });
 button.onclick=(event)=>{
  const index=part.indexOf(point);
  if(index<0||!tracks.includes(track)||(track!==drawingTrack&&part.length<=2))return;
  closeTrackPointAction();
  part.splice(index,1);
  if(track===drawingTrack){
   const order=drawingPointOrder.indexOf(point);
   if(order>=0)drawingPointOrder.splice(order,1);
  }else if(!track.manual)track.editWindow={part,index:Math.min(index,part.length-1)};
  paintTrack(track);syncTracksPanel();
  if(event.detail===0){
   const replacement=track.layer.getLayers().find((layer:any)=>layer.options?.trackPart===part&&layer.options?.trackVertex===Math.min(index,part.length-1));
   (replacement?.getElement()??byId(drawingTrack===track?'track-draw':'quick-tracks')).focus({preventScroll:true});
  }
 };
 button.onkeydown=(e)=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closeTrackPointAction();undoFocus?.focus({preventScroll:true})}};
 popup.openOn(map);
 if(keyboard)button.focus({preventScroll:true});
}
function paintTrack(track:MapTrack){
 if(selectedTrackPoint?.track===track)closeTrackPointAction();
 track.layer.clearLayers();
 const ends=track.parts.filter(p=>p.length);
 const count=trackPointCount([track]);
 const rendered:{part:TrackPart;line:any;hit:any;labels:any[]}[]=[];
 const labelOptions={permanent:true,interactive:false,direction:'top',offset:[0,-6],className:'track-total'};
 for(const part of ends){
  const hit=part.length>=2?L.polyline(part,{className:'track-hit',weight:15,opacity:0,bubblingMouseEvents:false}).addTo(track.layer):null;
  if(hit){
   hit.on('click',(e:any)=>onTrackStroke(track,part,e.latlng));
   const el=hit.getElement() as SVGPathElement|null;
   if(el){
    el.setAttribute('tabindex','0');el.setAttribute('role','button');el.setAttribute('aria-label','Добавить точку трека: '+track.name);
    el.addEventListener('keydown',event=>{
     if(event.key!=='Enter'&&event.key!==' ')return;
     event.preventDefault();event.stopPropagation();
     const i=Math.floor((part.length-1)/2);
     const mid=map.latLngToLayerPoint(part[i]).add(map.latLngToLayerPoint(part[i+1])).divideBy(2);
     onTrackStroke(track,part,map.layerPointToLatLng(mid),true);
    });
   }
  }
  const line=part.length>=2?L.polyline(part,{color:track.color,weight:4,dashArray:track.manual?'8 6':undefined,interactive:false}).addTo(track.layer):null;
  const labels:any[]=[];
  rendered.push({part,line,hit,labels});
  part.forEach(([lat,lng],i)=>{
   const end=part===ends[ends.length-1]&&i===part.length-1;
   const showLabel=(track.manual&&trackEach&&i>0)||(end&&ends.some(p=>p.length>1));
   const showNode=track.manual||count<=SHORT_IMPORTED_TRACK||
    (track.editWindow?.part===part&&Math.abs(i-track.editWindow.index)<=TRACK_EDIT_RADIUS);
   if(showNode){
    const dot=document.createElement('span');dot.className='track-node-dot';dot.style.backgroundColor=track.color;
    const node=L.marker([lat,lng],{draggable:true,autoPan:true,bubblingMouseEvents:false,trackPart:part,trackVertex:i,
     title:'Перетащить точку '+(i+1),alt:'Точка '+(i+1)+' трека '+track.name,
     icon:L.divIcon({className:'track-node',html:dot,iconSize:[24,24],iconAnchor:[12,12]})}).addTo(track.layer);
    if(showLabel){node.bindTooltip('0 м',labelOptions).openTooltip();labels[i]=node.getTooltip()}
    const point=part[i];
    const adjust=()=>{
     const p=map.wrapLatLng(node.getLatLng());
     point[0]=p.lat;point[1]=p.lng;
     line?.setLatLngs(part);hit?.setLatLngs(part);recalculate();
    };
    node.on('dragstart',closeTrackPointAction);
    if(count<=500)node.on('drag',adjust);
    node.on('dragend',()=>{adjust();node.setLatLng(part[i])});
    node.on('click',(e:any)=>{
     if(trackClickPlacesSomethingElse(track)){map.fire('click',{latlng:e.latlng});return}
     showTrackPointAction(track,part,point,node,e.originalEvent instanceof KeyboardEvent);
    });
   }else if(showLabel){
    const node=L.circleMarker([lat,lng],{radius:4,color:'#fff',weight:2,fillColor:track.color,fillOpacity:1,interactive:false})
     .addTo(track.layer).bindTooltip('0 м',labelOptions).openTooltip();
    labels[i]=node.getTooltip();
   }
  });
 }
 function recalculate(){
  let meters=0;
  for(const {part,labels} of rendered){
   for(let i=0;i<part.length;i++){
    if(i)meters+=map.distance(part[i-1],part[i]);
    labels[i]?.setContent(trackDistance(meters));
   }
  }
  track.meters=meters;updateTrackLength(track);
 }
 recalculate();
}
function trackStatus(message=''){byId('track-status').textContent=message}
function syncTracksPanel(){
 const panel=byId('tracks-panel');
 const active=mapMode==='tracks';
 panel.hidden=!active&&tracks.length===0;
 const draw=byId('track-draw') as HTMLButtonElement,load=byId('track-load') as HTMLButtonElement;
 draw.textContent=drawingTrack?'Готово':'Рисовать';
 draw.setAttribute('aria-pressed',String(trackDrawingArmed));
 draw.disabled=!drawingTrack&&tracks.length>=TRACK_COUNT_LIMIT;
 load.disabled=importingTracks||tracks.length>=TRACK_COUNT_LIMIT;
 const reset=byId('tracks-clear') as HTMLButtonElement;
 reset.hidden=tracks.length===0;
 reset.disabled=importingTracks;
 draw.hidden=load.hidden=!active;
 byId('track-status').hidden=!active;
 byId('track-undo').hidden=!active||!drawingTrack||!drawingPointOrder.length;
 const toggle=byId('track-intermediate') as HTMLInputElement;
 byId('track-intermediate-row').hidden=!active;
 toggle.checked=trackEach;
 updateShareButton();
 map.getContainer().classList.toggle('track-drawing',trackDrawingArmed&&active);
}
function renderTrackList(){
 const list=byId('track-list');
 list.replaceChildren();
 for(const t of tracks){
  const {item}=mapObjectRow(
   t.name,t.color,'трек','Показать на карте: '+t.name,
   ()=>fitTracks([t]),trigger=>editTrack(t,trigger),
   ()=>{removeTrack(t);renderTrackList();byId('track-draw').focus({preventScroll:true})},
   trackDistance(t.meters),
  );
  item.dataset.track=String(t.id);list.append(item);
 }
 syncTracksPanel();
}
function removeTrack(t:MapTrack){
 if(selectedTrackPoint?.track===t)closeTrackPointAction();
 if(drawingTrack===t){drawingTrack=null;trackDrawingArmed=false;drawingPointOrder.length=0;trackStatus()}
 tracks=tracks.filter(x=>x!==t);map.removeLayer(t.layer);
}
function finishTrack(){
 const current=drawingTrack;
 if(!trackDrawingArmed&&!current)return;
 closeTrackPointAction();trackDrawingArmed=false;drawingTrack=null;drawingPointOrder.length=0;
 if(current&&current.parts[0].length<2)removeTrack(current);
 trackStatus();renderTrackList();
}
function startTrack(){
 if(drawingTrack){finishTrack();return}
 if(tracks.length>=TRACK_COUNT_LIMIT)return;
 focusMapMode('tracks');
 trackDrawingArmed=true;
 trackStatus('Нажимай на карту, чтобы добавить точки.');
 syncTracksPanel();
}
function addTrackPoint(p:P){
 if(!trackDrawingArmed||mapMode!=='tracks')return;
 const first=!drawingTrack;
 const track=drawingTrack??(drawingTrack=createNewTrack({name:'Трек '+(trackId+1),parts:[[]],manual:true}));
 const part=track.parts[0];
 if(part.length>=500||trackPointCount()>=TRACK_POINTS_LIMIT){trackStatus('Предел точек. Нажми «Готово».');return}
 const next:[number,number]=[Number(p.lat.toFixed(5)),Number(p.lng.toFixed(5))],prev=part[part.length-1];
 if(prev&&prev[0]===next[0]&&prev[1]===next[1])return;
 drawingPointOrder.push(next);part.push(next);paintTrack(track);
 if(first)renderTrackList();else syncTracksPanel();
}
function fitTracks(items:MapTrack[]=tracks){
 const bounds=L.latLngBounds([]);
 items.forEach(t=>{if(t.layer.getBounds().isValid())bounds.extend(t.layer.getBounds())});
 if(bounds.isValid())map.fitBounds(bounds,{paddingTopLeft:[32,35],paddingBottomRight:[52,Math.min(innerHeight*.58,document.querySelector('.panel')!.clientHeight+28)],maxZoom:16,animate:false});
}
async function loadTrackFiles(files:File[]){
 if(importingTracks||!files.length)return;
 finishTrack();importingTracks=true;syncTracksPanel();
 const rejected:string[]=[],loaded:MapTrack[]=[];
 for(const file of files.slice(0,TRACK_COUNT_LIMIT)){
  try{
   if(file.size>TRACK_FILE_LIMIT)throw new Error('файл больше 8 МБ');
   const bytes=new Uint8Array(await file.arrayBuffer());
   const encoding=bytes[0]===0xff&&bytes[1]===0xfe?'utf-16le':bytes[0]===0xfe&&bytes[1]===0xff?'utf-16be':'utf-8';
   const data=readTrackFile(new TextDecoder(encoding).decode(bytes),file.name);
   if(tracks.length+data.length>TRACK_COUNT_LIMIT||trackPointCount()+trackPointCount(data)>TRACK_POINTS_LIMIT)
    throw new Error('достигнут лимит треков или точек');
   for(const input of data){const t=createNewTrack(input);paintTrack(t);loaded.push(t)}
  }catch(e){if(rejected.length<3)rejected.push((trackName(file.name)||'Файл')+': '+(e instanceof Error?e.message:'не удалось прочитать'))}
 }
 importingTracks=false;
 renderTrackList();
 if(loaded.length&&mapMode==='tracks')fitTracks(loaded);
 trackStatus([loaded.length?'Загружено: '+loaded.length+'.':'',...rejected].filter(Boolean).join(' '));
}
function savedTrackInputs(){return tracks.filter(t=>t.parts.some(p=>p.length>1))}
function hasShareableTracks(){return savedTrackInputs().length>0}
function makeTracksOption(){
 const entries=savedTrackInputs();
 if(trackPointCount(entries)>TRACK_SHARE_LIMIT)throw new Error('В треках слишком много точек для ссылки. Удали лишние треки или загрузи упрощённые.');
 return entries.length?JSON.stringify(entries.map(t=>[t.name,t.manual?1:0,t.parts.filter(p=>p.length>1).map(p=>p.map(c=>c.map(x=>Number(x.toFixed(5))))),...(t.preset?[t.preset]:[])])):'';
}
function restoreTracks(params:URLSearchParams){
 const legacy=readCoordinateList(params.get('line'));
 const options=readSharedTracks(params.get('tracks'));
 if(!options.length&&legacy.length)options.push({name:'Линейка',parts:[legacy],manual:true});
 for(const input of options)paintTrack(createTrack(input));
 renderTrackList();
}
function editTrack(track:MapTrack,trigger:HTMLElement){
 openObjectEditor({
  title:'Редактировать трек',name:track.name,limit:80,
  color:track.preset,autoColor:automaticTrackColor(track.id),returnFocus:trigger,fallback:()=>byId('quick-tracks'),
  save:(name,color)=>{
   if(!tracks.includes(track))return;
   track.name=name;track.preset=color;
   track.color=color?markPalette[color].tone:automaticTrackColor(track.id);
   paintTrack(track);renderTrackList();
   return byId('track-list').querySelector<HTMLElement>('[data-track="'+track.id+'"] .track-edit');
  },
  remove:()=>{
   removeTrack(track);renderTrackList();
   return mapMode==='tracks'?byId('track-draw'):byId('quick-tracks');
  },
 });
}
function setTrackEach(enabled:boolean){
 if(trackEach!==enabled){trackEach=enabled;tracks.filter(t=>t.manual).forEach(paintTrack)}
 (byId('track-each') as HTMLInputElement).checked=trackEach;
 syncTracksPanel();
}
function bindTracks(){
 map.on('dragstart',closeTrackPointAction);
 // Leaflet treats fast taps on different targets as a double tap on touch screens.
 map.doubleClickZoom.disable();
 map.on('dblclick',(event:any)=>{
  const target=event.originalEvent?.target;
  if(trackDrawingArmed||selectedTrackPoint||
   (target instanceof Element&&target.closest('.track-node,.track-hit,.track-point-popup')))return;
  const zoom=map.getZoom()+map.options.zoomDelta*(event.originalEvent?.shiftKey?-1:1);
  map.setZoomAround(event.containerPoint,zoom);
 });
 map.getContainer().addEventListener('click',(event:MouseEvent)=>{
  if(!selectedTrackPoint||!(event.target instanceof Node))return;
  const {popup,node}=selectedTrackPoint;
  if(!popup.getElement()?.contains(event.target)&&!node.getElement()?.contains(event.target))closeTrackPointAction();
 },true);
 const file=byId('track-files') as HTMLInputElement;
 byId('quick-tracks').onclick=()=>{
  if(mapMode==='tracks'){focusMapMode(null);return}
  focusMapMode('tracks');
  if(tracks.length<TRACK_COUNT_LIMIT){startTrack();byId('track-draw').focus({preventScroll:true})}
 };
 (byId('track-intermediate') as HTMLInputElement).onchange=event=>{
  setTrackEach((event.currentTarget as HTMLInputElement).checked);updateTrip();
 };
 byId('tracks-clear').onclick=()=>{
  if(importingTracks||!tracks.length||!window.confirm('Удалить все треки с этой карты?'))return;
  closeTrackPointAction();drawingTrack=null;trackDrawingArmed=false;drawingPointOrder.length=0;trackId=0;
  for(const track of tracks)map.removeLayer(track.layer);
  tracks=[];trackStatus();renderTrackList();
  byId(mapMode==='tracks'?'track-draw':'quick-tracks').focus({preventScroll:true});
 };
 byId('track-draw').onclick=startTrack;
 byId('track-load').onclick=()=>file.click();
 file.onchange=()=>{const files=Array.from(file.files??[]);file.value='';void loadTrackFiles(files)};
 byId('track-undo').onclick=()=>{
  if(!drawingTrack)return;
  const point=drawingPointOrder.pop();
  if(!point)return;
  const index=drawingTrack.parts[0].indexOf(point);
  if(index<0)return;
  drawingTrack.parts[0].splice(index,1);paintTrack(drawingTrack);renderTrackList();
 };
}
