// Only retry the gateway's explicit busy response; real route errors are final.
async function fetchWhenReady(url:string, signal:AbortSignal, onWait:()=>void):Promise<Response>{
 const maxRetries=3;
 for(let attempt=0;;attempt++){
  signal.throwIfAborted();
  const response=await fetch(url,{signal});
  const header=response.headers.get('Retry-After');
  if(response.status!==503||header===null||!/^\d+$/.test(header)||attempt===maxRetries)return response;
  const retrySeconds=Number(header);
  if(!Number.isSafeInteger(retrySeconds)||retrySeconds>2)return response;
  const info=await response.clone().json().catch(()=>null);
  if(info?.code!=='busy')return response;
  signal.throwIfAborted();
  await response.body?.cancel().catch(()=>{});
  signal.throwIfAborted();
  onWait();
  await new Promise<void>((resolve,reject)=>{
   const onAbort=()=>{clearTimeout(timer);reject(signal.reason)};
   const timer=setTimeout(()=>{
    signal.removeEventListener('abort',onAbort);resolve();
   },Math.max(1000,retrySeconds*1000)+Math.floor(Math.random()*250));
   signal.addEventListener('abort',onAbort,{once:true});
   if(signal.aborted){signal.removeEventListener('abort',onAbort);onAbort()}
  });
 }
}

// The same route endpoint still supports JSON (old gateways and clients).
async function fetchWaterRoute(url:string,signal:AbortSignal,onState:(state:'queued'|'running')=>void):Promise<Response>{
 const response=await fetch(url,{signal,headers:{Accept:'text/event-stream'}});
 if(!response.ok||!response.headers.get('Content-Type')?.startsWith('text/event-stream'))return response;
 if(!response.body)throw new Error('Потеряна связь с расчётом. Попробуй ещё раз.');
 const reader=response.body.getReader(), decoder=new TextDecoder();
 let pendingFrame='',bytes=0;
 try{
  for(;;){
   const {done,value}=await reader.read();
   if(done)break;
   bytes+=value.byteLength;
   if(bytes>4*1024*1024+8192)break;
   const from=Math.max(0,pendingFrame.length-1);
   pendingFrame+=decoder.decode(value,{stream:true});
   const boundary=pendingFrame.indexOf('\n\n',from);
   if(boundary<0)continue;
   let end=boundary;
   while(end>=0){
    const frame=pendingFrame.slice(0,end);
    pendingFrame=pendingFrame.slice(end+2);
    const [event,data]=frame.split('\n',2);
    if(event==='event: queued')onState('queued');
    if(event==='event: running')onState('running');
    if(event==='event: result'&&data?.startsWith('data: ')){
     const result=JSON.parse(data.slice(6));
     if(!Number.isInteger(result.status)||result.status<200||result.status>599||!result.body)break;
     return new Response(JSON.stringify(result.body),{status:result.status,headers:{'Content-Type':'application/json'}});
    }
    end=pendingFrame.indexOf('\n\n');
   }
  }
 }finally{
  await reader.cancel().catch(()=>{});
  reader.releaseLock();
 }
 throw new Error('Потеряна связь с расчётом. Попробуй ещё раз.');
}
