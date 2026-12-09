// Read-only history scan. GitHub tree metadata only: no blob payloads.
const oid=s=>typeof s==='string'&&/^[a-f0-9]{40}$/.test(s);
const total=m=>[...m.values()].reduce((a,b)=>a+b,0);
const get=async(g,r,p)=>await (await g.request(g.url(r,p))).json();
const TEMP_HTTP=new Set([408,425,429,500,502,503,504,520,521,522,523,524]);
export function retryableAuditError(e){
 const message=String(e?.message||e||'');
 // Older Workers wrap rejected credentials in 503. Do not retry a genuine
 // permission/scope denial, including a rejected installation token (422).
 if(/\b(?:401|403|404|422)\b/.test(message)&&!/rate limit|cooldown/i.test(message))return false;
 if(/not configured|not in verified|invalid scoped|refusing|unexpected or non-private|did not confirm repository-scoped|invalid archive authorization/i.test(message))return false;
 if(e?.status)return TEMP_HTTP.has(Number(e.status));
 return e instanceof TypeError||['TimeoutError','AbortError','NetworkError'].includes(e?.name)||/signal timed out|timed? out|network error|failed to fetch|refs changed during audit/i.test(message);
}
export async function auditDelay(ms,{pause,report=()=>{},stopped=()=>false,label='Temporary provider failure'}={}){
 for(let left=ms;left>0;left-=1000){if(stopped())throw Error('Stopped');report(`${label} · retry in ${Math.ceil(left/1000)}s`);await pause(Math.min(1000,left));}
 if(stopped())throw Error('Stopped');
}
export async function retryAuthorization(request,{pause,report=()=>{},stopped=()=>false,attempts=6,retryable=retryableAuditError}={}){
 for(let i=0;;i++){
  if(stopped())throw Error('Stopped');
  let response;try{response=await request();}catch(e){if(stopped()||i>=attempts-1||!retryable(e))throw e;}
  if(response){
   if(!TEMP_HTTP.has(response.status)||i>=attempts-1)return response;
   const detail=await response.clone?.().text().catch(()=> '')||'';
   if(!retryable({status:response.status,message:detail}))return response;
  }
  const retry=response?.headers?.get('Retry-After');const after=retry?(/^\d+(?:\.\d+)?$/.test(retry)?Number(retry)*1000:Math.max(0,Date.parse(retry)-Date.now())||0):0;
  await auditDelay(Math.max(after,Math.min(60,2**(i+1))*1000),{pause,report,stopped,label:'GitHub App temporarily unavailable'});
 }
}
// Defer a failed read-only repository check until the other repositories
// have had their turn. Do not replay a repair or other mutation.
export async function auditReadWaves(batch,check,{concurrency=4,rounds=4,pause=ms=>new Promise(r=>setTimeout(r,ms)),stopped=()=>false,onStart=()=>{},onDeferred=()=>{},onSettled=()=>{},report=()=>{}}={}){
 let pending=batch.slice(),settled=[];
 for(let round=0;pending.length&&!stopped();round++){
  if(round){try{await auditDelay(Math.min(120,30*2**(round-1))*1000,{pause,stopped,report,label:`${pending.length} repository checks deferred`});}catch(e){if(stopped())break;throw e;}}
  const current=pending;pending=[];let cursor=0;
  async function reader(){while(!stopped()&&cursor<current.length){const item=current[cursor++];onStart(item,round);let entry;
   try{entry={item,result:await check(item)};}catch(error){entry={item,error};}
   if(stopped())break;
   if(entry.error&&retryableAuditError(entry.error)&&round+1<rounds){pending.push(item);onDeferred(item,entry.error,round+1);}
   else{settled.push(entry);onSettled(item,entry);}
  }}
  await Promise.all(Array.from({length:Math.min(concurrency,current.length)},reader));
 }
 return settled;
}
export async function historyRefs(g,repo){
 const refs=[];
 for(const kind of ['heads','tags']){
  let path=`/git/matching-refs/${kind}/`;const seen=new Set();
  while(path){if(seen.has(path))throw Error('Repeated Git reference page');seen.add(path);
   const response=await g.request(g.url(repo,path));const rows=await response.json();
   if(!Array.isArray(rows))throw Error('Invalid Git reference listing');
   for(const r of rows){if(!r.ref?.startsWith(`refs/${kind}/`)||!oid(r.object?.sha))throw Error('Invalid Git reference');refs.push([r.ref,r.object.sha,r.object.type]);}
   const next=response.headers?.get('Link')?.match(/<([^>]+)>;\s*rel="next"/);path=null;
   if(next){const url=new URL(next[1]),base=new URL(g.url(repo,`/git/matching-refs/${kind}/`));if(url.origin!==base.origin||url.pathname!==base.pathname)throw Error('Unexpected reference pagination URL');path='/git/matching-refs/'+kind+'/'+url.search;}
  }
 }
 if(new Set(refs.map(r=>r[0])).size!==refs.length)throw Error('Duplicate Git references');
 return refs.sort((a,b)=>a[0].localeCompare(b[0]));
}
// Object IDs are immutable. Persist only metadata, never credentials or image bytes.
// Keep a separate record for each repository so one cache miss cannot invalidate
// other volumes. A missing/unavailable cache is always a full scan, not a pass.
export function metadataCache(owner,storage=globalThis.indexedDB){
 let db;
 const open=()=>db??=new Promise((resolve,reject)=>{const r=storage.open('or-history-objects-v1',1);r.onupgradeneeded=()=>r.result.createObjectStore('repos');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);r.onblocked=()=>reject(Error('History cache blocked'));});
 const use=async(repo,write,value)=>{if(!storage)return null;try{const d=await open();return await new Promise((resolve,reject)=>{const tx=d.transaction('repos',write?'readwrite':'readonly'),store=tx.objectStore('repos'),r=write?store.put(value,owner+':'+repo):store.get(owner+':'+repo);tx.oncomplete=()=>resolve(write?null:r.result||null);tx.onabort=tx.onerror=()=>reject(tx.error);});}catch{return null;}};
 const setMany=async entries=>{if(!storage||!entries.length)return;try{const d=await open();await new Promise((resolve,reject)=>{const tx=d.transaction('repos','readwrite'),store=tx.objectStore('repos');for(const [key,value] of entries)store.put(value,owner+':'+key);tx.oncomplete=resolve;tx.onabort=tx.onerror=()=>reject(tx.error);});}catch{ /* cache unavailable: never infer a pass */ }};
 const getMany=async keys=>{if(!storage||!keys.length)return new Map();try{const d=await open();return await new Promise((resolve,reject)=>{const tx=d.transaction('repos','readonly'),store=tx.objectStore('repos'),found=new Map();for(const key of keys){const r=store.get(owner+':'+key);r.onsuccess=()=>{if(r.result)found.set(key,r.result);};}tx.oncomplete=()=>resolve(found);tx.onabort=tx.onerror=()=>reject(tx.error);});}catch{return new Map();}};
 return {get:repo=>use(repo,false),set:(repo,value)=>use(repo,true,value),setMany,getMany};
}
// Reuse historical objects only if their complete metadata is available. Walk
// ancestry from current refs, not from every cached commit: rewritten/deleted
// histories must disappear from the reachable totals.
export async function scanHistory(g,repo,liveTree,refs,{report=()=>{},objects=null}={}){
 const live=new Map(),blobs=new Map(),seenTrees=new Set([liveTree.sha]),commits=new Set(),roots=new Set(),tags=new Set(),tips=new Set();let requests=0,nonCommitRefs=0,cacheHits=0;
 const cached=await objects?.get(repo),graph=new Map(Array.isArray(cached?.graph)?cached.graph:[]),treeCache=new Map(Array.isArray(cached?.trees)?cached.trees:[]),tagCache=new Map(Array.isArray(cached?.tags)?cached.tags:[]);
 const stop=()=>{if(g.stopped())throw Error('Stopped');};
 function add(e,into=blobs){if(!oid(e.sha)||!Number.isSafeInteger(e.size)||e.size<0)throw Error('Invalid historical blob metadata');const old=into.get(e.sha);if(old!==undefined&&old!==e.size)throw Error('Inconsistent historical blob size');into.set(e.sha,e.size);}
 const compact=e=>{if(!oid(e.sha)||typeof e.type!=='string'||(e.type==='blob'&&(!Number.isSafeInteger(e.size)||e.size<0)))throw Error('Invalid historical object metadata');return {type:e.type,sha:e.sha,...(e.type==='blob'?{size:e.size}:{})};};
 let persisted=0;
 const persistPartial=async(force=false)=>{if(!objects||(!force&&requests-persisted<10))return;await objects.set(repo,{graph:[...graph],trees:[...treeCache],tags:[...tagCache]});persisted=requests;};
 // Seed all complete live subtree metadata for a future audit where these
 // trees have become historical. The recursive listing includes path names.
 const liveDirs=new Map([['',liveTree.sha]]),liveChildren=new Map();
 for(const e of liveTree.entries){if(e.type==='blob'){add(e,live);add(e);}else if(e.type==='tree'){if(!oid(e.sha))throw Error('Invalid live subtree');seenTrees.add(e.sha);liveDirs.set(e.path,e.sha);}}
 for(const e of liveTree.entries){const parent=e.path.includes('/')?e.path.slice(0,e.path.lastIndexOf('/')):'';if(liveDirs.has(parent)){if(!liveChildren.has(parent))liveChildren.set(parent,[]);liveChildren.get(parent).push(compact(e));}}
 for(const [path,sha] of liveDirs)treeCache.set(sha,liveChildren.get(path)||[]);
 try{
 for(const [ref,sha,type] of refs){let id=sha,t=type;const chain=new Set();while(t==='tag'){stop();if(chain.has(id))throw Error('Tag cycle');chain.add(id);tags.add(id);let obj=tagCache.get(id);if(!obj||!oid(obj.sha)||typeof obj.type!=='string'){const response=await get(g,repo,'/git/tags/'+id);requests++;obj=response.object;if(!oid(obj?.sha))throw Error('Invalid tag target');tagCache.set(id,obj);await persistPartial();}else cacheHits++;id=obj.sha;t=obj.type;}if(t==='commit')tips.add(id);else if(t==='tree')roots.add(id);else {nonCommitRefs++;report('Non-commit reference: '+ref);}}
 const validNode=n=>n&&oid(n.tree)&&Array.isArray(n.parents)&&n.parents.every(oid);
 // A list request can populate 100 commit nodes. On append-only histories,
 // the frontier typically closes after one page; cached ancestor nodes prove
 // completeness even for merges and multiple refs. Never assume a known tip
 // alone proves that an entire page or branch has been scanned.
 for(const tip of tips){
  if(commits.has(tip))continue;
  let page=0,legacy=false,done=false;const pending=[tip],discovered=new Set(),missing=new Set(),listed=new Set();
  function traverse(){while(pending.length){const id=pending.pop();if(commits.has(id)||discovered.has(id))continue;const node=graph.get(id);if(!validNode(node)){missing.add(id);continue;}missing.delete(id);discovered.add(id);roots.add(node.tree);for(const p of node.parents)pending.push(p);}}
  traverse();
  while(missing.size&&!done){stop();page++;const rows=await get(g,repo,`/commits?sha=${tip}&per_page=100&page=${page}`);requests++;if(!Array.isArray(rows))throw Error('Invalid commit listing');
   for(const c of rows){listed.add(c.sha);const tree=c.commit?.tree?.sha;if(!oid(c.sha)||!oid(tree))throw Error('Invalid commit/tree identity');if(!Array.isArray(c.parents)||!c.parents.every(p=>oid(p.sha))){legacy=true;}else graph.set(c.sha,{tree,parents:c.parents.map(p=>p.sha)});roots.add(tree);if(legacy)discovered.add(c.sha);}
   if(legacy){ // Old mocks/compatible API responses without parent metadata:
    // exhaust pagination, as in the original full audit; no early cutoff.
    for(const id of listed)discovered.add(id);if(rows.length<100){missing.clear();done=true;}
   }else{for(const id of missing)pending.push(id);missing.clear();traverse();if(rows.length<100&&missing.size)throw Error('Incomplete commit ancestry');}
   await persistPartial();
   report(`${commits.size+discovered.size} unique commits · ${blobs.size} unique blobs`);if(page>100000)throw Error('Commit pagination did not terminate');
  }
  if(!page)cacheHits++;for(const id of discovered)commits.add(id);
 }
 const stack=[...roots];while(stack.length){stop();const sha=stack.pop();if(seenTrees.has(sha))continue;
  let entries=treeCache.get(sha);if(!Array.isArray(entries)){const t=await get(g,repo,'/git/trees/'+sha);requests++;if(t.sha!==sha||t.truncated!==false||!Array.isArray(t.tree))throw Error('Incomplete historical tree');entries=t.tree.map(compact);treeCache.set(sha,entries);await persistPartial();}else cacheHits++;
  seenTrees.add(sha);for(const e of entries){if(e.type==='blob')add(e);else if(e.type==='tree'){if(!oid(e.sha))throw Error('Invalid historical subtree');if(!seenTrees.has(e.sha))stack.push(e.sha);}}
  if(requests%10===0)report(`${commits.size} unique commits · ${blobs.size} unique blobs · ${seenTrees.size} trees`);
 }
 if(nonCommitRefs)throw Error('Non-commit/non-tree references require additional object inspection');
 // Retain only the reachable metadata; this bounds cache growth after history
 // rewrites. Cache failures never suppress a real audit.
 await objects?.set(repo,{graph:[...graph].filter(([id,n])=>commits.has(id)&&validNode(n)),trees:[...treeCache].filter(([id])=>seenTrees.has(id)),tags:[...tagCache].filter(([id])=>tags.has(id))});
 }catch(error){await persistPartial(true);throw error;}
 const historical=[...blobs].filter(([sha])=>!live.has(sha));return {commits:commits.size,refs:refs.length,trees:seenTrees.size,tags:tags.size,uniqueBlobs:blobs.size,reachableBlobBytes:total(blobs),historicalOnlyBytes:historical.reduce((s,[,n])=>s+n,0),historicalOnlyBlobs:historical.length,largestHistoricalBlob:historical.reduce((m,[,n])=>Math.max(m,n),0),historyRequests:requests,metadataCacheHits:cacheHits};
}
