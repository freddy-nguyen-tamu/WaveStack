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
export class GitArchive {
 constructor(owner,token,{report=()=>{},stopped=()=>false,fetcher=fetch,pause=sleep,clock=()=>Date.now()}={}){if(!/^[A-Za-z0-9-]{1,39}$/.test(owner)||!token)throw Error('GitHub account/token required');Object.assign(this,{owner,token,report,stopped,fetcher,pause,clock});this.repos=new Map();this.credentials=new Map();this.lastWrite=0;}
 clearCredentials(){this.credentials.clear();}
 async access(repo,refresh=false){if(typeof this.token!=='function')return this.token;if(refresh)this.credentials.delete(repo);const old=this.credentials.get(repo);if(old&&Date.parse(old.expires_at)>this.clock()+120000)return old.token;const t=await this.token(repo);if(t?.owner!==this.owner||t.repo!==repo||typeof t.token!=='string'||!t.token||!Number.isFinite(Date.parse(t.expires_at))||Date.parse(t.expires_at)<=this.clock()+120000){const e=Error('Invalid scoped GitHub App credential');e.authFailure=true;throw e;}this.credentials.set(repo,t);return t.token;}
 url(repo,rest=''){return `https://api.github.com/repos/${this.owner}/${repo}${rest}`;}
 async request(url,{method='GET',body,accept='application/vnd.github+json',retry=true}={}){
  const match=new URL(url).pathname.match(/^\/repos\/([^/]+)\/([^/]+)(?:\/|$)/);if(!match||match[1]!==this.owner||new URL(url).origin!=='https://api.github.com')throw Error('Unexpected GitHub URL');const repo=match[2];let attempt=0,renewed=false;for(;;){
   if(this.stopped())throw Error('Stopped; verified commits retained');
   if(method!=='GET'){const wait=1100-(this.clock()-this.lastWrite);if(wait>0)await this.pause(wait);this.lastWrite=this.clock();}
   let response;const credential=await this.access(repo);
   try{response=await this.fetcher(url,{method,headers:{Authorization:'Bearer '+credential,Accept:accept,'X-GitHub-Api-Version':'2022-11-28',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{}),cache:'no-store',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(120000)});}catch(e){if(method!=='GET'||!retry||attempt++>=4)throw e;await this.pause(1000*2**attempt);continue;}
   if(response.ok)return response;
   if(response.status===401&&typeof this.token==='function'&&!renewed){renewed=true;await this.access(repo,true);continue;}
   const detail=await response.clone().text().catch(()=>''),retryAfter=response.headers.get('Retry-After'),remaining=response.headers.get('X-RateLimit-Remaining');
   const limited=response.status===429||response.status===403&&(retryAfter||remaining==='0'||/secondary rate limit|abuse detection|rate limit exceeded/i.test(detail));
   if(limited){const now=this.clock(),numeric=Number(retryAfter),date=Date.parse(retryAfter||''),reset=remaining==='0'?Number(response.headers.get('X-RateLimit-Reset'))*1000:0;
    const delay=Math.ceil(Math.max(60,Number.isFinite(numeric)?numeric:0,Number.isFinite(date)?(date-now)/1000:0,Number.isFinite(reset)?(reset-now)/1000+5:0,Math.min(3600,60*2**Math.min(attempt++,6))));
    const until=now+delay*1000;while(this.clock()<until){if(this.stopped())throw Error('Stopped during cooldown; verified commits retained');this.report('GitHub cooldown · '+Math.ceil((until-this.clock())/1000)+' seconds remaining');await this.pause(Math.min(1000,until-this.clock()));}continue;
   }
   if(method==='GET'&&retry&&[408,500,502,503,504].includes(response.status)&&attempt++<4){await this.pause(1000*2**attempt);continue;}
   const err=Error(`GitHub HTTP ${response.status}: ${detail.slice(0,250)}`);err.status=response.status;throw err;
  }
 }
 async repo(repo){if(this.repos.has(repo))return this.repos.get(repo);const data=await (await this.request(this.url(repo))).json();if(data.private!==true||data.archived||data.disabled||data.owner?.login?.toLowerCase()!==this.owner.toLowerCase()||data.name!==repo||!data.default_branch)throw Error('Refusing non-private, archived or unexpected repository: '+repo);this.repos.set(repo,data.default_branch);return data.default_branch;}
 contents(row,branch){return this.url(row.repo,'/contents/'+row.path.split('/').map(encodeURIComponent).join('/')+'?ref='+encodeURIComponent(branch));}
 async meta(row,branch){const meta=await (await this.request(this.contents(row,branch),{accept:'application/vnd.github.object+json'})).json();if(meta.type!=='file'||meta.path!==row.path||!/^[a-f0-9]{40}$/.test(meta.sha||'')||!Number.isSafeInteger(meta.size)||meta.size<1)throw Error('Unexpected GitHub file metadata: '+row.path);return meta;}
 async raw(row,meta){const resp=await this.request(this.url(row.repo,'/git/blobs/'+meta.sha),{accept:'application/vnd.github.raw+json'});let bytes=new Uint8Array(await resp.arrayBuffer());if(bytes.length!==meta.size||await gitSha(bytes)!==meta.sha){let b;try{b=JSON.parse(new TextDecoder().decode(bytes))}catch{}if(b?.encoding==='base64'&&typeof b.content==='string')bytes=Uint8Array.from(atob(b.content.replace(/\s/g,'')),x=>x.charCodeAt(0));if(bytes.length!==meta.size||await gitSha(bytes)!==meta.sha)throw Error('GitHub blob readback mismatch: '+row.path);}return bytes;}
 async process(row,desired){const branch=await this.repo(row.repo),meta=await this.meta(row,branch),bytes=await this.raw(row,meta);if(desired===null)return (await inspectStorage(bytes,row.sha)).encrypted;
  const next=await convertStorage(bytes,row.sha,desired);if(!next.changed)return desired;
  const expected=await gitSha(next.bytes),url=this.contents(row,branch).split('?')[0];
  try{const result=await (await this.request(url,{method:'PUT',body:{message:desired?'Update private archive storage encoding':'Restore original archive bytes',content:b64(next.bytes),sha:meta.sha,branch},retry:false})).json();if(result?.content?.sha!==expected)throw Error('GitHub returned an unexpected committed blob');}catch(e){
   // A connection loss can occur after GitHub committed. Reconcile using
   // the current remote tree; never blindly repeat a mutation.
   if(this.stopped()||e.status===401||e.authFailure)throw e;const current=await this.meta(row,branch);if(current.sha!==expected)throw e;
  }
  const readback=await this.meta(row,branch);if(readback.sha!==expected||readback.size!==next.bytes.length)throw Error('Remote commit verification failed: '+row.path);
  return desired;
 }
}
