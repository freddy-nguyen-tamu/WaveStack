/* Metadata only. Existing site session gate is applied by the parent Worker.
 * No GitHub write credential is minted or exposed by this route. The owner
 * supplies their own short-lived token directly to their browser. */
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
 }catch(e){return json({error:String(e?.message||e).slice(0,300)},503);}
}
