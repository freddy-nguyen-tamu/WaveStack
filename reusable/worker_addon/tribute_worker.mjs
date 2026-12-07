import {volumeEndpoint,resolvePack,locationValid} from './upload_volumes.mjs';
import {providerBudget} from './provider_retry.mjs';
/* Tribute: private, dedicated GitHub repository. No database or browser token.
 * Every mutation is a non-force Git ref update of one tree: index, profile and
 * image changes are visible together. Concurrent writes never overwrite silently.
 */
const REPO='open-reader-tribute', SCHEMA='open-reader-tribute-v1';
const ID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const IMAGE=/^[a-f0-9]{64}\.(?:jpg|png|webp|gif)$/;
const MAX_IMAGE=900*1024, MAX_NEW=6*1024*1024, MAX_INDEX=512*1024, MAX_BODY=9*1024*1024;
const enc=new TextEncoder(), dec=new TextDecoder('utf-8',{fatal:true});
const json=(data,status=200,headers={})=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}});
class Fault extends Error{constructor(message,status=400,headers={}){super(message);this.status=status;this.headers=headers;}}
const fail=(message,status=400)=>{throw new Fault(message,status)};
const validId=id=>typeof id==='string'&&ID.test(id);
const validImage=x=>typeof x==='string'&&IMAGE.test(x);
const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
const hash=async bytes=>hex(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)));
async function gitBlobId(bytes){const prefix=enc.encode(`blob ${bytes.length}\0`), value=new Uint8Array(prefix.length+bytes.length);value.set(prefix);value.set(bytes,prefix.length);return hex(new Uint8Array(await crypto.subtle.digest('SHA-1',value)));}
function b64(bytes){let chunks=[];for(let i=0;i<bytes.length;i+=8192)chunks.push(String.fromCharCode(...bytes.subarray(i,i+8192)));return btoa(chunks.join(''));}
function unb64(value,max){if(typeof value!=='string'||value.length>Math.ceil(max/3)*4+4||!(/^[A-Za-z0-9+/]*={0,2}$/).test(value))fail('Invalid or oversized image data',413);let bytes;try{bytes=Uint8Array.from(atob(value),c=>c.charCodeAt(0));}catch{fail('Invalid base64 image');}if(bytes.length>max)fail('Image exceeds 900 KiB',413);return bytes;}
function kind(b){if(b.length<12)return null;if(b[0]===255&&b[1]===216&&b[2]===255)return ['jpg','image/jpeg'];if([137,80,78,71,13,10,26,10].every((x,i)=>b[i]===x))return ['png','image/png'];const s=(i,n)=>String.fromCharCode(...b.subarray(i,i+n));if(s(0,4)==='RIFF'&&s(8,4)==='WEBP')return ['webp','image/webp'];if(['GIF87a','GIF89a'].includes(s(0,6)))return ['gif','image/gif'];return null;}
function text(v,max,required=false){if(typeof v!=='string'||v.length>max||required&&!v.trim())fail(required?'Name is required (up to '+max+' characters)':'Text is too long or invalid');return required?v.trim():v;}
function profileValid(p,id){if(p?.schema!==SCHEMA||p.id!==id||!validId(p.id)||!validId(p.revision)||typeof p.name!=='string'||!p.name.trim()||p.name.length>160||typeof p.body!=='string'||p.body.length>30000||!Array.isArray(p.images)||p.images.some(x=>!validImage(x))||p.avatar!==null&&!validImage(p.avatar)||typeof p.createdAt!=='string'||typeof p.updatedAt!=='string')fail('Invalid stored profile',502);return p;}
function indexValid(i){if(i?.schema!==SCHEMA||!Array.isArray(i.profiles))fail('Tribute repository has not been initialized correctly',503);const seen=new Set();for(const p of i.profiles){if(!validId(p?.id)||seen.has(p.id)||!validId(p.revision)||typeof p.name!=='string'||!p.name.trim()||p.name.length>160||p.avatar!==null&&!validImage(p.avatar)||typeof p.updatedAt!=='string')fail('Invalid Tribute index',502);seen.add(p.id);}return i;}
const summary=p=>({id:p.id,name:p.name,avatar:p.avatar,revision:p.revision,updatedAt:p.updatedAt});
const profilePath=id=>'profiles/'+id+'/profile.json';
const imagePath=(id,key)=>'profiles/'+id+'/images/'+key;
const filesOf=p=>new Set(p?[p.avatar,...p.images].filter(Boolean):[]);
const quotedPath=p=>p.split('/').map(encodeURIComponent).join('/');
// Scoped installation token, minted only by the existing Worker and never exposed.
let session=null, pending=null;
async function remote(env,deps){
 const owner=String(env.GITHUB_OWNER||'');if(!/^[A-Za-z0-9-]{1,39}$/.test(owner)||!deps.githubConfigured(env))fail('Existing GitHub App credentials are not configured',503);
 const key=owner+':'+env.GITHUB_APP_ID+':'+env.GITHUB_APP_INSTALLATION_ID;
 if(session?.key!==key||session.expires<Date.now()+120000){
   if(!pending||pending.key!==key){const promise=(async()=>{
     const t=await deps.mintGithubToken(env,{repositories:[REPO],permissions:{contents:'write'}});
     if(t.permissions?.contents!=='write'||!Array.isArray(t.repositories)||t.repositories.length!==1||t.repositories[0].name!==REPO||!Number.isFinite(Date.parse(t.expires_at)))fail('GitHub App must have Contents read/write access to open-reader-tribute',503);
     return {key,token:t.token,expires:Date.parse(t.expires_at),repoId:t.repositories[0].id};
   })();pending={key,promise};}
   const job=pending;try{session=await job.promise;}finally{if(pending===job)pending=null;}
 }
 const credential=session;
 const base='https://api.github.com/repos/'+owner+'/'+REPO;
 const call=async(method,path,data,allow404=false)=>{
   let r;try{r=await deps.providerFetch(base+path,{method,headers:{Authorization:'Bearer '+credential.token,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','User-Agent':'open-reader-tribute',...(data?{'Content-Type':'application/json'}:{})},...(data?{body:JSON.stringify(data)}:{}),signal:AbortSignal.timeout(25000)});}catch(e){if(e.status===413)throw new Fault(e.message,413);fail('GitHub connection failed; refresh before retrying',503);}
   if(r.ok)return r.json();if(allow404&&r.status===404)return null;
   const retry=r.headers.get('Retry-After'),remaining=r.headers.get('X-RateLimit-Remaining');
   if(r.status===429||r.status===403&&(retry||remaining==='0')){const seconds=Math.max(60,Number(retry)||0,(Number(r.headers.get('X-RateLimit-Reset'))||0)-Math.floor(Date.now()/1000));throw new Fault('GitHub is rate limiting requests. Please try again later.',429,{'Retry-After':String(seconds)});}
   if(r.status===401){session=null;fail('GitHub credentials expired; retry',503);}
   if(method==='PATCH'&&[409,422].includes(r.status))fail('Another edit changed Tribute. Reload and try again.',409);
   if(r.status===404||r.status===403)fail('Private Tribute repository unavailable; check GitHub App access and setup',503);
   fail('GitHub operation failed (HTTP '+r.status+'); refresh before retrying',502);
 };
 const info=await call('GET','');
 if(info.private!==true||info.name!==REPO||info.id!==credential.repoId||info.owner?.login?.toLowerCase()!==owner.toLowerCase()||info.archived||typeof info.default_branch!=='string'||!info.default_branch)fail('Tribute storage must be the expected private writable repository',503);
 const branch=info.default_branch, refPath='/git/ref/heads/'+quotedPath(branch);
 async function head(){const r=await call('GET',refPath);if(!/^[a-f0-9]{40}$/.test(r?.object?.sha||''))fail('Invalid GitHub branch head',502);return r.object.sha;}
 async function read(path,ref,max,optional=false){const f=await call('GET','/contents/'+quotedPath(path)+'?ref='+encodeURIComponent(ref),undefined,optional);if(!f)return null;if(f.type!=='file'||f.encoding!=='base64'||!Number.isSafeInteger(f.size)||f.size>max||f.size<0||typeof f.content!=='string')fail('Invalid stored Tribute file',502);const bytes=unb64(f.content.replace(/\s/g,''),max);if(bytes.length!==f.size)fail('Stored Tribute file size mismatch',502);return bytes;}
 async function commit(parent,changes,message){
   const prev=await call('GET','/git/commits/'+parent);
   if(!/^[a-f0-9]{40}$/.test(prev?.tree?.sha||''))fail('Invalid GitHub base tree',502);
   const tree=[];
   // Avoid unbounded parallel requests or replay of writes on network errors.
   for(const [path,bytes] of changes){let sha=null;if(bytes!==null){const r=await call('POST','/git/blobs',{encoding:'base64',content:b64(bytes)});sha=r.sha;if(sha!==await gitBlobId(bytes))fail('GitHub blob integrity check failed',502);}tree.push({path,mode:'100644',type:'blob',sha});}
   const t=await call('POST','/git/trees',{base_tree:prev.tree.sha,tree});if(!/^[a-f0-9]{40}$/.test(t.sha||''))fail('Invalid GitHub tree response',502);
   const c=await call('POST','/git/commits',{message,tree:t.sha,parents:[parent]});if(!/^[a-f0-9]{40}$/.test(c.sha||''))fail('Invalid GitHub commit response',502);
   const result=await call('PATCH','/git/refs/heads/'+quotedPath(branch),{sha:c.sha,force:false});if(result.object?.sha!==c.sha)fail('Commit response uncertain; refresh before retrying',502);
   return c.sha;
 }
 return {head,read,commit,info,credential,owner,branch};
}
async function readJson(store,path,ref,max,optional=false){const raw=await store.read(path,ref,max,optional);if(raw===null)return null;try{return JSON.parse(dec.decode(raw));}catch{fail('Stored Tribute JSON is invalid',502);}}
async function readSplitJson(store,path,ref){const raw=await store.read(path,ref,MAX_INDEX),obj=JSON.parse(dec.decode(raw));if(obj?.format!=='tribute-parts-v2')return obj;const pieces=[];let n=0;for(const x of obj.parts){if(!/^[a-f0-9]{64}$/.test(x))fail('Invalid metadata part',502);const b=await store.read(path+'.parts/'+x+'.bin',ref,MAX_INDEX);if(await hash(b)!==x)fail('Metadata part integrity mismatch',502);pieces.push(b);n+=b.length;}const full=new Uint8Array(n);let at=0;for(const b of pieces){full.set(b,at);at+=b.length;}if(await hash(full)!==obj.sha)fail('Metadata integrity mismatch',502);return JSON.parse(dec.decode(full));}
async function stageSplit(store,ref,changes,path,bytes){if(bytes.length<=MAX_INDEX){changes.set(path,bytes);return;}const parts=[];for(let at=0;at<bytes.length;at+=384*1024){const b=bytes.subarray(at,at+384*1024),h=await hash(b),key=path+'.parts/'+h+'.bin';if(!await store.read(key,ref,MAX_INDEX,true))changes.set(key,b);parts.push(h);}changes.set(path,enc.encode(JSON.stringify({format:'tribute-parts-v2',sha:await hash(bytes),parts})));}
async function loadIndex(store,ref){return indexValid(await readSplitJson(store,'index.json',ref));}
async function loadProfile(store,ref,id,index){const row=index.profiles.find(x=>x.id===id);if(!row)fail('Profile not found',404);const p=profileValid(await readSplitJson(store,profilePath(id),ref),id);if(p.revision!==row.revision||p.name!==row.name||p.avatar!==row.avatar)fail('Profile/index revision mismatch',502);return p;}
async function payload(req,deps){if(!/^application\/json(?:\s*;|$)/i.test(req.headers.get('Content-Type')||''))fail('JSON required',415);const raw=await deps.boundedBody(req,MAX_BODY);if(!raw)fail('Request exceeds upload budget',413);let body;try{body=JSON.parse(dec.decode(raw));}catch{fail('Invalid JSON');}if(!body||typeof body!=='object'||Array.isArray(body))fail('Invalid profile');return body;}
async function editProfile(body,previous,id,store,ref){
 const existing=filesOf(previous), additions=new Map(),direct=new Set(previous?.direct||[]);let total=0;
 async function image(input){if(typeof input==='string'){if(!validImage(input)||!existing.has(input))fail('Unknown existing image');return input;}if(!input||typeof input!=='object')fail('Invalid image');if(validImage(input.uploaded)){direct.add(input.uploaded);return input.uploaded;}const bytes=unb64(input.base64,MAX_IMAGE);const format=kind(bytes);if(!format)fail('Use JPEG, PNG, WebP or GIF images (not SVG)',415);const key=await hash(bytes)+'.'+format[0];if(!existing.has(key)&&!additions.has(key)){total+=bytes.length;if(total>MAX_NEW)fail('New images exceed 6 MiB per save',413);additions.set(key,bytes);}return key;}
 const name=text(body.name,160,true), content=text(body.body??'',30000);
 if(!Array.isArray(body.images))fail('Invalid extra images');
 const avatar=body.avatar==null?null:await image(body.avatar), images=[];
 for(const x of body.images)images.push(await image(x));
 const now=new Date().toISOString(),refs=[...new Set([avatar,...images].filter(k=>direct.has(k)))];return {p:{schema:SCHEMA,id,revision:crypto.randomUUID(),name,body:content,avatar,images,createdAt:previous?.createdAt||now,updatedAt:now,...(refs.length?{direct:refs}:{})},additions};
}
export async function tributeRoute(req,env,deps){
 const path=new URL(req.url).pathname;if(path!=='/api/tribute'&&!path.startsWith('/api/tribute/'))return null;
 try{deps={...deps,providerFetch:providerBudget().fetch};
   const method=req.method;if(!['GET','POST','PUT','DELETE'].includes(method))fail('Method not allowed',405);
   if(method!=='GET'&&req.headers.get('Origin')!==new URL(req.url).origin)fail('Same-origin request required',403);
   // Worker entrypoint checks the existing site-wide signed session first.
   const vol=path.match(/^\/api\/tribute\/token\/volume\/(or-tribute-[a-f0-9]{32}-[1-9]\d{0,15})$/);if(vol)return await volumeEndpoint(req,env,deps,'tribute',vol[1]);
   if(path==='/api/tribute/token'&&method==='POST'){const s=await remote(env,deps);return json({owner:s.owner,repo:REPO,branch:s.branch,token:s.credential.token,expires_at:new Date(s.credential.expires).toISOString()});}
   const match=path.match(/^\/api\/tribute\/([0-9a-f-]+)(?:\/image\/([0-9a-f.]+[a-z]+))?$/);
   if(path!=='/api/tribute'&&(!match||!validId(match[1])||match[2]&&!validImage(match[2])))fail('Not found',404);
   const id=match?.[1], key=match?.[2];
   if((key&&method!=='GET')||(!id&&!['GET','POST'].includes(method))||(id&&method==='POST'))fail('Method not allowed',405);
   const store=await remote(env,deps), ref=await store.head(), index=await loadIndex(store,ref);
   if(method==='GET'){
     if(!id)return json({profiles:index.profiles});
     const row=index.profiles.find(x=>x.id===id);if(!row)fail('Profile not found',404);
     if(!key)return json({profile:await loadProfile(store,ref,id,index)});
     if(row.avatar!==key&&!filesOf(await loadProfile(store,ref,id,index)).has(key))fail('Image not found',404);
     const profile=await loadProfile(store,ref,id,index);let bytes=profile.direct?.includes(key)?null:await store.read(imagePath(id,key),ref,MAX_IMAGE,true);if(!bytes){const loc=await store.read('uploads/'+key,ref,MAX_INDEX,true);if(!loc)fail('Image not found',404);bytes=await resolvePack(loc,'tribute',key.slice(0,64),Number.MAX_SAFE_INTEGER,env,deps);}const format=kind(bytes);if(!format||await hash(bytes)+'.'+format[0]!==key)fail('Stored image integrity check failed',502);
     return new Response(bytes,{headers:{'Content-Type':format[1],'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'",'Cross-Origin-Resource-Policy':'same-origin'}});
   }
   const body=await payload(req,deps), op=validId(body.operationId)?body.operationId:null, requestDigest=op?await hash(enc.encode(JSON.stringify(body))):null;
   if(op&&method==='DELETE'&&!index.profiles.some(x=>x.id===id))return json({ok:true});
   const identForReplay=method==='POST'&&op&&validId(body.clientId)?body.clientId:id;
   const previous=identForReplay&&index.profiles.some(x=>x.id===identForReplay)?await loadProfile(store,ref,identForReplay,index):null;
   if(previous&&op&&previous.operationId===op){if(previous.operationDigest!==requestDigest)fail('Operation identity reused with different data',409);return json({profile:previous},method==='POST'?201:200);}
   if(method==='POST'&&previous)fail('Profile identity already exists',409);
   if(method!=='POST'&&!previous)fail('Profile not found',404);
   if(previous&&body.revision!==previous.revision)fail('This profile has changed. Reload it before editing or deleting.',409);
   const changes=new Map();let p=null;
   if(method==='DELETE'){
     index.profiles=index.profiles.filter(x=>x.id!==id);changes.set(profilePath(id),null);for(const k of filesOf(previous))if(!previous.direct?.includes(k))changes.set(imagePath(id,k),null);
   }else{
     const ident=id||(op&&validId(body.clientId)?body.clientId:crypto.randomUUID());const edit=await editProfile(body,previous,ident,store,ref);p=edit.p;if(op){p.operationId=op;p.operationDigest=requestDigest;}
     const newFiles=filesOf(p);for(const k of filesOf(previous))if(!newFiles.has(k)&&!previous?.direct?.includes(k))changes.set(imagePath(ident,k),null);
     for(const [k,bytes] of edit.additions)changes.set(imagePath(ident,k),bytes);
     await stageSplit(store,ref,changes,profilePath(ident),enc.encode(JSON.stringify(p)));
     index.profiles=[summary(p),...index.profiles.filter(x=>x.id!==ident)];
   }
   const indexBytes=enc.encode(JSON.stringify(index));await stageSplit(store,ref,changes,'index.json',indexBytes);
   const commit=await store.commit(ref,changes,method==='DELETE'?'Delete Tribute profile':method==='POST'?'Add Tribute profile':'Edit Tribute profile');
   // GitHub read-back at the immutable commit is independent of subsequent edits.
   const actual=await loadIndex(store,commit);const saved=actual.profiles.find(x=>x.id===(id||p.id));
   if(method==='DELETE'?!!saved:saved?.revision!==p.revision)fail('GitHub commit verification uncertain; refresh before retrying',502);
   if(p){const verified=await loadProfile(store,commit,p.id,actual);if(JSON.stringify(verified)!==JSON.stringify(p))fail('GitHub profile verification uncertain; refresh before retrying',502);}
   return json(p?{profile:p}:{ok:true},method==='POST'?201:200);
 }catch(e){if(e instanceof Fault||e.status)return json({error:e.message},e.status,e.headers||e.extra||{});if(e.githubFailure?.throttled)return json({error:'GitHub rate limited; retry later'},429,{'Retry-After':String(Math.max(60,Number(e.githubFailure.retry)||0))});console.error('TRIBUTE_ERROR',String(e?.name||'Error'));return json({error:'Tribute storage unavailable. Check GitHub App access and retry.'},503);}
}

