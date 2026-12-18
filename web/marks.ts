const markPalette={
 auto:{name:"Авто",tone:''},
 red:{name:"Красный",tone:'#a82732'},
 amber:{name:"Оранжевый",tone:'#9a4b11'},
 green:{name:"Зелёный",tone:'#237039'},
 teal:{name:"Бирюзовый",tone:'#07656a'},
 blue:{name:"Синий",tone:'#315a93'},
 purple:{name:"Фиолетовый",tone:'#75369b'}
} as const;
type MarkColor=Exclude<keyof typeof markPalette,'auto'>;
function isMarkColor(value:unknown):value is MarkColor{
 return typeof value==='string'&&value!=='auto'&&Object.prototype.hasOwnProperty.call(markPalette,value);
}
const mapColorPresets=Object.keys(markPalette).filter(isMarkColor);
function randomMapColor(previous?:MarkColor):MarkColor{
 const choices=mapColorPresets.filter(color=>color!==previous);
 return choices[Math.floor(Math.random()*choices.length)];
}
type MapMark=P&{label:string;color?:MarkColor};
const MARK_LIMIT=30;
let marksEnabled=false,markPlacing=false,markLabelsHidden=false,mapMarks:MapMark[]=[];
let marksLayer:any, markTarget:MapMark|null=null;
const markPins=new Map<MapMark,any>();
function readMapMarks(raw:string|null):MapMark[]{
 if(!raw||raw.length>13000)return [];
 try{
  const items:unknown=JSON.parse(raw);
  if(!Array.isArray(items)||items.length>MARK_LIMIT)return [];
  const out:MapMark[]=[];
  for(const item of items){
   if(!Array.isArray(item)||(item.length!==3&&item.length!==4))return [];
   const [lat,lng,label,color]=item;
   if(typeof lat!=='number'||typeof lng!=='number'||!Number.isFinite(lat)||!Number.isFinite(lng)||
    Math.abs(lat)>90||Math.abs(lng)>180||typeof label!=='string'||!label.trim()||[...label].length>60||/[\x00-\x1f\x7f]/.test(label))return [];
   if(item.length===4&&!isMarkColor(color))return [];
   out.push(isMarkColor(color)?{lat,lng,label,color}:{lat,lng,label});
  }
  return out;
 }catch{return []}
}
function markColor(i:number,color?:MarkColor){
 if(color)return markPalette[color].tone;
 return 'hsl('+Math.round((331+i*137.508)%360)+' 62% 35%)';
}
function syncMarkSelection(){
 const adding=markPlacing&&markTarget===null;
 byId('mark-add').setAttribute('aria-pressed',String(adding));
 mapMarks.forEach((mark,i)=>{
  const selected=markPlacing&&mark===markTarget;
  document.getElementById('mark-'+(i+1))?.setAttribute('aria-pressed',String(selected));
  const icon=markPins.get(mark)?.getElement()?.querySelector('.map-note-dot');
  if(icon)icon.classList.toggle('is-selected',selected);
 });
}
function setMarkPlacement(on:boolean,target:MapMark|null=null,prompt=true){
 if(on)focusMapMode('marks');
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
 (byId('mark-add') as HTMLButtonElement).disabled=mapMarks.length>=MARK_LIMIT;
 byId('marks-clear').hidden=!marksEnabled||mapMarks.length===0;
 byId('mark-labels-row').hidden=!marksEnabled||mapMarks.length===0;
 (byId('mark-labels') as HTMLInputElement).checked=!markLabelsHidden;
 if(!marksEnabled){updateShareButton();return}
 mapMarks.forEach((mark,i)=>{
  const number=String(i+1), color=markColor(i,mark.color);
  const dot=document.createElement('span');
  dot.className='map-note-dot';dot.textContent=number;dot.style.setProperty('--mark-tone',color);
  const {item,view}=mapObjectRow(
   mark.label,color,'метка','Выбрать для переноса: '+mark.label,
   ()=>{if(!deselectIfPressed(view))setMarkPlacement(true,mark)},
   trigger=>editMapMark(mark,mark,trigger),
   ()=>{removeMapMark(mark);markEditorFallback().focus({preventScroll:true})},
  );
  view.id='mark-'+number;view.classList.add('mark-choice');
  view.setAttribute('aria-label','Выбрать метку '+number+': '+mark.label);
  list.append(item);
  const label=document.createElement('span');
  label.textContent=mark.label;label.style.color=color;
  const pin=L.marker([mark.lat,mark.lng],{draggable:true,autoPan:true,bubblingMouseEvents:false,
   title:'Перетащить метку: '+mark.label,alt:'Метка '+number+': '+mark.label,
   icon:L.divIcon({className:'div-point',html:dot,iconSize:[24,24],iconAnchor:[12,12]})});
  if(!markLabelsHidden)pin.bindTooltip(label,{permanent:true,interactive:true,bubblingMouseEvents:false,direction:'auto',offset:[9,0],className:'map-note-label'});
  pin.on('tooltipopen',({tooltip}:any)=>{
   const el=tooltip.getElement() as HTMLElement;
   if(!el||el.dataset.editBound)return;
   el.dataset.editBound='true';el.tabIndex=0;
   el.setAttribute('role','button');el.setAttribute('aria-label','Редактировать метку: '+mark.label);
   el.title='Редактировать метку';
   L.DomEvent.disableClickPropagation(el);
   el.addEventListener('click',event=>{event.stopPropagation();editMapMark(mark,mark,el)});
   el.addEventListener('keydown',event=>{
    if(event.key!=='Enter'&&event.key!==' ')return;
    event.preventDefault();event.stopPropagation();editMapMark(mark,mark,el);
   });
  });
  pin.on('dragstart',cancelMarkPlacement);
  pin.on('dragend',()=>{
   const p=map.wrapLatLng(pin.getLatLng());
   mark.lat=p.lat;mark.lng=p.lng;cancelMarkPlacement();
  });
  marksLayer.addLayer(pin);markPins.set(mark,pin);
 });
 syncMarkSelection();updateShareButton();
}
function setMarksEnabled(on:boolean){
 if(on===marksEnabled)return;
 marksEnabled=on;
 byId('marks-controls').hidden=!on;
 if(on)setRouteDetails(true);
 else{cancelMarkPlacement();if(mapMode==='marks')focusMapMode(null)}
 renderMapMarks();paintPointSelection();
}
function markEditorFallback(){
 const add=byId('mark-add') as HTMLButtonElement;
 return add.getClientRects().length&&!add.disabled?add:byId('quick-marks');
}
function editMapMark(point:P,existing?:MapMark,focus?:HTMLElement){
 if((byId('object-dialog') as HTMLDialogElement).open)return;
 cancelMarkPlacement();
 const index=existing?mapMarks.indexOf(existing):mapMarks.length;
 openObjectEditor({
  title:existing?'Редактировать метку':'Новая метка', name:existing?.label??'',limit:60,
  color:existing?existing.color:randomMapColor(mapMarks[mapMarks.length-1]?.color),autoColor:markColor(index),returnFocus:focus??byId('mark-add'),fallback:markEditorFallback,
  save:(name,color)=>{
   const current=existing??{...point,label:name};
   current.label=name;current.color=color;
   if(!existing&&mapMarks.length<MARK_LIMIT)mapMarks.push(current);
   setMarkPlacement(false);renderMapMarks();return markEditorFallback();
  },
  remove:existing?()=>{removeMapMark(existing);return markEditorFallback()}:undefined,
 });
}
function placeMapMark(p:P){
 if(!marksEnabled||!markPlacing)return;
 if(markTarget){
  markTarget.lat=p.lat;markTarget.lng=p.lng;
  markPins.get(markTarget)?.setLatLng([p.lat,p.lng]);
  setMarkPlacement(true,markTarget,false);
 }else if(mapMarks.length<MARK_LIMIT)editMapMark(p);
}
function removeMapMark(mark:MapMark){
 mapMarks=mapMarks.filter(item=>item!==mark);
 cancelMarkPlacement();renderMapMarks();paintPointSelection();
}
function bindMarksControls(){
 marksLayer=L.layerGroup().addTo(map);
 const add=byId('mark-add');
 const labels=byId('mark-labels') as HTMLInputElement;
 labels.onchange=()=>{markLabelsHidden=!labels.checked;renderMapMarks()};
 byId('marks-clear').onclick=()=>{
  if(!marksEnabled||!mapMarks.length)return;
  confirmMapReset('Удалить все метки?',byId('marks-clear'),()=>{
   mapMarks=[];cancelMarkPlacement();renderMapMarks();paintPointSelection();
   return markEditorFallback();
  });
 };
 add.onclick=()=>{if(!deselectIfPressed(add)&&mapMarks.length<MARK_LIMIT)setMarkPlacement(true)};
}
