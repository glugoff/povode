type MapMark=P&{label:string};
const MARK_LIMIT=30;
let marksEnabled=false,markPlacing=false,mapMarks:MapMark[]=[];
let marksLayer:any, selectedMark:MapMark|undefined;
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
function setMarkPlacement(on:boolean){
 markPlacing=on;
 byId('mark-add').setAttribute('aria-pressed',String(on));
 byId('marks-status').hidden=!on;
 map.getContainer().classList.toggle('mark-placement',on);
 paintPointSelection();
}
function cancelMarkPlacement(){if(markPlacing)setMarkPlacement(false)}
function renderMapMarks(){
 marksLayer.clearLayers();
 (byId('mark-add') as HTMLButtonElement).disabled=mapMarks.length>=MARK_LIMIT;
 if(!marksEnabled)return;
 for(const mark of mapMarks){
  const label=document.createElement('span');
  label.textContent=mark.label;
  const pin=L.marker([mark.lat,mark.lng],{draggable:true,autoPan:true,bubblingMouseEvents:false,
   title:mark.label,alt:'Метка: '+mark.label,
   icon:L.divIcon({className:'div-point',html:'<span class="map-note-dot">М</span>',iconSize:[24,24],iconAnchor:[12,12]})});
  pin.bindTooltip(label,{permanent:true,interactive:false,direction:'right',offset:[9,0],className:'map-note-label'});
  pin.on('click',()=>editMapMark(mark,mark,pin.getElement()));
  pin.on('dragstart',cancelMarkPlacement);
  pin.on('dragend',()=>{
   const p=map.wrapLatLng(pin.getLatLng());
   mark.lat=p.lat;mark.lng=p.lng;selectedMark=mark;
  });
  marksLayer.addLayer(pin);
 }
}
function setMarksEnabled(on:boolean){
 if(on===marksEnabled)return;
 marksEnabled=on;
 byId('marks-controls').hidden=!on;
 document.querySelector('.panel')!.classList.toggle('marks-visible',on);
 if(!on)cancelMarkPlacement();
 renderMapMarks();
}
function editMapMark(point:P,existing?:MapMark,focus?:HTMLElement){
 const dialog=byId('mark-dialog') as HTMLDialogElement;
 if(dialog.open)return;
 cancelMarkPlacement();
 if(existing)selectedMark=existing;
 markDraft={point,existing};markReturnFocus=focus??byId('mark-add');
 byId('mark-title').textContent=existing?'Редактировать метку':'Новая метка';
 byId('mark-delete').hidden=!existing;
 const input=byId('mark-label') as HTMLInputElement;
 input.value=existing?.label??'';input.setCustomValidity('');
 dialog.showModal();input.focus();input.select();
}
function placeMapMark(p:P){
 if(!marksEnabled||!markPlacing||mapMarks.length>=MARK_LIMIT)return;
 editMapMark(p);
}
function bindMarksControls(){
 marksLayer=L.layerGroup().addTo(map);
 const dialog=byId('mark-dialog') as HTMLDialogElement;
 const input=byId('mark-label') as HTMLInputElement;
 const add=()=>{if(mapMarks.length<MARK_LIMIT)setMarkPlacement(!markPlacing)};
 byId('mark-add').onclick=add;
 byId('mark-current').onclick=()=>{
  const existing=selectedMark??mapMarks[mapMarks.length-1];
  if(existing)editMapMark(existing,existing,byId('mark-current'));
  else add();
 };
 input.oninput=()=>input.setCustomValidity('');
 byId('mark-form').onsubmit=event=>{
  event.preventDefault();
  if(!markDraft)return;
  const label=input.value.trim();
  if(!label||/[\x00-\x1f\x7f]/.test(label)){input.setCustomValidity('Введи подпись метки.');input.reportValidity();return}
  if(markDraft.existing)markDraft.existing.label=label;
  else if(mapMarks.length<MARK_LIMIT){
   selectedMark={lat:markDraft.point.lat,lng:markDraft.point.lng,label};mapMarks.push(selectedMark);
  }
  renderMapMarks();dialog.close();
 };
 byId('mark-delete').onclick=()=>{
  if(!markDraft?.existing)return;
  mapMarks=mapMarks.filter(mark=>mark!==markDraft?.existing);selectedMark=undefined;
  renderMapMarks();dialog.close();
 };
 dialog.addEventListener('close',()=>{
  markDraft=null;
  (markReturnFocus?.isConnected?markReturnFocus:byId('mark-current')).focus({preventScroll:true});
  markReturnFocus=null;
 });
}
