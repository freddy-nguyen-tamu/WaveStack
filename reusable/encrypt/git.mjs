import {historyRefs,scanHistory} from './history.mjs';
import {convertStorage,inspectStorage} from './codec.mjs';
const te=new TextEncoder();
const hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function b64(bytes){const chunks=[];for(let i=0;i<bytes.length;i+=16384)chunks.push(String.fromCharCode(...bytes.subarray(i,i+16384)));return btoa(chunks.join(''));}
export async function gitSha(bytes){const head=te.encode(`blob ${bytes.length}\0`),all=new Uint8Array(head.length+bytes.length);all.set(head);all.set(bytes,head.length);return hex(await crypto.subtle.digest('SHA-1',all));}
export function safePlan(slug,files){
 if(!/^[a-z0-9][a-z0-9-]{0,159}$/.test(slug)||!Array.isArray(files))throw Error('Invalid comic plan');
 const rows=new Map();for(const f of files){
  const {repo,path,sha}=f;
  if(typeof repo!=='string'||typeof path!=='string'||!/^[a-f0-9]{64}$/.test(sha||''))throw Error('Invalid archive storage record');
  const dedicated=repo.startsWith(slug+'-vol-')&&/^\d{3,16}$/.test(repo.slice(slug.length+5));
  const shared=repo==='open-reader'&&['partial/','overrides/','manual-imports/'].some(prefix=>path.startsWith(prefix+slug+'/'));
  if(!dedicated&&!shared||!path.split('/').every(s=>/^[A-Za-z0-9_.-]+$/.test(s)&&s!=='.'&&s!=='..'))throw Error('Unsafe repository/path: '+repo+'/'+path);
  if(dedicated&&!/^(?:chapters\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\.(?:jpe?g|png|webp|gif|avif|bmp)|pages\/[a-f0-9]{64}\.(?:png|jpg)|packs\/[a-f0-9]{64}\.bin)$/i.test(path))throw Error('Unsupported archive file: '+path);
  if(shared&&!/\.(?:jpe?g|png|webp|gif|avif|bmp)$/i.test(path))throw Error('Unsupported shared image: '+path);
  const k=repo+'/'+path,previous=rows.get(k);if(previous&&previous.sha!==sha)throw Error('Conflicting original image hashes: '+k);
  rows.set(k,{repo,path,sha});
 }
 return [...rows.values()].sort((a,b)=>(a.repo+'/'+a.path).localeCompare(b.repo+'/'+b.path));
}
export function nativePlan(slug,manifest,overrides=[]){
 if(!Array.isArray(manifest?.chapters))throw Error('Archive manifest unavailable');
 const files=[];
 for(const ch of manifest.chapters){if(!Array.isArray(ch.images))throw Error('Chapter has no image catalog');for(const im of ch.images){
  if(im.placeholder===true)continue;
  let origin=im.github;
  if(!origin){let u;try{u=new URL(im.url)}catch{}if(!u||u.protocol!=='https:'||u.username||u.password||u.port||u.search||u.hash||!u.hostname.endsWith('.pages.dev'))throw Error('Unmapped legacy asset: '+String(im.url));origin={repo:u.hostname.slice(0,-10),path:decodeURIComponent(u.pathname.slice(1))};}
  files.push({repo:origin.repo,path:origin.path,sha:im.sha256});
 }}
 return safePlan(slug,files.concat(overrides));
}
const oid=s=>typeof s==='string'&&/^[a-f0-9]{40}$/.test(s);
export const receiptKey=row=>row.repo+'/'+row.path;
export const fileReceipt=(row,target,sha,size)=>({version:1,original:row.sha,target,sha,size});
export function receiptMatches(receipt,row,target,entry){
 return receipt?.version===1&&receipt.original===row.sha&&receipt.target===target&&oid(receipt.sha)&&entry?.sha===receipt.sha&&Number.isSafeInteger(receipt.size)&&receipt.size>0&&entry.size===receipt.size&&receipt.size<AUDIT_LIMITS.objectBytes;
}
export async function indexedTree(git,repo,root){
 const tree=await auditTree(git,repo,root);
 if(tree.sha!==root)throw Error('Pinned tree identity mismatch');
 const entries=new Map();for(const e of tree.entries){if(entries.has(e.path))throw Error('Duplicate tree path');entries.set(e.path,e);}
 return {sha:root,entries};
}
// Migrate the old 32-file checkpoint into object-specific receipts. The old
// record proved a prefix at its immutable tree, NOT at an arbitrary new head.
export async function migrateBatchCheckpoint(git,repo,rows,target,prior,hash,current,receipts){
 if(prior?.fingerprint!==hash||!oid(prior.tree)||!oid(prior.head)||!Number.isSafeInteger(prior.done)||prior.done<1||prior.done>rows.length)return 0;
 let old=current;
 if(current.sha!==prior.tree){try{old=await indexedTree(git,repo,prior.tree);}catch(e){if(e.status===404||e.status===410)return 0;throw e;}}
 const writes=[];let prefix=0;
 for(const row of rows.slice(0,prior.done)){
  const e=old.entries.get(row.path);if(e?.type!=='blob'||!['100644','100755'].includes(e.mode)||!oid(e.sha)||!Number.isSafeInteger(e.size)||e.size<1||e.size>=AUDIT_LIMITS.objectBytes)continue;
  const r=fileReceipt(row,target,e.sha,e.size),now=current.entries.get(row.path);
  if(now?.type!=='blob'||!['100644','100755'].includes(now.mode)||!receiptMatches(r,row,target,now))continue;
  writes.push([receiptKey(row),r]);if(rows[prefix]===row)prefix++;
 }
 if(receipts.setMany)await receipts.setMany(writes);else for(const [key,value] of writes)await receipts.set(key,value);
 return prefix;
}
export class GitArchive {
 constructor(owner,token,{report=()=>{},stopped=()=>false,fetcher=fetch,pause=sleep,clock=()=>Date.now(),maxReadCooldowns=Infinity}={}){if(!/^[A-Za-z0-9-]{1,39}$/.test(owner)||!token)throw Error('GitHub account/token required');Object.assign(this,{owner,token,report,stopped,fetcher,pause,clock,maxReadCooldowns});this.repos=new Map();this.credentials=new Map();this.lastWrite=0;}
 clearCredentials(){this.credentials.clear();}
 async access(repo,refresh=false){if(typeof this.token!=='function')return this.token;if(refresh)this.credentials.delete(repo);const old=this.credentials.get(repo);if(old&&Date.parse(old.expires_at)>this.clock()+120000)return old.token;const t=await this.token(repo);if(t?.owner!==this.owner||t.repo!==repo||typeof t.token!=='string'||!t.token||!Number.isFinite(Date.parse(t.expires_at))||Date.parse(t.expires_at)<=this.clock()+120000){const e=Error('Invalid scoped GitHub App credential');e.authFailure=true;throw e;}this.credentials.set(repo,t);return t.token;}
 url(repo,rest=''){return `https://api.github.com/repos/${this.owner}/${repo}${rest}`;}
 async request(url,{method='GET',body,accept='application/vnd.github+json',retry=true,beforeAttempt=null}={}){
  const match=new URL(url).pathname.match(/^\/repos\/([^/]+)\/([^/]+)(?:\/|$)/);if(!match||match[1]!==this.owner||new URL(url).origin!=='https://api.github.com')throw Error('Unexpected GitHub URL');const repo=match[2];let attempt=0,throttles=0,renewed=false;for(;;){
   if(this.stopped())throw Error('Stopped; verified commits retained');
   if(method!=='GET'){const wait=1100-(this.clock()-this.lastWrite);if(wait>0)await this.pause(wait);this.lastWrite=this.clock();}
   let response;const credential=await this.access(repo);if(beforeAttempt){await beforeAttempt();if(this.stopped())throw Error('Stopped before publication');}
   try{response=await this.fetcher(url,{method,headers:{Authorization:'Bearer '+credential,Accept:accept,'X-GitHub-Api-Version':'2022-11-28',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),cache:'no-store',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(120000)});}catch(e){if(method!=='GET'||!retry||attempt++>=4)throw e;this.report(`${repo}: network error ${e.name||'Error'}; retry ${attempt} in ${2**attempt}s`,repo);await this.pause(1000*2**attempt);continue;}
   if(response.ok)return response;
   if(response.status===401&&typeof this.token==='function'&&!renewed){renewed=true;await this.access(repo,true);continue;}
   const detail=await response.clone().text().catch(()=>''),retryAfter=response.headers.get('Retry-After'),remaining=response.headers.get('X-RateLimit-Remaining');
   const limited=response.status===429||response.status===403&&(retryAfter||remaining==='0'||/secondary rate limit|abuse detection|rate limit exceeded/i.test(detail));
   if(limited){const local=response.headers.get('X-OR-Cooldown-Source')==='local shared quota';if(!local&&method==='GET'&&throttles>=this.maxReadCooldowns){const e=Error('GitHub HTTP 429: repeated cooldown; defer read-only repository check');e.status=429;throw e;}const now=this.clock(),numeric=retryAfter!==null&&/^\d+(?:\.\d+)?$/.test(retryAfter)?Number(retryAfter):NaN,date=Number.isFinite(numeric)?NaN:Date.parse(retryAfter||''),reset=remaining==='0'?Number(response.headers.get('X-RateLimit-Reset'))*1000:0;
    const waits=[numeric,Number.isFinite(date)?(date-now)/1000:NaN,reset>0?(reset-now)/1000+5:NaN].filter(Number.isFinite);
    const delay=Math.max(1,Math.ceil(waits.length?Math.max(...waits):Math.min(3600,60*2**Math.min(throttles,6))));if(!local)throttles++;
    const source=response.headers.get('X-OR-Cooldown-Source')||('GitHub HTTP '+response.status),reason=response.headers.get('X-OR-Cooldown-Reason');
    const until=now+delay*1000;while(this.clock()<until){if(this.stopped())throw Error('Stopped during cooldown; verified commits retained');this.report(`${repo}: ${source}${reason?' · '+reason:''} · cooldown ${Math.ceil((until-this.clock())/1000)}s · retry ${throttles}`,repo);await this.pause(Math.min(1000,until-this.clock()));}this.report(`${repo}: cooldown ended; retrying request (${throttles})`,repo);continue;
   }
   if(method==='GET'&&retry&&[408,500,502,503,504].includes(response.status)&&attempt++<4){this.report(`${repo}: HTTP ${response.status}; retry ${attempt} in ${2**attempt}s`,repo);await this.pause(1000*2**attempt);continue;}
   const err=Error(`GitHub HTTP ${response.status}: ${detail.slice(0,250)}`);err.status=response.status;throw err;
  }
 }
 async repo(repo){if(this.repos.has(repo))return this.repos.get(repo);const data=await (await this.request(this.url(repo))).json();if(data.private!==true||data.archived||data.disabled||data.owner?.login?.toLowerCase()!==this.owner.toLowerCase()||data.name!==repo||!data.default_branch)throw Error('Refusing non-private, archived or unexpected repository: '+repo);this.repos.set(repo,data.default_branch);return data.default_branch;}
 contents(row,branch){return this.url(row.repo,'/contents/'+row.path.split('/').map(encodeURIComponent).join('/')+'?ref='+encodeURIComponent(branch));}
 async meta(row,branch){const meta=await (await this.request(this.contents(row,branch),{accept:'application/vnd.github.object+json'})).json();if(meta.type!=='file'||meta.path!==row.path||!/^[a-f0-9]{40}$/.test(meta.sha||'')||!Number.isSafeInteger(meta.size)||meta.size<1)throw Error('Unexpected GitHub file metadata: '+row.path);return meta;}
 async raw(row,meta){const resp=await this.request(this.url(row.repo,'/git/blobs/'+meta.sha),{accept:'application/vnd.github.raw+json'});let bytes=new Uint8Array(await resp.arrayBuffer());if(bytes.length!==meta.size||await gitSha(bytes)!==meta.sha){let b;try{b=JSON.parse(new TextDecoder().decode(bytes))}catch{}if(b?.encoding==='base64'&&typeof b.content==='string')bytes=Uint8Array.from(atob(b.content.replace(/\s/g,'')),x=>x.charCodeAt(0));if(bytes.length!==meta.size||await gitSha(bytes)!==meta.sha)throw Error('GitHub blob readback mismatch: '+row.path);}return bytes;}
 async processBatch(rows,desired,{expected=null,onProgress=()=>{},receipts=null,treeIndex=null,reserveBytes=async()=>{}}={}){
  if(!rows.length&&!expected?.repo)throw Error('Empty repository batch');
  const repo=rows[0]?.repo||expected.repo;if(rows.some(r=>r.repo!==repo))throw Error('Mixed repository batch');
  const snap=await repositorySnapshot(this,repo),entries=[],proof=[];
  assertSnapshotArchive(snap);
  if(expected&&(expected.head!==snap.head||expected.tree!==snap.tree||expected.branch!==snap.branch))throw Error('Repository changed before batch; retry from verified state');
  if(!treeIndex||treeIndex.sha!==snap.tree)treeIndex=await indexedTree(this,repo,snap.tree);
  let processed=0;
  const emit=(stage,path='',checkpoint=0)=>onProgress({repo,stage,path,processed,checkpoint});
  const post=async(path,body)=>(await (await this.request(this.url(repo,path),{method:'POST',body,retry:false})).json());
  for(const row of rows){
   if(this.stopped())throw Error('Stopped; verified commits retained');
   const pinned=treeIndex?.sha===snap.tree?treeIndex.entries.get(row.path):null;
   if(treeIndex?.sha===snap.tree&&(!pinned||pinned.type!=='blob'||!['100644','100755'].includes(pinned.mode)))throw Error('Indexed file missing or not regular: '+row.path);
   const meta=pinned;if(!meta)throw Error('Missing pinned file metadata');
   const prior=await receipts?.get(receiptKey(row));
   if(receiptMatches(prior,row,desired,meta)){
    proof.push({path:row.path,sha:meta.sha,size:meta.size});processed++;emit('Previously verified file reused',row.path);continue;
   }
   if(meta.size>=AUDIT_LIMITS.objectBytes)throw Error('File exceeds Git object guard: '+row.path);
   emit('Downloading and checking Git hash',row.path);const bytes=await this.raw(row,meta);
   emit('Checking original hash and storage format',row.path);const next=await convertStorage(bytes,row.sha,desired);
   let sha=meta.sha;
   if(next.changed){
    emit('Calculating new blob hash',row.path);sha=await gitSha(next.bytes);
    await reserveBytes(next.bytes.length);
    emit('Uploading verified blob',row.path);const created=await post('/git/blobs',{content:b64(next.bytes),encoding:'base64'});
    if(created.sha!==sha)throw Error('Blob creation verification failed');
    entries.push({path:row.path,mode:meta.mode,type:'blob',sha});
   }
   // A candidate is safe before publication: it is reusable only when the
   // current pinned remote tree contains this exact checked Git object.
   await receipts?.set(receiptKey(row),fileReceipt(row,desired,sha,next.bytes.length));
   proof.push({path:row.path,sha,size:next.bytes.length});processed++;emit(next.changed?'File prepared':'File already in requested format',row.path);
  }
  let head=snap.head,tree=snap.tree,publicationError=null,checkedTree=treeIndex;
  const needsRoot=entries.length>0||snap.parentCount>0;
  if(needsRoot){
   if(entries.length){emit('Constructing batch tree');const t=await post('/git/trees',{base_tree:tree,tree:entries});if(!oid(t.sha))throw Error('Invalid new tree');tree=t.sha;checkedTree=await indexedTree(this,repo,tree);assertTreeReplacement(treeIndex,checkedTree,entries);}
   // Validate the full replacement tree BEFORE moving the ref. It must preserve
   // every untouched blob and mode, including non-image archive metadata.
   for(const item of proof){const entry=checkedTree.entries.get(item.path);if(entry?.sha!==item.sha||entry.size!==item.size||entry.type!=='blob')throw Error('Prepared file identity differs: '+item.path);}
   emit('Creating parentless archive snapshot');const commit=await post('/git/commits',{message:'Replace verified private archive snapshot',tree,parents:[]});if(!oid(commit.sha)||commit.tree?.sha!==tree||!Array.isArray(commit.parents)||commit.parents.length!==0)throw Error('GitHub did not create a verified parentless commit');head=commit.sha;
   const branchPath='/git/refs/heads/'+snap.branch.split('/').map(encodeURIComponent).join('/');
   const guard=async()=>{const current=await repositorySnapshot(this,repo);assertSnapshotArchive(current);if(current.head!==snap.head||current.tree!==snap.tree||current.branch!==snap.branch)throw Error('Repository changed before snapshot replacement; refusing overwrite');
    const exact=await (await this.request(this.url(repo,'/git/ref/heads/'+snap.branch.split('/').map(encodeURIComponent).join('/')))).json();if(exact.ref!=='refs/heads/'+snap.branch||exact.object?.sha!==snap.head||exact.object?.type!=='commit')throw Error('Direct branch reference differs; refusing overwrite');};
   emit('Publishing single snapshot');
   // REST ref updates do not offer compare-and-swap. Require exclusive use of
   // this archive; recheck refs immediately before every attempted PATCH,
   // including retries after quota waits. Never blindly replay an uncertain PATCH.
   let guarded=false;try{await this.request(this.url(repo,branchPath),{method:'PATCH',body:{sha:head,force:true},retry:false,beforeAttempt:async()=>{guarded=false;await guard();guarded=true;}});}catch(e){
    if(!guarded||this.stopped()||e.authFailure||e.name==='ProviderCooldownStop'||[401,403,422].includes(e.status))throw e;publicationError=e;
   }
  }
  emit('Checking published single snapshot');
  const verified=await verifyPublishedSnapshot(this,repo,snap,head,tree,{report:emit,publicationError,requireRoot:true});
  for(const item of proof){const entry=checkedTree.entries.get(item.path);if(entry?.sha!==item.sha||entry.size!==item.size||entry.type!=='blob')throw Error('Published file identity differs: '+item.path);}
  emit('Remote checkpoint verified','',rows.length);
  return {snapshot:verified,before:snap,processed:rows.length,changed:entries.length,treeIndex:checkedTree};
 }
 async process(row,desired){if(desired!==null)throw Error('Use verified snapshot Save for writes');const branch=await this.repo(row.repo),meta=await this.meta(row,branch),bytes=await this.raw(row,meta);return (await inspectStorage(bytes,row.sha)).encrypted;}

}

// Metadata-only repository capacity audit. Never fetch a blob or rewrite a ref.
export const AUDIT_LIMITS=Object.freeze({volumeBytes:700*1024**2,volumeFiles:18000,repoBytes:10_000_000_000,objectBytes:100*1024**2,width:3000,depth:50});
export async function auditTree(git,repo,branch){
 const get=async(ref,recursive=false)=>{const r=await git.request(git.url(repo,'/git/trees/'+encodeURIComponent(ref)+(recursive?'?recursive=1':'')));const t=await r.json();if(!/^[a-f0-9]{40}$/.test(t.sha||'')||!Array.isArray(t.tree)||typeof t.truncated!=='boolean')throw Error('Invalid Git tree metadata');return t;};
 const first=await get(branch,true);if(!first.truncated)return {sha:first.sha,entries:first.tree,requests:1};
 // Pin traversal to the immutable root tree, not a moving branch. Reuse
 // identical subtree responses, but count each directory occurrence.
 const cache=new Map(),entries=[],stack=[{sha:first.sha,prefix:''}];let requests=1;
 while(stack.length){if(git.stopped())throw Error('Stopped');const {sha,prefix}=stack.pop();let tree=cache.get(sha);if(!tree){tree=await get(sha);requests++;if(tree.sha!==sha||tree.truncated)throw Error('Incomplete non-recursive Git tree; audit cannot verify this repository');cache.set(sha,tree);}
  for(const e of tree.tree){if(typeof e.path!=='string'||!e.path||e.path.includes('/'))throw Error('Invalid subtree path');const path=prefix+e.path;entries.push({...e,path});if(e.type==='tree'){if(!/^[a-f0-9]{40}$/.test(e.sha||''))throw Error('Invalid subtree identity');stack.push({sha:e.sha,prefix:path+'/'});}}
 }
 return {sha:first.sha,entries,requests};
}
export function summarizeRepository(repo,info,tree,indexed,limits=AUDIT_LIMITS){
 const entries=new Map(),dirs=new Map(),objects=new Map(),issues=[];let liveBytes=0,files=0,maxFile=0,maxWidth=0,maxDepth=0,nonstandard=0,largeObjects=0;
 if(!Number.isSafeInteger(info.size)||info.size<0)throw Error('GitHub repository size is unavailable');
 for(const e of tree.entries){if(typeof e.path!=='string'||!e.path||entries.has(e.path))throw Error('Invalid or duplicate tree path');entries.set(e.path,e);const parts=e.path.split('/'),parent=parts.slice(0,-1).join('/');maxWidth=Math.max(maxWidth,dirs.set(parent,(dirs.get(parent)||0)+1).get(parent));maxDepth=Math.max(maxDepth,e.type==='tree'?parts.length:parts.length-1);
  if(e.type==='tree')continue;if(e.type!=='blob'){nonstandard++;continue;}if(!Number.isSafeInteger(e.size)||e.size<0||!/^[a-f0-9]{40}$/.test(e.sha||''))throw Error('Invalid Git blob metadata');files++;liveBytes+=e.size;maxFile=Math.max(maxFile,e.size);if(e.size>=limits.objectBytes)largeObjects++;objects.set(e.sha,e.size);
 }
 const reportedBytes=info.size*1024,uniqueBytes=[...objects.values()].reduce((a,b)=>a+b,0),missing=[];for(const path of indexed){const e=entries.get(path);if(!e||e.type!=='blob'||!['100644','100755'].includes(e.mode))missing.push(path);}
 if(reportedBytes>=limits.repoBytes)issues.push('GitHub reported repository size exceeds the 10 GB recommendation');
 if(repo!=='open-reader'&&liveBytes>limits.volumeBytes)issues.push('Live volume exceeds 700 MiB rotation target');
 if(repo!=='open-reader'&&files>=limits.volumeFiles)issues.push('Live volume reaches 18,000-file rotation target');
 if(largeObjects)issues.push(`${largeObjects} live blobs at or above the 100 MiB Git object guard`);
 if(maxWidth>limits.width)issues.push(`Directory width ${maxWidth} exceeds 3,000-entry recommendation`);
 if(maxDepth>limits.depth)issues.push(`Directory depth ${maxDepth} exceeds 50-level recommendation`);
 if(missing.length)issues.push(`${missing.length} indexed paths missing or not regular files`);
 if(nonstandard)issues.push(`${nonstandard} non-blob entries require manual inspection`);
 return {repo,branch:info.default_branch,tree:tree.sha,reportedBytes,liveBytes,uniqueBytes,files,indexed:indexed.size,missing,largeObjects,maxFile,maxWidth,maxDepth,requests:tree.requests,issues};
}
export function historyBudget(result,limits=AUDIT_LIMITS){
 const policyFlags=['Accumulated reachable history','Obsolete reachable blobs','Multiple archive commits','History repair requires'];
 const flags=result.issues.filter(x=>!policyFlags.some(p=>x.startsWith(p)));
 const dedicated=/^[a-z0-9][a-z0-9-]{0,159}-vol-[0-9]{3,16}$/.test(result.repo);
 const obsolete=result.historicalOnlyBytes>0||result.historicalOnlyBlobs>0;
 // A root snapshot also excludes older path versions whose blob happens to
 // remain live at another path. Such blobs do not inflate unique-byte totals.
 const multi=result.commits>1;
 const needsHistory=obsolete||multi;
 if(result.reachableBlobBytes>limits.repoBytes)flags.push('Accumulated reachable history exceeds 10 GB uncompressed blob budget');
 if(dedicated&&result.reachableBlobBytes>limits.volumeBytes&&obsolete)flags.push('Accumulated reachable history exceeds 700 MiB archive budget (uncompressed unique blobs)');
 if(obsolete)flags.push('Obsolete reachable blobs remain in history');
 if(dedicated&&multi)flags.push('Multiple archive commits; single-snapshot policy');
 const safe=dedicated&&result.refs===1&&!result.missing.length&&!result.largeObjects&&result.maxDepth<=limits.depth;
 result.redistributionCandidate=safe&&!result.repo.startsWith('import-')&&(result.liveBytes>limits.volumeBytes||result.files>=limits.volumeFiles||result.maxWidth>limits.width);
 result.compactionCandidate=safe&&needsHistory&&result.liveBytes<=limits.volumeBytes&&result.files<limits.volumeFiles&&result.maxWidth<=limits.width;
 if(needsHistory&&!result.compactionCandidate&&!result.redistributionCandidate)flags.push('History repair requires a supported dedicated single-ref volume within live capacity');
 result.issues=flags;
 return result;
}
export async function commitRoot(git,repo,head){
 const commit=await (await git.request(git.url(repo,'/git/commits/'+head))).json();
 if(commit.sha!==head||!/^([a-f0-9]{40})$/.test(commit.tree?.sha||''))throw Error('Invalid commit root tree identity');
 return commit.tree.sha;
}
export async function repositorySnapshot(git,repo){
 const branch=await git.repo(repo),refs=await historyRefs(git,repo),head=refs.find(r=>r[0]==='refs/heads/'+branch&&r[2]==='commit')?.[1];
 if(!head)throw Error('Default branch missing');
 const commit=await (await git.request(git.url(repo,'/git/commits/'+head))).json();
 if(commit.sha!==head||!oid(commit.tree?.sha))throw Error('Invalid commit root tree identity');
 const parentCount=Array.isArray(commit.parents)&&commit.parents.every(p=>oid(p.sha))?commit.parents.length:null;
 return {repo,branch,head,tree:commit.tree.sha,refs:refs.length,parentCount};
}
export function assertSnapshotArchive(snap){
 if(!/^[a-z0-9][a-z0-9-]{0,159}-vol-[0-9]{3,16}$/.test(snap.repo)||snap.refs!==1||!Number.isSafeInteger(snap.parentCount)||snap.parentCount<0)throw Error('Single-snapshot Save requires a dedicated archive with exactly one branch and no tags; shared or unverified repositories cannot be rewritten');
}
export function assertTreeReplacement(before,after,changes){
 const replacements=new Map(changes.map(e=>[e.path,e]));
 if(before.entries.size!==after.entries.size)throw Error('Replacement tree path count changed');
 for(const [path,old] of before.entries){const now=after.entries.get(path),change=replacements.get(path);if(!now||now.type!==old.type||now.mode!==old.mode)throw Error('Replacement tree changed path or mode: '+path);
  if(old.type==='tree')continue;
  if(now.sha!==(change?.sha||old.sha)||now.size!==old.size)throw Error('Replacement tree changed unexpected object: '+path);
 }
 for(const [path] of replacements)if(!before.entries.has(path))throw Error('Replacement added unplanned path: '+path);
}
// Bound a batch by byte capacity AND worst-case REST writes, not a fixed image
// count. No Cloudflare image upload: bytes go directly between browser/GitHub.
export function sizeSaveBatch(rows,offset,index,{byteBudget=AUDIT_LIMITS.volumeBytes,writeBudget=60}={}){
 if(!index?.entries||!Number.isFinite(byteBudget)||byteBudget<0||!Number.isInteger(writeBudget)||writeBudget<4)throw Error('Invalid batch capacity');
 let bytes=0,end=offset;const maxFiles=writeBudget-3; // blob + tree + commit + ref
 while(end<rows.length&&end-offset<maxFiles){const row=rows[end],entry=index.entries.get(row.path);if(entry?.type!=='blob'||!['100644','100755'].includes(entry.mode)||!Number.isSafeInteger(entry.size)||entry.size<1||entry.size>=AUDIT_LIMITS.objectBytes)throw Error('Invalid or oversized indexed file: '+row.path);
  if(bytes+entry.size>byteBudget)break;bytes+=entry.size;end++;
 }
 if(end===offset&&offset<rows.length)throw Error('Insufficient repository storage headroom for next file; waiting for provider garbage collection may be necessary');
 return {rows:rows.slice(offset,end),bytes};
}
// GitHub's mutable reference listing can lag a successful non-force PATCH.
// Only the exact pre-publication snapshot is a tolerable stale read. A third
// head or a different tree is a real conflict, not permission to overwrite.
export async function verifyPublishedSnapshot(git,repo,before,head,tree,{report=()=>{},publicationError=null,requireRoot=false}={}){
 const delays=[1000,2000,4000,8000,15000,30000,60000];
 for(let attempt=0;;attempt++){
  if(git.stopped())throw Error('Stopped; verified commits retained');
  const actual=await repositorySnapshot(git,repo);
  if(actual.branch===before.branch&&actual.head===head&&actual.tree===tree){if(requireRoot&&(actual.refs!==1||actual.parentCount!==0))throw Error('Published archive is not a sole parentless snapshot');return actual;}
  const stale=head!==before.head&&actual.branch===before.branch&&actual.head===before.head&&actual.tree===before.tree&&(!requireRoot||actual.refs===1);
  if(!stale)throw Error(`Batch commit readback conflict: expected ${head}/${tree}, observed ${actual.head}/${actual.tree}; verified checkpoints retained`);
  if(attempt===delays.length){const e=Error(`Batch publication not yet visible after readback retries: expected ${head}, still seeing ${actual.head}; resume safely without replaying the commit`);if(publicationError)e.cause=publicationError;throw e;}
  const delay=delays[attempt];report(`Waiting for GitHub branch readback · previous commit still visible · retry ${attempt+1}/${delays.length} in ${delay/1000}s`);
  for(let left=delay;left>0;left-=1000){if(git.stopped())throw Error('Stopped; verified commits retained');await git.pause(Math.min(left,1000));}
 }
}
export async function auditRepository(git,repo,indexed,{history=false,cache=null,objects=null,report=()=>{},onTree=()=>{}}={}){
 report('Reading repository metadata');
 const info=await (await git.request(git.url(repo))).json();if(info.private!==true||info.disabled||info.archived||info.name!==repo||info.owner?.login?.toLowerCase()!==git.owner.toLowerCase()||!info.default_branch)throw Error('Unexpected or non-private repository');
 if(history)report('Checking branch and tag references');
 const refs=history?await historyRefs(git,repo):null;
 const key=history?JSON.stringify(['root-tree-v1',info.default_branch,refs,hex(await crypto.subtle.digest('SHA-256',te.encode(JSON.stringify([...indexed].sort()))))]):null;
 const saved=await cache?.get(repo);if(history&&saved?.key===key){const result={...saved.result,reportedBytes:info.size*1024,cached:true};result.issues=result.issues.filter(x=>!x.startsWith('GitHub reported repository size'));if(result.reportedBytes>=AUDIT_LIMITS.repoBytes)result.issues.push('GitHub reported repository size exceeds the 10 GB recommendation');historyBudget(result);const head=refs.find(r=>r[0]==='refs/heads/'+info.default_branch)?.[1];
  if(result.head===head&&(!result.compactionCandidate&&!result.redistributionCandidate||await commitRoot(git,repo,head)===result.tree)){report('Unchanged references and index · cached history reused');return result;}
  report('Cached snapshot identity disagrees with current commit · refreshing this repository only');
 }
 const tip=history?refs.find(r=>r[0]==='refs/heads/'+info.default_branch)?.[1]:info.default_branch;if(!tip)throw Error('Default branch missing from reference listing');
 report('Reading current file tree');
 const root=history?await commitRoot(git,repo,tip):tip;const tree=await auditTree(git,repo,root);if(history&&tree.sha!==root)throw Error('Current tree metadata identity mismatch');const result=summarizeRepository(repo,info,tree,indexed);onTree({sha:tree.sha,entries:new Map(tree.entries.map(e=>[e.path,e]))});
 if(history){report('Inspecting reachable historical commits and trees');result.head=tip;Object.assign(result,await scanHistory(git,repo,tree,refs,{report,objects}));if(result.largestHistoricalBlob>=AUDIT_LIMITS.objectBytes)result.issues.push('Historical blob at or above 100 MiB');report('Verifying references did not change');const after=await historyRefs(git,repo);if(JSON.stringify(after)!==JSON.stringify(refs))throw Error('Repository refs changed during audit; retry');historyBudget(result);await cache?.set(repo,{key,result});}
 return result;
}

// A resume is intentionally not a new audit of previously clean volumes.
export async function previouslyCleanSummary(repo,indexed,prior){
 if(!prior?.result||prior.result.repo!==repo||!Array.isArray(prior.result.issues)||prior.result.issues.length||prior.result.compactionCandidate||prior.result.redistributionCandidate||!Number.isSafeInteger(prior.result.commits)||prior.result.commits<1||!Number.isFinite(prior.result.reachableBlobBytes))return null;
 let key;try{key=JSON.parse(prior.key)}catch{return null;}
 const fingerprint=hex(await crypto.subtle.digest('SHA-256',te.encode(JSON.stringify([...indexed].sort()))));
 if(!Array.isArray(key)||key.at(-1)!==fingerprint)return null;
 return {...prior.result,previouslyClean:true,repaired:false,issues:[]};
}
