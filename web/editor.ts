type ObjectEditorOptions={
 title:string;name:string;limit:number;autoColor:string;color?:MarkColor;
 returnFocus?:HTMLElement;fallback:()=>HTMLElement;
 save:(name:string,color:MarkColor|undefined)=>HTMLElement|null|void;
 remove?:()=>HTMLElement|null|void;
};
let objectEditorDraft:ObjectEditorOptions|null=null;
let objectEditorColor:MarkColor|undefined;
let objectEditorReturn:HTMLElement|null=null;
const pencilIcon='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14 6 4 4M4 20l4-.8L20 7a2.8 2.8 0 0 0-4-4L4.8 16z"/></svg>';
function setObjectPaletteOpen(open:boolean){
 byId('object-palette').hidden=!open;
 byId('object-color-toggle').setAttribute('aria-expanded',String(open));
}
function updateObjectColor(){
 if(!objectEditorDraft)return;
 const auto=objectEditorDraft.autoColor;
 byId('object-color-toggle').style.setProperty('--swatch',objectEditorColor?markPalette[objectEditorColor].tone:auto);
 byId('object-color-auto').style.setProperty('--swatch',auto);
 for(const button of byId('object-palette').querySelectorAll('button'))
  button.setAttribute('aria-pressed',String(button.id==='object-color-'+(objectEditorColor??'auto')));
}
function openObjectEditor(draft:ObjectEditorOptions){
 const dialog=byId('object-dialog') as HTMLDialogElement;
 if(dialog.open)return;
 objectEditorDraft=draft;objectEditorReturn=draft.returnFocus??null;
 objectEditorColor=draft.color;
 byId('object-title').textContent=draft.title;
 byId('object-delete').hidden=!draft.remove;
 const input=byId('object-name') as HTMLInputElement;
 input.maxLength=draft.limit;input.value=draft.name;input.setCustomValidity('');
 setObjectPaletteOpen(false);updateObjectColor();
 dialog.showModal();input.focus();input.select();
}
function bindObjectEditor(){
 const dialog=byId('object-dialog') as HTMLDialogElement;
 const input=byId('object-name') as HTMLInputElement;
 const palette=byId('object-palette'),toggle=byId('object-color-toggle');
 for(const [code,{name,tone}] of Object.entries(markPalette)){
  const button=document.createElement('button');
  button.type='button';button.id='object-color-'+code;button.className='mark-swatch';
  button.title=name;button.setAttribute('aria-label',name);button.style.setProperty('--swatch',tone||'#963458');
  const dot=document.createElement('span');dot.className='mark-color-preview';dot.setAttribute('aria-hidden','true');
  if(code==='auto')dot.textContent='А';
  button.append(dot);palette.append(button);
  button.onclick=()=>{
   objectEditorColor=isMarkColor(code)?code:undefined;
   updateObjectColor();setObjectPaletteOpen(false);toggle.focus({preventScroll:true});
  };
 }
 toggle.onclick=()=>setObjectPaletteOpen(palette.hidden);
 input.oninput=()=>input.setCustomValidity('');
 byId('object-form').onsubmit=event=>{
  event.preventDefault();
  const draft=objectEditorDraft;if(!draft)return;
  const name=input.value.trim();
  if(!name||[...name].length>draft.limit||/[\x00-\x1f\x7f]/.test(name)){
   input.setCustomValidity('Введи название без управляющих символов.');input.reportValidity();return;
  }
  objectEditorReturn=draft.save(name,objectEditorColor)??null;
  dialog.close();
 };
 byId('object-delete').onclick=()=>{
  const draft=objectEditorDraft;if(!draft?.remove)return;
  objectEditorReturn=draft.remove()??null;dialog.close();
 };
 dialog.addEventListener('close',()=>{
  if(dialog.open)return;
  const target=objectEditorReturn?.isConnected&&objectEditorReturn.getClientRects().length?objectEditorReturn:objectEditorDraft?.fallback();
  objectEditorDraft=null;objectEditorReturn=null;
  target?.focus({preventScroll:true});
 });
}

let mapResetPending=false;
function confirmMapReset(title:string,trigger:HTMLElement,reset:()=>HTMLElement|void,route=false){
 const dialog=byId('map-reset-dialog') as HTMLDialogElement;
 if(dialog.open||mapResetPending)return;
 mapResetPending=true;
 byId('map-reset-title').textContent=title;
 byId('map-reset-description').textContent=(route?'Точки маршрута исчезнут с текущей карты.':'Объекты исчезнут с текущей карты.')+' Ранее созданные ссылки не изменятся.';
 dialog.returnValue='';
 dialog.addEventListener('close',()=>{
  mapResetPending=false;
  const target=dialog.returnValue==='reset'?(reset()??trigger):trigger;
  target.focus({preventScroll:true});
 },{once:true});
 dialog.showModal();
 byId('map-reset-cancel').focus({preventScroll:true});
}

function mapObjectRow(name:string,color:string,kind:'метка'|'трек',description:string,action:()=>void,editAction:(button:HTMLButtonElement)=>void,removeAction:()=>void,distance?:string){
 const item=document.createElement('li');
 const view=document.createElement('button');view.type='button';view.className='track-view';view.title=description;
 const dot=document.createElement('span');dot.className='track-dot';dot.style.backgroundColor=color;dot.setAttribute('aria-hidden','true');
 const label=document.createElement('span');label.className='track-label';label.textContent=name;
 view.append(dot,label);view.onclick=action;
 if(distance!==undefined){
  const dist=document.createElement('span');dist.className='track-length';dist.textContent=distance;view.append(dist);
 }
 const edit=document.createElement('button');edit.type='button';edit.className='track-edit';edit.innerHTML=pencilIcon;
 const noun=kind==='метка'?'метку':'трек';
 edit.title='Изменить название и цвет';edit.setAttribute('aria-label','Редактировать '+noun+': '+name);
 edit.onclick=()=>editAction(edit);
 const remove=document.createElement('button');remove.type='button';remove.className='track-delete';remove.textContent='×';
 remove.title='Удалить '+noun;remove.setAttribute('aria-label',remove.title+': '+name);
 remove.onclick=removeAction;item.append(view,edit,remove);
 return {item,view};
}
