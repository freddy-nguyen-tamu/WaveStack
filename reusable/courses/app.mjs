import {limited,timedFetch,sha256} from '/manual-direct-upload.js';
import {zipEntries,blobEntry,textEntry,collect,packFiles,validPath,groupInputs,PACK} from './archive_zip.mjs';
const $=id=>document.getElementById(id), status=(s,error=false)=>{$('status').textContent=s;$('status').classList.toggle('error',error);};
const api='/api/course-archives',enc=new TextEncoder(),schema='open-reader-courses-v1';
const baseName=s=>s.replace(/\.(zip|html?)$/i,'');
const quoted=s=>s.split('/').map(encodeURIComponent).join('/');
let list=[],busy=false,access=null,lastWrite=0;
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const hex=b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join('');
async function gitHash(b){const head=enc.encode(`blob ${b.length}\0`),v=new Uint8Array(head.length+b.length);v.set(head);v.set(b,head.length);return hex(await crypto.subtle.digest('SHA-1',v));}
function b64(b){const chunks=[];for(let i=0;i<b.length;i+=16384)chunks.push(String.fromCharCode(...b.subarray(i,i+16384)));return btoa(chunks.join(''));}
async function checked(r){if(!r.ok){let m;try{m=(await r.json()).error;}catch{}throw Error(m||'HTTP '+r.status);}return r;}
async function call(path='',body){return checked(await limited(()=>timedFetch(api+path,{credentials:'same-origin',cache:'no-store',...(body!==undefined?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})}),status,{stage:'Course archive'}));}
async function token(){if(access&&Date.parse(access.expires_at)>Date.now()+120000)return access;const a=await (await call('/token',{})).json();if(a.repo!=='open-reader-courses'||!a.token||!a.branch||!a.owner||!Number.isFinite(Date.parse(a.expires_at)))throw Error('Invalid course repository access');return access=a;}
async function git(method,path,body){return limited(async()=>{let t=await token();const request=()=>timedFetch(`https://api.github.com/repos/${encodeURIComponent(t.owner)}/${t.repo}/contents/${quoted(path)}${method==='GET'?'?ref='+encodeURIComponent(t.branch):''}`,{method,credentials:'omit',redirect:'error',cache:'no-store',headers:{Authorization:'Bearer '+t.token,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28',...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify({...body,branch:t.branch})}:{})});if(method==='PUT'){await pause(Math.max(0,lastWrite+1100-Date.now()));lastWrite=Date.now();}let r=await request();if(r.status===401){access=null;t=await token();r=await request();}return r;},status,{stage:method==='PUT'?'Uploading to GitHub':'Checking stored pack'});}
async function sendPack(id,b){const sha=await sha256(b),gitId=await gitHash(b),path=`sites/${id}/packs/${sha}.bin`;
 // Existing Add Comic retry strategy: immutable pack identity, read back Git blob ID and size.
 let r=await git('GET',path);if(r.status===404){r=await git('PUT',path,{message:'Archive pack '+sha.slice(0,12),content:b64(b)});if(![200,201,409,422].includes(r.status))await checked(r);r=await git('GET',path);}await checked(r);const info=await r.json();if(info.type!=='file'||info.sha!==gitId||info.size!==b.length)throw Error('GitHub pack integrity mismatch');return {sha,git:gitId,size:b.length};}
function render(){const q=$('search').value.toLowerCase();$('grid').replaceChildren();for(const item of list.filter(x=>x.title.toLowerCase().includes(q))){const a=document.createElement('a');a.className='course-card';a.href='/courses/'+item.id+'/';const h=document.createElement('strong');h.textContent=item.title;a.append(h);$('grid').append(a);}if(!$('grid').childElementCount){const p=document.createElement('p');p.textContent=q?'No matches':'No courses';$('grid').append(p);}}
async function refresh(){list=(await(await call()).json()).sites;render();}
async function identity(group){const records=[];for(const f of [group.file,group.people].filter(Boolean)){const prefix=new Uint8Array(await f.slice(0,65536).arrayBuffer()),suffix=new Uint8Array(await f.slice(Math.max(0,f.size-65536)).arrayBuffer());records.push([f.name,f.size,f.lastModified,await sha256(prefix),await sha256(suffix)]);}return sha256(enc.encode(JSON.stringify(records)));}
async function upload(group){const f=group.file,title=baseName(f.name),id=await identity(group);let entries,entry='index.html';
 if(/\.zip$/i.test(f.name)){
  entries=await zipEntries(f);if(!entries.some(x=>x.path===entry)){
   const roots=entries.filter(x=>x.path.endsWith('/index.html'));if(roots.length===1&&entries.every(x=>x.path.startsWith(roots[0].path.slice(0,-10))))entry=roots[0].path;
   else{const opens=entries.filter(x=>/^Open me - .*\.html$/i.test(x.path));if(opens.length===1)entry=opens[0].path;else throw Error('ZIP needs an unambiguous index.html or Open me HTML homepage');}
  }
  if(group.people){const prefix=entry.includes('/')?entry.slice(0,entry.lastIndexOf('/')+1):'',p=prefix+'People.html';if(entries.some(x=>x.path===p))throw Error('Archive already has People.html');const i=entries.findIndex(x=>x.path===entry);const original=await collect(entries[i]),link='<h2>People</h2><ul><li><a href="People.html">People</a></li></ul>';entries[i]=textEntry(entry,/<\/body\s*>/i.test(original)?original.replace(/<\/body\s*>/i,link+'</body>'):original+link);entries.push(blobEntry(p,group.people));}
 }else entries=[blobEntry(entry,f)];
 // Canvas iframe resources were not exported. Preserve the user-visible route
 // to the original content without automatically making remote requests.
 for(let i=0;i<entries.length;i++){const e=entries[i];if(!/\.html?$/i.test(e.path)||e.size>4*1024*1024)continue;const source=await collect(e);if(!/<iframe\b/i.test(source))continue;const updated=source.replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe\s*>/gi,markup=>{const template=document.createElement('template');template.innerHTML=markup;const frame=template.content.querySelector('iframe[src]');if(!frame)return markup;let u;try{u=new URL(frame.getAttribute('src'));}catch{return markup;}if(!['https:','http:'].includes(u.protocol))return markup;const link=document.createElement('a');link.href=u.href;link.textContent=frame.title||'Open original embedded content';link.target='_blank';link.rel='noopener noreferrer';return link.outerHTML;});if(updated!==source)entries[i]=textEntry(e.path,updated);}
 if(entries.some(x=>!validPath(x.path)))throw Error('Unsafe website path');let packs=0;const total=entries.reduce((n,x)=>n+x.size,0);if(total>1000*PACK)throw Error('Archive exceeds this GitHub pack directory budget');let done=0;
 const result=await packFiles(entries,async b=>{const p=await sendPack(id,b);done+=b.length;packs++;status(`${title} — ${Math.round(done/Math.max(1,total)*100)}% (${packs} GitHub packs verified)`);return p;},p=>status(`${title} — ${p}`));
 const m={schema,id,title,entry,...result};await call('/publish',m);status(title+' — published');
}
$('search').addEventListener('input',render);$('choose').onclick=()=>$('files').click();$('files').onchange=async()=>{if(busy)return;const files=Array.from($('files').files);if(!files.length)return;busy=true;$('choose').disabled=true;try{for(const g of groupInputs(files)){await upload(g);await refresh();}status('Upload complete.');}catch(e){status(e.message+' — select the same files to resume.',true);}finally{busy=false;$('choose').disabled=false;$('files').value='';}};
refresh().then(()=>status('')).catch(e=>status(e.message,true));
