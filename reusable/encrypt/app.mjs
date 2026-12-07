import {retryAuthorization,metadataCache,auditReadWaves} from './history.mjs';
import {GitArchive,safePlan,nativePlan,auditRepository,repositorySnapshot,previouslyCleanSummary} from './git.mjs';
import {digest} from './codec.mjs';
import {quotaFetch,limited} from '../manual-direct-upload.js';
const $=s=>document.querySelector(s),grid=$('#grid'),save=$('#save'),verify=$('#verify'),cancel=$('#cancel'),audit=$('#audit'),progress=$('#progress');
const MAINTENANCE_PROTOCOL='snapshot-audit-resume-v2';
let maintenanceCode='',pairingCancelled=false;
const te=new TextEncoder();let comics=[],artwork=new Map(),states=new Map(),desired=new Map(),dirty=new Set(),owner='',busy=false,stopped=false;
async function site(url,body){const method=body?'POST':'GET',t=Date.now();logActivity(`${method} ${url} started`);let response;try{response=await fetch(url,{credentials:'same-origin',cache:'no-store',...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});}catch(e){logActivity(`${method} ${url} failed: ${e.name}`);throw e;}logActivity(`${method} ${url} → HTTP ${response.status} (${((Date.now()-t)/1000).toFixed(1)}s)`);if(!response.ok){let detail;try{detail=(await response.json()).error}catch{}throw Error(detail||'Open Reader HTTP '+response.status);}return response.json();}
// One in-page progress surface; no notifications per countdown tick. Log
// event boundaries, not repeated heartbeat text. Never log tokens or bodies.
const activity=[],activityLast=new Map(),activityLimit=20000;let activityDropped=0,activityPaint=0,paintedCount=0,paintedDropped=-1,localCursor=0,localPoll=null;
const cleanLog=s=>String(s??'').replace(/(?:github_pat_|gh[opusr]_)[A-Za-z0-9_]+/g,'[redacted]').replace(/Bearer\s+[A-Za-z0-9_.-]+/gi,'Bearer [redacted]');
function paintActivity(){activityPaint=0;const el=$('#activity-lines');if(!$('#activity-dialog').open)return;const follow=$('#activity-follow').checked,top=el.scrollTop;if(paintedDropped!==activityDropped||paintedCount>activity.length){el.textContent=(activityDropped?`[${activityDropped} older entries omitted]\n`:'')+activity.join('\n');}else if(activity.length>paintedCount){el.append(document.createTextNode((paintedCount?'\n':'')+activity.slice(paintedCount).join('\n')));}paintedCount=activity.length;paintedDropped=activityDropped;el.scrollTop=follow?el.scrollHeight:top;}
function logActivity(text,key=''){text=cleanLog(text);if(key){const normalized=text.replace(/cooldown \d+s/g,'cooldown').replace(/retry in \d+s/g,'retry in …').replace(/\(\d+s\)/g,'');if(activityLast.get(key)===normalized)return;activityLast.set(key,normalized);}activity.push(new Date().toLocaleTimeString()+'  '+text);if(activity.length>activityLimit){activity.shift();activityDropped++;}if($('#activity-dialog').open&&!activityPaint)activityPaint=setTimeout(paintActivity,150);}
const logText=()=> (activityDropped?`[${activityDropped} older entries omitted]\n`:'')+activity.join('\n');
$('#activity-open').onclick=()=>{$('#activity-dialog').showModal();paintActivity();};$('#activity-close').onclick=()=>$('#activity-dialog').close();$('#activity-copy').onclick=async()=>{try{await navigator.clipboard.writeText(logText());}catch(e){logActivity('Clipboard unavailable; use Download log');}};$('#activity-export').onclick=()=>{const url=URL.createObjectURL(new Blob([logText()],{type:'text/plain'})),a=document.createElement('a');a.href=url;a.download='open-reader-activity.txt';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
function status(s,detail=''){const a=$('#status'),b=$('#detail');if(a.textContent!==s)a.textContent=s;if(b.textContent!==detail)b.textContent=detail;$('#activity-current').textContent=s+(detail?'\n'+detail:'');}
async function pollLocal(){if(!maintenanceCode||localPoll)return;localPoll=true;try{const r=await fetch('http://127.0.0.1:18767/events',{method:'POST',credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(5000),headers:{'Content-Type':'application/json','X-OR-Maintenance':maintenanceCode},body:JSON.stringify({owner,after:localCursor})});if(!r.ok)throw Error('Local activity HTTP '+r.status);const data=await r.json();if(data.cursor<localCursor)localCursor=0;for(const e of data.events||[])logActivity('[local] '+e.message);localCursor=data.cursor;const running=data.active;$('#activity-local').textContent=running?'Local: '+running:'';if(running)logActivity('[local] '+running,'local-active');}catch(e){logActivity('Local activity unavailable: '+e.message,'local-poll-error');}finally{localPoll=false;}}

function buttons(){save.disabled=busy||!owner||!dirty.size;verify.disabled=busy||!owner||!comics.length;audit.disabled=busy||!owner||!comics.length;$('#resume-audit').disabled=busy||!owner||!comics.length;cancel.disabled=!busy;}
function stateText(slug){const s=states.get(slug);return dirty.has(slug)?'Unsaved · '+(desired.get(slug)?'encode':'restore'):!s?(desired.get(slug)?'Encoded at upload · not reverified':'Not yet verified'):s.status==='pending'?'Interrupted · '+(s.desired?'encode':'restore'):s.status==='mixed'?'Mixed storage · verify/choose':s.desired?'Encoded · last verified':'Original · last verified';}
function render(){const q=$('#search').value.trim().toLowerCase();grid.replaceChildren();for(const c of comics.filter(c=>(c.title+' '+c.slug).toLowerCase().includes(q))){const label=document.createElement('label');label.className='comic'+(desired.get(c.slug)?' selected':'');const cover=document.createElement('img');cover.alt='';cover.loading='lazy';cover.decoding='async';cover.hidden=true;const rev=artwork.get(c.slug);if(rev){cover.hidden=false;cover.onload=()=>{cover.hidden=false;label.classList.add('has-art');};cover.onerror=()=>{cover.hidden=true;label.classList.remove('has-art');};cover.src='/api/comic-artwork/'+encodeURIComponent(c.slug)+'?v='+encodeURIComponent(rev);}const shade=document.createElement('span');shade.className='shade';shade.setAttribute('aria-hidden','true');const box=document.createElement('input');box.type='checkbox';box.className='selection';box.setAttribute('aria-label','Encode '+c.title);box.checked=!!desired.get(c.slug);box.indeterminate=states.get(c.slug)?.status==='mixed'&&!dirty.has(c.slug);box.disabled=busy;const info=document.createElement('div');info.className='cover-label';const title=document.createElement('b');title.textContent=c.title;const meta=document.createElement('small');meta.textContent=`${c.chapters} chapters · ${stateText(c.slug)}`;info.append(title,meta);label.append(cover,shade,box,info);box.onchange=()=>{desired.set(c.slug,box.checked);dirty.add(c.slug);label.classList.toggle('selected',box.checked);meta.textContent=`${c.chapters} chapters · ${stateText(c.slug)}`;buttons();};grid.append(label);}buttons();}
async function init(){const [native,manual,configuration,stored]=await Promise.all([site('/library.json'),site('/api/manual-library'),site('/api/encrypt/config'),site('/api/encrypt/state')]);owner=configuration.owner;const merged=new Map((native.comics||[]).map(c=>[c.slug,c]));for(const c of manual.comics||[])if(!merged.has(c.slug))merged.set(c.slug,c);comics=[...merged.values()];for(const c of comics)if(c.storage_default===true)desired.set(c.slug,true);for(const s of stored.states||[]){states.set(s.slug,s);desired.set(s.slug,!!s.desired);if(s.status==='pending')dirty.add(s.slug);}render();status(`${comics.length} comics loaded.`,dirty.size?'Interrupted jobs can resume by pressing Save.':'');site('/api/comic-artwork').then(x=>{artwork=new Map((x.covers||[]).map(c=>[c.slug,c.revision]));render();}).catch(()=>{});}
async function plan(c){const slug=c.slug;if(/^import-[a-f0-9]{32}$/.test(slug))return safePlan(slug,(await site('/api/encrypt/manual-plan/'+slug)).files);const [manifest,overrides]=await Promise.all([site('/api/encrypt/manifest/'+slug),site('/api/encrypt/overrides/'+slug)]);return nativePlan(slug,manifest,overrides.files);}
async function record(c,flag,state,fingerprint){const value={slug:c.slug,desired:flag,status:state,fingerprint};await site('/api/encrypt/state',value);states.set(c.slug,{...value,desired:flag?1:0});}
async function maintenance(operation,data={}){
 if(!maintenanceCode){if(pairingCancelled)throw Error('Local maintenance pairing declined for this run');maintenanceCode=prompt('Enter the pairing code from python -m reusable.repository_maintenance. This authorizes local, lease-protected Git history compaction for dedicated archive volumes.')||'';if(!maintenanceCode){pairingCancelled=true;throw Error('Local maintenance pairing required');}localCursor=0;}
 logActivity(`Local ${operation} started${data.repo?' · '+data.repo:''}`);const watcher=setInterval(pollLocal,2000);void pollLocal();let r;try{r=await fetch('http://127.0.0.1:18767/'+operation,{method:'POST',credentials:'omit',cache:'no-store',headers:{'Content-Type':'application/json','X-OR-Maintenance':maintenanceCode},body:JSON.stringify({owner,...data})});}catch(e){logActivity('Local connection failed: '+e.message);throw Error('Local maintenance connection interrupted; check terminal and remote state before retrying');}finally{clearInterval(watcher);void pollLocal();}
 if(!r.ok){const detail=await r.json().catch(()=>({}));if(r.status===403)maintenanceCode='';logActivity(`Local ${operation} HTTP ${r.status}: ${detail.error||'request rejected'}`);throw Error(detail.error||'Local maintenance HTTP '+r.status);}
 const receipt=await r.json();if(operation==='health'&&receipt.protocol!==MAINTENANCE_PROTOCOL){maintenanceCode='';throw Error('Outdated local maintenance service. Stop it, restart python -m reusable.repository_maintenance, then pair again. No audit started.');}logActivity(`Local ${operation} completed${data.repo?' · '+data.repo:''}`);return receipt;
}
async function run(mode){if(busy)return;const resumeOnly=mode==='resume';if(resumeOnly)mode='audit';const selected=comics.filter(c=>mode==='verify'||mode==='audit'||dirty.has(c.slug));if(!selected.length)return;busy=true;stopped=false;pairingCancelled=false;activityLast.clear();logActivity('Starting '+mode);progress.hidden=false;progress.removeAttribute('value');render();let complete=0,total=0,failures=[];$('#audit-results').hidden=true;
 let activeSlug='',repairPending=false,auditAuthFailed=false,repairBlocked=false;let phaseReport=(repo,text)=>{logActivity((repo?repo+': ':'')+text,repo||'global');status(text);};
 const shouldStop=()=>stopped||auditAuthFailed;
 const auditScopes=new Map();
 let auditHeartbeat=null;
 // Independent reads only. Limit start rate as well as concurrency; retain
 // the existing shared quota gate, credential renewal and cooldowns.
 let readGate=Promise.resolve(),nextRead=0;
 const auditFetch=async(url,options)=>{
  if(mode==='audit'){const turn=readGate.then(async()=>{if(shouldStop())throw Error('Stopped');const delay=nextRead-Date.now();if(delay>0)await new Promise(r=>setTimeout(r,delay));if(shouldStop())throw Error('Stopped');nextRead=Date.now()+200;});readGate=turn.catch(()=>{});await turn;}
  const u=new URL(url,location.href),label=u.hostname==='api.github.com'?u.pathname.replace(/^\/repos\/[^/]+\//,''):u.pathname;const method=options?.method||'GET';const started=Date.now();logActivity(`${method} ${label} started`);
  try{const r=await quotaFetch(url,options);const source=r.headers.get('X-OR-Cooldown-Source'),after=r.headers.get('Retry-After'),remain=r.headers.get('X-RateLimit-Remaining');logActivity(`${method} ${label} → HTTP ${r.status} (${((Date.now()-started)/1000).toFixed(1)}s)${source?' · '+source:''}${after?' · retry-after '+after:''}${remain!==null?' · quota remaining '+remain:''}`);return r;}catch(e){logActivity(`${method} ${label} failed after ${((Date.now()-started)/1000).toFixed(1)}s: ${e.name}: ${e.message}`);throw e;}
 };
 const acquire=async repo=>{phaseReport(repo,'Requesting repository-scoped GitHub App authorization');const response=await retryAuthorization(()=>limited(()=>{if(shouldStop())throw Error('Stopped');return auditFetch('/api/encrypt/token',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({slug:auditScopes.get(repo)||activeSlug,repo,write:mode==='save'})});},s=>phaseReport(repo,s),{stage:'Authorizing existing GitHub App',retryServer:false,stopped:shouldStop,maxCooldowns:mode==='audit'?6:Infinity,pause:async ms=>{if(shouldStop())throw Error('Stopped');await new Promise(r=>setTimeout(r,ms));}}),{pause:ms=>new Promise(r=>setTimeout(r,ms)),report:s=>phaseReport(repo,s),stopped:shouldStop,attempts:mode==='audit'?3:6});if(!response.ok){const e=Error((await response.json().catch(()=>({}))).error||'GitHub App authorization HTTP '+response.status);e.status=response.status;e.authFailure=true;throw e;}phaseReport(repo,'GitHub App authorization succeeded');return response.json();};
 const git=new GitArchive(owner,acquire,{report:(s,repo)=>phaseReport(repo,s),stopped:shouldStop,fetcher:auditFetch,maxReadCooldowns:mode==='audit'?6:Infinity});
 try{
  if(mode==='audit'){
   // Fail before any expensive remote scan if the service is old or absent.
   try{status('Checking local maintenance service');await maintenance('health');}catch(e){failures.push(e.message);status('Audit not started',e.message);return;}
   const pendingKey='or-volume-repair-pending:'+owner;let pending=null;try{pending=JSON.parse(localStorage.getItem(pendingKey)||'null')}catch{}if(pending&&!stopped){try{const state=await maintenance('pending',{repo:pending.repo});if(!state.exists){localStorage.removeItem(pendingKey);logActivity('Discarded stale browser-only plan for '+pending.repo+'; no local transaction journal exists');}else{status('Resuming '+pending.repo,'Completing saved capacity transaction');await maintenance('redistribute',pending);localStorage.removeItem(pendingKey);}}catch(e){repairPending=true;failures.push(pending.repo+': pending repair: '+e.message);}}
  }
  const jobs=[];for(const c of selected){if(stopped)break;try{status('Preparing '+c.title,`${jobs.length+failures.length} / ${selected.length} comics mapped`);const files=await plan(c);if(!files.length)throw Error('No indexed source files');const fingerprint=mode==='audit'?'':await digest(te.encode(JSON.stringify(files)));jobs.push({c,files,fingerprint});total+=files.length;}catch(e){failures.push(c.title+': '+e.message);}}
  if(mode==='audit'){
   const repositories=new Map();for(const {c,files} of jobs)for(const f of files){let r=repositories.get(f.repo);if(!r){r={slug:c.slug,paths:new Set()};repositories.set(f.repo,r);}r.paths.add(f.path);}
   for(const [repo,r] of repositories)auditScopes.set(repo,r.slug);
   total=repositories.size;progress.max=Math.max(1,total);progress.value=0;const results=[];let attempted=0;
   const objects=metadataCache(owner),summaries=metadataCache(owner+':summary-v4');
   const cache={async get(repo){try{const saved=JSON.parse(localStorage.getItem('or-history-v4:'+owner+':'+repo)||'null');if(saved)return saved;}catch{}return summaries.get(repo);},async set(repo,value){try{localStorage.setItem('or-history-v4:'+owner+':'+repo,JSON.stringify(value));return;}catch{}await summaries.set(repo,value);}};
   // Keep independent readers busy even if one repository has a long history.
   // Finish the read wave before any write, and audit newly allocated volumes
   // in the next wave. Progress counts settled metadata checks, not estimates.
   const seen=new Set(),active=new Map();let fatal=false,scanned=0,repairStage='',repairStarted=0,previouslyClean=0;
   // Resume is not a fresh certification: skip only previously clean cached
   // entries with the same index fingerprint; all remaining entries are checked
   // against fresh refs before any existing repair workflow is invoked.
   if(resumeOnly){const legacy=metadataCache(owner+':summary-v3');for(const [repo,r] of repositories){let prior=await cache.get(repo);if(!prior){try{prior=JSON.parse(localStorage.getItem('or-history-v2:'+owner+':'+repo)||'null')}catch{}if(!prior)prior=await legacy.get(repo);}
    const previous=await previouslyCleanSummary(repo,r.paths,prior);if(!previous)continue;
    seen.add(repo);previouslyClean++;results.push(previous);
   }scanned=previouslyClean;progress.value=scanned;logActivity(`Resume: ${previouslyClean} previously clean repositories skipped; not newly verified`);}
   const blockRepair=e=>{if(/snapshot tree mismatch|cached snapshot identity|outdated local maintenance|local maintenance connection interrupted/i.test(e.message)){repairBlocked=true;failures.push('Further repairs paused: '+e.message);logActivity('Repair safety circuit opened: '+e.message);}};
   const tick=()=>{
    if(repairStage){logActivity(repairStage,'repair');status(repairStage,`${scanned} / ${total} metadata checks · ${attempted} processed · ${Math.floor((Date.now()-repairStarted)/1000)}s in repair/verification`);return;}
    if(!active.size)return;
    const text=[...active].map(([name,v])=>`${name}: ${v.phase} (${Math.floor((Date.now()-v.started)/1000)}s)`).join(' | ');
    status(`Checking repositories · ${scanned} / ${total}`,text);
   };
   auditHeartbeat=setInterval(tick,1000);
   const phase=(repo,text)=>{const v=active.get(repo);if(v)v.phase=text;logActivity((repo?repo+': ':'')+text,repo||'global');if(active.size||repairStage)tick();else status(text);};phaseReport=phase;
   while(!stopped&&!fatal){
    const batch=[...repositories.entries()].filter(([repo])=>!seen.has(repo));
    if(!batch.length)break;
    const checked=await auditReadWaves(batch,async ([repo,r])=>auditRepository(git,repo,r.paths,{history:true,cache,objects,report:t=>phase(repo,t)}),{
     stopped:shouldStop,
     onStart:([repo],round)=>{active.set(repo,{phase:round?'Retrying repository metadata':'Authorizing GitHub App',started:Date.now()});phase(repo,round?'Retry wave '+(round+1):'Starting repository check');},
     onDeferred:([repo],error,round)=>{active.delete(repo);logActivity(`${repo}: deferred (${error.message}); retry wave ${round+1}`);status('Repository check deferred',`${repo}: ${error.message} · retry wave ${round} pending`);tick();},
     onSettled:([repo],entry)=>{active.delete(repo);logActivity(`${repo}: ${entry.error?'failed: '+entry.error.message:entry.result.cached?'cached history verified':'history scan completed'}`);seen.add(repo);if(entry.error?.status===401)auditAuthFailed=true;scanned++;progress.value=scanned;tick();},
     report:text=>{logActivity(text,'wave');status(`Checking repositories · ${scanned} / ${total}`,text);}
    });
    fatal=auditAuthFailed;
    for(const {item:[repo,r],error,result:initial} of checked){
     if(error){failures.push(repo+': '+error.message);attempted++;continue;}
     let result=initial;
     if(!fatal&&!repairBlocked){
    if(result.redistributionCandidate&&!stopped&&!repairPending){try{repairStage='Redistributing '+repo;repairStarted=Date.now();tick();const repairPlan={repo,branch:result.branch,head:result.head,tree:result.tree};const pendingKey='or-volume-repair-pending:'+owner;try{localStorage.setItem(pendingKey,JSON.stringify(repairPlan))}catch{}const receipt=await maintenance('redistribute',repairPlan);try{localStorage.removeItem(pendingKey)}catch{};for(const [path,dest] of Object.entries(receipt.moves)){r.paths.delete(path);let target=repositories.get(dest);if(!target){target={slug:r.slug,paths:new Set()};repositories.set(dest,target);auditScopes.set(dest,r.slug);}target.paths.add(path);}total=repositories.size;progress.max=Math.max(1,total);result=await auditRepository(git,repo,r.paths,{history:true,cache,objects,report:s=>{logActivity('Verifying '+repo+': '+s,repo);status('Verifying '+repo,s);}});result.redistributed=receipt.relocated;result.repaired=true;}catch(e){repairPending=true;blockRepair(e);result.issues.push('Redistribution not completed: '+e.message);}}
    if(result.compactionCandidate&&!stopped&&!repairBlocked){try{repairStage='Compacting '+repo;repairStarted=Date.now();tick();const repaired=await maintenance('compact',{repo,branch:result.branch,head:result.head,tree:result.tree});if(repaired.tree!==result.tree||!repaired.compacted)throw Error('Compaction receipt mismatch');const prior=result;result=await auditRepository(git,repo,r.paths,{history:true,cache,objects,report:s=>{logActivity('Verifying '+repo+': '+s,repo);status('Verifying '+repo,s);}});if(result.head!==repaired.head||result.tree!==prior.tree||result.historicalOnlyBytes!==0||result.commits!==1)throw Error('Compaction not independently verified');result.repaired=true;result.beforeHistoryBytes=prior.historicalOnlyBytes;}catch(e){blockRepair(e);result.issues.push('Repair not completed: '+e.message);}}
     }
     if(repairBlocked&&!result.repaired&&(result.compactionCandidate||result.redistributionCandidate)&&!result.issues.some(x=>x.includes('not completed:')))result.issues.push('Repair deferred after safety failure; resume when corrected');
     repairStage='';results.push(result);complete++;attempted++;
     status('Repository checks · '+scanned+' / '+total,`${attempted} repositories processed · ${results.filter(r=>r.repaired).length} repaired`);
    }
   }
   showAudit(results,failures,total,stopped);return;
  }
  progress.max=Math.max(1,total);progress.value=0;
  for(const {c,files,fingerprint} of jobs){if(stopped)break;activeSlug=c.slug;const target=!!desired.get(c.slug);let encrypted=0,verified=0;try{
    // Check ownership, private visibility and repository access for every
    // volume before touching any file of this comic.
    for(const repo of new Set(files.map(f=>f.repo)))await git.repo(repo);
    if(mode==='save')await record(c,target,'pending',fingerprint);
    if(mode==='save'){
      const groups=new Map();for(const row of files){if(!groups.has(row.repo))groups.set(row.repo,[]);groups.get(row.repo).push(row);}
      if([...groups.keys()].some(repo=>repo!=='open-reader'))await maintenance('health');
      for(const [repo,rows] of groups){if(stopped)throw Error('Stopped');status(`${target?'Encoding':'Restoring'} ${c.title}`,`${verified} / ${files.length} · ${repo} · verifying volume`);
       if(repo!=='open-reader'){
        const snap=await repositorySnapshot(git,repo);if(snap.refs!==1)throw Error('History rewrite refused: additional branches or tags in '+repo);
        const receipt=await maintenance('convert',{...snap,rows:rows.map(({path,sha})=>({path,sha})),desired:target});
        if(receipt.processed!==rows.length)throw Error('Conversion receipt count mismatch');
        const actual=await repositorySnapshot(git,repo);if(actual.head!==receipt.head||actual.tree!==receipt.tree)throw Error('Remote snapshot verification failed');
       }else{await git.processBatch(rows,target);}
       verified+=rows.length;complete+=rows.length;progress.value=complete;
      }
    }else{for(const row of files){if(stopped)throw Error('Stopped');status(`Verifying ${c.title}`,`${verified+1} / ${files.length} · ${row.repo}/${row.path}`);if(await git.process(row,null))encrypted++;verified++;complete++;progress.value=complete;}}
    if(mode==='save'){const latest=await plan(c);if(await digest(te.encode(JSON.stringify(latest)))!==fingerprint)throw Error('Comic catalog changed during migration; save again to reconcile new files');await record(c,target,'verified',fingerprint);dirty.delete(c.slug);}
    else {const all=encrypted===files.length,none=encrypted===0;await record(c,all,all||none?'verified':'mixed',fingerprint);desired.set(c.slug,all);dirty.delete(c.slug);}
   }catch(e){failures.push(c.title+': '+e.message);if(mode==='save')dirty.add(c.slug);if(e.status===401||e.authFailure)break;}
   render();
  }
 }finally{logActivity(`${mode} finished · ${complete} completed · ${failures.length} errors${stopped?' · stopped':''}`);if(auditHeartbeat!==null)clearInterval(auditHeartbeat);busy=false;git.clearCredentials();render();const heading=stopped?'Stopped; verified commits retained.':failures.length?'Completed with errors.':'All selected work verified.';if(mode!=='audit')status(heading,`${complete} / ${total} source files verified.${failures.length?' '+failures.join(' | '):''}`);else if($('#audit-results').hidden)status('Repository audit did not finish.',failures.join(' | '));}
}
async function start(mode){if(navigator.locks){await navigator.locks.request('open-reader-encrypt-migration',{ifAvailable:true},async lock=>{if(!lock){status('A migration is already running in another tab.');return;}await run(mode);});}else await run(mode);}
$('#search').oninput=render;save.onclick=()=>start('save').catch(e=>status(e.message));verify.onclick=()=>start('verify').catch(e=>status(e.message));audit.onclick=()=>start('audit').catch(e=>status(e.message));$('#resume-audit').onclick=()=>start('resume').catch(e=>status(e.message));cancel.onclick=()=>{stopped=true;cancel.disabled=true;status('Stopping after current request…');};window.addEventListener('beforeunload',e=>{if(busy){e.preventDefault();e.returnValue='';}});
const load=()=>init().catch(e=>status('Library unavailable: '+e.message));if(window.ORNavigation?.run)window.ORNavigation.run(load,'Encrypt catalog');else load();

function showAudit(results,failures,total,stopped){
 const el=$('#audit-results'),body=$('#audit-body'),flagged=results.filter(r=>r.issues.length),prior=results.filter(r=>r.previouslyClean).length,fresh=results.length-prior;body.replaceChildren();
 const mib=n=>(n/1024**2).toFixed(1)+' MiB';
 for(const r of results.slice().sort((a,b)=>b.issues.length-a.issues.length||b.reportedBytes-a.reportedBytes)){
  const tr=document.createElement('tr');for(const value of [r.repo,mib(r.reportedBytes),mib(r.liveBytes),mib(r.reachableBlobBytes),mib(r.historicalOnlyBytes),String(r.commits),String(r.files),String(r.indexed),(r.redistributed?`Redistributed ${r.redistributed} panels; `:r.repaired?'History compacted; ':'')+(r.previouslyClean?'Previously clean · not rechecked':r.issues.join('; ')||'No measured issue')]){const td=document.createElement('td');td.textContent=value;tr.append(td);}body.append(tr);
 }
 el.hidden=false;$('#audit-summary').textContent=`${fresh} newly checked / ${total} · ${prior} previously clean, not rechecked · ${results.filter(r=>r.repaired).length} repaired · ${flagged.length} flagged · ${failures.length} errors`;
 $('#audit-export').onclick=()=>{const blob=new Blob([JSON.stringify({generatedAt:new Date().toISOString(),scope:'All catalog-referenced private comic repositories; all listed branches and tags; reachable unique blob metadata',results,failures,stopped,previouslyClean:prior,newlyChecked:fresh,expectedRepositories:total},null,2)],{type:'application/json'}),url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='open-reader-repository-audit.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
 status(stopped?'Audit stopped.':failures.length||results.length!==total?'Audit incomplete.':flagged.length?'Repository capacity issues found.':prior?'Resume finished; previously clean repositories not rechecked.':'No measured repository capacity issues.',`${fresh} newly checked / ${total} · ${prior} previously clean, not rechecked. Counting uses metadata only; local repairs use Git. History counts unique reachable blobs. ${failures.join(' | ')}`);
}
