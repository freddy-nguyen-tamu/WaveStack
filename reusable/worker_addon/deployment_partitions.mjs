/* Same-origin, authenticated logical assets. No arbitrary external fetches. */
const logicalJSON=path=>['/library.json','/source-issues.json','/upload-catalog.json'].includes(path)||/^\/comics\/[a-z0-9-]+\/manifest\.json$/.test(path);
const isAlias=path=>/^\/comics\/[a-z0-9-]+\/(?:app\.js|style\.css|reader-issues\.(?:css|js)|source-issue-bell\.(?:css|js)|favicon(?:-(?:16|32|48|180|192|512)\.png|\.ico))$/.test(path);
const failure=message=>new Response(JSON.stringify({error:message}),{status:503,headers:{'Content-Type':'application/json','Cache-Control':'no-store'}});
const fetchPath=(req,env,path)=>env.ASSETS.fetch(new Request(new URL(path,req.url)));
export async function logicalAsset(req,env){
 const path=new URL(req.url).pathname;
 const direct=await env.ASSETS.fetch(req);
 if(direct.status!==404||!['GET','HEAD'].includes(req.method))return direct;
 if(isAlias(path)){
  const index=await fetchPath(req,env,'/reader-shared-assets/index.json');
  if(index.status===404)return direct;
  if(!index.ok)return failure('Shared reader asset index unavailable');
  const map=await index.json().catch(()=>null),target=map?.[path.slice(1)];
  if(!target)return direct;
  if(!/^reader-shared-assets\/[a-f0-9]{64}\/[A-Za-z0-9.-]+$/.test(target)||target.split('/').pop()!==path.split('/').pop())return failure('Invalid shared reader asset target');
  return env.ASSETS.fetch(new Request(new URL('/'+target,req.url),{method:req.method}));
 }
 if(!logicalJSON(path))return direct;
 const index=await fetchPath(req,env,path+'.parts/index.json');
 if(index.status===404)return direct;
 if(!index.ok)return failure('JSON partition index unavailable');
 const meta=await index.json().catch(()=>null),parts=meta?.parts;
 if(meta?.schema!=='open-reader-json-parts-v1'||!Array.isArray(parts)||!parts.length||!Number.isSafeInteger(meta.bytes)||meta.bytes<=0||!/^[a-f0-9]{64}$/.test(meta.sha256||'')||!parts.every((p,i)=>p?.name===`part-${String(i).padStart(6,'0')}.bin`&&Number.isSafeInteger(p.bytes)&&p.bytes>0&&p.bytes<=8*1024*1024&&/^[a-f0-9]{64}$/.test(p.sha256||''))||parts.reduce((n,p)=>n+p.bytes,0)!==meta.bytes)return failure('Invalid JSON partition index');
 const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Open-Reader-Sharded':'1'};
 if(req.method==='HEAD')return new Response(null,{headers});
 let i=0,reader=null,count=0,cancelled=false;
 const stream=new ReadableStream({async pull(controller){try{while(!cancelled){
  if(!reader){if(i===parts.length){controller.close();return;}
   const response=await fetchPath(req,env,path+'.parts/'+parts[i].name);
   if(cancelled){await response.body?.cancel();return;}
   if(response.status!==200||!response.body)throw Error('JSON part unavailable');
   reader=response.body.getReader();count=0;}
  const {done,value}=await reader.read();if(cancelled)return;
  if(done){reader.releaseLock();reader=null;if(count!==parts[i].bytes)throw Error('JSON part length mismatch');i++;continue;}
  count+=value.byteLength;if(count>parts[i].bytes)throw Error('JSON part length mismatch');controller.enqueue(value);return;
 }}catch(e){if(reader){try{await reader.cancel();}catch{}reader=null;}if(!cancelled)controller.error(e);}},async cancel(reason){cancelled=true;if(reader){try{await reader.cancel(reason);}catch{}reader=null;}}});
 return new Response(stream,{headers});
}
export async function lookupChapter(req,env,slug,chapter){
 if(!/^[a-z0-9-]+$/.test(slug)||!/^[A-Za-z0-9_.-]{1,160}$/.test(chapter))return null;
 const base=`/comics/${slug}/chapter-lookup/`;
 const response=await fetchPath(req,env,base+'index.json');
 if(response.ok){const index=await response.json().catch(()=>null);
  if(index?.schema==='open-reader-chapter-lookup-v1'&&Object.hasOwn(index.chapters||{},chapter)){
   const n=index.chapters[chapter];if(!Number.isSafeInteger(n)||n<0||n>999999)throw Error('Invalid chapter lookup index');
   const group=await fetchPath(req,env,base+String(n).padStart(6,'0')+'.json');
   if(!group.ok)throw Error('Chapter lookup part unavailable');
   const data=await group.json();const found=Object.hasOwn(data,chapter)?data[chapter]:null;
   if(!found||String(found.id)!==chapter||!Array.isArray(found.images))throw Error('Invalid chapter lookup part');
   return found;
  }
 }
 const full=await logicalAsset(new Request(new URL(`/comics/${slug}/manifest.json`,req.url)),env);
 if(!full.ok)return null;
 const data=await full.json().catch(()=>null);
 return data?.chapters?.find(ch=>String(ch.id)===chapter)||null;
}

// Dynamic manifest overlays are applied to bounded chapter groups, not a
// multi-megabyte JSON object. Preserve the original chapter order and schema.
export async function streamedManifest(req,env,slug,transform){
 if(!/^[a-z0-9-]+$/.test(slug))return null;
 const base=`/comics/${slug}/chapter-lookup/`;
 const response=await fetchPath(req,env,base+'index.json');
 if(!response.ok)return null;
 const index=await response.json().catch(()=>null);
 if(index?.schema!=='open-reader-chapter-lookup-v1'||index.complete!==true||!Array.isArray(index.order)||!index.metadata||typeof index.metadata!=='object'||!index.chapters||!index.order.every(k=>typeof k==='string'&&Object.hasOwn(index.chapters,k)&&Number.isSafeInteger(index.chapters[k])&&index.chapters[k]>=0&&index.chapters[k]<=999999))return null;
 const encoder=new TextEncoder();let i=0,n=-1,group=null,started=false,cancelled=false;
 const meta=JSON.stringify(index.metadata);
 const prefix=meta==='{}'?'{"chapters":[':meta.slice(0,-1)+',"chapters":[';
 const body=new ReadableStream({async pull(controller){try{
   if(cancelled)return;
   if(!started){started=true;controller.enqueue(encoder.encode(prefix));return;}
   if(i===index.order.length){controller.enqueue(encoder.encode(']}'));controller.close();return;}
   const key=index.order[i], next=index.chapters[key];
   if(next!==n){const r=await fetchPath(req,env,base+String(next).padStart(6,'0')+'.json');if(!r.ok)throw Error('Manifest chapter group unavailable');group=await r.json();n=next;}
   if(cancelled)return;
   const chapter=Object.hasOwn(group,key)?group[key]:null;
   if(!chapter||String(chapter.id)!==key||!Array.isArray(chapter.images))throw Error('Invalid manifest chapter group');
   await transform(chapter);
   if(cancelled)return;
   controller.enqueue(encoder.encode((i?',':'')+JSON.stringify(chapter)));i++;
 }catch(e){if(!cancelled)controller.error(e);}},cancel(){cancelled=true;group=null;}});
 return new Response(body,{headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
}
