import {nativePlan,safePlan} from '../encrypt/git.mjs';
const SLUG=/^[a-z0-9][a-z0-9-]{0,159}$/;
const SHA=/^[a-f0-9]{64}$/;
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
export async function encryptionRoute(req,env,deps){
 const u=new URL(req.url),path=u.pathname;if(!path.startsWith('/api/encrypt/'))return null;
 try{
  if(req.method!=='GET'&&req.headers.get('Origin')!==u.origin)return json({error:'Same-origin required'},403);
  if(path==='/api/encrypt/config'&&req.method==='GET'){
   if(!deps.githubConfigured(env))return json({error:'GitHub archive configuration unavailable'},503);
   return json({owner:String(env.GITHUB_OWNER)});
  }
  if(path==='/api/encrypt/token'&&req.method==='POST'){
   if(!deps.githubConfigured(env))return json({error:'Existing GitHub App not configured'},503);
   const raw=await deps.boundedBody(req,4096);if(!raw)return json({error:'Invalid authorization request'},400);
   const {slug,repo,write}=JSON.parse(new TextDecoder().decode(raw));
   if(typeof slug!=='string'||!SLUG.test(slug)||typeof repo!=='string'||typeof write!=='boolean'||(repo!=='open-reader'&&!(repo.startsWith(slug+'-vol-')&&/^\d{3,16}$/.test(repo.slice(slug.length+5)))))return json({error:'Invalid archive authorization scope'},400);
   let files;
   if(/^import-[a-f0-9]{32}$/.test(slug))files=safePlan(slug,await deps.manualEncryptionPlan(env,slug));
   else {
    const catalog=await deps.logicalAsset(new Request(new URL('/library.json',u)),env);
    if(!catalog.ok)throw Error('Published library unavailable');
    if(!(await catalog.json()).comics?.some(c=>c.slug===slug))return json({error:'Comic not in published library'},404);
    const manifest=await deps.logicalAsset(new Request(new URL(`/comics/${slug}/manifest.json`,u)),env);
    if(!manifest.ok)throw Error('Published comic manifest unavailable');
    const overrides=[];
    for(const [key,r] of Object.entries(await deps.getOverrides(env,true))){if(!key.startsWith(slug+':'))continue;const parts=key.split(':');if(parts.length!==3||!deps.safeOverride(r,slug,parts[1],Number(parts[2])))throw Error('Invalid override record');overrides.push({repo:r.repo,path:r.path,sha:r.sha256});}
    files=nativePlan(slug,await manifest.json(),overrides);
   }
   if(!files.some(f=>f.repo===repo))return json({error:'Repository not in verified comic catalog'},403);
   const owner=String(env.GITHUB_OWNER),permission=write?'write':'read';
   if(!/^[A-Za-z0-9-]{1,39}$/.test(owner))throw Error('Invalid GitHub owner');
   // Repository identity v2: one catalog-scoped ID resolver for all imported operations.
   // Existing permission choice and catalog checks remain unchanged.
   const imported=/^import-[a-f0-9]{32}$/.test(slug)&&repo!=='open-reader';
   let expectedId=null;
   if(imported){
    // Read-only verification: a cached installation credential can predate a new repository.
    const lookupMetadata=async refresh=>deps.githubGuardFetch(`https://api.github.com/repos/${owner}/${repo}`,{headers:{Authorization:'Bearer '+await deps.githubToken(env,refresh),Accept:'application/vnd.github+json','User-Agent':'open-reader-encrypt'},signal:AbortSignal.timeout(20000)});
    let lookup=await lookupMetadata(false),refreshed=false;
    if(!write&&lookup.status===404){
     // Refresh once, never recreate a published repository or bypass an access refusal.
     await lookup.body?.cancel().catch(()=>{});
     refreshed=true;lookup=await lookupMetadata(true);
    }
    if(!lookup.ok){const failure=await deps.githubFailure(lookup);const detail=refreshed&&failure.status===404?'; still unavailable after fresh App authorization; check repository existence, exact owner/name and installation access':'; check GitHub App installation access';const e=Error('Imported repository metadata lookup HTTP '+failure.status+' for '+repo+detail);e.githubFailure=failure;throw e;}
    const metadata=await lookup.json();
    if(metadata.private!==true||metadata.archived||metadata.disabled||metadata.name!==repo||metadata.owner?.login?.toLowerCase()!==owner.toLowerCase()||!Number.isSafeInteger(metadata.id)||metadata.id<1||!metadata.default_branch)throw Error('Imported repository identity mismatch; refusing access');
    expectedId=metadata.id;
   }
   const scope=expectedId===null?{repositories:[repo]}:{repository_ids:[expectedId]};
   let t;
   try{t=await deps.mintGithubToken(env,{...scope,permissions:{contents:permission}});}catch(e){
    if(imported&&e.githubFailure?.status===422){const err=Error('GitHub rejected '+permission+' scope for imported repository '+repo+' (HTTP 422); confirm this repository is included in the existing App installation');err.githubFailure=e.githubFailure;throw err;}throw e;
   }
   if(expectedId!==null&&t.repositories?.[0]?.id!==expectedId)throw Error('GitHub returned a different repository identity');
   if(typeof t.token!=='string'||!t.token||!Number.isFinite(Date.parse(t.expires_at))||Date.parse(t.expires_at)<=Date.now()+120000||t.repositories?.length!==1||t.repositories[0].name!==repo||!Number.isSafeInteger(t.repositories[0].id)||t.permissions?.contents!==permission||Object.entries(t.permissions||{}).some(([k,v])=>!['contents','metadata'].includes(k)&&v!=='none'))throw Error('GitHub did not confirm repository-scoped access');
   const r=await deps.githubGuardFetch(`https://api.github.com/repos/${owner}/${repo}`,{headers:{Authorization:'Bearer '+t.token,Accept:'application/vnd.github+json','User-Agent':'open-reader-encrypt'}});
   if(!r.ok){const failure=await deps.githubFailure(r);const e=Error('GitHub repository authorization HTTP '+failure.status);e.githubFailure=failure;throw e;}
   const info=await r.json();if(info.private!==true||info.archived||info.disabled||info.id!==t.repositories[0].id||info.name!==repo||info.owner?.login?.toLowerCase()!==owner.toLowerCase()||!info.default_branch)throw Error('Refusing unexpected or non-private archive repository');
   if(!Number.isSafeInteger(info.size)||info.size<0)throw Error('GitHub repository size unavailable');
   return json({owner,repo,branch:info.default_branch,token:t.token,expires_at:t.expires_at,repository_size_kib:info.size});
  }
  const match=path.match(/^\/api\/encrypt\/(manifest|overrides|manual-plan)\/([a-z0-9-]+)$/);
  if(match&&req.method==='GET'){
   const [,kind,slug]=match;if(!SLUG.test(slug))return json({error:'Invalid comic'},400);
   if(kind==='manual-plan'){
    if(!/^import-[a-f0-9]{32}$/.test(slug))return json({error:'Invalid imported comic'},400);
    return json({files:await deps.manualEncryptionPlan(env,slug)});
   }
   if(kind==='manifest')return deps.logicalAsset(new Request(new URL(`/comics/${slug}/manifest.json`,u)),env);
   if(!deps.githubConfigured(env))return json({error:'GitHub archive configuration unavailable'},503);
   const rows=await deps.getOverrides(env,true),files=[];
   for(const [key,r] of Object.entries(rows)){
    if(!key.startsWith(slug+':'))continue;
    const parts=key.split(':');if(parts.length!==3||!deps.safeOverride(r,slug,parts[1],Number(parts[2])))throw Error('Invalid override record');
    files.push({repo:r.repo,path:r.path,sha:r.sha256});
   }
   return json({files});
  }
  // This stores the LAST VERIFIED migration result, not a claim that no other
  // process has changed the branch afterwards. Job start persists pending.
  if(path==='/api/encrypt/state'){
   if(!env.JOURNEY_DB)return json({error:'Existing Journey D1 binding is required'},503);
   const db=env.JOURNEY_DB;
   await db.exec('CREATE TABLE IF NOT EXISTS comic_encryption_v1 (slug TEXT PRIMARY KEY, desired INTEGER NOT NULL, status TEXT NOT NULL, fingerprint TEXT NOT NULL, updated_at TEXT NOT NULL)');
   if(req.method==='GET')return json({states:(await db.prepare('SELECT * FROM comic_encryption_v1').all()).results||[]});
   if(req.method==='POST'){
    const data=await req.json();if(!SLUG.test(data.slug||'')||typeof data.desired!=='boolean'||!['pending','verified','mixed'].includes(data.status)||!SHA.test(data.fingerprint||''))return json({error:'Invalid migration state'},400);
    await db.prepare('INSERT INTO comic_encryption_v1 (slug,desired,status,fingerprint,updated_at) VALUES (?,?,?,?,?) ON CONFLICT(slug) DO UPDATE SET desired=excluded.desired,status=excluded.status,fingerprint=excluded.fingerprint,updated_at=excluded.updated_at').bind(data.slug,data.desired?1:0,data.status,data.fingerprint,new Date().toISOString()).run();
    return json({ok:true});
   }
  }
  return json({error:'Unknown encryption operation'},404);
 }catch(e){const failure=e.githubFailure;if(failure?.throttled){const r=json({error:'GitHub App rate limit'},429);r.headers.set('Retry-After',failure.retry||String(Math.max(60,Math.ceil(Number(failure.reset||0)-Date.now()/1000)+5)));return r;}const r=json({error:String(e?.message||e).slice(0,300)},[400,401,403,404,422].includes(Number(failure?.status))?Number(failure.status):503);if(path==='/api/encrypt/token'&&[408,425,500,502,503,504,520,521,522,523,524].includes(Number(failure?.status))&&failure.retry)r.headers.set('Retry-After',String(failure.retry));return r;}
}
