import {ensureTanRepo} from './tan_provision.mjs';
import {browserIngest} from './tan_browser_worker.mjs';
import {providerFetch,retryAfter,providerBudget} from './provider_retry.mjs';
const SCHEMA='open-reader-tan-v1',REPO='open-reader-tan',PACK=8*1024**2,META=800*1024,HEX=/^[a-f0-9]{64}$/,ID=/^[a-f0-9]{24}$/;
const te=new TextEncoder(),td=new TextDecoder(),baseHeaders={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow','Cross-Origin-Resource-Policy':'same-origin'};
const json=(data,status=200,extra={})=>new Response(JSON.stringify(data),{status,headers:{...baseHeaders,'Content-Type':'application/json; charset=utf-8',...extra}});
class Fault extends Error{constructor(m,status=400,headers={}){super(m);this.status=status;this.headers=headers;}}
function fail(m,s=400,h={}){throw new Fault(m,s,h);}
const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
const b64=b=>{let s='';for(let i=0;i<b.length;i+=8192)s+=String.fromCharCode(...b.subarray(i,i+8192));return btoa(s);};
function parse(b){try{return JSON.parse(td.decode(b));}catch{fail('Invalid stored Tan metadata',502);}}
const pathQuote=p=>p.split('/').map(encodeURIComponent).join('/');
const contentPath=p=>'/contents/'+pathQuote(p);
const auths=new Map(),repoInfos=new Map(),cached=new Map();
function cacheSet(k,v,ttl=30000){if(cached.size>=8)cached.delete(cached.keys().next().value);cached.set(k,{v,until:Date.now()+ttl});return v;}
function cacheGet(k){const c=cached.get(k);if(c&&c.until>Date.now())return c.v;cached.delete(k);return null;}
async function remote(env,deps,repo=REPO,permission='write'){
 const owner=String(env.GITHUB_OWNER||'');if(!/^[A-Za-z0-9-]{1,39}$/.test(owner)||!deps.githubConfigured(env))fail('GitHub App not configured',503);
 const key=owner+':'+env.GITHUB_APP_ID+':'+env.GITHUB_APP_INSTALLATION_ID+':'+repo+':'+permission;let auth=auths.get(key),repoInfo=repoInfos.get(key);
 if(auth?.key!==key||auth.expires<Date.now()+120000){const t=await deps.mintGithubToken(env,{repositories:[repo],permissions:{contents:permission}});if(!t.token||t.permissions?.contents!==permission||t.repositories?.length!==1||t.repositories[0].name!==repo||Object.entries(t.permissions).some(([k,v])=>!['contents','metadata'].includes(k)&&v!=='none')||!Number.isFinite(Date.parse(t.expires_at)))fail('Grant GitHub App access to Tan catalogue and private volume repositories',503);auth={key,token:t.token,id:t.repositories[0].id,expires:Date.parse(t.expires_at)};auths.set(key,auth);repoInfos.delete(key);repoInfo=null;}
 const credential=auth,base=`https://api.github.com/repos/${owner}/${repo}`;
 async function request(method,p,body=null,raw=false,optional=false){
  const r=await (deps.providerFetch||providerFetch)(base+p,{method,headers:{Authorization:'Bearer '+credential.token,Accept:raw?'application/vnd.github.raw+json':'application/vnd.github+json','User-Agent':'open-reader-tan','X-GitHub-Api-Version':'2022-11-28',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(r.ok)return raw?r:r.json();if(optional&&r.status===404)return null;
  if(r.status===429||r.status===403&&(r.headers.has('Retry-After')||r.headers.get('X-RateLimit-Remaining')==='0'))fail('GitHub rate limit; retry after the indicated cooldown',429,{'Retry-After':String(retryAfter(r))});
  if(r.status===403){const detail=await r.text();if(/secondary rate limit|abuse detection|rate limit exceeded/i.test(detail))fail('GitHub secondary rate limit',429,{'Retry-After':String(retryAfter(r))});}
  if([401,403,404].includes(r.status)){auths.delete(key);repoInfos.delete(key);}
  if([409,422].includes(r.status))fail('Catalogue changed; refresh before retrying',409);
  fail('GitHub Tan '+method+' HTTP '+r.status+(r.status===404?' — check repository or file availability':''),503);
 }
 if(!repoInfo||repoInfo.key!==key||repoInfo.until<Date.now()){const info=await request('GET','');if(info.private!==true||info.archived||info.name!==repo||info.id!==credential.id||info.owner?.login?.toLowerCase()!==owner.toLowerCase()||!info.default_branch)fail('Refusing unexpected or non-private Tan repository',503);repoInfo={key,branch:info.default_branch,until:Date.now()+60000};repoInfos.set(key,repoInfo);if(auths.size>80){for(const k of auths.keys()){if(k!==key&&k.endsWith(':open-reader-tan')===false){auths.delete(k);repoInfos.delete(k);break;}}}}
 const branch=repoInfo.branch,ref='?ref='+encodeURIComponent(branch);
 return {key,meta:(p,opt=false)=>request('GET',contentPath(p)+ref,null,false,opt),raw:(p,opt=false)=>request('GET',contentPath(p)+ref,null,true,opt),put:(p,b,sha)=>request('PUT',contentPath(p),{branch,message:'Open Reader Tan layout update',content:b64(b),...(sha?{sha}:{})})};
}
function unpack(x){if(!x||x.type!=='file'||x.encoding!=='base64'||typeof x.content!=='string'||!Number.isSafeInteger(x.size)||x.size> META)fail('Invalid stored metadata',502);const b=Uint8Array.fromBase64?Uint8Array.fromBase64(x.content):Uint8Array.from(atob(x.content.replace(/\s/g,'')),c=>c.charCodeAt(0));if(b.length!==x.size)fail('Metadata length mismatch',502);return b;}
async function index(store,fresh=false){const key=store.key+':index';if(!fresh){const c=cacheGet(key);if(c)return c;}const m=await store.meta('index.json',true);const data=m?parse(unpack(m)):{schema:SCHEMA,collections:[]};if(data.schema!==SCHEMA||!Array.isArray(data.collections)||data.collections.some(x=>!HEX.test(x.id)||!HEX.test(x.manifest)||!HEX.test(x.layout)||typeof x.title!=='string'))fail('Invalid Tan catalogue',502);return cacheSet(key,{data,sha:m?.sha},3000);}
async function immutable(store,path,sha,max=META){const key=store.key+':'+path,c=cacheGet(key);if(c)return c;const r=await store.raw(path);const n=Number(r.headers.get('Content-Length'));if(Number.isFinite(n)&&n>max)fail('Stored object exceeds safe budget',502);const b=new Uint8Array(await r.arrayBuffer());if(b.length>max||await hash(b)!==sha)fail('Stored object integrity mismatch',502);return cacheSet(key,parse(b),60000);}
const prefix=x=>`collections/${x.id}/`;
async function manifest(store,x){const m=await immutable(store,prefix(x)+'manifests/'+x.manifest+'.json',x.manifest);if(m.schema!==SCHEMA||m.id!==x.id||!Array.isArray(m.pages)||m.pages.length>20000||m.pages.some(p=>!HEX.test(p)))fail('Invalid manifest',502);return m;}
function validLayout(l){if(!l||!ID.test(l.revision)||!Array.isArray(l.kept)||!Array.isArray(l.deleted)||l.kept.length>20000||l.deleted.length>20000||[...l.kept,...l.deleted].some(x=>!ID.test(x)))fail('Invalid folder layout',502);return l;}
async function layout(store,x){return validLayout(await immutable(store,prefix(x)+'layouts/'+x.layout+'.json',x.layout));}
async function shard(store,x,m,sha){if(!HEX.test(sha)||!m.pages.includes(sha))fail('Unknown manifest shard',404);const a=await immutable(store,prefix(x)+'shards/'+sha+'.json',sha);if(!Array.isArray(a)||a.some(r=>!ID.test(r.id)||!['folder','file'].includes(r.kind)||typeof r.name!=='string'||!Array.isArray(r.path)))fail('Invalid file index',502);return a;}
async function putImmutable(store,path,b,sha){try{await store.put(path,b);}catch(e){if(e instanceof Fault&&e.status===429)throw e;const r=await store.raw(path,true);if(!r)throw e;const check=new Uint8Array(await r.arrayBuffer());if(await hash(check)!==sha)fail('Layout write not verified',503);return;}const r=await store.raw(path);if(await hash(new Uint8Array(await r.arrayBuffer()))!==sha)fail('Layout readback mismatch',503);}
async function changeLayout(store,cid,patch){
 const {data,sha}=await index(store,true),x=data.collections.find(x=>x.id===cid);if(!x)fail('Upload not found',404);const old=await layout(store,x);
 if(patch.revision!==old.revision)fail('This layout was changed elsewhere. Refresh and retry.',409);
 if(patch.kept!==undefined&&(!Array.isArray(patch.kept)||patch.kept.length>20000||patch.kept.some(v=>!ID.test(v))))fail('Invalid folder selection');
 if(patch.delete!==undefined&&(!Array.isArray(patch.delete)||patch.delete.length>20000||patch.delete.some(v=>!ID.test(v))))fail('Invalid deletion selection');
 const kept=[...new Set(patch.kept??old.kept)].sort(),deleted=[...new Set([...old.deleted,...(patch.delete||[])])].sort();
 if(JSON.stringify(kept)===JSON.stringify([...old.kept].sort())&&JSON.stringify(deleted)===JSON.stringify([...old.deleted].sort()))return old;
 const l=validLayout({kept,deleted,revision:crypto.randomUUID().replaceAll('-','').slice(0,24)}),b=te.encode(JSON.stringify(l));if(b.length>META)fail('Layout metadata exceeds 800 KiB',413);const h=await hash(b);await putImmutable(store,prefix(x)+'layouts/'+h+'.json',b,h);
 const next={...data,collections:data.collections.map(v=>v.id===cid?{...v,layout:h,deletedCount:deleted.length}:v)};const body=te.encode(JSON.stringify(next));if(body.length>META)fail('Catalogue size limit',413);
 try{await store.put('index.json',body,sha);}catch(e){if(e instanceof Fault&&e.status===429)throw e;const check=await index(store,true);if(check.data.collections.find(v=>v.id===cid)?.layout!==h)throw e;return l;}
 const check=await index(store,true);if(check.data.collections.find(v=>v.id===cid)?.layout!==h)fail('Layout publication not verified; refresh',409);return l;
}
export function byteRange(range,size){if(!range)return {start:0,end:size-1,partial:false};const m=/^bytes=(\d*)-(\d*)$/.exec(range);if(!m||!size||!m[1]&&!m[2])return null;let start,end;if(!m[1]){const n=Number(m[2]);if(!Number.isSafeInteger(n)||n<1)return null;start=Math.max(0,size-n);end=size-1;}else{start=Number(m[1]);end=m[2]?Math.min(size-1,Number(m[2])):size-1;}if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>=size||end<start)return null;return {start,end,partial:true};}
const mimes={'.pdf':'application/pdf','.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.gif':'image/gif','.webp':'image/webp','.avif':'image/avif','.mp3':'audio/mpeg','.mp4':'video/mp4','.wav':'audio/wav','.ogg':'audio/ogg','.webm':'video/webm'};
const packCache=new Map();
async function pack(store,sha){const key=store.key+':'+sha,c=packCache.get(key);if(c?.until>Date.now())return c.b;const r=await store.raw('packs/'+sha+'.bin');const len=Number(r.headers.get('Content-Length'));if(len>PACK)fail('Pack exceeds budget',502);const b=new Uint8Array(await r.arrayBuffer());if(b.length>PACK||await hash(b)!==sha)fail('Tan pack integrity mismatch',502);if(packCache.size>=1)packCache.delete(packCache.keys().next().value);packCache.set(key,{b,until:Date.now()+30000});return b;}
export function segments(parts,start,end){let at=0;const out=[];for(const p of parts){if(!HEX.test(p.pack)||!Number.isSafeInteger(p.offset)||!Number.isSafeInteger(p.size)||p.offset<0||p.size<1||p.offset+p.size>PACK)fail('Invalid pack reference',502);const a=Math.max(start,at),z=Math.min(end+1,at+p.size);if(a<z)out.push({pack:p.pack,repo:p.repo,offset:p.offset+a-at,size:z-a});at+=p.size;}return {total:at,segments:out};}
async function serve(req,store,f,preview,download,env,deps,cid){const a=preview?f.preview:f;if(!a)fail('Preview not available',404);if(!Number.isSafeInteger(a.size)||a.size<0||!Array.isArray(a.parts))fail('Invalid file layout',502);const mime=download?'application/octet-stream':preview?(['text/html','application/pdf','video/mp4','audio/mpeg'].includes(a.mime)?a.mime:'application/octet-stream'):(mimes[f.ext]||'application/octet-stream');const r=byteRange(req.headers.get('Range'),a.size);if(!r)return new Response(null,{status:416,headers:{...baseHeaders,'Content-Range':`bytes */${a.size}`}});
 const start=r.start;let end=r.partial?Math.min(r.end,start+16*1024**2-1):r.end;const candidate=segments(a.parts,start,end).segments;if(r.partial&&candidate.length>8)end=start+candidate.slice(0,8).reduce((n,p)=>n+p.size,0)-1;const len=Math.max(0,end-start+1),h={...baseHeaders,'Content-Type':mime,'Accept-Ranges':'bytes','Content-Length':String(len)};
 if(r.partial)h['Content-Range']=`bytes ${start}-${end}/${a.size}`;
 if(mime==='text/html'){h['Content-Type']='text/html; charset=utf-8';h['Content-Security-Policy']="sandbox; default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; connect-src 'none'";}
 if(download||mime==='application/octet-stream')h['Content-Disposition']="attachment; filename*=UTF-8''"+encodeURIComponent(f.name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16));
 const {total,segments:pieces}=segments(a.parts,start,end);if(total!==a.size||pieces.reduce((n,p)=>n+p.size,0)!==len)fail('Invalid stored file length',502);
 if(req.method==='HEAD'||!len)return new Response(null,{status:r.partial?206:200,headers:h});if(pieces.length>24||pieces.length+2*new Set(pieces.map(p=>p.repo)).size>34)fail('Large file requires ranged streaming or Download original',413);
 const stores=new Map();let i=0;async function next(){const p=pieces[i++];if(typeof p.repo!=='string'||!new RegExp('^open-reader-tan-vol-'+cid.slice(0,24)+'-[0-9]{3,4}$').test(p.repo)&&!/^open-reader-tan-browser-vol-[0-9]{3,4}$/.test(p.repo))fail('Invalid private volume reference',502);if(!stores.has(p.repo))stores.set(p.repo,await remote(env,deps,p.repo,'read'));const b=await pack(stores.get(p.repo),p.pack);if(p.offset+p.size>b.length)fail('Pack range integrity mismatch',502);return b.subarray(p.offset,p.offset+p.size);}
 let first=await next();const stream=new ReadableStream({async pull(c){try{if(first){c.enqueue(first);first=null;}else if(i<pieces.length)c.enqueue(await next());if(i>=pieces.length&&!first)c.close();}catch(e){c.error(e);}}});return new Response(stream,{status:r.partial?206:200,headers:h});}
export async function tanRoute(req,env,deps){const u=new URL(req.url),path=u.pathname;if(path!=='/api/tan'&&!path.startsWith('/api/tan/'))return null;try{deps={...deps,providerFetch:providerBudget().fetch};
 if(!['GET','HEAD','POST'].includes(req.method))fail('Method not allowed',405);if(req.method==='POST'&&req.headers.get('Origin')!==u.origin)fail('Same-origin required',403);let store;try{store=await remote(env,deps);}catch(e){if(e.status===429||e.githubFailure?.throttled)throw e;const ingest=path.startsWith('/api/tan/browser/')&&req.method==='POST';const catalogue=path==='/api/tan/index'&&req.method==='GET';if(!ingest&&!catalogue)throw e;const info=await ensureTanRepo(env,deps,REPO,ingest);if(!info&&catalogue)return json({schema:SCHEMA,collections:[]});if(!info)throw e;store=await remote(env,deps);}
 if(path.startsWith('/api/tan/browser/'))return await browserIngest(req,env,deps,store,{fail,json,hash,index,immutable,putImmutable,validLayout,parse,unpack,META,SCHEMA});
 if(path==='/api/tan/index'&&req.method==='GET')return json((await index(store)).data);
 const route=path.match(/^\/api\/tan\/([a-f0-9]{64})(?:\/(layout|shard|file)(?:\/([a-f0-9]+))?)?$/);if(!route)fail('Route not found',404);const [,cid,action,arg]=route;
 if(action==='layout'&&req.method==='POST'&&!arg){const b=await deps.boundedBody(req,META);if(!b)fail('Layout body missing or too large',413);let p;try{p=JSON.parse(td.decode(b));}catch{fail('Invalid layout JSON');}return json({layout:await changeLayout(store,cid,p)});}
 if(req.method==='POST')fail('Method not allowed',405);
 const x=(await index(store)).data.collections.find(x=>x.id===cid);if(!x)fail('Upload not found',404);const m=await manifest(store,x);
 if(!action&&req.method==='GET')return json({manifest:m,layout:await layout(store,x)});
 if(action==='shard'&&req.method==='GET')return json(await shard(store,x,m,arg));
 if(action==='file'&&ID.test(arg||'')){const l=await layout(store,x);if(l.deleted.includes(arg))fail('File was deleted',404);const rs=await shard(store,x,m,u.searchParams.get('shard')||'');const f=rs.find(r=>r.id===arg&&r.kind==='file');if(!f)fail('File not found',404);return await serve(req,store,f,u.searchParams.get('preview')==='1',u.searchParams.get('download')==='1',env,deps,cid);}
 fail('Route not found',404);
 }catch(e){const f=e.githubFailure;if(f?.throttled)return json({error:'GitHub rate limit'},429,{'Retry-After':String(Math.max(60,Number(f.retry)||0,Math.ceil((Number(f.reset||0)*1000-Date.now())/1000)+3))});return json({error:String(e.message||e).slice(0,500)},e.status||503,e.headers||{});}}
