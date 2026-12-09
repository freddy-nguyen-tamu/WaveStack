import {retryAuthorization,retryableAuditError,metadataCache,auditReadWaves} from './history.mjs';
import {GitArchive,safePlan,nativePlan,auditRepository,repositorySnapshot,previouslyCleanSummary,auditTree,summarizeRepository,AUDIT_LIMITS,indexedTree,migrateBatchCheckpoint,receiptKey,receiptMatches,assertSnapshotArchive,sizeSaveBatch} from './git.mjs';
import {digest} from './codec.mjs';
import {sampleOrdered,readerSamples,snapshotEvidence,verifyReaderPage} from './diagnostics.mjs';
import {quotaFetch,limited,FREE_QUOTA,mergeNativeGitCooldown,resourceError,dailyQuota} from '../manual-direct-upload.js';
const $=s=>document.querySelector(s),grid=$('#grid'),save=$('#save'),verify=$('#verify'),cancel=$('#cancel'),audit=$('#audit'),progress=$('#progress');
const visibleSelections=new Map();
const te=new TextEncoder();let comics=[],artwork=new Map(),states=new Map(),desired=new Map(),dirty=new Set(),owner='',busy=false,stopped=false;
// Only credential acquisition may be retried after an ambiguous POST failure.
// A token is short-lived and repository-scoped; minting it again does not
// replay a Git push, catalog repair, or state mutation. Each attempt goes
// through the same persisted shared quota gate, including Retry-After waits.
function retryableScopedAuthorization(e){
 const message=String(e?.message||e||'');
 if(Number(e?.status)===429||resourceError(Number(e?.status),message)||dailyQuota(message))return false;
 if(/not configured|not initialized|permission denied|not installed|access denied|forbidden|not found|identity mismatch|repository size unavailable|different repository identity|invalid (?:installation token|override|archive|authorization|repository)|not in (?:published|verified)|did not confirm|refusing|unexpected|check GitHub App installation access/i.test(message)&&!/lookup HTTP (?:408|425|500|502|503|504|520|521|522|523|524)\b/i.test(message))return false;
 return retryableAuditError(e);
}
async function site(url,body){
 const method=body?'POST':'GET',isToken=method==='POST'&&url==='/api/encrypt/token',shouldStop=()=>busy&&stopped;
 const report=message=>{logActivity(message,'site-quota');if(busy)status(message);};
 const request=async()=>{
  if(shouldStop())throw Error('Stopped');
  const t=Date.now();logActivity(`${method} ${url} started`);
  try{
   const response=await limited(()=>{if(shouldStop())throw Error('Stopped');return quotaFetch(url,{credentials:'same-origin',cache:'no-store',...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});},report,{stage:'Open Reader '+method,retryServer:!body,stopped:shouldStop});
   logActivity(`${method} ${url} → HTTP ${response.status} (${((Date.now()-t)/1000).toFixed(1)}s)`);
   if(shouldStop())throw Error('Stopped');return response;
  }catch(e){logActivity(`${method} ${url} failed: ${e.name}`);throw e;}
 };
 const response=isToken?await retryAuthorization(request,{pause:ms=>new Promise(r=>setTimeout(r,ms)),report,stopped:shouldStop,attempts:6,retryable:retryableScopedAuthorization}):await request();
 if(!response.ok){let detail;try{detail=(await response.json()).error}catch{}throw Error(detail||'Open Reader HTTP '+response.status);}
 return response.json();
}
// One in-page progress surface; no notifications per countdown tick. Log
// event boundaries, not repeated heartbeat text. Never log tokens or bodies.
const activity=[],activityLast=new Map(),activityLimit=20000;let activityDropped=0,activityPaint=0,paintedCount=0,paintedDropped=-1;
const cleanLog=s=>String(s??'').replace(/(?:github_pat_|gh[opusr]_)[A-Za-z0-9_]+/g,'[redacted]').replace(/Bearer\s+[A-Za-z0-9_.-]+/gi,'Bearer [redacted]');
function paintActivity(){activityPaint=0;const el=$('#activity-lines');if(!$('#activity-dialog').open)return;const follow=$('#activity-follow').checked,top=el.scrollTop;if(paintedDropped!==activityDropped||paintedCount>activity.length){el.textContent=(activityDropped?`[${activityDropped} older entries omitted]\n`:'')+activity.join('\n');}else if(activity.length>paintedCount){el.append(document.createTextNode((paintedCount?'\n':'')+activity.slice(paintedCount).join('\n')));}paintedCount=activity.length;paintedDropped=activityDropped;el.scrollTop=follow?el.scrollHeight:top;}
function paintInline(){const el=$('#inline-activity');if(!el)return;const atBottom=el.scrollHeight-el.scrollTop-el.clientHeight<30;el.textContent=activity.slice(-300).join('\n');if(atBottom)el.scrollTop=el.scrollHeight;}
let inlineTimer=0;
function queueInline(){if(!inlineTimer)inlineTimer=setTimeout(()=>{inlineTimer=0;paintInline();},150);}
function logActivity(text,key=''){text=cleanLog(text);if(key){const normalized=text.replace(/cooldown \d+s/g,'cooldown').replace(/retry in \d+s/g,'retry in …').replace(/\(\d+s\)/g,'');if(activityLast.get(key)===normalized)return;activityLast.set(key,normalized);}activity.push(new Date().toLocaleTimeString()+'  '+text);if(activity.length>activityLimit){activity.shift();activityDropped++;}if($('#activity-dialog').open&&!activityPaint)activityPaint=setTimeout(paintActivity,150);queueInline();}
const logText=()=> (activityDropped?`[${activityDropped} older entries omitted]\n`:'')+activity.join('\n');
$('#activity-open').onclick=()=>{$('#activity-dialog').showModal();paintActivity();};$('#activity-close').onclick=()=>$('#activity-dialog').close();$('#activity-copy').onclick=async()=>{try{await navigator.clipboard.writeText(logText());}catch(e){logActivity('Clipboard unavailable; use Download log');}};$('#activity-export').onclick=()=>{const url=URL.createObjectURL(new Blob([logText()],{type:'text/plain'})),a=document.createElement('a');a.href=url;a.download='open-reader-activity.txt';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
function status(s,detail=''){const a=$('#status'),b=$('#detail');if(a.textContent!==s)a.textContent=s;if(b.textContent!==detail)b.textContent=detail;$('#activity-current').textContent=s+(detail?'\n'+detail:'');paintOverall();}
let currentWork=null;
function paintOverall(){const el=$('#overall-progress-label');if(!el)return;el.hidden=progress.hidden;el.textContent=progress.hasAttribute('value')?`Overall · ${progress.value.toLocaleString()} / ${progress.max.toLocaleString()} ${currentWork?.mode==='audit'?'repository checks settled or reused':'files fully verified (mapped so far)'}`:'Overall · preparing work (total not yet known)';}
function beginWork(repo,total,mode='save'){currentWork={repo,total,processed:0,checkpoint:0,mode};const box=$('#current-work');box.hidden=false;paintWork('Preparing repository');}
function paintWork(stage,indeterminate=false){if(!currentWork?.repo)return;const {repo,total,processed,checkpoint}=currentWork;const bar=$('#current-progress');bar.max=Math.max(1,total);if(indeterminate)bar.removeAttribute('value');else bar.value=processed;$('#current-progress-label').textContent=`${repo} · ${stage} · ${processed.toLocaleString()} / ${total.toLocaleString()} files processed`;$('#checkpoint-progress').textContent=`Verified remote checkpoint: ${checkpoint.toLocaleString()} / ${total.toLocaleString()} files · overall bar advances after verified remote batches`;}
function browserProgress(event){if(!currentWork||event.repo!==currentWork.repo)return;const {stage,processed,checkpoint,path}=event;if(Number.isInteger(processed))currentWork.processed=Math.min(currentWork.total,Math.max(currentWork.processed,processed));if(Number.isInteger(checkpoint))currentWork.checkpoint=Math.min(currentWork.total,Math.max(currentWork.checkpoint,checkpoint));paintWork(stage+(path?' · '+path:''));logActivity(`${event.repo} · ${stage}${path?' · '+path:''} · ${currentWork.processed}/${currentWork.total} processed · ${currentWork.checkpoint} verified`);}

// Separate durable evidence from the audit's current-findings table. A receipt
// is not independent verification. Never persist credentials or request bodies.
const changes=[];let changeStorageError=false;
const changeKey=()=>`or-diagnostic-changes-v1:${owner}`;
function loadChanges(){try{const old=JSON.parse(localStorage.getItem(changeKey())||'[]');if(Array.isArray(old))changes.splice(0,changes.length,...old.slice(-500));}catch{changeStorageError=true;}}
function addChange(item){changes.push({time:new Date().toISOString(),...item});if(changes.length>500)changes.shift();try{localStorage.setItem(changeKey(),JSON.stringify(changes));}catch{changeStorageError=true;}if($('#changes-dialog').open)paintChanges();}
function downloadJSON(name,data){const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function paintChanges(){$('#changes-lines').textContent=changes.length?changes.slice().reverse().map(x=>`${x.time} | ${x.repo||'—'} | ${x.operation} | ${x.state}\n${x.reason||''}${x.before?'\nBefore: '+JSON.stringify(x.before):''}${x.after?'\nAfter: '+JSON.stringify(x.after):''}${x.error?'\nError: '+x.error:''}`).join('\n\n'):'No operation evidence recorded since this patch was installed.';$('#changes-note').textContent=changeStorageError?'Browser storage unavailable; export evidence before closing.':'Last 500 events in this browser. Earlier operations are not reconstructed from a current clean report.';}
$('#changes-open').onclick=()=>{paintChanges();$('#changes-dialog').showModal();};$('#changes-close').onclick=()=>$('#changes-dialog').close();$('#changes-export').onclick=()=>downloadJSON('open-reader-change-evidence.json',{owner,events:changes,storageWarning:changeStorageError});
let liveReport=null;
$('#live-open').onclick=()=>{const q=$('#search').value.trim().toLowerCase(),sel=$('#live-comic');sel.replaceChildren();for(const c of comics){const o=document.createElement('option');o.value=c.slug;o.textContent=c.title;sel.append(o);}const matching=comics.filter(c=>(c.title+' '+c.slug).toLowerCase().includes(q));if(q&&matching.length===1)sel.value=matching[0].slug;$('#live-dialog').showModal();};
$('#live-close').onclick=()=>$('#live-dialog').close();$('#live-export').onclick=()=>{if(liveReport)downloadJSON('open-reader-live-verification.json',liveReport);};
async function liveVerification(){
 if(busy)return;const c=comics.find(x=>x.slug===$('#live-comic').value);if(!c)return;busy=true;stopped=false;render();$('#live-start').disabled=true;$('#live-export').disabled=true;
 const report={started:new Date().toISOString(),comic:c.slug,scope:'Sampled live reader image integrity and scoped GitHub metadata; no archive writes; not a full audit',reader:[],repositories:[],errors:[]};liveReport=report;
 const paint=()=>{$('#live-lines').textContent=JSON.stringify(report,null,2);};paint();
 const get=async url=>{const r=await quotaFetch(url,{credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(45000)});if(!r.ok)throw Error('HTTP '+r.status+(r.headers.get('Retry-After')?' · retry-after '+r.headers.get('Retry-After'):''));return r.json();};
 const acquire=async repo=>{const r=await quotaFetch('/api/encrypt/token',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({slug:c.slug,repo,write:false}),signal:AbortSignal.timeout(45000)});if(!r.ok)throw Error('Read authorization HTTP '+r.status+(r.headers.get('Retry-After')?' · retry-after '+r.headers.get('Retry-After'):''));return r.json();};
 const git=new GitArchive(owner,acquire,{fetcher:quotaFetch,stopped:()=>stopped,maxReadCooldowns:0});
 try{
  const manifest=await get('/comics/'+encodeURIComponent(c.slug)+'/manifest.json');const {total,samples}=readerSamples(manifest,6);report.totalReaderPages=total;report.sampledReaderPages=samples.length;paint();if(!samples.length)throw Error('No reader pages available to sample');
  for(const sample of samples){if(stopped)break;const item={chapter:sample.chapter,page:sample.page};try{Object.assign(item,await verifyReaderPage(sample,{origin:location.origin,fetcher:quotaFetch,digest}),{state:'verified'});}catch(e){item.state='failed';item.error=cleanLog(e.message);}report.reader.push(item);paint();}
  if(!stopped){const files=await plan(c);const repos=[...new Set(files.map(f=>f.repo))];report.totalRepositories=repos.length;const chosen=sampleOrdered(repos,3);report.sampledRepositories=chosen.length;for(const repo of chosen){if(stopped)break;const item={repo};try{const snap=await repositorySnapshot(git,repo);const commit=await (await git.request(git.url(repo,'/git/commits/'+snap.head))).json();if(commit.sha!==snap.head||commit.tree?.sha!==snap.tree)throw Error('Current commit identity mismatch');Object.assign(item,{...snap,commitMessage:cleanLog(String(commit.message||'').slice(0,1000)),parents:commit.parents?.length??null,state:'metadata verified'});}catch(e){item.state='failed';item.error=cleanLog(e.message);}report.repositories.push(item);paint();}}
 }catch(e){report.errors.push(cleanLog(e.message));}finally{git.clearCredentials();report.finished=new Date().toISOString();report.outcome=stopped?'stopped':report.errors.length||report.reader.some(x=>x.state!=='verified')||report.repositories.some(x=>x.state!=='metadata verified')||!report.reader.length||!report.repositories.length?'incomplete or failed':'sampled checks passed';paint();$('#live-export').disabled=false;$('#live-start').disabled=false;busy=false;render();}
}
$('#live-start').onclick=()=>liveVerification().catch(e=>status('Live verification failed',e.message));

function matchingComics(){const q=$('#search').value.trim().toLowerCase();return q?comics.filter(c=>(c.title+' '+c.slug).toLowerCase().includes(q)):[];}
function needsCheck(slug){return !desired.get(slug)||(states.get(slug)?.status==='mixed'&&!dirty.has(slug));}
function checkAllComics(){
 if(busy||!owner)return;
 for(const c of comics){
  if(!needsCheck(c.slug))continue;
  desired.set(c.slug,true);dirty.add(c.slug);
  const view=visibleSelections.get(c.slug);
  if(view){view.box.checked=true;view.box.indeterminate=false;view.label.classList.add('selected');view.meta.textContent=`${c.chapters} chapters · ${stateText(c.slug)}`;}
 }
 buttons();
}
function buttons(){$('#check-all').disabled=busy||!owner||!comics.some(c=>needsCheck(c.slug));$('#verify-matches').disabled=busy||!owner||!matchingComics().length;$('#live-open').disabled=busy||!owner||!comics.length;save.disabled=busy||!owner||!dirty.size;verify.disabled=busy||!owner||!comics.length;audit.disabled=busy||!owner||!comics.length;$('#resume-audit').disabled=busy||!owner||!comics.length;cancel.disabled=!busy;}
function stateText(slug){const s=states.get(slug);return dirty.has(slug)?'Unsaved · '+(desired.get(slug)?'encode':'restore'):!s?(desired.get(slug)?'Encoded at upload · not reverified':'Not yet verified'):s.status==='pending'?'Interrupted · '+(s.desired?'encode':'restore'):s.status==='mixed'?'Mixed storage · verify/choose':s.desired?'Encoded · last verified':'Original · last verified';}
function render(){const q=$('#search').value.trim().toLowerCase();grid.replaceChildren();visibleSelections.clear();for(const c of comics.filter(c=>(c.title+' '+c.slug).toLowerCase().includes(q))){const label=document.createElement('label');label.className='comic'+(desired.get(c.slug)?' selected':'');const cover=document.createElement('img');cover.alt='';cover.loading='lazy';cover.decoding='async';cover.hidden=true;const rev=artwork.get(c.slug);if(rev){cover.hidden=false;cover.onload=()=>{cover.hidden=false;label.classList.add('has-art');};cover.onerror=()=>{cover.hidden=true;label.classList.remove('has-art');};cover.src='/api/comic-artwork/'+encodeURIComponent(c.slug)+'?v='+encodeURIComponent(rev);}const shade=document.createElement('span');shade.className='shade';shade.setAttribute('aria-hidden','true');const box=document.createElement('input');box.type='checkbox';box.className='selection';box.setAttribute('aria-label','Encode '+c.title);box.checked=!!desired.get(c.slug);box.indeterminate=states.get(c.slug)?.status==='mixed'&&!dirty.has(c.slug);box.disabled=busy;const info=document.createElement('div');info.className='cover-label';const title=document.createElement('b');title.textContent=c.title;const meta=document.createElement('small');meta.textContent=`${c.chapters} chapters · ${stateText(c.slug)}`;info.append(title,meta);label.append(cover,shade,box,info);box.onchange=()=>{desired.set(c.slug,box.checked);dirty.add(c.slug);label.classList.toggle('selected',box.checked);meta.textContent=`${c.chapters} chapters · ${stateText(c.slug)}`;buttons();};visibleSelections.set(c.slug,{box,label,meta});grid.append(label);}buttons();}
// Catalog reads are deliberately single-attempt. Migration retries remain
// unchanged; a provider cooldown must be displayed, not hide the UI.
async function startupRead(url){
 const controller=new AbortController();let timer;
 const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject(Error('Catalog request timed out: '+url));},15000);});
 try{return await Promise.race([deadline,(async()=>{
  logActivity('GET '+url+' started');
  const response=await quotaFetch(url,{credentials:'same-origin',cache:'no-store',signal:controller.signal});
  logActivity('GET '+url+' → HTTP '+response.status);
  if(!response.ok){const retry=response.headers.get('Retry-After');throw Error(url+' HTTP '+response.status+(retry?' · retry after '+retry+' seconds':'')+'. Existing selections and progress are retained.');}
  return await response.json();
 })()]);}finally{clearTimeout(timer);}
}
async function init(){const [native,manual,configuration,stored]=await Promise.all([startupRead('/library.json'),startupRead('/api/manual-library'),startupRead('/api/encrypt/config'),startupRead('/api/encrypt/state')]);owner=configuration.owner;loadChanges();const merged=new Map((native.comics||[]).map(c=>[c.slug,c]));for(const c of manual.comics||[])if(!merged.has(c.slug))merged.set(c.slug,c);comics=[...merged.values()];for(const c of comics)if(c.storage_default===true)desired.set(c.slug,true);for(const s of stored.states||[]){states.set(s.slug,s);desired.set(s.slug,!!s.desired);if(s.status==='pending')dirty.add(s.slug);}restoreNativeQueue();render();status(`${comics.length} comics loaded.`,dirty.size?'Interrupted jobs can resume by pressing Save.':'');startupRead('/api/comic-artwork').then(x=>{artwork=new Map((x.covers||[]).map(c=>[c.slug,c.revision]));render();}).catch(()=>{});}
async function verifyImportCatalog(c){
 if(!/^import-[a-f0-9]{32}$/.test(c.slug))return;
 const url='/api/manual-comics/'+c.slug+'/catalog-check';
 const call=async body=>{if(stopped)throw Error('Stopped');const response=await limited(()=>quotaFetch(url,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),t=>{logActivity(t);status(t);},{stage:'Checking import catalog',retryServer:false,stopped:()=>stopped});const result=await response.json().catch(()=>({}));if(!response.ok){const e=Error(result.error||'Catalog check HTTP '+response.status);e.status=response.status;throw e;}return result;};
 const {repos}=await call({mode:'list'});
 for(const repo of repos){logActivity(repo+': Checking catalog locations');const {missing}=await call({mode:'scan',repo});
  for(let i=0,limit=4;i<missing.length;){if(stopped)throw Error('Stopped');const sources=missing.slice(i,i+limit),msg=`${repo}: Checking stale catalog objects ${i+1}–${i+sources.length}/${missing.length}`;logActivity(msg);status(msg);let results;try{({results}=await call({mode:'repair-batch',repo,sources}));}catch(e){if(e.status===413&&sources.length>1){limit=Math.max(1,Math.floor(sources.length/2));logActivity('Worker resource limit; retrying smaller catalog batch');continue;}throw e;}if(!Array.isArray(results)||!results.length||results.length>sources.length||results.some((r,j)=>r.source!==sources[j]||!['repaired','present','already mapped'].includes(r.state)))throw Error('Unexpected catalog repair response');for(const result of results){if(result.state==='repaired'){logActivity(`${result.from} → ${result.repo}: ${result.pages} verified page location(s) repaired`);addChange({comic:c.slug,repo:result.repo,operation:'catalog location repair',state:'verified',reason:`${result.pages} page location(s) verified by checksum`,before:result.from,after:result.repo,source:result.source,pages:result.pages});}}i+=results.length;status(`${repo}: ${i}/${missing.length} catalog objects checked`);}
 }
}
async function plan(c,requireStreaming=false){const slug=c.slug;if(/^import-[a-f0-9]{32}$/.test(slug))return safePlan(slug,(await site('/api/encrypt/manual-plan/'+slug)).files);const [manifest,overrides]=await Promise.all([site('/api/encrypt/manifest/'+slug),site('/api/encrypt/overrides/'+slug)]);if(requireStreaming&&manifest.chapters.some(ch=>ch.images.some(im=>!im.placeholder&&!im.github||!im.placeholder&&!String(im.url||'').startsWith('/api/github-image/'))))throw Error('Comic must use the GitHub streaming reader before conversion');return nativePlan(slug,manifest,overrides.files);}
async function record(c,flag,state,fingerprint){const value={slug:c.slug,desired:flag,status:state,fingerprint};await site('/api/encrypt/state',value);states.set(c.slug,{...value,desired:flag?1:0});}
function historyAdvisory(s){return /^(Obsolete reachable blobs|Multiple archive commits|History repair requires|Accumulated reachable history exceeds |Historical blob at or above |GitHub reported repository size exceeds )/.test(s);}
async function run(mode){if(busy)return;const resumeOnly=mode==='resume',matchesOnly=mode==='verify-matches';if(resumeOnly)mode='audit';if(matchesOnly)mode='verify';const selected=matchesOnly?matchingComics():comics.filter(c=>mode==='verify'||mode==='audit'||dirty.has(c.slug));if(!selected.length)return;busy=true;stopped=false;currentWork=mode==='audit'?{mode:'audit'}:null;$('#current-work').hidden=true;activityLast.clear();logActivity('Starting '+mode);progress.hidden=false;progress.removeAttribute('value');render();let complete=0,total=0,failures=[];$('#audit-results').hidden=true;
 let activeSlug='',auditAuthFailed=false;const warnings=[];let phaseReport=(repo,text)=>{logActivity((repo?repo+': ':'')+text,repo||'global');status(text);if(currentWork?.repo===repo)paintWork(text);};
 const shouldStop=()=>stopped||auditAuthFailed;
 const auditScopes=new Map();
 let auditHeartbeat=null;
 // Independent reads only. Limit start rate as well as concurrency; retain
 // the existing shared quota gate, credential renewal and cooldowns.
 let readGate=Promise.resolve(),nextRead=0;
 const auditFetch=async(url,options)=>{
  if(mode==='audit'){const turn=readGate.then(async()=>{if(shouldStop())throw Error('Stopped');const delay=nextRead-Date.now();if(delay>0)await new Promise(r=>setTimeout(r,delay));if(shouldStop())throw Error('Stopped');nextRead=Date.now()+200;});readGate=turn.catch(()=>{});await turn;}
  const u=new URL(url,location.href),label=u.hostname==='api.github.com'?u.pathname.replace(/^\/repos\/[^/]+\//,''):u.pathname;const method=options?.method||'GET';const started=Date.now();logActivity(`${method} ${label} started`);
  try{const r=await quotaFetch(url,options);const source=r.headers.get('X-OR-Cooldown-Source'),after=r.headers.get('Retry-After'),remain=r.headers.get('X-RateLimit-Remaining');logActivity(`${method} ${label} → HTTP ${r.status} (${((Date.now()-started)/1000).toFixed(1)}s)${source?' · '+source:''}${after?' · retry-after '+after:''}${remain!==null?' · quota remaining '+remain:''}`);return r;}catch(e){if(e.name==='ProviderCooldownStop'){stopped=true;auditAuthFailed=true;}logActivity(`${method} ${label} failed after ${((Date.now()-started)/1000).toFixed(1)}s: ${e.name}: ${e.message}`);throw e;}
 };
 const acquire=async repo=>{phaseReport(repo,'Requesting repository-scoped GitHub App authorization');const response=await retryAuthorization(()=>limited(()=>{if(shouldStop())throw Error('Stopped');return auditFetch('/api/encrypt/token',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({slug:auditScopes.get(repo)||activeSlug,repo,write:mode==='save'})});},s=>phaseReport(repo,s),{stage:'Authorizing existing GitHub App',retryServer:false,stopped:shouldStop,maxCooldowns:mode==='audit'?6:Infinity,pause:async ms=>{if(shouldStop())throw Error('Stopped');await new Promise(r=>setTimeout(r,ms));}}),{pause:ms=>new Promise(r=>setTimeout(r,ms)),report:s=>phaseReport(repo,s),stopped:shouldStop,attempts:mode==='audit'?3:6});if(!response.ok){const e=Error((await response.json().catch(()=>({}))).error||'GitHub App authorization HTTP '+response.status);e.status=response.status;e.authFailure=true;throw e;}phaseReport(repo,'GitHub App authorization succeeded');return response.json();};
 const git=new GitArchive(owner,acquire,{report:(s,repo)=>phaseReport(repo,s),stopped:shouldStop,fetcher:auditFetch,maxReadCooldowns:mode==='audit'?6:Infinity});
 try{
  const jobs=[];for(const c of selected){if(stopped)break;if(mode==='save'){jobs.push({c});continue;}try{status('Preparing '+c.title,`${jobs.length+failures.length} / ${selected.length} comics mapped`);if(mode==='verify'||mode==='save')await verifyImportCatalog(c);const files=await plan(c,mode==='save');if(!files.length)throw Error('No indexed source files');const fingerprint=mode==='audit'?'':await digest(te.encode(JSON.stringify(files)));jobs.push({c,files,fingerprint});total+=files.length;}catch(e){failures.push(c.title+': '+e.message);}}
  if(mode==='audit'){
   const repositories=new Map();for(const {c,files} of jobs)for(const f of files){let r=repositories.get(f.repo);if(!r){r={slug:c.slug,paths:new Set()};repositories.set(f.repo,r);}r.paths.add(f.path);}
   for(const [repo,r] of repositories)auditScopes.set(repo,r.slug);
   total=repositories.size;progress.max=Math.max(1,total);progress.value=0;paintOverall();const results=[];let attempted=0;
   const objects=metadataCache(owner),summaries=metadataCache(owner+':summary-v4');
   const cache={async get(repo){try{const saved=JSON.parse(localStorage.getItem('or-history-v4:'+owner+':'+repo)||'null');if(saved)return saved;}catch{}return summaries.get(repo);},async set(repo,value){try{localStorage.setItem('or-history-v4:'+owner+':'+repo,JSON.stringify(value));return;}catch{}await summaries.set(repo,value);}};
   // Keep independent readers busy even if one repository has a long history.
   // Finish the read wave before any write, and audit newly allocated volumes
   // in the next wave. Progress counts settled metadata checks, not estimates.
   const seen=new Set(),active=new Map();let fatal=false,scanned=0,previouslyClean=0;
   // Resume is not a fresh certification: skip only previously clean cached
   // entries with the same index fingerprint; all remaining entries are checked
   // against fresh refs before any existing repair workflow is invoked.
   if(resumeOnly){const legacy=metadataCache(owner+':summary-v3');for(const [repo,r] of repositories){let prior=await cache.get(repo);if(!prior){try{prior=JSON.parse(localStorage.getItem('or-history-v2:'+owner+':'+repo)||'null')}catch{}if(!prior)prior=await legacy.get(repo);}
    const previous=await previouslyCleanSummary(repo,r.paths,prior);if(!previous)continue;
    seen.add(repo);previouslyClean++;results.push(previous);
   }scanned=previouslyClean;progress.value=scanned;paintOverall();logActivity(`Resume: ${previouslyClean} previously clean repositories skipped; not newly verified`);}
   const tick=()=>{
    if(!active.size)return;
    const text=[...active].map(([name,v])=>`${name}: ${v.phase} (${Math.floor((Date.now()-v.started)/1000)}s)`).join(' | ');
    status(`Checking repositories · ${scanned} / ${total}`,text);
   };
   auditHeartbeat=setInterval(tick,1000);
   const phase=(repo,text)=>{const v=active.get(repo);if(v)v.phase=text;logActivity((repo?repo+': ':'')+text,repo||'global');if(active.size)tick();else status(text);};phaseReport=phase;
   while(!stopped&&!fatal){
    const batch=[...repositories.entries()].filter(([repo])=>!seen.has(repo));
    if(!batch.length)break;
    const checked=await auditReadWaves(batch,async ([repo,r])=>auditRepository(git,repo,r.paths,{history:true,cache,objects,report:t=>phase(repo,t)}),{
     stopped:shouldStop,
     onStart:([repo],round)=>{active.set(repo,{phase:round?'Retrying repository metadata':'Authorizing GitHub App',started:Date.now()});phase(repo,round?'Retry wave '+(round+1):'Starting repository check');},
     onDeferred:([repo],error,round)=>{active.delete(repo);logActivity(`${repo}: deferred (${error.message}); retry wave ${round+1}`);status('Repository check deferred',`${repo}: ${error.message} · retry wave ${round} pending`);tick();},
     onSettled:([repo],entry)=>{active.delete(repo);logActivity(`${repo}: ${entry.error?'failed: '+entry.error.message:entry.result.cached?'cached history verified':'history scan completed'}`);seen.add(repo);if(entry.error?.status===401||entry.error?.name==='ProviderCooldownStop')auditAuthFailed=true;scanned++;progress.value=scanned;paintOverall();tick();},
     report:text=>{logActivity(text,'wave');status(`Checking repositories · ${scanned} / ${total}`,text);}
    });
    fatal=auditAuthFailed;
    for(const {item:[repo,r],error,result:initial} of checked){
     if(error){failures.push(repo+': '+error.message);attempted++;continue;}
     const result=initial;results.push(result);complete++;attempted++;
     status('Repository checks · '+scanned+' / '+total,`${attempted} repositories processed`);
    }
   }
   showAudit(results,failures,total,stopped);return;
  }
  progress.max=Math.max(1,total);progress.value=0;paintOverall();
  for(const {c,files:initialFiles,fingerprint:initialFingerprint} of jobs){if(stopped)break;activeSlug=c.slug;const target=!!desired.get(c.slug);let encrypted=0,verified=0,files=initialFiles,fingerprint=initialFingerprint;try{
    if(mode==='save'){
      status('Preparing '+c.title,'Mapping this comic only; later comics will be mapped when reached');
      await verifyImportCatalog(c);files=await plan(c,true);if(!files.length)throw Error('No indexed source files');fingerprint=await digest(te.encode(JSON.stringify(files)));total+=files.length;progress.max=Math.max(1,total);paintOverall();
      await record(c,target,'pending',fingerprint);
      const groups=new Map();for(const row of files){if(!groups.has(row.repo))groups.set(row.repo,[]);groups.get(row.repo).push(row);}
      const checkpoints=metadataCache(owner+':browser-save-v1'),objects=metadataCache(owner),receipts=metadataCache(owner+':browser-file-receipts-v1'),historySummaries=metadataCache(owner+':save-history-summary-v1'),capacityLedger=metadataCache(owner+':snapshot-capacity-v1');
      for(const [repo,rows] of groups){
       if(stopped)throw Error('Stopped');beginWork(repo,rows.length);
       status(`Preparing ${c.title}`,repo+' · checking repository capacity');
       let treeIndex=null;
       const before=await auditRepository(git,repo,new Set(rows.map(r=>r.path)),{history:true,objects,cache:historySummaries,onTree:t=>{treeIndex=t;},report:t=>{logActivity(repo+': '+t,repo);paintWork(t);}});
       const hardIssues=before.issues.filter(x=>!historyAdvisory(x));
       if(hardIssues.length)throw Error(repo+': capacity check blocked changes: '+hardIssues.join('; '));
       const key=c.slug+':'+repo,hash=await digest(te.encode(JSON.stringify([target,rows])));let actual=await repositorySnapshot(git,repo);
       if(actual.head!==before.head||actual.tree!==before.tree)throw Error('Repository changed during capacity check; retry');
       assertSnapshotArchive(actual);
       const prior=await checkpoints.get(key);let offset=0;
       if(!treeIndex)treeIndex=await indexedTree(git,repo,actual.tree);
       if(prior?.fingerprint===hash&&prior.head===actual.head&&prior.tree===actual.tree&&Number.isInteger(prior.done)&&prior.done>=0&&prior.done<=rows.length){offset=prior.done;await migrateBatchCheckpoint(git,repo,rows,target,prior,hash,treeIndex,receipts);}
       else if(prior?.fingerprint===hash)offset=await migrateBatchCheckpoint(git,repo,rows,target,prior,hash,treeIndex,receipts);
       if(offset){complete+=offset;progress.value=complete;paintOverall();browserProgress({repo,stage:'Verified checkpoint resumed',processed:offset,checkpoint:offset});}

       // A changed plan can retain non-contiguous per-file receipts. Skip
       // verified runs without even entering the batch transport.
       const remembered=receipts.getMany?await receipts.getMany(rows.slice(offset).map(receiptKey)):new Map();
       const startSnapshot=actual;
       // Reported size can lag GC. Preserve a conservative high-water estimate
       // of uploads across reloads. Never credit compaction as physical GC.
       const previousCapacity=await capacityLedger.get(repo);
       // Reconcile a provider-observed size decrease (GC) rather than permanently
       // locking a repository after a previous conservative reservation.
       const oldReserve=Number(previousCapacity?.reported)>before.reportedBytes?0:Number(previousCapacity?.reserved)||0;
       let reserved=Math.max(before.reportedBytes,before.reachableBlobBytes,before.liveBytes,oldReserve);
       if(!Number.isFinite(reserved))throw Error('Repository storage measurement unavailable');
       const capacity=()=>Math.max(0,AUDIT_LIMITS.repoBytes-reserved-1024**2);
       const reserveBytes=async size=>{if(size>capacity())throw Error('Repository storage headroom exhausted; GitHub garbage collection is provider-controlled');reserved+=size;await capacityLedger.set(repo,{reserved,reported:before.reportedBytes});};
       const compactCurrent=async()=>{const receipt=await git.processBatch([],target,{expected:actual,treeIndex,receipts,onProgress:e=>browserProgress({...e,repo,processed:offset,checkpoint:offset})});actual=receipt.snapshot;treeIndex=receipt.treeIndex;await checkpoints.set(key,{fingerprint:hash,head:actual.head,tree:actual.tree,done:offset});addChange({repo,operation:'automatic snapshot compaction',state:'remote verified',reason:'Existing reachable history removed; live tree preserved',before:snapshotEvidence(receipt.before),after:snapshotEvidence(actual)});};
       // If the previous implementation already filled the repository, repair
       // reachable history first without uploading any image bytes. Do not claim
       // that the provider has reclaimed physical storage after this operation.
       if(actual.parentCount>0&&(capacity()===0||rows.slice(offset,offset+1).some(r=>treeIndex.entries.get(r.path)?.size>capacity())))await compactCurrent();
       addChange({repo,operation:'browser save',state:'started',reason:'Size-aware verified parentless archive snapshots; obsolete history removed on each publication',before:snapshotEvidence(actual)});
       while(offset<rows.length){
        if(stopped)throw Error('Stopped');
        const first=offset;
        if(treeIndex?.sha===actual.tree){while(offset<rows.length){const row=rows[offset],entry=treeIndex.entries.get(row.path);if(entry?.type!=='blob'||!['100644','100755'].includes(entry.mode)||!receiptMatches(remembered.get(receiptKey(row)),row,target,entry))break;offset++;}}
        if(offset>first){complete+=offset-first;progress.value=complete;paintOverall();await checkpoints.set(key,{fingerprint:hash,head:actual.head,tree:actual.tree,done:offset});browserProgress({repo,stage:'Verified files reused without downloads',processed:offset,checkpoint:offset});if(offset===rows.length)break;}
        const base=offset,firstSize=treeIndex.entries.get(rows[base].path)?.size||0;
        // Allow a read-only proof for an already-correct file at zero headroom;
        // reserveBytes still prevents any new upload until capacity is available.
        const {rows:batch,bytes}=sizeSaveBatch(rows,base,treeIndex,{byteBudget:Math.min(AUDIT_LIMITS.volumeBytes,Math.max(capacity(),firstSize)),writeBudget:FREE_QUOTA.writesMinute});
        logActivity(`${repo}: batch ${batch.length} files · ${(bytes/1024**2).toFixed(2)} MiB · provider write budget ${FREE_QUOTA.writesMinute}`);
        const receipt=await git.processBatch(batch,target,{expected:actual,receipts,treeIndex,reserveBytes,onProgress:e=>browserProgress({...e,repo,processed:base+(e.processed||0),checkpoint:base+(e.checkpoint||0)})});
        actual=receipt.snapshot;treeIndex=receipt.treeIndex||null;offset+=batch.length;
        await checkpoints.set(key,{fingerprint:hash,head:actual.head,tree:actual.tree,done:offset});
        browserProgress({repo,stage:'Remote batch verified',processed:offset,checkpoint:offset});
        addChange({repo,operation:'browser save batch',state:'remote verified',reason:`${offset}/${rows.length} files checked`,before:snapshotEvidence(receipt.before),after:snapshotEvidence(actual)});
        complete+=batch.length;progress.value=complete;paintOverall();
       }
       if(actual.parentCount>0)await compactCurrent();
       paintWork('Post-save capacity audit');const measured=await auditRepository(git,repo,new Set(rows.map(r=>r.path)),{history:true,objects,cache:historySummaries,report:t=>{logActivity(repo+': '+t,repo);paintWork(t);}});
       if(measured.head!==actual.head||measured.tree!==actual.tree)throw Error('Repository changed during post-save audit');
       const unresolved=measured.issues.filter(x=>!x.startsWith('GitHub reported repository size exceeds'));
       if(measured.commits!==1||measured.refs!==1||measured.historicalOnlyBlobs!==0)throw Error('Post-save verification did not prove a single reachable snapshot');
       addChange({repo,operation:'post-save audit',state:measured.issues.length?'findings remain':'capacity check passed',reason:measured.issues.join('; ')||'Measured repository limits passed',before:snapshotEvidence(startSnapshot),after:snapshotEvidence(measured)});
       if(unresolved.length)throw Error(repo+': post-save capacity issues: '+unresolved.join('; '));
       const retained=measured.reportedBytes<before.reportedBytes?Math.max(measured.reportedBytes,measured.reachableBlobBytes,measured.liveBytes):Math.max(reserved,measured.reportedBytes,measured.reachableBlobBytes);
       await capacityLedger.set(repo,{reserved:retained,reported:measured.reportedBytes});
       if(measured.issues.length){const note=repo+': '+measured.issues.join('; ');warnings.push(note);logActivity('Capacity advisory: '+note);}
       verified+=rows.length;paintOverall();paintWork('Repository verified');
      }
    }else{for(const row of files){if(stopped)throw Error('Stopped');status(`Verifying ${c.title}`,`${verified+1} / ${files.length} · ${row.repo}/${row.path}`);logActivity(`Reading and hashing ${row.repo}/${row.path}`);if(await git.process(row,null))encrypted++;verified++;complete++;progress.value=complete;paintOverall();}}
    if(mode==='save'){const latest=await plan(c,true);if(await digest(te.encode(JSON.stringify(latest)))!==fingerprint)throw Error('Comic catalog changed during migration; save again to reconcile new files');await record(c,target,'verified',fingerprint);dirty.delete(c.slug);}
    else {const all=encrypted===files.length,none=encrypted===0;await record(c,all,all||none?'verified':'mixed',fingerprint);desired.set(c.slug,all);dirty.delete(c.slug);}
   }catch(e){failures.push(c.title+': '+e.message);logActivity(c.title+': '+e.message);if(mode==='save'){dirty.add(c.slug);paintWork('Paused or failed — '+e.message);}if(e.name==='ProviderCooldownStop'){stopped=true;break;}if(e.status===401||e.authFailure)break;}
   render();
  }
 }finally{logActivity(`${mode} finished · ${complete} completed · ${failures.length} errors${stopped?' · stopped':''}`);if(auditHeartbeat!==null)clearInterval(auditHeartbeat);busy=false;git.clearCredentials();render();const heading=stopped?'Stopped; verified commits retained.':failures.length?'Completed with errors.':warnings.length?'Save verified; history advisories remain.':'All selected work verified.';if(mode!=='audit')status(heading,`${complete} / ${total} source files verified.${failures.length?' '+failures.join(' | '):''}${warnings.length?' History advisories: '+warnings.join(' | '):''}`);else if($('#audit-results').hidden)status('Repository audit did not finish.',failures.join(' | '));}
}
async function nativeQuotaSnapshot(){
 if(typeof indexedDB==='undefined')throw Error('Browser quota storage is unavailable; cannot safely hand off this job.');
 const db=await new Promise((resolve,reject)=>{const req=indexedDB.open('open-reader-provider-quota-v1',1);req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains('state'))req.result.createObjectStore('state');};req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);req.onblocked=()=>reject(Error('Quota storage is blocked'));});
 try{return await new Promise((resolve,reject)=>{const tx=db.transaction('state','readonly'),req=tx.objectStore('state').get('github');req.onsuccess=()=>{const q=req.result||{};const fields=['until','workerUntil','d1Until','requests','writes','points','workerDay','workerRequests'];resolve(Object.fromEntries(fields.filter(k=>q[k]!==undefined).map(k=>[k,q[k]])));};req.onerror=()=>reject(req.error);tx.onabort=()=>reject(tx.error||Error('Quota snapshot failed'));});}finally{db.close();}
}
// Existing durable browser receipts are content-addressed, so they can be
// transferred safely. Native Git checks every reused receipt against the
// freshly fetched tree (original digest, target, object ID, length).
async function nativeFileReceipts(selected){
 const slugs=new Set(selected.map(c=>c.slug)),prefix=owner+':browser-file-receipts-v1:';
 const db=await new Promise((resolve,reject)=>{const req=indexedDB.open('or-history-objects-v1',1);req.onupgradeneeded=()=>{if(!req.result.objectStoreNames.contains('repos'))req.result.createObjectStore('repos');};req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);req.onblocked=()=>reject(Error('Receipt storage is blocked'));});
 try{return await new Promise((resolve,reject)=>{const tx=db.transaction('repos','readonly'),store=tx.objectStore('repos'),out=[],req=store.openCursor(IDBKeyRange.bound(prefix,prefix+'\uffff'));
  req.onsuccess=()=>{const cursor=req.result;if(!cursor)return;const key=String(cursor.key).slice(prefix.length),split=key.indexOf('/'),repo=key.slice(0,split),path=key.slice(split+1),r=cursor.value;
   const slug=repo==='open-reader'?path.split('/')[1]:repo.replace(/-vol-\d{3,16}$/,'');
   if(split>0&&slugs.has(slug)&&r?.version===1&&/^[a-f0-9]{64}$/.test(r.original)&&/^[a-f0-9]{40}$/.test(r.sha)&&typeof r.target==='boolean'&&Number.isSafeInteger(r.size)&&r.size>0)out.push({repo,path,original:r.original,sha:r.sha,target:r.target,size:r.size});
   cursor.continue();};tx.oncomplete=()=>resolve(out);tx.onerror=tx.onabort=()=>reject(tx.error||Error('Receipt snapshot failed'));});}finally{db.close();}
}


const COMPANION_ID='lahgofpadmmgloeemobmikbohiohjbgd';
let nativePort=null;
function queueKey(){return 'or-native-save-queue-v1:'+owner;}
function persistNativeQueue(){try{localStorage.setItem(queueKey(),JSON.stringify([...dirty].map(slug=>({slug,desired:!!desired.get(slug)}))));}catch{}}
function restoreNativeQueue(){try{const queued=JSON.parse(localStorage.getItem(queueKey())||'[]');for(const x of queued){if(comics.some(c=>c.slug===x.slug)&&typeof x.desired==='boolean'){desired.set(x.slug,x.desired);dirty.add(x.slug);}}}catch{}}
async function nativeCooldown(until){if(Number.isSafeInteger(until)&&until>Date.now())await mergeNativeGitCooldown(until);}
async function nativeSave(){
 if(busy)return;
 const selected=comics.filter(c=>dirty.has(c.slug));if(!selected.length)return;
 if(!globalThis.chrome?.runtime?.connect)throw Error('Install/enable the Open Reader Encrypt Git Companion extension, then reload this page. Save never falls back to individual REST blob transfers.');
 // The explicit Save click authorizes this job's selected comics only.
 // Keep all destructive-operation safeguards in the native companion; no modal prompts.
 busy=true;stopped=false;persistNativeQueue();render();progress.hidden=false;progress.removeAttribute('value');$('#audit-results').hidden=true;$('#current-work').hidden=true;currentWork=null;
 const slugs=new Set(selected.map(c=>c.slug));let receiptSlug='',receiptRows=[],planSlug='',planRows=[],planFingerprint='',settled=false,port;const totals=new Map(),checkpoints=new Map(),sharedApproved=new Set();
 try{
  const quota=await nativeQuotaSnapshot();
  const job={version:1,id:crypto.randomUUID(),mode:'save',authorized:true,origin:location.origin,owner,jobs:selected.map(c=>({slug:c.slug,desired:!!desired.get(c.slug)})),quota};
  logActivity('Starting local Git Save · '+selected.length+' comics');status('Connecting to local Git companion…');
  port=chrome.runtime.connect(COMPANION_ID,{name:'encrypt-git-v1'});nativePort=port;
  await new Promise((resolve,reject)=>{
   let chain=Promise.resolve(),doneSeen=false,timer=setTimeout(()=>{if(!settled){settled=true;reject(Error('Local Git companion did not respond. Check one-time installation and reload.'));}},20000);
   const finish=(ok,error)=>{if(settled)return;settled=true;clearTimeout(timer);ok?resolve():reject(Error(error||'Native Git Save stopped. Verified work retained.'));};
   port.onDisconnect.addListener(()=>{const error=chrome.runtime.lastError?.message;if(doneSeen)chain.then(()=>finish(false,error||'Local Git companion disconnected; verified work retained.'));else finish(false,error||'Local Git companion disconnected; verified work retained.');});
   port.onMessage.addListener(message=>{if(message.type==='done')doneSeen=true;clearTimeout(timer);chain=chain.then(async()=>{
    if(settled)return;
    if(message.type==='log'){logActivity(message.text);status(message.text);return;}
    if(message.type==='cooldown'){await nativeCooldown(message.until);return;}
    if(message.type==='progress'){const {repo,total,checkpoint}=message;if(typeof repo!=='string'||!Number.isSafeInteger(total)||total<0)return;if(currentWork?.repo!==repo)beginWork(repo,total);totals.set(repo,total);if(Number.isSafeInteger(checkpoint))checkpoints.set(repo,checkpoint);progress.max=Math.max(1,[...totals.values()].reduce((a,b)=>a+b,0));progress.value=[...checkpoints.values()].reduce((a,b)=>a+b,0);browserProgress(message);paintOverall();return;}
    if(message.type==='done'){finish(message.ok===true,message.error);return;}
    if(message.type!=='request'||typeof message.id!=='string')return;
    try{
     let result;
     if(message.operation==='catalog'){const c=selected.find(c=>c.slug===message.slug);if(!c)throw Error('Unexpected comic');await verifyImportCatalog(c);result={ok:true};}
     else if(message.operation==='plan'){const c=selected.find(c=>c.slug===message.slug);if(!c||message.write!==true||!Number.isSafeInteger(message.offset)||message.offset<0)throw Error('Unexpected catalog plan request');if(message.offset===0){sharedApproved.clear();planSlug='';planRows=await plan(c,true);planFingerprint=await digest(te.encode(JSON.stringify(planRows)));planSlug=c.slug;}if(planSlug!==c.slug||message.offset>planRows.length)throw Error('Unexpected catalog offset');const rows=planRows.slice(message.offset,message.offset+1000);result={rows,fingerprint:planFingerprint,more:message.offset+rows.length<planRows.length};}
     else if(message.operation==='shared-consent'){
      const c=selected.find(c=>c.slug===message.slug);const count=planRows.filter(r=>r.repo==='open-reader').length;
      if(!c||planSlug!==c.slug||count<1||count!==message.count)throw Error('Unexpected shared history scope');
      if(stopped)throw Error('Stopped');
      // The selected comic and its exact normalized catalog bound the approval.
      // The host retains its path validation, reference, signature and quota checks.
      sharedApproved.add(c.slug);
      logActivity(`${c.slug}: Save authorized ${count} shared image paths; preserving unrelated history`);
      result={authorized:true};
     }
     else if(message.operation==='capacity'){const repo=message.repo;if(typeof repo!=='string'||!(repo==='open-reader'&&!stopped&&sharedApproved.has(planSlug)||[...slugs].some(slug=>repo.startsWith(slug+'-vol-')&&/^\d{3,16}$/.test(repo.slice(slug.length+5)))))throw Error('Unexpected capacity request');result=await metadataCache(owner+':snapshot-capacity-v1').get(repo)||null;}
     else if(message.operation==='receipts'){
      if(!slugs.has(message.slug)||!Number.isSafeInteger(message.offset)||message.offset<0)throw Error('Unexpected receipt request');
      if(receiptSlug!==message.slug){receiptRows=await nativeFileReceipts([{slug:message.slug}]).catch(()=>[]);receiptSlug=message.slug;}
      const rows=receiptRows.slice(message.offset,message.offset+1000);result={rows,more:message.offset+rows.length<receiptRows.length};
     }else{
      const path=message.path,data=message.data;
      if(typeof path!=='string'||!/^\/api\/encrypt\/(?:config|state|token|(?:manifest|overrides|manual-plan)\/[a-z0-9-]+)$/.test(path))throw Error('Unapproved companion request');
      if(data!==null){if(!['/api/encrypt/token','/api/encrypt/state'].includes(path)||!slugs.has(data?.slug)||path==='/api/encrypt/token'&&data.repo==='open-reader'&&data.write===true&&(stopped||planSlug!==data.slug||!sharedApproved.has(data.slug)))throw Error('Unapproved companion write');}
      else if(!['/api/encrypt/config','/api/encrypt/state'].includes(path)&&!slugs.has(path.split('/').pop()))throw Error('Unapproved companion read');
      result=await site(path,data??undefined);
      if(path==='/api/encrypt/state'&&data){states.set(data.slug,{...data,desired:data.desired?1:0});if(data.status==='verified'){dirty.delete(data.slug);persistNativeQueue();}render();}
     }
     port.postMessage({type:'reply',id:message.id,ok:true,result});
    }catch(e){try{port.postMessage({type:'reply',id:message.id,ok:false,error:String(e.message||e).slice(0,500)});}catch{finish(false,'Companion disconnected');}}
   }).catch(e=>finish(false,e.message));});
   port.postMessage({type:'start',job});
  });
  status('All selected work verified.','Native Git batch transfers and history cleanup completed.');logActivity('Native Git Save completed');
 }catch(e){status('Save paused or failed.',e.message);logActivity('Native Save stopped: '+e.message);}
 finally{nativePort=null;if(port)try{port.disconnect();}catch{};busy=false;persistNativeQueue();render();}
}

async function start(mode){if(mode==='save'&&!navigator.locks)throw Error('Save requires browser Web Locks to prevent simultaneous archive updates; use a current Chrome or Edge browser');if(navigator.locks){await navigator.locks.request('open-reader-encrypt-migration',{ifAvailable:true},async lock=>{if(!lock){status('A migration is already running in another tab.');return;}await (mode==='save'?nativeSave():run(mode));});}else await run(mode);}
$('#search').oninput=render;$('#check-all').onclick=checkAllComics;save.onclick=()=>start('save').catch(e=>status(e.message));verify.onclick=()=>start('verify').catch(e=>status(e.message));$('#verify-matches').onclick=()=>start('verify-matches').catch(e=>status(e.message));audit.onclick=()=>start('audit').catch(e=>status(e.message));$('#resume-audit').onclick=()=>start('resume').catch(e=>status(e.message));cancel.onclick=()=>{stopped=true;cancel.disabled=true;if(nativePort)try{nativePort.postMessage({type:'stop'});}catch{};status('Stopping safely; verified snapshots retained…');};window.addEventListener('beforeunload',e=>{if(busy){e.preventDefault();e.returnValue='';}});
let loadingCatalog=false;
async function load(){
 if(loadingCatalog||busy)return;loadingCatalog=true;
 const retry=$('#retry-load');if(retry)retry.hidden=true;
 status('Loading library…','Reading catalog and saved selections only.');
 try{await init();}catch(e){status('Library unavailable',e.message||String(e));logActivity('Catalog startup failed: '+(e.message||e));if(retry)retry.hidden=false;}
 finally{loadingCatalog=false;}
}
// No blocking navigation overlay for this route's API startup; expose status
// and the retry button even when a provider asks for a long cooldown.
const retryLoad=$('#retry-load');if(retryLoad)retryLoad.onclick=()=>load();
window.dispatchEvent(new Event('or-encrypt-module-ready'));void load();

function showAudit(results,failures,total,stopped){
 const el=$('#audit-results'),body=$('#audit-body'),flagged=results.filter(r=>r.issues.length),prior=results.filter(r=>r.previouslyClean).length,fresh=results.length-prior;body.replaceChildren();
 const mib=n=>(n/1024**2).toFixed(1)+' MiB';
 for(const r of results.slice().sort((a,b)=>b.issues.length-a.issues.length||b.reportedBytes-a.reportedBytes)){
  const tr=document.createElement('tr');for(const value of [r.repo,mib(r.reportedBytes),mib(r.liveBytes),mib(r.reachableBlobBytes),mib(r.historicalOnlyBytes),String(r.commits),String(r.files),String(r.indexed),(r.redistributed?`Redistributed ${r.redistributed} panels; `:r.repaired?'History compacted; ':'')+(r.previouslyClean?'Previously clean · not rechecked':r.issues.join('; ')||'No measured issue')+(r.beforeRepair?.issues?.length?' | Previous findings: '+r.beforeRepair.issues.join('; '):'')]){const td=document.createElement('td');td.textContent=value;tr.append(td);}body.append(tr);
 }
 el.hidden=false;$('#audit-summary').textContent=`${fresh} newly checked / ${total} · ${prior} previously clean, not rechecked · ${flagged.length} flagged · ${failures.length} errors`;
 $('#audit-export').onclick=()=>{const blob=new Blob([JSON.stringify({generatedAt:new Date().toISOString(),scope:'All catalog-referenced private comic repositories; all listed branches and tags; reachable unique blob metadata',results,failures,stopped,previouslyClean:prior,newlyChecked:fresh,expectedRepositories:total},null,2)],{type:'application/json'}),url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='open-reader-repository-audit.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
 status(stopped?'Audit stopped.':failures.length||results.length!==total?'Audit incomplete.':flagged.length?'Repository capacity issues found.':prior?'Resume finished; previously clean repositories not rechecked.':'No measured repository capacity issues.',`${fresh} newly checked / ${total} · ${prior} previously clean, not rechecked. Counting uses metadata only. History counts unique reachable blobs. ${failures.join(' | ')}`);
}
