type MapMark=P&{label:string};
const MARK_LIMIT=30;
let marksEnabled=false,markPlacing=false,mapMarks:MapMark[]=[];
let marksLayer:any, markTarget:MapMark|null=null;
const markPins=new Map<MapMark,any>();
let markDraft:{point:P,existing?:MapMark}|null=null;
let markReturnFocus:HTMLElement|null=null;
function readMapMarks(raw:string|null):MapMark[]{
 if(!raw||raw.length>13000)return [];
 try{
  const items:unknown=JSON.parse(raw);
  if(!Array.isArray(items)||items.length>MARK_LIMIT)return [];
  const out:MapMark[]=[];
  for(const item of items){
   if(!Array.isArray(item)||item.length!==3)return [];
   const [lat,lng,label]=item;
   if(typeof lat!=='number'||typeof lng!=='number'||!Number.isFinite(lat)||!Number.isFinite(lng)||
    Math.abs(lat)>90||Math.abs(lng)>180||typeof label!=='string'||!label.trim()||[...label].length>60||/[\x00-\x1f\x7f]/.test(label))return [];
   out.push({lat,lng,label});
  }
  return out;
 }catch{return []}
}
function markColor(i:number){
 return 'hsl('+Math.round((331+i*137.508)%360)+' 62% 35%)';
}
function syncMarkSelection(){
 const adding=markPlacing&&markTarget===null;
 byId('mark-current').setAttribute('aria-pressed',String(adding&&mapMarks.length===0));
 byId('mark-add').setAttribute('aria-pressed',String(adding&&mapMarks.length>0));
 mapMarks.forEach((mark,i)=>{
  const selected=markPlacing&&mark===markTarget;
  document.getElementById('mark-'+(i+1))?.setAttribute('aria-pressed',String(selected));
  const icon=markPins.get(mark)?.getElement()?.querySelector('.map-note-dot');
  if(icon)icon.classList.toggle('is-selected',selected);
 });
}
function setMarkPlacement(on:boolean,target:MapMark|null=null,prompt=true){
 markPlacing=on;markTarget=on?target:null;
 const status=byId('marks-status');
 status.hidden=!on||!prompt;
 status.textContent=on?(target?'Нажми на карте, чтобы перенести метку':'Нажми на карте, чтобы поставить метку'):'';
 if(on)for(const id of ['status','road-status']){const hint=byId(id);if(/^(Укажи|Выбери) /.test(hint.textContent??''))hint.textContent=''}
 map.getContainer().classList.toggle('mark-placement',on);
 syncMarkSelection();paintPointSelection();
}
function cancelMarkPlacement(){if(markPlacing)setMarkPlacement(false)}
function renderMapMarks(){
 marksLayer.clearLayers();markPins.clear();
 const list=byId('mark-stops');list.replaceChildren();
 byId('mark-current').hidden=mapMarks.length>0;
 (byId('mark-add') as HTMLButtonElement).disabled=mapMarks.length>=MARK_LIMIT;
 if(!marksEnabled)return;
 mapMarks.forEach((mark,i)=>{
  const number=String(i+1), color=markColor(i);
  const dot=document.createElement('span');
  dot.className='map-note-dot';dot.textContent=number;dot.style.setProperty('--mark-tone',color);
  const button=document.createElement('button');button.type='button';button.className='mark-choice';button.id='mark-'+number;
  button.title=mark.label;button.setAttribute('aria-label','Выбрать метку '+number+': '+mark.label);
  const chip=dot.cloneNode(true) as HTMLElement;chip.className='mark-key';chip.setAttribute('aria-hidden','true');
  button.append(chip);button.onclick=()=>{if(!deselectIfPressed(button))setMarkPlacement(true,mark)};
  list.append(button);
  const label=document.createElement('span');
  label.textContent=mark.label;label.style.color=color;
  const pin=L.marker([mark.lat,mark.lng],{draggable:true,autoPan:true,bubblingMouseEvents:false,
   title:mark.label,alt:'Метка '+number+': '+mark.label,
   icon:L.divIcon({className:'div-point',html:dot,iconSize:[24,24],iconAnchor:[12,12]})});
  pin.bindTooltip(label,{permanent:true,interactive:false,direction:'auto',offset:[9,0],className:'map-note-label'});
  pin.on('click',()=>editMapMark(mark,mark,pin.getElement()));
  pin.on('dragstart',()=>setMarkPlacement(true,mark,false));
  pin.on('dragend',()=>{
   const p=map.wrapLatLng(pin.getLatLng());
   mark.lat=p.lat;mark.lng=p.lng;setMarkPlacement(true,mark,false);
  });
  marksLayer.addLayer(pin);markPins.set(mark,pin);
 });
 syncMarkSelection();
}
function setMarksEnabled(on:boolean){
 if(on===marksEnabled)return;
 marksEnabled=on;
 byId('marks-controls').hidden=!on;
 if(on)setRouteDetails(true);
 else cancelMarkPlacement();
 renderMapMarks();
}
function editMapMark(point:P,existing?:MapMark,focus?:HTMLElement){
 const dialog=byId('mark-dialog') as HTMLDialogElement;
 if(dialog.open)return;
 cancelMarkPlacement();
 markDraft={point,existing};markReturnFocus=focus??byId('mark-add');
 byId('mark-title').textContent=existing?'Редактировать метку':'Новая метка';
 byId('mark-delete').hidden=!existing;
 const input=byId('mark-label') as HTMLInputElement;
 input.value=existing?.label??'';input.setCustomValidity('');
 dialog.showModal();input.focus();input.select();
}
function placeMapMark(p:P){
 if(!marksEnabled||!markPlacing)return;
 if(markTarget){
  markTarget.lat=p.lat;markTarget.lng=p.lng;
  markPins.get(markTarget)?.setLatLng([p.lat,p.lng]);
  setMarkPlacement(true,markTarget,false);
 }else if(mapMarks.length<MARK_LIMIT)editMapMark(p);
}
function bindMarksControls(){
 marksLayer=L.layerGroup().addTo(map);
 const dialog=byId('mark-dialog') as HTMLDialogElement;
 const input=byId('mark-label') as HTMLInputElement;
 const add=()=>{if(mapMarks.length<MARK_LIMIT)setMarkPlacement(true)};
 for(const id of ['mark-add','mark-current'])byId(id).onclick=()=>{if(!deselectIfPressed(byId(id)))add()};
 input.oninput=()=>input.setCustomValidity('');
 byId('mark-form').onsubmit=event=>{
  event.preventDefault();
  if(!markDraft)return;
  const label=input.value.trim();
  if(!label||/[\x00-\x1f\x7f]/.test(label)){input.setCustomValidity('Введи подпись метки.');input.reportValidity();return}
  const current=markDraft.existing??{lat:markDraft.point.lat,lng:markDraft.point.lng,label};
  if(markDraft.existing)current.label=label;
  else if(mapMarks.length<MARK_LIMIT)mapMarks.push(current);
  renderMapMarks();setMarkPlacement(true,current,false);
  markReturnFocus=document.getElementById('mark-'+(mapMarks.indexOf(current)+1));
  dialog.close();
 };
 byId('mark-delete').onclick=()=>{
  if(!markDraft?.existing)return;
  mapMarks=mapMarks.filter(mark=>mark!==markDraft?.existing);cancelMarkPlacement();
  renderMapMarks();dialog.close();
 };
 dialog.addEventListener('close',()=>{
  markDraft=null;
  (markReturnFocus?.isConnected?markReturnFocus:byId('mark-add')).focus({preventScroll:true});
  markReturnFocus=null;
 });
}
