import {readPartitioned,writePartitioned} from './metadata_parts.mjs';
import {volumeEndpoint,resolvePack} from './upload_volumes.mjs';
import {providerFetch,retryAfter,providerBudget} from './provider_retry.mjs';
// Dedicated authenticated GitHub storage; all visibility modes currently private.
const REPO='open-reader-tierlists', SCHEMA='open-reader-tierlists-v1', MAX_META=900*1024, MAX_BOARD=4*1024*1024, META_PART=512*1024, PACK=12*1024*1024;
const ID=/^[a-f0-9]{64}$/, BID=/^[a-f0-9-]{36}$/, GIT=/^[a-f0-9]{40}$/;
const te=new TextEncoder(), td=new TextDecoder();
const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow'};
const json=(x,status=200,extra={})=>new Response(JSON.stringify(x),{status,headers:{...headers,'Content-Type':'application/json; charset=utf-8',...extra}});
class Fault extends Error{constructor(message,status=400,extra={}){super(message);this.status=status;this.extra=extra;}}
const fail=(m,s=400)=>{throw new Fault(m,s)};
const pathQuote=s=>s.split('/').map(encodeURIComponent).join('/');
const hash=async b=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),x=>x.toString(16).padStart(2,'0')).join('');
function b64(b){let s=[];for(let i=0;i<b.length;i+=8192)s.push(String.fromCharCode(...b.subarray(i,i+8192)));return btoa(s.join(''));}
function unpack(f){if(f?.type!=='file'||f.encoding!=='base64'||typeof f.content!=='string'||!Number.isSafeInteger(f.size)||f.size>MAX_META)fail('Invalid stored metadata',502);const b=(Uint8Array.fromBase64?Uint8Array.fromBase64(f.content):Uint8Array.from(atob(f.content.replace(/\s/g,'')),x=>x.charCodeAt(0)));if(b.length!==f.size)fail('Metadata size mismatch',502);return b;}
function parse(b){try{return JSON.parse(td.decode(b));}catch{fail('Invalid JSON');}}
let session=null;
async function remote(env,deps,force=false){
 const owner=String(env.GITHUB_OWNER||'');if(!/^[A-Za-z0-9-]{1,39}$/.test(owner)||!deps.githubConfigured(env))fail('GitHub App not configured',503);
 const key=owner+':'+env.GITHUB_APP_ID+':'+env.GITHUB_APP_INSTALLATION_ID;
 if(force||session?.key!==key||session.expires<Date.now()+120000){const t=await deps.mintGithubToken(env,{repositories:[REPO],permissions:{contents:'write'}});if(t.permissions?.contents!=='write'||t.repositories?.length!==1||t.repositories[0].name!==REPO||Object.entries(t.permissions).some(([k,v])=>!['contents','metadata'].includes(k)&&v!=='none')||!Number.isFinite(Date.parse(t.expires_at)))fail('GitHub App needs Contents read/write for the private tier list repository',503);session={key,token:t.token,expires:Date.parse(t.expires_at),id:t.repositories[0].id};}
 const credential=session,base=`https://api.github.com/repos/${owner}/${REPO}`;
 async function request(method,path,body,raw=false,optional=false){
  const r=await (deps.providerFetch||providerFetch)(base+path,{method,headers:{Authorization:'Bearer '+credential.token,Accept:raw?'application/vnd.github.raw+json':'application/vnd.github+json','User-Agent':'open-reader-tierlists','X-GitHub-Api-Version':'2022-11-28',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(r.ok)return raw?r:r.json();if(optional&&r.status===404)return null;
  if([401,403,404].includes(r.status)&&!optional)session=null;
  if(r.status===429||r.status===403&&(r.headers.has('Retry-After')||r.headers.get('X-RateLimit-Remaining')==='0'))throw new Fault('GitHub rate limited',429,{'Retry-After':String(retryAfter(r))});
  if([409,422].includes(r.status))fail('GitHub changed during publication; retry upload to resume',409);
  fail('GitHub Tier Lists '+method+' '+path.split('?')[0]+' HTTP '+r.status,503);
 }
 const info=await request('GET','');if(info.private!==true||info.archived||info.name!==REPO||info.id!==credential.id||info.owner?.login?.toLowerCase()!==owner.toLowerCase()||!info.default_branch)fail('Refusing non-private or unexpected tier list repository',503);
 const branch=info.default_branch,ref='?ref='+encodeURIComponent(branch);
 const meta=(p,optional=false)=>request('GET','/contents/'+pathQuote(p)+ref,undefined,false,optional);
 const raw=p=>request('GET','/contents/'+pathQuote(p)+ref,undefined,true);
 const put=(p,b,sha)=>request('PUT','/contents/'+pathQuote(p),{message:'Open Reader tier list',branch,content:b64(b),...(sha?{sha}:{})});
 return {owner,branch,credential,meta,raw,put};
}
const extTypes={png:'image/png',jpg:'image/jpeg',webp:'image/webp',gif:'image/gif',avif:'image/avif'};
const goodId=s=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s);
const str=(s,n)=>typeof s==='string'&&s.length<=n;
function asset(a){return a&&ID.test(a.pack||'')&&ID.test(a.sha||'')&&GIT.test(a.git||'')&&Object.hasOwn(extTypes,a.ext)&&Number.isSafeInteger(a.size)&&Number.isSafeInteger(a.offset)&&a.offset>=0&&a.size>0&&Number.isSafeInteger(a.offset+a.size);}
export function validateBoard(b){
 if(b?.schema!==SCHEMA||!goodId(b.id)||!goodId(b.revision)||!str(b.title,250)||!b.title.trim()||!str(b.description,30000)||!['private','public','once'].includes(b.visibility)||!['template','ranking','custom'].includes(b.kind)||!['complete','preview-only','template-only'].includes(b.migration)||!Array.isArray(b.rows)||!b.rows.length||!Array.isArray(b.bank)||!b.images||typeof b.images!=='object'||Array.isArray(b.images)||!/^#[0-9a-f]{6}$/i.test(b.background)||!['cover','contain'].includes(b.fit)||!['square','portrait','landscape','native'].includes(b.orientation)||!Number.isInteger(b.tileSize)||b.tileSize<40||b.tileSize>240||typeof b.pin!=='boolean'||typeof b.pinBank!=='boolean'||b.thumbnail!==null&&!asset(b.thumbnail)||b.preview!==null&&!asset(b.preview)||!str(b.source,2048)||!str(b.category,200)||!str(b.createdAt,40)||!str(b.updatedAt,40))fail('Invalid tier list metadata');
 const seen=new Set(),rowIds=new Set();for(const r of b.rows){if(!goodId(r.id)||rowIds.has(r.id)||!str(r.label,200)||!/^#[0-9a-f]{6}$/i.test(r.color)||!Array.isArray(r.items))fail('Invalid tier row');rowIds.add(r.id);}
 for(const [id,v] of Object.entries(b.images)){if(!goodId(id)||!asset(v)||!str(v.name,250)||!str(v.notes,5000)||!str(v.source,2048)||!Number.isInteger(v.rotation)||![0,90,180,270].includes(v.rotation)||!['inherit','cover','contain'].includes(v.fit)||!Number.isFinite(v.x)||v.x<0||v.x>100||!Number.isFinite(v.y)||v.y<0||v.y>100||!Number.isFinite(v.zoom)||v.zoom<1||v.zoom>4)fail('Invalid image metadata');}
 for(const id of [...b.bank,...b.rows.flatMap(r=>r.items)]){if(!Object.hasOwn(b.images,id)||seen.has(id))fail('Image identity or ordering invalid');seen.add(id);}if(seen.size!==Object.keys(b.images).length)fail('Image must belong to exactly one tier or unsorted bank');return b;
}
function index(i){if(i?.schema!==SCHEMA||!Array.isArray(i.boards))fail('Tier Lists repository not initialized',503);const seen=new Set();for(const b of i.boards){if(!goodId(b.id)||seen.has(b.id)||!goodId(b.revision)||!str(b.title,250)||!ID.test(b.digest||'')||b.thumbnail!==null&&!asset(b.thumbnail))fail('Invalid board index',502);seen.add(b.id);}return i;}
const boardPath=id=>`boards/${id}.json`;
const partPath=sha=>`packs/${sha}.bin`;
async function readIndex(store){const f=await store.meta('index.json');return {index:index(parse(await readPartitioned(store,'index.json',unpack(f),unpack))),sha:f.sha};}
const summary=(b,digest)=>({id:b.id,title:b.title,revision:b.revision,digest,thumbnail:b.thumbnail||b.preview,kind:b.kind,migration:b.migration,source:b.source,visibility:b.visibility,updatedAt:b.updatedAt});
// Immutable versioned board documents, index update is the publication point.
const versionPath=(id,rev)=>`boards/${id}/${rev}.json`;
async function readBoardBytes(store,path){const f=await store.meta(path),raw=unpack(f),obj=parse(raw);if(obj?.format==='open-reader-metadata-parts-v2')return await readPartitioned(store,path,raw,unpack);if(obj?.format!=='tier-board-parts-v1')return raw;
 if(!Number.isSafeInteger(obj.size)||obj.size<1||obj.size>MAX_BOARD||!ID.test(obj.sha||'')||!Array.isArray(obj.parts)||obj.parts.length!==Math.ceil(obj.size/META_PART)||obj.parts.length>8)fail('Invalid partitioned tier board',502);
 const out=new Uint8Array(obj.size);let offset=0;for(let i=0;i<obj.parts.length;i++){const part=obj.parts[i];if(!ID.test(part.sha||'')||part.size!==Math.min(META_PART,obj.size-offset))fail('Invalid tier board part',502);const b=unpack(await store.meta(path+'.parts/'+String(i).padStart(3,'0')+'-'+part.sha+'.bin'));if(b.length!==part.size||await hash(b)!==part.sha)fail('Tier board part integrity mismatch',502);out.set(b,offset);offset+=b.length;}if(await hash(out)!==obj.sha)fail('Tier board digest mismatch',502);return out;
}
async function putImmutable(store,path,bytes){const old=await store.meta(path,true);if(old){if(await hash(unpack(old))!==await hash(bytes))fail('Immutable metadata collision',409);return;}await store.put(path,bytes);}
async function writeBoardBytes(store,path,bytes){if(bytes.length<=MAX_META){await putImmutable(store,path,bytes);return;}const parts=[];for(let i=0;i<bytes.length;i+=META_PART){const b=bytes.subarray(i,i+META_PART),sha=await hash(b);await putImmutable(store,path+'.parts/'+String(parts.length).padStart(3,'0')+'-'+sha+'.bin',b);parts.push({sha,size:b.length});}await putImmutable(store,path,te.encode(JSON.stringify({format:'tier-board-parts-v1',size:bytes.length,sha:await hash(bytes),parts})));}

let packCache=new Map(),cacheBytes=0;
async function getPack(store,sha,env,deps){const key=store.credential.key+':'+sha,hit=packCache.get(key);if(hit&&hit.until>Date.now())return hit.bytes;if(hit){cacheBytes-=hit.bytes.length;packCache.delete(key);}const r=await store.raw(partPath(sha));const n=Number(r.headers.get('Content-Length'));if(n>PACK)fail('Pack exceeds budget',502);const bytes=await resolvePack(new Uint8Array(await r.arrayBuffer()),'tier',sha,Number.MAX_SAFE_INTEGER,env,deps);while(cacheBytes+bytes.length>12*1024*1024&&packCache.size){const k=packCache.keys().next().value;cacheBytes-=packCache.get(k).bytes.length;packCache.delete(k);}if(bytes.length<=12*1024*1024){packCache.set(key,{bytes,until:Date.now()+60000});cacheBytes+=bytes.length;}return bytes;}
export async function tierListRoute(req,env,deps){const u=new URL(req.url),p=u.pathname;if(p!=='/api/tierlists'&&!p.startsWith('/api/tierlists/'))return null;try{deps={...deps,providerFetch:providerBudget().fetch};
 if(!['GET','HEAD','POST','PUT','DELETE'].includes(req.method))fail('Method not allowed',405);if(!['GET','HEAD'].includes(req.method)&&req.headers.get('Origin')!==u.origin)fail('Same origin required',403);
 const vol=p.match(/^\/api\/tierlists\/token\/volume\/(or-tier-[a-f0-9]{32}-[1-9]\d{0,15})$/);if(vol)return await volumeEndpoint(req,env,deps,'tier',vol[1]);
 const store=await remote(env,deps);
 if(p==='/api/tierlists/token'&&req.method==='POST')return json({owner:store.owner,repo:REPO,branch:store.branch,token:store.credential.token,expires_at:new Date(store.credential.expires).toISOString()});
 const im=p.match(/^\/api\/tierlists\/image\/([a-f0-9]{64})\/([a-f0-9]{64})\/(\d+)\/(\d+)\.(png|jpg|webp|gif|avif)$/);if(im&&['GET','HEAD'].includes(req.method)){const offset=Number(im[3]),size=Number(im[4]);if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(size)||size<1||!Number.isSafeInteger(offset+size))fail('Invalid image range');const bytes=await getPack(store,im[1],env,deps);if(offset+size>bytes.length)fail('Missing image',404);const slice=bytes.subarray(offset,offset+size);if(await hash(slice)!==im[2])fail('Image integrity mismatch',502);return new Response(req.method==='HEAD'?null:slice,{headers:{...headers,'Cache-Control':'private, max-age=86400','Content-Type':extTypes[im[5]],'Content-Length':String(size)}});}
 const current=await readIndex(store);if(p==='/api/tierlists'&&req.method==='GET')return json(current.index);
 const m=p.match(/^\/api\/tierlists\/([0-9a-f-]{36})$/);if(!m||!goodId(m[1]))fail('Not found',404);const id=m[1],old=current.index.boards.find(x=>x.id===id);
 if(req.method==='GET'){if(!old)fail('Tier list not found',404);const bytes=await readBoardBytes(store,versionPath(id,old.revision));if(await hash(bytes)!==old.digest)fail('Board integrity mismatch',502);const b=validateBoard(parse(bytes));if(b.id!==id||b.revision!==old.revision)fail('Board identity mismatch',502);return json(b);}
 const raw=await deps.boundedBody(req,MAX_BOARD);if(!raw)fail('Metadata exceeds 4 MiB',413);const body=parse(raw);
 if(req.method==='DELETE'){if(!old) return json({deleted:true});if(body.base!==old.revision)fail('Board changed; reload before deleting',409);current.index.boards=current.index.boards.filter(x=>x.id!==id);await writePartitioned(store,'index.json',te.encode(JSON.stringify(current.index)),current.sha,unpack);return json({deleted:true});}
 if(req.method!=='PUT')fail('Method not allowed',405);let b,encoded;if(body.direct){if(!goodId(body.revision)||!ID.test(body.digest||''))fail('Invalid direct board publication');encoded=await readBoardBytes(store,versionPath(id,body.revision));if(await hash(encoded)!==body.digest)fail('Direct board integrity mismatch',409);b=validateBoard(parse(encoded));if(b.revision!==body.revision)fail('Board revision mismatch');}else{b=validateBoard(body.board);encoded=te.encode(JSON.stringify(b));}if(b.id!==id)fail('Board identity mismatch');const digest=await hash(encoded);
 if(old?.revision===b.revision&&old.digest===digest)return json(b);if((old?.revision||null)!==(body.base||null))fail('Board changed; reload or duplicate your draft',409);
 // A new revision is immutable. Direct client uploaded packs have already been
 // checked by GitHub readback; image retrieval verifies exact content hashes.
 const path=versionPath(id,b.revision),prior=await store.meta(path,true);if(prior){if(await hash(await readBoardBytes(store,path))!==digest)fail('Revision collision',409);}else await writeBoardBytes(store,path,encoded);if(await hash(await readBoardBytes(store,path))!==digest)fail('Board readback integrity mismatch',502);
 current.index.boards=[summary(b,digest),...current.index.boards.filter(x=>x.id!==id)];const bytes=te.encode(JSON.stringify(current.index));await writePartitioned(store,'index.json',bytes,current.sha,unpack);return json(b,old?200:201);
 }catch(e){return json({error:e instanceof Fault?e.message:'Tier Lists storage unavailable: '+String(e.message||e).slice(0,160)},e.status||503,e.extra||e.headers||{});}}

