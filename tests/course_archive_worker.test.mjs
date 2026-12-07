import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {courseArchiveRoute,byteRange} from '../reusable/worker_addon/course_archive_worker.mjs';
const origin='https://reader.example.test',repo='open-reader-courses',id='a'.repeat(64),schema='open-reader-courses-v1',PACK=12*1024*1024;
const H=b=>createHash('sha256').update(b).digest('hex'),G=b=>createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex');
const storage=new Map();let privateRepo=true;const bytes=x=>Buffer.from(x),idx=()=>bytes(JSON.stringify({schema,sites:[]}));storage.set('index.json',idx());
const base=`/repos/testowner/${repo}`;let requests=0;
globalThis.fetch=async(url,opts={})=>{requests++;const u=new URL(url),path=decodeURIComponent(u.pathname.slice(base.length));assert(u.pathname.startsWith(base));assert.equal(opts.headers.Authorization,'Bearer test-token');if(path==='')return Response.json({private:privateRepo,name:repo,id:7,owner:{login:'testowner'},default_branch:'main'});
const key=path.slice('/contents/'.length);assert(path.startsWith('/contents/'));const value=storage.get(key);
if(opts.method==='PUT'){const body=JSON.parse(opts.body);if(value&&body.sha!==G(value))return new Response(null,{status:409});storage.set(key,Buffer.from(body.content,'base64'));return Response.json({content:{sha:G(storage.get(key))}},{status:value?200:201});}
if(key.endsWith('/packs'))return Response.json([...storage].filter(([k])=>k.startsWith(key+'/')).map(([k,b])=>({name:k.split('/').pop(),type:'file',size:b.length,sha:G(b)})));
if(!value)return new Response(null,{status:404});if(opts.headers.Accept==='application/vnd.github.raw+json')return new Response(value);return Response.json({type:'file',encoding:'base64',content:value.toString('base64'),size:value.length,sha:G(value)});};
const env={GITHUB_OWNER:'testowner',GITHUB_APP_ID:'1',GITHUB_APP_INSTALLATION_ID:'2'},deps={githubConfigured:()=>true,mintGithubToken:async(e,s)=>{assert.deepEqual(s.repositories,[repo]);return {token:'test-token',permissions:{contents:'write'},repositories:[{name:repo,id:7}],expires_at:new Date(Date.now()+3600000).toISOString()};},boundedBody:async req=>new Uint8Array(await req.arrayBuffer())};
const call=(path,opts={})=>courseArchiveRoute(new Request(origin+path,opts),env,deps);
const html=bytes('<html><link rel="stylesheet" href="styles.css"><a href="Pages/Test%20Page.html">Page</a></html>'),css=bytes('body{color:blue}'),page=bytes('<h1>Test page</h1><a href="../index.html">Home</a>'),video=Buffer.alloc(PACK+34,42),all=Buffer.concat([html,css,page,video]),parts=[];
for(let at=0;at<all.length;at+=PACK){const b=all.subarray(at,at+PACK),sha=H(b);storage.set(`sites/${id}/packs/${sha}.bin`,b);parts.push({sha,git:G(b),size:b.length});}
let offset=0;const files=[['index.html',html],['styles.css',css],['Pages/Test Page.html',page],['Media/test.mp4',video]].map(([path,b])=>{const x={path,size:b.length,offset};offset+=b.length;return x;});const m={schema,id,title:'Sample course',entry:'index.html',parts,files};
const post=(path,body,source=origin)=>call(path,{method:'POST',headers:{Origin:source,'Content-Type':'application/json'},body:JSON.stringify(body)});
assert.equal((await post('/api/course-archives/token',{},'https://foreign.test')).status,403);
assert.equal(await call('/courses/'),null); // static shell falls through
let r=await post('/api/course-archives/publish',m);assert.equal(r.status,201,await r.clone().text());assert.equal((await post('/api/course-archives/publish',m)).status,200);
assert.equal((await (await call('/api/course-archives')).json()).sites.length,1);r=await call(`/courses/${id}/`);assert.equal(r.status,302);assert.equal(r.headers.get('location'),`/courses/${id}/index.html`);
r=await call(`/courses/${id}/index.html`);assert.equal(r.status,200);assert.equal(await r.text(),html.toString());assert.match(r.headers.get('content-security-policy'),/script-src 'none'/);assert.equal(r.headers.get('cache-control'),'private, no-store');
r=await call(`/courses/${id}/styles.css`);assert.equal(await r.text(),css.toString());r=await call(`/courses/${id}/Pages/Test%20Page.html`);assert.equal(await r.text(),page.toString());
r=await call(`/courses/${id}/Media/test.mp4`,{headers:{Range:`bytes=${PACK-200}-${PACK+10}`}});assert.equal(r.status,206);assert.equal(r.headers.get('content-type'),'video/mp4');assert.equal((await r.arrayBuffer()).byteLength,211);assert.equal((await call(`/courses/${id}/Media/test.mp4`,{headers:{Range:'bytes=999999999-'}})).status,416);
r=await call(`/courses/${id}/Media/test.mp4`,{method:'HEAD'});assert.equal(Number(r.headers.get('content-length')),video.length);assert.equal((await call(`/courses/${id}/missing.html`)).status,404);
assert.equal(byteRange('bytes=-3',10).start,7);assert.equal(byteRange('bytes=4-3',10),null);privateRepo=false;assert.equal((await call('/api/course-archives')).status,503);
console.log('PASS course publication, idempotent publish, private repo enforcement, CSRF, relative HTML/CSS paths, cross-pack media ranges, missing paths, HEAD and no-store CSP');


privateRepo=true;const id2='b'.repeat(64),d={schema,id:id2,title:'Indexed course',entry:'index.html',format:'indexed-v2',bytes:all.length,packCount:parts.length,fileCount:files.length};const set=(k,obj)=>storage.set(k,Buffer.from(JSON.stringify(obj)));set(`sites/${id2}/descriptor.json`,d);for(const [i,p] of parts.entries()){set(`sites/${id2}/segments/${i}.json`,p);storage.set(`sites/${id2}/packs/${p.sha}.bin`,storage.get(`sites/${id}/packs/${p.sha}.bin`));}for(const f of files)set(`sites/${id2}/files/${H(Buffer.from(f.path))}.json`,f);let q=await post('/api/course-archives/publish',{...d,digest:H(storage.get(`sites/${id2}/descriptor.json`))});assert.equal(q.status,201,await q.clone().text());q=await call(`/courses/${id2}/index.html`);assert.equal(await q.text(),html.toString());q=await call(`/courses/${id2}/Media/test.mp4`,{headers:{Range:`bytes=${PACK-200}-${PACK+10}`}});assert.equal(q.status,206);assert.equal((await q.arrayBuffer()).byteLength,211);console.log('PASS indexed-v2 descriptor publication and ranged file lookup without aggregate manifest');
