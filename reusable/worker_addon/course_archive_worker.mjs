import {readPartitioned,writePartitioned} from './metadata_parts.mjs';
import {volumeEndpoint,resolvePack} from './upload_volumes.mjs';
import {providerFetch,retryAfter,providerBudget} from './provider_retry.mjs';
// Authenticated website archives. GitHub private repository is the only persistent store.
const REPO='open-reader-courses', SCHEMA='open-reader-courses-v1', PACK=12*1024*1024;
const ID=/^[a-f0-9]{64}$/, GIT=/^[a-f0-9]{40}$/;
const MAX_META=900*1024, MAX_FILE=480*1024*1024;
const te=new TextEncoder(), td=new TextDecoder();
const headers={'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow'};
const json=(x,status=200,extra={})=>new Response(JSON.stringify(x),{status,headers:{...headers,'Content-Type':'application/json; charset=utf-8',...extra}});
class Fault extends Error{constructor(message,status=400,extra={}){super(message);this.status=status;this.extra=extra;}}
const fail=(m,s=400)=>{throw new Fault(m,s)};
const pathQuote=s=>s.split('/').map(encodeURIComponent).join('/');
const goodPath=s=>typeof s==='string'&&s.length<=2048&&s.split('/').every(x=>x&&x!=='.'&&x!=='..'&&!/[\\\u0000-\u001f\u007f]/.test(x));
const hash=async b=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),x=>x.toString(16).padStart(2,'0')).join('');
function b64(b){let s=[];for(let i=0;i<b.length;i+=8192)s.push(String.fromCharCode(...b.subarray(i,i+8192)));return btoa(s.join(''));}
function unpack(f){if(f?.type!=='file'||f.encoding!=='base64'||typeof f.content!=='string'||!Number.isSafeInteger(f.size)||f.size>MAX_META)fail('Invalid stored archive metadata',502);const b=(Uint8Array.fromBase64?Uint8Array.fromBase64(f.content):Uint8Array.from(atob(f.content.replace(/\s/g,'')),x=>x.charCodeAt(0)));if(b.length!==f.size)fail('Metadata size mismatch',502);return b;}
function parse(b){try{return JSON.parse(td.decode(b));}catch{fail('Invalid JSON',400);}}
function manifest(m){
 if(m?.schema!==SCHEMA||!ID.test(m.id||'')||typeof m.title!=='string'||!m.title.trim()||m.title.length>250||!Array.isArray(m.parts)||!Array.isArray(m.files)||m.parts.length>1000||!m.files.length||!goodPath(m.entry))fail('Invalid archive manifest');
 let total=0;for(const [i,p] of m.parts.entries()){if(!ID.test(p?.sha||'')||!GIT.test(p.git||'')||!Number.isSafeInteger(p.size)||p.size<1||p.size>PACK||p.storageGit!==undefined&&(!GIT.test(p.storageGit)||!Number.isSafeInteger(p.storageSize)||p.storageSize<=0||p.storageSize>PACK)||(i<m.parts.length-1&&p.size!==PACK))fail('Invalid archive pack');total+=p.size;}
 const seen=new Set();let offset=0;for(const f of m.files){if(!goodPath(f?.path)||seen.has(f.path)||f.offset!==offset||!Number.isSafeInteger(f.size)||f.size<0||f.size>MAX_FILE)fail('Invalid archive file layout or file exceeds 480 MiB');seen.add(f.path);offset+=f.size;}
 if(offset!==total||!seen.has(m.entry)||! /\.html?$/i.test(m.entry))fail('Archive entry point or length mismatch');return m;
}
function index(i){if(i?.schema!==SCHEMA||!Array.isArray(i.sites))fail('Course repository not initialized',503);const ids=new Set();for(const s of i.sites){if(!ID.test(s?.id||'')||ids.has(s.id)||!ID.test(s.digest||'')||typeof s.title!=='string'||!goodPath(s.entry))fail('Invalid archive index',502);ids.add(s.id);}return i;}
let session=null;
async function remote(env,deps,force=false){
 const owner=String(env.GITHUB_OWNER||'');if(!/^[A-Za-z0-9-]{1,39}$/.test(owner)||!deps.githubConfigured(env))fail('GitHub App not configured',503);
 const key=owner+':'+env.GITHUB_APP_ID+':'+env.GITHUB_APP_INSTALLATION_ID;
 if(force||session?.key!==key||session.expires<Date.now()+120000){const t=await deps.mintGithubToken(env,{repositories:[REPO],permissions:{contents:'write'}});if(t.permissions?.contents!=='write'||t.repositories?.length!==1||t.repositories[0].name!==REPO||Object.entries(t.permissions).some(([k,v])=>!['contents','metadata'].includes(k)&&v!=='none')||!Number.isFinite(Date.parse(t.expires_at)))fail('GitHub App needs Contents read/write for the private courses repository',503);session={key,token:t.token,expires:Date.parse(t.expires_at),id:t.repositories[0].id};}
 const credential=session,base=`https://api.github.com/repos/${owner}/${REPO}`;
 async function request(method,path,body,raw=false,optional=false){
  const r=await (deps.providerFetch||providerFetch)(base+path,{method,headers:{Authorization:'Bearer '+credential.token,Accept:raw?'application/vnd.github.raw+json':'application/vnd.github+json','User-Agent':'open-reader-courses','X-GitHub-Api-Version':'2022-11-28',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  if(r.ok)return raw?r:r.json();if(optional&&r.status===404)return null;
  if([401,403,404].includes(r.status)&&!optional)session=null;
  if(r.status===429||r.status===403&&(r.headers.has('Retry-After')||r.headers.get('X-RateLimit-Remaining')==='0'))throw new Fault('GitHub rate limited',429,{'Retry-After':String(retryAfter(r))});
  if([409,422].includes(r.status))fail('GitHub changed during publication; retry upload to resume',409);
  fail('GitHub Courses '+method+' '+path.split('?')[0]+' HTTP '+r.status+(r.status===404?' — check repository access, branch and published pack':''),503);
 }
 const info=await request('GET','');if(info.private!==true||info.archived||info.name!==REPO||info.id!==credential.id||info.owner?.login?.toLowerCase()!==owner.toLowerCase()||!info.default_branch)fail('Refusing non-private or unexpected course repository',503);
 const branch=info.default_branch,ref='?ref='+encodeURIComponent(branch);
 const meta=(p,optional=false)=>request('GET','/contents/'+pathQuote(p)+ref,undefined,false,optional);
 const raw=p=>request('GET','/contents/'+pathQuote(p)+ref,undefined,true);
 const put=(p,b,sha)=>request('PUT','/contents/'+pathQuote(p),{message:'Open Reader course archive',branch,content:b64(b),...(sha?{sha}:{})});
 return {owner,branch,credential,meta,raw,put};
}
const descriptorPath=id=>`sites/${id}/descriptor.json`;
const filePath=(id,sha)=>`sites/${id}/files/${sha}.json`;
const segmentPath=(id,n)=>`sites/${id}/segments/${n}.json`;
function descriptor(d){if(d?.schema!==SCHEMA||d.format!=='indexed-v2'||!ID.test(d.id||'')||typeof d.title!=='string'||!d.title.trim()||!goodPath(d.entry)||!/\.html?$/i.test(d.entry)||!Number.isSafeInteger(d.bytes)||d.bytes<0||!Number.isSafeInteger(d.fileCount)||d.fileCount<1||d.packCount!==Math.ceil(d.bytes/PACK))fail('Invalid indexed course descriptor');return d;}
async function indexedFile(store,d,path){const f=await store.meta(filePath(d.id,await hash(te.encode(path))),true);if(!f)fail('This page or file was not included in the original export',404);const x=parse(unpack(f));if(x.path!==path||!Number.isSafeInteger(x.offset)||x.offset<0||!Number.isSafeInteger(x.size)||x.size<0||x.offset+x.size>d.bytes)fail('Invalid file descriptor',502);return x;}
async function indexedPart(store,d,n){if(n<0||n>=d.packCount)fail('Missing pack',502);const p=parse(unpack(await store.meta(segmentPath(d.id,n))));if(!ID.test(p.sha||'')||!GIT.test(p.git||'')||p.size!==Math.min(PACK,d.bytes-n*PACK))fail('Invalid indexed pack descriptor',502);return p;}
const manifestPath=id=>`sites/${id}/manifest.json`;
const partPath=(id,sha)=>`sites/${id}/packs/${sha}.bin`;
async function readIndex(store){const f=await store.meta('index.json');return {index:index(parse(await readPartitioned(store,'index.json',unpack(f),unpack))),sha:f.sha};}
async function writeIndex(store,data,sha){await writePartitioned(store,'index.json',te.encode(JSON.stringify(data)),sha,unpack);}
const types={html:'text/html; charset=utf-8',htm:'text/html; charset=utf-8',css:'text/css; charset=utf-8',txt:'text/plain; charset=utf-8',csv:'text/csv; charset=utf-8',json:'application/json',jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',gif:'image/gif',webp:'image/webp',avif:'image/avif',svg:'image/svg+xml',ico:'image/x-icon',pdf:'application/pdf',mp4:'video/mp4',webm:'video/webm',mp3:'audio/mpeg',wav:'audio/wav',ogg:'audio/ogg',woff:'font/woff',woff2:'font/woff2'};
const csp="sandbox allow-same-origin allow-downloads allow-popups allow-popups-to-escape-sandbox; default-src 'none'; script-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' data:; font-src 'self' data:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; connect-src 'none'";
export function byteRange(range,size){if(!range)return {start:0,end:size-1,partial:false};const m=/^bytes=(\d*)-(\d*)$/.exec(range);if(!m||!size||(!m[1]&&!m[2]))return null;let start,end;if(!m[1]){const n=Number(m[2]);if(!Number.isSafeInteger(n)||n<1)return null;start=Math.max(0,size-n);end=size-1;}else{start=Number(m[1]);end=m[2]?Math.min(size-1,Number(m[2])):size-1;}if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>=size||end<start)return null;return {start,end,partial:true};}
// One bounded pack in memory at a time. Content-addressed bytes are verified
// before release; file responses do not reconstruct entire ZIPs in Workers.
let recentPack=null;
async function packBytes(store,m,p,env,deps){const key=store.credential.key+':'+m.id+':'+p.sha;if(recentPack?.key===key&&recentPack.value.length===p.size&&recentPack.until>Date.now())return recentPack.value;const r=await store.raw(partPath(m.id,p.sha));const b=await resolvePack(new Uint8Array(await r.arrayBuffer()),'course',p.sha,PACK,env,deps);if(b.length!==p.size||await hash(b)!==p.sha)fail('Course pack integrity mismatch',502);recentPack={key,value:b,until:Date.now()+30000};return b;}
async function serve(req,store,m,f,budget,env,deps){
 const range=byteRange(req.headers.get('Range'),f.size);if(!range)return new Response(null,{status:416,headers:{...headers,'Content-Range':`bytes */${f.size}`}});
 const {start,partial}=range,ext=f.path.split('.').pop().toLowerCase(),mime=types[ext]||'application/octet-stream';
 const end=partial?Math.min(range.end,start+2*PACK-1):range.end;
 const h={...headers,'Content-Type':mime,'Content-Security-Policy':csp,'Accept-Ranges':'bytes','Content-Length':String(Math.max(0,end-start+1)),'Cross-Origin-Resource-Policy':'same-origin'};
 if(!types[ext])h['Content-Disposition']="attachment; filename*=UTF-8''"+encodeURIComponent(f.path.split('/').pop()).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16));
 if(partial)h['Content-Range']=`bytes ${start}-${end}/${f.size}`;
 if(req.method==='HEAD'||f.size===0)return new Response(null,{status:partial?206:200,headers:h});
 let cursor=f.offset+start,stop=f.offset+end+1;if(budget&&Math.floor((stop-1)/PACK)-Math.floor(cursor/PACK)+1>budget.remaining)fail('File exceeds remaining Worker request budget; request a smaller byte range',413);
 async function next(){const i=Math.floor(cursor/PACK),p=m.format==='indexed-v2'?await indexedPart(store,m,i):m.parts[i];if(!p)fail('Missing pack',502);const b=await packBytes(store,m,p,env,deps);const inner=cursor-i*PACK,n=Math.min(stop-cursor,b.length-inner);if(n<=0)fail('Invalid pack offset',502);cursor+=n;return b.subarray(inner,inner+n);}
 // Fetch first chunk before responding, so upstream errors have real status.
 const first=await next();let initial=first;
 const stream=new ReadableStream({async pull(c){try{if(initial){c.enqueue(initial);initial=null;}else if(cursor<stop)c.enqueue(await next());if(cursor>=stop&&!initial)c.close();}catch(e){c.error(e);}}});
 return new Response(stream,{status:partial?206:200,headers:h});
}
export async function courseArchiveRoute(req,env,deps){
 const u=new URL(req.url),path=u.pathname;const page=path.match(/^\/courses\/([a-f0-9]{64})(?:\/(.*))?$/);if(!page&&!path.startsWith('/api/course-archives'))return null;
 try{const budget=providerBudget();deps={...deps,providerFetch:budget.fetch};
  if(req.method==='POST'&&req.headers.get('Origin')!==u.origin)fail('Same-origin required',403);
  if(!['GET','HEAD','POST'].includes(req.method))fail('Method not allowed',405);
  const vol=path.match(/^\/api\/course-archives\/token\/volume\/(or-course-[a-f0-9]{64}-[1-9]\d{0,15})$/);if(vol)return await volumeEndpoint(req,env,deps,'course',vol[1]);
  const store=await remote(env,deps);
  if(path==='/api/course-archives/token'&&req.method==='POST')return json({owner:store.owner,repo:REPO,branch:store.branch,token:store.credential.token,expires_at:new Date(store.credential.expires).toISOString()});
  if(path==='/api/course-archives'&&req.method==='GET')return json((await readIndex(store)).index);
  if(path==='/api/course-archives/publish'&&req.method==='POST'){
   const raw=await deps.boundedBody(req,MAX_META);if(!raw)fail('Manifest exceeds metadata budget',413);const body=parse(raw);if(body.format==='indexed-v2'){
    const {digest,...d}=body;descriptor(d);if(!ID.test(digest||''))fail('Invalid descriptor digest');const stored=unpack(await store.meta(descriptorPath(d.id)));if(await hash(stored)!==digest||JSON.stringify(parse(stored))!==JSON.stringify(d))fail('Indexed course descriptor verification failed',409);await indexedFile(store,d,d.entry);const current=await readIndex(store),existing=current.index.sites.find(x=>x.id===d.id);if(existing){if(existing.digest!==digest)fail('Archive identity already exists with different contents',409);return json(existing);}const row={id:d.id,title:d.title,entry:d.entry,digest,format:d.format};current.index.sites.push(row);await writeIndex(store,current.index,current.sha);return json(row,201);
   }const m=manifest(body),digest=await hash(raw);
   const current=await readIndex(store),existing=current.index.sites.find(s=>s.id===m.id);if(existing){if(existing.digest!==digest)fail('Archive identity already exists with different contents',409);return json(existing);}
   if(m.parts.length){const inv=await store.meta(`sites/${m.id}/packs`,true);if(!Array.isArray(inv))fail('Missing archive packs',409);const map=new Map(inv.map(x=>[x.name,x]));for(const p of m.parts){const item=map.get(p.sha+'.bin');if(item?.type!=='file'||item.sha!==(p.storageGit||p.git)||item.size!==(p.storageSize||p.size))fail('GitHub pack verification failed; retry upload',409);}}
   const previous=await store.meta(manifestPath(m.id),true);if(previous){if(await hash(unpack(previous))!==digest)fail('Stored manifest differs; upload as a new archive',409);}else await store.put(manifestPath(m.id),raw);
   const row={id:m.id,title:m.title,entry:m.entry,digest};current.index.sites.push(row);await writeIndex(store,current.index,current.sha);return json(row,201);
  }
  if(page&&['GET','HEAD'].includes(req.method)){
   const row=(await readIndex(store)).index.sites.find(x=>x.id===page[1]);if(!row)fail('Course not found',404);
   const raw=unpack(await store.meta(row.format==='indexed-v2'?descriptorPath(row.id):manifestPath(row.id)));if(await hash(raw)!==row.digest)fail('Course manifest integrity mismatch',502);const m=row.format==='indexed-v2'?descriptor(parse(raw)):manifest(parse(raw));if(m.id!==row.id||m.entry!==row.entry)fail('Course manifest identity mismatch',502);
   if(!page[2])return new Response(null,{status:302,headers:{...headers,Location:`/courses/${m.id}/${pathQuote(m.entry)}`}});
   let relative;try{relative=page[2].split('/').map(decodeURIComponent).join('/');}catch{fail('Invalid path',400);}if(!goodPath(relative))fail('Invalid path');const f=m.format==='indexed-v2'?await indexedFile(store,m,relative):m.files.find(x=>x.path===relative);if(!f)fail('This page or file was not included in the original export',404);return await serve(req,store,m,f,budget,env,deps);
  }
  fail('Not found',404);
 }catch(e){return json({error:e instanceof Fault?e.message:'Course archive unavailable: '+String(e.message||e).slice(0,180)},e.status||503,e.extra||e.headers||{});}
}

