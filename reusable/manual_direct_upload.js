/* Browser-only upload. No PDF or image bytes traverse Open Reader. */
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
// GitHub files can be much larger, but the authenticated reader buffers packs
// in a 128 MB Worker isolate. Preserve the existing tested 12 MiB ceiling.
export const PACK_MAX_BYTES=12*1024*1024;
// This is a D1 metadata transaction budget, NOT a GitHub image-count limit.
export const INDEX_TARGET_BYTES=32*1024;
const encoder=new TextEncoder();
function indexRecordBytes(p){return encoder.encode(JSON.stringify({...p,pack:'0'.repeat(64),offset:PACK_MAX_BYTES,packSize:PACK_MAX_BYTES,packGit:'0'.repeat(40)})).length+1;}
const hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
export const sha256=async bytes=>hex(await crypto.subtle.digest('SHA-256',bytes));
// Preserve data-URL/module bootstrap compatibility for the existing uploader.
let storageKey;
async function encodeStorage(bytes,sha){
 if(!/^[a-f0-9]{64}$/.test(sha))throw Error('Invalid original digest');
 storageKey??=crypto.subtle.digest('SHA-256',encoder.encode('open-reader-storage-v1:1234')).then(k=>crypto.subtle.importKey('raw',k,'AES-CTR',false,['encrypt']));
 const counter=new Uint8Array(16);for(let i=0;i<12;i++)counter[i]=parseInt(sha.slice(i*2,i*2+2),16);
 return new Uint8Array(await crypto.subtle.encrypt({name:'AES-CTR',counter,length:32},await storageKey,bytes));
}
async function restoreStorage(bytes,sha){if(await sha256(bytes)===sha)return bytes;if(!/^[a-f0-9]{64}$/.test(sha))throw Error('Invalid original digest');const key=await crypto.subtle.importKey('raw',await crypto.subtle.digest('SHA-256',encoder.encode('open-reader-storage-v1:1234')),'AES-CTR',false,['decrypt']);const counter=new Uint8Array(16);for(let i=0;i<12;i++)counter[i]=parseInt(sha.slice(i*2,i*2+2),16);const plain=new Uint8Array(await crypto.subtle.decrypt({name:'AES-CTR',counter,length:32},key,bytes));if(await sha256(plain)!==sha)throw Error('Existing archive integrity mismatch');return plain;}

async function gitBlobId(bytes){const header=new TextEncoder().encode(`blob ${bytes.length}\0`),raw=new Uint8Array(header.length+bytes.length);raw.set(header);raw.set(bytes,header.length);return hex(await crypto.subtle.digest('SHA-1',raw));}
function base64(bytes){const chunks=[];for(let i=0;i<bytes.length;i+=16384)chunks.push(String.fromCharCode(...bytes.subarray(i,i+16384)));return btoa(chunks.join(''));}
export function waitSeconds(r,n,now=Date.now()){
 const retry=r.headers.get('Retry-After'),reset=r.headers.get('X-RateLimit-Remaining')==='0'?Number(r.headers.get('X-RateLimit-Reset'))*1000:0;
 const explicit=retry!==null&&retry!=='';const numeric=explicit&&/^\d+(?:\.\d+)?$/.test(retry)?Number(retry):NaN;
 const date=explicit&&!Number.isFinite(numeric)?Date.parse(retry):NaN;
 const waits=[Number.isFinite(numeric)?numeric:NaN,Number.isFinite(date)?(date-now)/1000:NaN,reset>0?(reset-now)/1000+3:NaN].filter(Number.isFinite);
 // An explicit provider/reset or local-budget deadline is not a new failure.
 return Math.max(1,Math.ceil(waits.length?Math.max(...waits):Math.min(3600,60*2**Math.min(n,6))));
}
/* OPEN_READER_SHARED_UPLOAD_QUOTA_V1: origin-wide budget, persisted in IDB. */
let quotaDB, fallbackQuota={writes:[],until:0};
function quotaUpdate(fn){
 if(typeof indexedDB==='undefined')return Promise.resolve(fn(fallbackQuota));
 quotaDB??=new Promise((resolve,reject)=>{const r=indexedDB.open('open-reader-provider-quota-v1',1);r.onupgradeneeded=()=>r.result.createObjectStore('state');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
 return quotaDB.then(db=>new Promise((resolve,reject)=>{const tx=db.transaction('state','readwrite'),s=tx.objectStore('state'),get=s.get('github');let result;get.onsuccess=()=>{try{const state=get.result||{writes:[],until:0};result=fn(state);s.put(state,'github');}catch(e){tx.abort();reject(e);}};tx.oncomplete=()=>resolve(result);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||Error('Quota transaction aborted'));}));
}
function quotaRoute(url,method,body){
 const u=new URL(url,globalThis.location?.href||'https://open-reader.invalid/'),p=u.pathname;
 if(u.hostname==='api.github.com')return {cost:['GET','HEAD','OPTIONS'].includes(method)?0:1,provider:'github'};
 if(!/^\/api\/(?:tan(?:\/|$)|tierlists(?:\/|$)|course-archives(?:\/|$)|tribute(?:\/|$)|manual-comics(?:\/|$)|comic-artwork(?:\/|$)|fable\/characters(?:\/|$)|arcade(?:\/|$)|encrypt(?:\/|$)|journey(?:\/|$))/.test(p))return null;
 if(/^\/api\/comic-artwork(?:\/|$)/.test(p))return {cost:0,provider:'worker',d1:true,artwork:true};
 const d1=/^\/api\/(?:manual-comics|arcade|fable|encrypt|journey)(?:\/|$)/.test(p);if(['GET','HEAD','OPTIONS'].includes(method))return {cost:0,provider:'worker',d1};
 // Reserve conservative costs for server-side metadata commits and provisioning.
 const cost=/\/token(?:\/|$)/.test(p)?(/\/tan\/|\/manual-comics\//.test(p)?7:1):p.startsWith('/api/tribute')?18:p.startsWith('/api/tierlists/')?Math.min(21,2+Math.ceil((typeof body==='string'?body.length:0)/(512*1024))):p.startsWith('/api/tan/')?4:p.startsWith('/api/course-archives')?2:d1?0:4;
 return {cost,provider:'worker',d1};
}
function quotaDelay(state,cost,now,route={provider:'github'}){
 state.writes=state.writes.filter(t=>t>now-3600000);const until=Math.max(route.artwork?0:state.until||0,route.provider==='worker'?state.workerUntil||0:0,route.d1?state.d1Until||0:0);if(until>now)return Math.ceil((until-now)/1000);
 if(!cost)return 0;
 const recent=state.writes.filter(t=>t>now-60000),hour=state.writes.length;
 if(hour+cost>450)return Math.max(1,Math.ceil((state.writes[hour+cost-451]+3600000-now)/1000));
 if(recent.length+cost>60)return Math.max(1,Math.ceil((recent[recent.length+cost-61]+60000-now)/1000));
 for(let i=0;i<cost;i++)state.writes.push(now);return 0;
}
export async function quotaFetch(url,options={},ms=120000){
 const route=quotaRoute(typeof url==='string'?url:url.url||String(url),(options.method||'GET').toUpperCase(),options.body);
 if(route){const wait=await quotaUpdate(s=>quotaDelay(s,route.cost,Date.now(),route));if(wait)return new Response(JSON.stringify({error:'Shared upload quota cooldown; verified work retained'}),{status:429,headers:{'Retry-After':String(wait),'X-OR-Cooldown-Source':'local shared quota','Content-Type':'application/json'}});}
 const r=await fetch(url,{...options,signal:options.signal||AbortSignal.timeout(ms)});
 if(!route)return r;
 // Persist actual exhausted primary quota even if this last request succeeded.
 if(route.provider==='github'&&r.headers.get('X-RateLimit-Remaining')==='0'){const reset=Number(r.headers.get('X-RateLimit-Reset'))*1000;if(Number.isFinite(reset)&&reset>Date.now())await quotaUpdate(s=>{s.until=Math.max(s.until||0,reset+5000);});}
 if(r.status<400)return r;
 const text=await r.clone().text().catch(()=>''),daily=dailyQuota(text),limited=r.status===429||/error(?: code)?[\s:"']*1015\b/i.test(text)||r.status===403&&(r.headers.has('Retry-After')||r.headers.get('X-RateLimit-Remaining')==='0'||/secondary rate limit|abuse detection|rate limit exceeded/i.test(text));
 if(!limited&&!daily)return r;
 const now=Date.now(),seconds=Math.max(waitSeconds(r,0,now),daily?Math.ceil((86400000-now%86400000)/1000)+5:0);await quotaUpdate(s=>{const key=daily?(route.d1&&/D1|rows read|rows written/i.test(text)?'d1Until':'workerUntil'):route.provider==='github'||/github|secondary rate limit|abuse detection/i.test(text)?'until':'workerUntil';s[key]=Math.max(s[key]||0,now+seconds*1000);});
 const headers=new Headers(r.headers);headers.set('Retry-After',String(seconds));headers.set('X-OR-Cooldown-Source',daily?'provider daily quota':'provider HTTP '+r.status);return new Response(r.body,{status:429,headers});
}

export function timedFetch(url,options={},ms=120000){return quotaFetch(url,options,ms);}
export function resourceError(status,message){
 const text=String(message||'');
 return status===413||((status===400||status===422||status===500||status===503)&&/payload too large|request entity too large|(?:batch|request|file|body|index|pack).{0,50}(?:too large|exceeds.{0,20}(?:size|byte)|size limit)|too many (?:subrequests|sql variables|bound parameters)|exceeded (?:cpu|memory|resource) limit|worker resource limit|(?:error(?: code)?[\s:"']*1102\b)|worker exceeded resource limits/i.test(text));
}
export function dailyQuota(message){return /(?:error(?: code)?[\s:"']*1027\b|worker exceeded daily request limit)|daily (?:row |request |read |write )*(?:limit|quota)|(?:daily|per day).{0,40}(?:rows read|rows written|requests).{0,40}(?:limit|exceed)|D1_ERROR:.*(?:exceeded.*(?:daily|rows read|rows written)|daily.*limit)|(?:error(?: code)?[\s:"]+1027\b)/i.test(String(message||''));}
class BatchTooLarge extends Error{constructor(message){super(message);this.name='BatchTooLarge';}}
export const transient=e=>e instanceof TypeError||['AbortError','TimeoutError','NetworkError'].includes(e?.name);
export function recoverableProvider(status,message=''){const s=String(message);return !resourceError(status,s)&&!/not configured|not initialized|permission|not installed|refus(?:e|ing)|unexpected|integrity|checksum|invalid|scope|access (?:denied|and setup)|check (?:repository|GitHub App)|repository unavailable|authorization|forbidden|not found/i.test(s)&&([408,425,500,502,503,504,520,521,522,523,524].includes(status));}
export function retryDelay(attempt=0){return Math.min(300,2**Math.min(8,Math.max(1,attempt)));}
export async function limited(request,report,{pause=sleep,clock=()=>Date.now(),stage='GitHub request',retryServer=true,stopped=()=>false,maxCooldowns=Infinity}={}){
 let n=0,network=0;
 async function retry(detail){const ms=1000*retryDelay(++network);report(`${stage} · ${detail} · retrying in ${ms/1000}s (attempt ${network}; verified work retained)`);await pause(ms);}
 for(;;){if(stopped())throw Error('Stopped');let r;try{r=await request();}catch(e){if(!transient(e)||!retryServer)throw e;await retry(e.name||'Network error');continue;}
  const message=(r.status>=400)?await r.clone().text().catch(()=> ''):'';
  if(resourceError(r.status,message))return r;
  const daily=dailyQuota(message);
  const throttled=daily||r.status===429||/error(?: code)?[\s:"']*1015\b/i.test(message)||(r.status===403&&(r.headers.get('X-RateLimit-Remaining')==='0'||r.headers.has('Retry-After')||/secondary rate limit|api rate limit exceeded|abuse detection/i.test(message)));
  if(!throttled){if(retryServer&&recoverableProvider(r.status,message)){let detail='HTTP '+r.status;try{const data=JSON.parse(message);if(typeof data.error==='string')detail+=' — '+data.error.slice(0,500);}catch{}await retry(detail);continue;}return r;}
  if(n>=maxCooldowns)return r;
  const source=r.headers.get('X-OR-Cooldown-Source')||('provider HTTP '+r.status);const seconds=Math.max(waitSeconds(r,n++,clock()),daily?Math.ceil((86400000-clock()%86400000)/1000)+5:0),until=clock()+seconds*1000;network=0;
  while(clock()<until){if(stopped())throw Error('Stopped');report(`${stage} · ${source} · cooldown ${Math.ceil((until-clock())/1000)}s · retry ${n} at ${new Date(until).toLocaleTimeString()}`);await pause(Math.min(1000,until-clock()));}
  report(`${stage} · cooldown ended; retrying request (${n})`);
 }
}
export class DirectUpload{
 constructor({slug,revision,owner,report=()=>{},pause=sleep,clock=()=>Date.now(),writeInterval=1050,volumeLimit=700*1024*1024,packLimit=PACK_MAX_BYTES,resume=null}){if(!/^import-[a-f0-9]{32}$/.test(slug)||!owner)throw Error('Invalid import storage identity');Object.assign(this,{slug,revision,owner,report,pause,clock,writeInterval,volumeLimit});this.batch=resume?.batch||'ch-'+crypto.randomUUID().replaceAll('-','');this.size=resume?.size||0;this.reuse=new Set(resume?.paths||[]);this.reusePacks=new Set(resume?.packs||[]);this.pending=new Map();this.known=new Map();this.token=null;this.volume=resume?.volume??null;this.lastWrite=-Infinity;this.registration=null;this.pack=[];this.packBytes=0;this.packLimit=Math.max(1,Math.min(PACK_MAX_BYTES,packLimit));this.indexBytes=256;}
 async site(path,body){const stage=path==='index'?'Registering verified pages':path==='recover'?'Discovering uploaded indexes':'Preparing private GitHub storage';this.report(stage);const r=await limited(()=>timedFetch(`/api/manual-comics/${this.slug}/local-${path}`,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({owner:this.owner,revision:this.revision,...body})},60000),this.report,{pause:this.pause,clock:this.clock,stage,retryServer:path!=='browser-token'});const raw=await r.text();let data;try{data=JSON.parse(raw);}catch{data={};}if(!r.ok){const msg=data.error||(resourceError(r.status,raw)?'Worker resource limit (HTTP '+r.status+')':'HTTP '+r.status);if(path==='index'&&resourceError(r.status,msg)&&!/Too many staged pages|Maximum.*pages/i.test(msg))throw new BatchTooLarge(msg);throw Error(`${stage}: ${msg}`);}return data;}
 async access(){if(this.token&&Date.parse(this.token.expires_at)>this.clock()+120000)return this.token;const t=await this.site('browser-token',{batch:this.batch});if(t.owner!==this.owner||t.repo!==`${this.slug}-vol-${String(t.volume).padStart(3,'0')}`||!Number.isInteger(t.volume)||typeof t.token!=='string'||!Number.isFinite(Date.parse(t.expires_at)))throw Error('Invalid scoped GitHub token');if(this.volume!==null&&this.volume!==t.volume)throw Error('Import volume changed');if(t.branch!==undefined&&(typeof t.branch!=='string'||!t.branch||t.branch.length>255))throw Error('Invalid GitHub default branch');this.volume=t.volume;this.token=t;if(Number.isSafeInteger(t.repository_size_kib)&&t.repository_size_kib>=0)this.size=Math.max(this.size,t.repository_size_kib*1024+this.packBytes);return t;}
 async git(method,path,body,raw=false){const stage=method==='PUT'?'Uploading to GitHub':'Verifying GitHub bytes';this.report(stage);const request=async()=>{const t=await this.access();if(method==='PUT'){const delay=this.lastWrite+this.writeInterval-this.clock();if(delay>0)await this.pause(delay);this.lastWrite=this.clock();}return timedFetch(`https://api.github.com/repos/${encodeURIComponent(t.owner)}/${t.repo}/contents/${path}${method==='GET'&&t.branch?'?ref='+encodeURIComponent(t.branch):''}`,{method,cache:'no-store',credentials:'omit',redirect:'error',headers:{Authorization:'Bearer '+t.token,Accept:raw?'application/vnd.github.raw+json':'application/vnd.github+json','X-GitHub-Api-Version':'2026-03-10',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify({...body,...(t.branch?{branch:t.branch}:{})})}:{})});};return limited(async()=>{let r=await request();if(r.status===401){this.token=null;r=await request();}return r;},this.report,{pause:this.pause,clock:this.clock,stage});}
 async verified(path,bytes,digest){
  // Immutable content address: no preliminary GET for each new image. A retry
  // of a committed PUT returns conflict, then the same readback verifies it.
  const r=await this.git('PUT',path,{message:'Open Reader import '+digest.slice(0,12),content:base64(bytes)});
  if(r.status>=400&&resourceError(r.status,await r.clone().text().catch(()=>'')))throw new BatchTooLarge(`GitHub rejected batch size (HTTP ${r.status})`);
  if(![200,201,409,422].includes(r.status))throw Error(`GitHub upload HTTP ${r.status}`);
  let last;
  for(let i=0;i<4;i++){
   let existing=await this.git('GET',path,null,true);if(existing.status===404&&i<3){await this.pause(500*2**i);continue;}
   if(!existing.ok)throw Error(`GitHub readback HTTP ${existing.status}`);
   try{let actual=new Uint8Array(await existing.arrayBuffer());if(actual.length!==bytes.length||await sha256(actual)!==digest){if(/(?:application\/(?:[\w.+-]+\+)?json|text\/json)/i.test(existing.headers.get('Content-Type')||'')){let data;try{data=JSON.parse(new TextDecoder().decode(actual));}catch{}if(data?.type==='file'&&data.encoding==='base64'&&typeof data.content==='string'&&data.content.length<18*1024*1024)actual=Uint8Array.from(atob(data.content.replace(/\s/g,'')),c=>c.charCodeAt(0));}if(actual.length!==bytes.length)throw Error('GitHub image/index integrity mismatch. No publication performed.');if(await sha256(actual)!==digest){if(!path.startsWith('packs/')&&!path.startsWith('pages/'))throw Error('GitHub index integrity mismatch. No publication performed.');await restoreStorage(actual,digest);}}return await gitBlobId(actual);}
   catch(e){last=e;if(!transient(e)||i===3)throw e;await this.pause(500*2**i);}
  }throw last||Error('GitHub readback unavailable');
 }
 async uploadPack(group){
  const bytes=new Uint8Array(group.reduce((n,x)=>n+x.bytes.length,0));let offset=0;
  for(const item of group){bytes.set(item.bytes,offset);offset+=item.bytes.length;}
  const digest=await sha256(bytes);let packGit=await gitBlobId(bytes);this.report(`Uploading ${group.length} pages as one ${(bytes.length/1048576).toFixed(2)} MiB batch`);
  const path='packs/'+digest+'.bin';
  if(this.reusePacks.has(digest)){
   const response=await this.git('GET',path,null,true);if(!response.ok)throw Error('Existing packed batch readback HTTP '+response.status);
   let actual=new Uint8Array(await response.arrayBuffer());if(actual.length!==bytes.length||await sha256(actual)!==digest){let m;try{m=JSON.parse(new TextDecoder().decode(actual));if(m?.type==='file'&&m.encoding==='base64'&&typeof m.content==='string'&&m.content.length<18*1024*1024)actual=Uint8Array.from(atob(m.content.replace(/\s/g,'')),c=>c.charCodeAt(0));}catch{}if(actual.length!==bytes.length)throw Error('Existing pack integrity mismatch');await restoreStorage(actual,digest);}packGit=await gitBlobId(actual);
   this.reusePacks.delete(digest);
  }else packGit=await this.verified(path,await encodeStorage(bytes,digest),digest);
  offset=0;for(const {p,bytes:part} of group){Object.assign(p,{pack:digest,offset,packSize:bytes.length,packGit});offset+=part.length;}

 }
 async flushPack(){
  while(this.pack.length){
   let group=[],size=0;for(const item of this.pack){if(group.length&&size+item.bytes.length>this.packLimit)break;group.push(item);size+=item.bytes.length;}
   try{await this.uploadPack(group);}catch(e){if(!(e instanceof BatchTooLarge)||group.length===1)throw e;this.packLimit=Math.max(Math.max(...group.map(x=>x.bytes.length)),Math.floor(size/2));this.report(`Provider rejected ${size} byte batch; scaling down to ${this.packLimit} bytes`);continue;}
   this.pack.splice(0,group.length);this.packBytes-=size;
  }
 }
 shouldRegister(){return this.indexBytes>=Math.max(256,(this.indexLimit||INDEX_TARGET_BYTES)-1024);}
 async register(){
  if(!this.pending.size)return;await this.flushPack();
  while(this.pending.size){
   if(!this.registration){
    const batch=[];let size=256;
    // Full packs are atomic index units. Never divide a pack between indexes.
    const units=new Map();for(const p of this.pending.values()){const key=p.pack||p.sha;if(!units.has(key))units.set(key,[]);units.get(key).push(p);}
    for(const unit of units.values()){const n=unit.reduce((a,p)=>a+indexRecordBytes(p),0);if(batch.length&&size+n>(this.indexLimit||INDEX_TARGET_BYTES))break;batch.push(...unit);size+=n;}
    const bytes=encoder.encode(JSON.stringify({slug:this.slug,volume:this.volume,pages:batch}));this.registration={bytes,digest:await sha256(bytes),uploaded:false,batch,units:new Set(batch.map(p=>p.pack||p.sha)).size};
   }
   const r=this.registration;this.report(`Registering ${r.batch.length} verified pages`);
   try{if(!r.uploaded){await this.verified('indexes/'+r.digest+'.json',r.bytes,r.digest);r.uploaded=true;}await this.site('index',{volume:this.volume,index:r.digest});}
   catch(e){if(!(e instanceof BatchTooLarge)||r.units===1)throw e;this.indexLimit=Math.max(256,Math.floor(r.bytes.length/2));this.registration=null;this.report(`Scaling down metadata batch to ${this.indexLimit} bytes`);continue;}
   for(const p of r.batch)this.pending.delete(p.sha);this.registration=null;this.indexBytes=256+[...this.pending.values()].reduce((n,p)=>n+indexRecordBytes(p),0);
  }
 }
 async close(){if(this.token){const t=this.token;this.token=null;try{await timedFetch('https://api.github.com/installation/token',{method:'DELETE',credentials:'omit',headers:{Authorization:'Bearer '+t.token,Accept:'application/vnd.github+json'}},5000);}catch{/* short-lived token expires; never persist it */}}}
 async add(rendered){
  const bytes=new Uint8Array(await rendered.blob.arrayBuffer()),sha=await sha256(bytes);
  if(!bytes.length||bytes.length>12*1024*1024)throw Error('Image exceeds storage ceiling');
  if(this.known.has(sha))return this.known.get(sha);
  const format=rendered.format||'png';if(!['png','jpg'].includes(format))throw Error('Invalid page format');
  if(this.registration||this.shouldRegister())await this.register();
  const p={sha,width:rendered.width,height:rendered.height,size:bytes.length,format};
  const path='pages/'+sha+'.'+format, projected=bytes.length+indexRecordBytes(p)+256;
  if(projected>this.volumeLimit)throw Error('One page and its index exceed archive volume capacity');
  await this.access();
  let reuse=this.reuse.has(sha+'.'+format);
  if(!reuse&&this.size+projected>this.volumeLimit){
   await this.register();await this.close();this.batch='ch-'+crypto.randomUUID().replaceAll('-','');this.volume=null;this.size=0;this.reuse.clear();this.reusePacks.clear();await this.access();
   if(this.size+projected>this.volumeLimit)throw Error('New private volume does not have enough capacity');
  }
  if(reuse){const old=await this.git('GET',path,null,true);if(!old.ok)throw Error('Previously uploaded page unavailable (HTTP '+old.status+'). Existing draft retained.');let actual=new Uint8Array(await old.arrayBuffer());if(actual.length!==bytes.length||await sha256(actual)!==sha){let m;try{m=JSON.parse(new TextDecoder().decode(actual));if(m?.type==='file'&&m.encoding==='base64'&&typeof m.content==='string'&&m.content.length<18*1024*1024)actual=Uint8Array.from(atob(m.content.replace(/\s/g,'')),c=>c.charCodeAt(0));}catch{}if(actual.length!==bytes.length)throw Error('Previously uploaded page integrity mismatch');await restoreStorage(actual,sha);}}
  else if(this.pack.length&&(this.packBytes+bytes.length>this.packLimit)){await this.flushPack();}
  if(!reuse){this.pack.push({p,bytes});this.packBytes+=bytes.length;this.size+=projected;}
  this.pending.set(sha,p);this.indexBytes+=indexRecordBytes(p);this.known.set(sha,p);return p;
 }
}


