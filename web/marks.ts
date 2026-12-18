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
type MapMark=P&{label:string;color?:MarkColor};
const MARK_LIMIT=30;
let marksEnabled=false,markPlacing=false,mapMarks:MapMark[]=[];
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
 byId('mark-edit').hidden=!markPlacing||!markTarget;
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
 byId('mark-remove').hidden=mapMarks.length===0;
 if(!marksEnabled)return;
 mapMarks.forEach((mark,i)=>{
  const number=String(i+1), color=markColor(i,mark.color);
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
  color:existing?.color,autoColor:markColor(index),returnFocus:focus??byId('mark-add'),fallback:markEditorFallback,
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
 const edit=byId('mark-edit');
 edit.innerHTML=pencilIcon;
 edit.onclick=()=>{if(markTarget)editMapMark(markTarget,markTarget,edit)};
 const add=byId('mark-add'), remove=byId('mark-remove');
 remove.onclick=()=>{
  const last=mapMarks[mapMarks.length-1];
  if(!last)return;
  removeMapMark(last);
  const target=!remove.hidden?remove:mapMode==='marks'?add:byId('quick-marks');
  target.focus({preventScroll:true});
 };
 add.onclick=()=>{if(!deselectIfPressed(add)&&mapMarks.length<MARK_LIMIT)setMarkPlacement(true)};
}
