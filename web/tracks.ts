type MapTrack=TrackInput&{id:number;color:string;layer:any;meters:number};
const trackColors=['#7436a3','#b13d58','#35549c','#227049','#a6531f','#636128','#68439d','#375765'];
const automaticTrackColor=(id:number)=>trackColors[(id-1)%trackColors.length];
let tracks:MapTrack[]=[];
let trackId=0,drawingTrack:MapTrack|null=null,trackEach=false,importingTracks=false;
const trackNumber=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
function trackDistance(m:number){return m<1000?trackNumber.format(Math.round(m))+' м':trackNumber.format(m/1000)+' км'}
function trackPointCount(items:TrackInput[]=tracks){return items.reduce((total,t)=>total+t.parts.reduce((n,p)=>n+p.length,0),0)}
function createTrack(input:TrackInput){
 const id=++trackId;
 const track:MapTrack={...input,id,color:input.preset?markPalette[input.preset].tone:automaticTrackColor(id),layer:L.featureGroup().addTo(map),meters:0};
 tracks.push(track);return track;
}
function paintTrack(track:MapTrack){
 track.layer.clearLayers();track.meters=0;
 const ends=track.parts.filter(p=>p.length),last=ends[ends.length-1];
 for(const part of ends){
  if(part.length>=2)L.polyline(part,{color:track.color,weight:4,dashArray:track.manual?'8 6':undefined,interactive:false}).addTo(track.layer);
  for(let i=0;i<part.length;i++){
   if(i)track.meters+=map.distance(part[i-1],part[i]);
   const end=part===last&&i===part.length-1;
   if((track.manual&&trackEach)||(end&&track.meters>0)){
    L.circleMarker(part[i],{radius:4,color:'#fff',weight:2,fillColor:track.color,fillOpacity:1,interactive:false})
     .addTo(track.layer).bindTooltip(trackDistance(track.meters),{permanent:true,interactive:false,direction:'top',offset:[0,-6],className:'track-total'}).openTooltip();
   }else if(track.manual)L.circleMarker(part[i],{radius:4,color:'#fff',weight:2,fillColor:track.color,fillOpacity:1,interactive:false}).addTo(track.layer);
  }
 }
}
function trackStatus(message=''){byId('track-status').textContent=message}
function syncTracksPanel(){
 const panel=byId('tracks-panel');
 const active=mapMode==='tracks';
 panel.hidden=!active&&tracks.length===0;
 const draw=byId('track-draw') as HTMLButtonElement,load=byId('track-load') as HTMLButtonElement;
 draw.textContent=drawingTrack?'Готово':'Рисовать';
 draw.setAttribute('aria-pressed',String(!!drawingTrack));
 draw.disabled=!drawingTrack&&tracks.length>=TRACK_COUNT_LIMIT;
 load.disabled=importingTracks||tracks.length>=TRACK_COUNT_LIMIT;
 draw.hidden=load.hidden=!active;
 byId('track-status').hidden=!active;
 byId('track-undo').hidden=!active||!drawingTrack?.parts[0]?.length;
 byId('track-share').hidden=!hasShareableTracks();
 map.getContainer().classList.toggle('track-drawing',!!drawingTrack&&mapMode==='tracks');
}
function renderTrackList(){
 const list=byId('track-list');
 list.replaceChildren();
 for(const t of tracks){
  const item=document.createElement('li');
  item.dataset.track=String(t.id);
  const view=document.createElement('button');view.type='button';view.className='track-view';
  view.title='Показать на карте: '+t.name;
  const dot=document.createElement('span');dot.className='track-dot';dot.style.backgroundColor=t.color;dot.setAttribute('aria-hidden','true');
  const name=document.createElement('span');name.className='track-label';name.textContent=t.name;
  const dist=document.createElement('span');dist.className='track-length';dist.textContent=trackDistance(t.meters);
  view.append(dot,name,dist);view.onclick=()=>fitTracks([t]);
  const edit=document.createElement('button');edit.type='button';edit.className='track-edit';
  edit.innerHTML=pencilIcon;
  edit.setAttribute('aria-label','Редактировать трек: '+t.name);edit.title='Изменить название и цвет';
  edit.onclick=()=>editTrack(t,edit);
  const remove=document.createElement('button');remove.type='button';remove.className='track-delete';remove.textContent='×';
  remove.setAttribute('aria-label','Удалить трек: '+t.name);remove.title='Удалить трек';
  remove.onclick=()=>{removeTrack(t);renderTrackList();byId('track-draw').focus({preventScroll:true})};
  item.append(view,edit,remove);list.append(item);
 }
 syncTracksPanel();
}
function removeTrack(t:MapTrack){
 if(drawingTrack===t){drawingTrack=null;trackStatus()}
 tracks=tracks.filter(x=>x!==t);map.removeLayer(t.layer);
}
function finishTrack(){
 const current=drawingTrack;
 if(!current)return;
 drawingTrack=null;
 if(current.parts[0].length<2)removeTrack(current);
 trackStatus();renderTrackList();
}
function startTrack(){
 if(drawingTrack){finishTrack();return}
 if(tracks.length>=TRACK_COUNT_LIMIT)return;
 focusMapMode('tracks');
 drawingTrack=createTrack({name:'Трек '+(trackId+1),parts:[[]],manual:true});
 trackStatus('Нажимай на карту, чтобы добавить точки.');
 renderTrackList();
}
function addTrackPoint(p:P){
 const track=drawingTrack;if(!track||mapMode!=='tracks')return;
 const part=track.parts[0];
 if(part.length>=500||trackPointCount()>=TRACK_POINTS_LIMIT){trackStatus('Предел точек. Нажми «Готово».');return}
 const next:[number,number]=[Number(p.lat.toFixed(5)),Number(p.lng.toFixed(5))],prev=part[part.length-1];
 if(prev&&prev[0]===next[0]&&prev[1]===next[1])return;
 part.push(next);paintTrack(track);
 const row=byId('track-list').querySelector('[data-track="'+track.id+'"] .track-length');
 if(row)row.textContent=trackDistance(track.meters);
 syncTracksPanel();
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
   for(const input of data){const t=createTrack(input);paintTrack(t);loaded.push(t)}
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
function bindTracks(){
 const file=byId('track-files') as HTMLInputElement;
 byId('quick-tracks').onclick=()=>focusMapMode(mapMode==='tracks'?null:'tracks');
 byId('track-draw').onclick=startTrack;
 byId('track-load').onclick=()=>file.click();
 file.onchange=()=>{const files=Array.from(file.files??[]);file.value='';void loadTrackFiles(files)};
 byId('track-undo').onclick=()=>{
  if(!drawingTrack)return;
  drawingTrack.parts[0].pop();paintTrack(drawingTrack);renderTrackList();
 };
}
