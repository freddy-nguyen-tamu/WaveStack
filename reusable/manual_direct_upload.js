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
/* OPEN_READER_SHARED_UPLOAD_QUOTA_V1: upgrade the existing origin-wide IDB record. */
// Local budgets leave room for other clients; these are not claims about account usage.
export const FREE_QUOTA=Object.freeze({writesMinute:60,writesHour:450,pointsMinute:600,requestsHour:4500,workerDay:90000,writeGapMs:1100,readGapMs:200,providerAttempts:6});
// Reopen a saturated rolling window only when it can support a useful burst.
// These are minimum available capacities, not new or increased quotas.
export const QUOTA_RECOVERY=Object.freeze({requestsHour:128,pointsMinute:80,writesHour:32,writesMinute:12});
let quotaDB, fallbackQuota={writes:[],until:0};
function quotaUpdate(fn){
 if(typeof indexedDB==='undefined')return Promise.resolve(fn(fallbackQuota));
 quotaDB??=new Promise((resolve,reject)=>{const r=indexedDB.open('open-reader-provider-quota-v1',1);r.onupgradeneeded=()=>r.result.createObjectStore('state');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);r.onblocked=()=>reject(Error('Shared quota database blocked'));});
 return quotaDB.then(db=>new Promise((resolve,reject)=>{const tx=db.transaction('state','readwrite'),s=tx.objectStore('state'),get=s.get('github');let result;get.onsuccess=()=>{try{const state=get.result||{writes:[],until:0};result=fn(state);s.put(state,'github');}catch(e){tx.abort();reject(e);}};tx.oncomplete=()=>resolve(result);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||Error('Quota transaction aborted'));}));
}
export function mergeNativeGitCooldown(until){return quotaUpdate(s=>{s.until=Math.max(s.until||0,until);});}
function quotaRoute(url,method,body){
 const u=new URL(url,globalThis.location?.href||'https://open-reader.invalid/'),p=u.pathname;
 if(u.origin==='https://api.github.com')return {cost:['GET','HEAD','OPTIONS'].includes(method)?0:1,provider:'github'};
 if(globalThis.location?.origin && u.origin!==globalThis.location.origin)return null;
 // Exact Worker-only endpoints: these handlers access static assets or D1,
 // not GitHub. Preserve the Worker daily budget and D1/provider deadlines.
 // Do not classify /overrides, /token or catalog scan/repair as local: those
 // really do contact GitHub. Unknown routes retain conservative accounting.
 if(method==='GET'&&['/api/manual-library','/api/encrypt/config','/api/encrypt/state','/api/comic-artwork'].includes(p))return {cost:0,provider:'worker',d1:p!=='/api/encrypt/config',localCatalog:true};
 if(method==='GET'&&/^\/api\/encrypt\/manifest\/[a-z0-9-]+$/.test(p))return {cost:0,provider:'worker',d1:false,localCatalog:true};
 if(method==='GET'&&/^\/api\/encrypt\/manual-plan\/import-[a-f0-9]{32}$/.test(p))return {cost:0,provider:'worker',d1:true,localCatalog:true};
 if(method==='POST'&&p==='/api/encrypt/state')return {cost:0,provider:'worker',d1:true,localCatalog:true};
 if(method==='POST'&&/^\/api\/manual-comics\/import-[a-f0-9]{32}\/catalog-check$/.test(p)){
  let operation;try{operation=JSON.parse(body).mode;}catch{};
  if(operation==='list')return {cost:0,provider:'worker',d1:true,localCatalog:true};
 }
 // Artwork is D1-backed for every supported operation, including mutations.
 if(/^\/api\/comic-artwork(?:\/|$)/.test(p))return {cost:0,provider:'worker',d1:true,localCatalog:true};
 if(!/^\/api\/(?:tan(?:\/|$)|tierlists(?:\/|$)|course-archives(?:\/|$)|tribute(?:\/|$)|manual-comics(?:\/|$)|comic-artwork(?:\/|$)|fable\/characters(?:\/|$)|arcade(?:\/|$)|encrypt(?:\/|$)|journey(?:\/|$))/.test(p))return null;
 const d1=/^\/api\/(?:manual-comics|arcade|fable|encrypt|journey)(?:\/|$)/.test(p);if(['GET','HEAD','OPTIONS'].includes(method))return {cost:0,provider:'worker',d1};
 // Reserve conservative costs for server-side metadata commits and provisioning.
 const cost=p==='/api/encrypt/token'?4:/\/token(?:\/|$)/.test(p)?(/\/tan\/|\/manual-comics\//.test(p)?7:1):p.startsWith('/api/tribute')?18:p.startsWith('/api/tierlists/')?Math.min(21,2+Math.ceil((typeof body==='string'?body.length:0)/(512*1024))):p.startsWith('/api/tan/')?4:p.startsWith('/api/course-archives')?2:d1?0:4;
 return {cost,provider:'worker',d1};
}
// Each admission is reserved atomically BEFORE the network call. Old write
// reservations survive the upgrade. Worker-side GitHub costs are estimates.
export function quotaDelay(state,cost,now,route={provider:'github'},detail=false){
 const b=FREE_QUOTA,minute=60000,hour=3600000,day=Math.floor(now/86400000);
 state.writes=(state.writes||[]).filter(t=>t>now-hour).sort((a,b)=>a-b);
 state.requests=(state.requests||state.writes.slice()).filter(t=>t>now-hour).sort((a,b)=>a-b);
 state.points=(state.points||state.writes.map(t=>[t,5])).filter(x=>x[0]>now-minute).sort((a,b)=>a[0]-b[0]);
 if(state.workerDay!==day){state.workerDay=day;state.workerRequests=0;}
 const github=route.provider==='github',worker=route.provider==='worker';
 // These four exact GET endpoints read only Worker configuration or D1.
 // A GitHub cooldown must not prevent opening the Encrypt route. Still
 // reserve a Worker request and honor Worker/D1 cooldowns and daily limits.
 if(route.localCatalog){
  let deadline=Math.max(state.workerUntil||0,route.d1?state.d1Until||0:0);
  if((state.workerRequests||0)>=b.workerDay)deadline=Math.max(deadline,(day+1)*86400000+5000);
  if(deadline>now)return detail?{wait:Math.ceil((deadline-now)/1000),pace:0}:Math.ceil((deadline-now)/1000);
  const pace=Math.max(0,(state.lastCatalogStart||0)+b.readGapMs-now);
  if(pace>0)return detail?{wait:0,pace}:Math.ceil(pace/1000);
  state.lastCatalogStart=now;state.workerRequests=(state.workerRequests||0)+1;return detail?{wait:0,pace:0}:0;
 }
 const count=github?1:Math.max(1,cost),points=github?(cost?5:1):Math.max(1,cost*5);
 let deadline=Math.max(state.until||0,worker?state.workerUntil||0:0,route.d1?state.d1Until||0:0);
 if(worker&&(state.workerRequests||0)>=b.workerDay)deadline=Math.max(deadline,(day+1)*86400000+5000);
 const recent=state.writes.filter(t=>t>now-minute);
 // Persist hysteresis in the existing IDB ledger. A reload or a smaller
 // request must not bypass an already active recovery threshold.
 state.recovery??={};
 const windows=[
  ['requestsHour',state.requests.map(t=>[t,1]),count,b.requestsHour,hour],
  ['pointsMinute',state.points,points,b.pointsMinute,minute],
  ['writesHour',state.writes.map(t=>[t,1]),cost,b.writesHour,hour],
  ['writesMinute',recent.map(t=>[t,1]),cost,b.writesMinute,minute],
 ];
 // When recovering, require headroom in every applicable rolling window,
 // not only the first exhausted one. Otherwise a nearly full second window
 // could stop the very next request. Write-only limits remain independent
 // for read-only requests.
 const applicable=windows.filter(([,events,additional,limit])=>additional>0||events.reduce((sum,x)=>sum+x[1],0)>limit);
 const usage=new Map(applicable.map(([key,events])=>[key,events.reduce((sum,x)=>sum+x[1],0)]));
 if(applicable.some(([key,,additional,limit])=>usage.get(key)+additional>limit||state.recovery[key])){
  for(const [key,,additional,limit] of applicable){
   if(additional>limit)throw Error('Single operation exceeds local quota: '+key);
   state.recovery[key]=true;
  }
 }
 const reasons=[],ready=[];
 if(deadline>now)reasons.push('saved provider/daily deadline');
 for(const [key,events,additional,limit,window] of applicable){
  const used=usage.get(key);
  if(!state.recovery[key])continue;
  const available=Math.min(limit,Math.max(additional*2,QUOTA_RECOVERY[key]));
  let excess=used+available-limit;
  if(excess<=0){ready.push(key);continue;}
  for(const [t,n] of events){excess-=n;if(excess<=0){deadline=Math.max(deadline,t+window);break;}}
  reasons.push(`${key}: waiting for ${available} available`);
 }
 if(deadline>now)return detail?{wait:Math.ceil((deadline-now)/1000),pace:0,reason:reasons.join('; ')}:Math.ceil((deadline-now)/1000);
 let pace=0;if(cost&&Number.isFinite(state.lastWrite))pace=Math.max(pace,state.lastWrite+b.writeGapMs-now);
 if(Number.isFinite(state.lastStart))pace=Math.max(pace,state.lastStart+b.readGapMs-now);
 if(pace>0)return detail?{wait:0,pace}:Math.ceil(pace/1000);
 for(const key of ready)delete state.recovery[key];
 for(let i=0;i<cost;i++)state.writes.push(now);
 for(let i=0;i<count;i++)state.requests.push(now);
 state.points.push([now,points]);state.lastStart=now;if(cost)state.lastWrite=now;if(worker)state.workerRequests=(state.workerRequests||0)+1;return detail?{wait:0,pace:0}:0;
}
let localRequestTail=Promise.resolve(),catalogRequestTail=Promise.resolve();
function serializeQuota(fn,signal,catalog=false){
 // Web Locks serializes participating tabs and service workers on this origin.
 // IDB admissions remain atomic when Web Locks is unavailable.
 if(globalThis.navigator?.locks?.request)return navigator.locks.request(catalog?'open-reader-local-catalog-v1':'open-reader-provider-request-v1',signal?{signal}:{},fn);
 const turn=(catalog?catalogRequestTail:localRequestTail).then(fn);if(catalog)catalogRequestTail=turn.catch(()=>{});else localRequestTail=turn.catch(()=>{});return turn;
}
function localCooldown(wait,reason='saved provider/daily deadline'){return new Response(JSON.stringify({error:'Shared quota cooldown; verified work retained',reason}),{status:429,headers:{'Retry-After':String(wait),'X-OR-Cooldown-Source':'local shared quota','X-OR-Cooldown-Reason':reason,'Content-Type':'application/json'}});}
export async function quotaFetch(url,options={},ms=120000,{pause=sleep}={}){
 const method=(options.method||url?.method||'GET').toUpperCase(),route=quotaRoute(typeof url==='string'?url:url.url||String(url),method,options.body);
 if(!route)return fetch(url,{...options,signal:options.signal||AbortSignal.timeout(ms)});
 return serializeQuota(async()=>{
 for(;;){if(options.signal?.aborted)throw options.signal.reason;
  const gate=await quotaUpdate(s=>quotaDelay(s,route.cost,Date.now(),route,true));
  if(gate.wait)return localCooldown(gate.wait,gate.reason);if(!gate.pace)break;await pause(gate.pace);
 }
 if(options.signal?.aborted)throw options.signal.reason;
 const r=await fetch(url,{...options,signal:options.signal||AbortSignal.timeout(ms)});
 const now=Date.now(),remaining=r.headers.get('X-RateLimit-Remaining');
 // The actual header overrides any local estimate, even on a successful response.
 if(route.provider==='github'&&remaining!==null&&/^\d+$/.test(remaining)&&Number(remaining)<=25){const reset=Number(r.headers.get('X-RateLimit-Reset'))*1000;await quotaUpdate(s=>{s.until=Math.max(s.until||0,Number.isFinite(reset)&&reset>now?reset+5000:now+60000);});}
 if(r.status<400){await quotaUpdate(s=>{const k=route.provider==='github'?'until':'workerUntil';if((s[k]||0)<=now&&s.strikes)s.strikes[k]=0;});return r;}
 const text=await r.clone().text().catch(()=>''),daily=dailyQuota(text),limited=r.status===429||/error(?: code)?[\s:"']*1015\b/i.test(text)||r.status===403&&(r.headers.has('Retry-After')||remaining==='0'||/secondary rate limit|abuse detection|rate limit exceeded/i.test(text));
 if(!limited&&!daily)return r;
 const key=daily?(route.d1&&/D1|rows read|rows written/i.test(text)?'d1Until':'workerUntil'):route.provider==='github'||(!route.localCatalog&&/github|secondary rate limit|abuse detection/i.test(text))?'until':'workerUntil';
 const result=await quotaUpdate(s=>{s.strikes??={};const n=(s.strikes[key]||0)+1;s.strikes[key]=n;
  const seconds=Math.max(waitSeconds(r,n-1,now),Math.min(3600,60*2**Math.min(n-1,6)),daily?Math.ceil((86400000-now%86400000)/1000)+5:0);
  s[key]=Math.max(s[key]||0,now+seconds*1000);return {n,seconds:Math.ceil((s[key]-now)/1000)};});
 if(!daily&&result.n>=FREE_QUOTA.providerAttempts){await r.body?.cancel().catch(()=>{});const e=Error('Repeated provider throttling: safely stopped; cooldown retained until '+new Date(now+result.seconds*1000).toISOString()+'; resume after cooldown');e.name='ProviderCooldownStop';throw e;}
 const headers=new Headers(r.headers);headers.set('Retry-After',String(result.seconds));headers.set('X-OR-Cooldown-Source',daily?'provider daily quota':'provider HTTP '+r.status);return new Response(r.body,{status:429,headers});
 },options.signal,route.localCatalog);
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
  const source=r.headers.get('X-OR-Cooldown-Source')||('provider HTTP '+r.status);const local=source==='local shared quota';if(!local&&n>=maxCooldowns)return r;
  const reason=r.headers.get('X-OR-Cooldown-Reason');
  const seconds=Math.max(waitSeconds(r,local?0:n++,clock()),daily?Math.ceil((86400000-clock()%86400000)/1000)+5:0),until=clock()+seconds*1000;network=0;
  while(clock()<until){if(stopped())throw Error('Stopped');report(`${stage} · ${source}${reason?' · '+reason:''} · cooldown ${Math.ceil((until-clock())/1000)}s · retry ${n} at ${new Date(until).toLocaleTimeString()}`);await pause(Math.min(1000,until-clock()));}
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
