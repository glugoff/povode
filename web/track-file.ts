type TrackPart=[number,number][];
type TrackInput={name:string;parts:TrackPart[];manual:boolean;preset?:MarkColor};
const TRACK_COUNT_LIMIT=20, TRACK_POINTS_LIMIT=30000, TRACK_SHARE_LIMIT=12000, TRACK_FILE_LIMIT=8*1024*1024;
function trackName(value:unknown){
 return typeof value==='string'?[...value.replace(/[\x00-\x1f\x7f]/g,' ').trim()].slice(0,80).join(''):'';
}
function trackCoord(lat:unknown,lng:unknown):[number,number]{
 if(typeof lat!=='number'||typeof lng!=='number'||!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>90||Math.abs(lng)>180)
  throw new Error('В файле есть некорректные координаты.');
 return [lat,lng];
}
function readTrackFile(text:string,filename:string):TrackInput[]{
 if(text.length>TRACK_FILE_LIMIT)throw new Error('Файл больше 8 МБ.');
 const result:TrackInput[]=[];
 const fallback=trackName(filename.replace(/\.[^.]+$/,''))||'Трек';
 let count=0;
 function add(name:unknown,parts:TrackPart[]){
  const usable=parts.filter(p=>p.length>1);
  if(!usable.length)return;
  count+=usable.reduce((n,p)=>n+p.length,0);
  if(count>TRACK_POINTS_LIMIT||result.length>=TRACK_COUNT_LIMIT)throw new Error('В файле слишком много треков или точек.');
  result.push({name:trackName(name)||fallback,parts:usable,manual:false});
 }
 function geoPos(value:unknown){
  if(!Array.isArray(value)||value.length<2)throw new Error('В файле есть некорректные координаты.');
  return trackCoord(value[1],value[0]);
 }
 function positions(value:unknown){
  if(!Array.isArray(value)||value.length>TRACK_POINTS_LIMIT)throw new Error('В треке слишком много точек или неверный формат.');
  return value.map(geoPos);
 }
 if(/\.(geojson|json)$/i.test(filename)){
  function geometry(value:any,name:unknown,depth:number):void{
   if(value===null)return;
   if(depth>32||typeof value!=='object'||!value)throw new Error('Не удалось прочитать GeoJSON.');
   switch(value.type){
    case 'FeatureCollection':
    case 'GeometryCollection':{
     const items=value.type==='FeatureCollection'?value.features:value.geometries;
     if(!Array.isArray(items))throw new Error('Не удалось прочитать GeoJSON.');
     items.forEach(item=>geometry(item,name,depth+1));break;
    }
    case 'Feature': geometry(value.geometry,value.properties?.name??name,depth+1);break;
    case 'LineString': add(name,[positions(value.coordinates)]);break;
    case 'MultiLineString':
     if(!Array.isArray(value.coordinates))throw new Error('Не удалось прочитать GeoJSON.');
     add(name,value.coordinates.map(positions));break;
   }
  }
  let raw:unknown;try{raw=JSON.parse(text.replace(/^\uFEFF/,''))}catch{throw new Error('Не удалось прочитать GeoJSON.')}
  geometry(raw,undefined,0);
 }else if(/\.(gpx|kml)$/i.test(filename)){
  if(/<!\s*(DOCTYPE|ENTITY)\b/i.test(text))throw new Error('DTD и XML-сущности в треках не поддерживаются.');
  const doc=new DOMParser().parseFromString(text,'application/xml');
  const root=doc.documentElement;
  const children=(el:Element,key:string)=>Array.from(el.children).filter(n=>n.localName===key);
  const elements=(el:Element,key:string)=>Array.from(el.getElementsByTagNameNS('*',key));
  const attrNumber=(v:string|null)=>v?.trim()?Number(v):NaN;
  if(doc.getElementsByTagName('parsererror').length||root.localName.toLowerCase()!==(filename.toLowerCase().endsWith('.gpx')?'gpx':'kml'))
   throw new Error('Не удалось прочитать файл трека.');
  if(root.localName.toLowerCase()==='gpx'){
   const points=(el:Element,key:string)=>children(el,key).map(p=>trackCoord(attrNumber(p.getAttribute('lat')),attrNumber(p.getAttribute('lon'))));
   for(const trk of children(root,'trk'))add(children(trk,'name')[0]?.textContent,children(trk,'trkseg').map(seg=>points(seg,'trkpt')));
   for(const rte of children(root,'rte'))add(children(rte,'name')[0]?.textContent,[points(rte,'rtept')]);
  }else{
   const placemarks=elements(root,'Placemark');
   for(const pm of placemarks.length?placemarks:[root]){
    const lines=elements(pm,'LineString').map(line=>{
     const coords=children(line,'coordinates')[0]?.textContent?.trim()??'';
     return coords?coords.split(/\s+/).map(v=>{const [lng,lat]=v.split(',');return trackCoord(attrNumber(lat),attrNumber(lng))}):[];
    });
    const tracks=elements(pm,'Track').filter(t=>t.namespaceURI==='http://www.google.com/kml/ext/2.2').map(t=>
     children(t,'coord').map(c=>{const [lng,lat]=(c.textContent??'').trim().split(/\s+/);return trackCoord(attrNumber(lat),attrNumber(lng))}));
    add(children(pm,'name')[0]?.textContent,[...lines,...tracks]);
   }
  }
 }else throw new Error('Поддерживаются GPX, KML и GeoJSON.');
 if(!result.length)throw new Error('В файле нет линий трека. Одиночные метки не импортируются.');
 return result;
}
function readSharedTracks(raw:string|null):TrackInput[]{
 if(!raw||raw.length>350000)return [];
 try{
  const items:unknown=JSON.parse(raw);
  if(!Array.isArray(items)||items.length>TRACK_COUNT_LIMIT)return [];
  let count=0;
  return items.map(item=>{
   if(!Array.isArray(item)||(item.length!==3&&item.length!==4)||!Array.isArray(item[2])||!item[2].length||
      typeof item[0]!=='string'||trackName(item[0])!==item[0]||!item[0]||(item[1]!==0&&item[1]!==1))throw new Error();
   const parts:TrackPart[]=item[2].map((p:unknown)=>{
    if(!Array.isArray(p)||p.length<2||(count+=p.length)>TRACK_SHARE_LIMIT)throw new Error();
    return p.map(c=>{if(!Array.isArray(c)||c.length!==2)throw new Error();return trackCoord(c[0],c[1])});
   });
   if(item.length===4&&!isMarkColor(item[3]))throw new Error();
   return {name:item[0],manual:item[1]===1,parts,preset:item[3]};
  });
 }catch{return []}
}
