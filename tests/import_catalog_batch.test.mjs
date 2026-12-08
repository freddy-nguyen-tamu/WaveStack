import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createHash,generateKeyPairSync} from 'node:crypto';
import {manualRoute,manualEncryptionPlan} from '../reusable/worker_addon/manual_import_worker.mjs';
import worker from '../reusable/worker_addon/panel_replacement_worker.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const shaHex=async b=>hash(b);
const sql=new DatabaseSync(':memory:');
const db={async exec(s){sql.exec(s)},async batch(stmts){sql.exec('BEGIN');try{const out=[];for(const st of stmts)out.push(await st.run());sql.exec('COMMIT');return out;}catch(e){sql.exec('ROLLBACK');throw e;}},prepare(s){return {args:[],bind(...a){this.args=a;return this},async first(){return sql.prepare(s).get(...this.args)||null},async all(){return {results:sql.prepare(s).all(...this.args)}},async run(){return {meta:{changes:Number(sql.prepare(s).run(...this.args).changes)}}}}}};
const origin='https://reader.test',owner='owner',slug='import-'+'a'.repeat(32),old=slug+'-vol-997',actual=slug+'-vol-996',other='import-'+'b'.repeat(32)+'-vol-996';
const env={GITHUB_OWNER:owner,JOURNEY_DB:db,READER_ADMIN_PASSWORD:'fixture-password-123456',READER_SESSION_HMAC_KEY:'fixture-session-key-at-least-32-characters',ASSETS:{fetch:async()=>new Response('',{status:404})}};
const files=new Map(),repos=new Map(),requests=[];let throttle=false,conflict=false,namesCalls=0;
function put(repo,path,bytes){files.set(repo+'/'+path,bytes);}
function inventory(repo){if(throttle)return {status:429,throttled:true,retry:'120'};if(!repos.has(repo))return {status:404};const rows=[...files].filter(([k])=>k.startsWith(repo+'/'));return {status:200,branch:'main',files:new Map(rows.map(([k,v])=>[k.slice(repo.length+1),v.length])),blobs:new Map(rows.map(([k,v])=>[k.slice(repo.length+1),createHash('sha1').update(`blob ${v.length}\0`).update(v).digest('hex')]))};}
const deps={githubConfigured:()=>true,shaHex,browserImportToken:async(_e,repo)=>({owner,repo,branch:'main',token:'fixture',expires_at:new Date(Date.now()+3600000).toISOString()}),importVolumeNames:async()=>{namesCalls++;return [...repos].map(([name,id])=>({name,id}));},importVolumeInventory:async(_e,repo,opts)=>{requests.push({repo,opts});return inventory(repo)},githubFile:async(_e,repo,path)=>{if(conflict){conflict=false;sql.prepare('UPDATE manual_comics_v1 SET revision=revision+1 WHERE slug=?').run(slug)}const body=files.get(repo+'/'+path);return body?{status:200,body}:{status:404}}};
const call=(path,method='GET',body,from=origin)=>manualRoute(new Request(origin+path,{method,headers:{Origin:from},...(body===undefined?{}:{body:JSON.stringify(body)})}),env,deps);
const check=(body,from)=>call('/api/manual-comics/'+slug+'/catalog-check','POST',body,from);
const read=async r=>{assert.equal(r.status,200,await r.clone().text());return r.json()};
await read(await call('/api/manual-comics/'+slug+'/local-init','POST',{owner,metadata:{title:'fixture'}}));
const jpeg=i=>{const b=new Uint8Array(64);b.set([255,216,255]);b[10]=i;b.set([255,217],62);return b};
const pageBytes=Array.from({length:28},(_,i)=>jpeg(i+1));
const ids=pageBytes.map(hash);
// 26 source objects: 25 individual files and one pack containing 3 pages.
const pack=new Uint8Array(3*64);pageBytes.slice(25).forEach((b,i)=>pack.set(b,i*64));const packSha=hash(pack);
repos.set(actual,1474230001);repos.set(other,1474230002);
const insert=sql.prepare('INSERT INTO manual_local_pages_v1(slug,sha,width,height,size,repo,format) VALUES(?,?,?,?,?,?,?)');
const packInsert=sql.prepare('INSERT INTO manual_pack_pages_v1 VALUES(?,?,?,?,?)');
ids.forEach((sha,i)=>{insert.run(slug,sha,1,1,64,old,'jpg');if(i<25)put(actual,'pages/'+sha+'.jpg',pageBytes[i]);else packInsert.run(slug,sha,packSha,(i-25)*64,pack.length)});
put(actual,'packs/'+packSha+'.bin',pack);
const chapters=JSON.stringify([{id:'ch-'+'c'.repeat(32),number:'1',title:'Chapter',pages:ids}]);
sql.prepare("UPDATE manual_comics_v1 SET status='published',chapters=?,revision=1 WHERE slug=?").run(chapters,slug);
const rowRepo=sha=>sql.prepare('SELECT repo FROM manual_local_pages_v1 WHERE slug=? AND sha=?').get(slug,sha).repo;
assert.equal((await manualEncryptionPlan(env,slug)).length,26);
assert.equal((await check({mode:'list'},'https://evil.test')).status,403);
assert.equal((await check({mode:'scan',repo:other})).status,409);
assert.equal((await check(null)).status,400);
assert.deepEqual(await read(await check({mode:'list'})),{repos:[old]});
const missing=(await read(await check({mode:'scan',repo:old}))).missing;assert.equal(missing.length,26);
// A different comic's identical bytes cannot be used; corrupted same-size candidate cannot be used.
const path='pages/'+ids[0]+'.jpg';put(other,path,pageBytes[0]);put(actual,path,jpeg(99));
let r=await check({mode:'repair',repo:old,source:ids[0]});assert.equal(r.status,409);assert.equal(rowRepo(ids[0]),old);
assert.ok(!requests.some(x=>x.repo===other));put(actual,path,pageBytes[0]);
throttle=true;r=await check({mode:'repair',repo:old,source:ids[0]});assert.equal(r.status,429);assert.ok(Number(r.headers.get('Retry-After'))>=120);assert.equal(rowRepo(ids[0]),old);throttle=false;
conflict=true;r=await check({mode:'repair',repo:old,source:ids[0]});assert.equal(r.status,409);assert.equal(rowRepo(ids[0]),old);
// An incorrect packed member digest must not move ANY row of that pack.
sql.prepare('UPDATE manual_pack_pages_v1 SET offset=1 WHERE slug=? AND sha=?').run(slug,ids[25]);
r=await check({mode:'repair',repo:old,source:packSha});assert.equal(r.status,409);assert.equal(rowRepo(ids[25]),old);assert.equal(rowRepo(ids[26]),old);
sql.prepare('UPDATE manual_pack_pages_v1 SET offset=0 WHERE slug=? AND sha=?').run(slug,ids[25]);
// Reject an invalid batch before making any catalog updates.
assert.equal((await check({mode:'repair-batch',repo:old,sources:missing.slice(0,5)})).status,400);
assert.equal((await check({mode:'repair-batch',repo:old,sources:[ids[0],ids[0]]})).status,400);
assert.equal((await check({mode:'repair-batch',repo:old,sources:[ids[0],'f'.repeat(64)]})).status,409);
assert.equal(rowRepo(ids[0]),old);
// Existing independent per-object CAS and hash checks are also exercised in batch mode.
put(actual,path,jpeg(99));r=await check({mode:'repair-batch',repo:old,sources:[ids[0],ids[1]]});assert.equal(r.status,409);assert.equal(rowRepo(ids[0]),old);assert.equal(rowRepo(ids[1]),old);put(actual,path,pageBytes[0]);
conflict=true;r=await check({mode:'repair-batch',repo:old,sources:[ids[0],ids[1]]});assert.equal(r.status,409);assert.equal(rowRepo(ids[0]),old);assert.equal(rowRepo(ids[1]),old);
requests.length=0;namesCalls=0;let batchCalls=0;
for(let i=0;i<missing.length;){const sources=missing.slice(i,i+4);const {results}=await read(await check({mode:'repair-batch',repo:old,sources}));batchCalls++;assert.ok(results.length>0);for(const [j,res] of results.entries()){assert.equal(res.source,sources[j]);assert.equal(res.state,'repaired');assert.equal(res.repo,actual);assert.equal(res.pages,res.source===packSha?3:1)}i+=results.length;}
assert.equal(batchCalls,7);assert.equal(namesCalls,7);assert.equal(requests.length,14);assert.equal(requests.filter(x=>x.repo===actual).length,7);
const replay=await read(await check({mode:'repair-batch',repo:old,sources:missing.slice(0,4)}));assert.ok(replay.results.every(x=>x.state==='already mapped'));
console.log('PASS: 26 stale objects in 7 repair calls instead of 26, 7 candidate inventory probes instead of 26; same 26 checksum checks; invalid batches and replay safe.');
assert.equal((await read(await check({mode:'repair',repo:old,source:ids[0]}))).state,'already mapped');
assert.deepEqual((await read(await check({mode:'scan',repo:actual}))).missing,[]);
assert.deepEqual(new Set((await manualEncryptionPlan(env,slug)).map(x=>x.repo)),new Set([actual]));
assert.equal(sql.prepare('SELECT chapters FROM manual_comics_v1 WHERE slug=?').get(slug).chapters,chapters);
for(let i=0;i<ids.length;i++){const r=await call('/api/manual-image/'+slug+'/'+ids[i]);assert.equal(r.status,200,await r.clone().text());assert.deepEqual(new Uint8Array(await r.arrayBuffer()),pageBytes[i]);}
console.log('PASS: 26 stale source objects repaired; 28 pages read byte-for-byte; order preserved; corrupted/foreign copy, wrong pack offsets, CSRF, quota and concurrent edit rejected; replay idempotent.');
// Future registration of the same page to a new repository must not retain old pointer.
const revision=sql.prepare('SELECT revision FROM manual_comics_v1 WHERE slug=?').get(slug).revision;
const reserved=await read(await call('/api/manual-comics/'+slug+'/local-browser-token','POST',{owner,revision,batch:'ch-'+'d'.repeat(32)}));
repos.set(reserved.repo,200);const idx={slug,volume:reserved.volume,pages:[{sha:ids[0],width:1,height:1,size:64,format:'jpg'}]};const idxBytes=new TextEncoder().encode(JSON.stringify(idx)),idxSha=hash(idxBytes);put(reserved.repo,'indexes/'+idxSha+'.json',idxBytes);put(reserved.repo,path,jpeg(99));
const reg={owner,revision,volume:reserved.volume,index:idxSha};r=await call('/api/manual-comics/'+slug+'/local-index','POST',reg);assert.equal(r.status,409,await r.clone().text());assert.equal(rowRepo(ids[0]),actual);
put(reserved.repo,path,pageBytes[0]);await read(await call('/api/manual-comics/'+slug+'/local-index','POST',reg));assert.equal(rowRepo(ids[0]),reserved.repo);await read(await call('/api/manual-comics/'+slug+'/local-index','POST',reg));assert.equal(rowRepo(ids[0]),reserved.repo);
console.log('PASS: real registration transaction updates existing page location only after checksum readback; corrupt same-size object rejected; receipt replay is safe.');
// Test actual Worker routing, auth, app inventory pagination/scope, and readback (network mocked).
const {privateKey}=generateKeyPairSync('rsa',{modulusLength:2048});Object.assign(env,{GITHUB_APP_ID:'100',GITHUB_APP_INSTALLATION_ID:'101',GITHUB_APP_PRIVATE_KEY:privateKey.export({type:'pkcs8',format:'pem'}).toString()});
const origFetch=globalThis.fetch;let inventoryCalls=0,numericMints=0,reads=0;const api='https://api.github.com';
// Make one object stale again so the real worker must discover its actual repo by installation inventory.
sql.prepare('UPDATE manual_local_pages_v1 SET repo=? WHERE slug=? AND sha=?').run(old,slug,ids[1]);
try{globalThis.fetch=async(url,opts)=>{url=String(url);if(url.includes('/access_tokens')){const body=JSON.parse(opts.body);if(body.repositories){assert.deepEqual(body.repositories,[old]);return Response.json({message:'not found'},{status:422});}if(body.repository_ids){assert.deepEqual(body.repository_ids,[1474230001]);assert.deepEqual(body.permissions,{contents:'read'});numericMints++;return Response.json({token:'scope',expires_at:new Date(Date.now()+3600000).toISOString(),permissions:{contents:'read'},repositories:[{name:actual,id:1474230001}]});}return Response.json({token:'installation',expires_at:new Date(Date.now()+3600000).toISOString()});}
 if(url===api+'/installation/repositories?per_page=100&page=1'){assert.equal(opts.headers.Authorization,'Bearer installation');inventoryCalls++;return Response.json({total_count:2,repositories:[{name:actual,id:1474230001,private:true,owner:{login:owner}},{name:other,id:1474230002,private:true,owner:{login:owner}}]});}
 const base=api+'/repos/'+owner+'/'+actual;assert.equal(opts.headers.Authorization,'Bearer scope');if(url===base)return Response.json({name:actual,id:1474230001,private:true,owner:{login:owner},default_branch:'main'});
 if(url===base+'/git/trees/main?recursive=1')return Response.json({truncated:false,tree:[...inventory(actual).files].map(([path,size])=>({type:'blob',path,size}))});
 assert.equal(url,base+'/contents/pages/'+ids[1]+'.jpg?ref=main');reads++;return new Response(pageBytes[1]);};
 const request=(path,body,cookie)=>worker.fetch(new Request(origin+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(body)}),env);
 const route='/api/manual-comics/'+slug+'/catalog-check';assert.equal((await request(route,{mode:'list'})).status,401);
 const login=await request('/api/admin/login',{password:env.READER_ADMIN_PASSWORD});assert.equal(login.status,200,await login.clone().text());const cookie=login.headers.get('Set-Cookie').split(';')[0];
 const res=await read(await request(route,{mode:'repair',repo:old,source:ids[1]},cookie));assert.equal(res.state,'repaired');assert.equal(rowRepo(ids[1]),actual);assert.equal(inventoryCalls,1);assert.equal(numericMints,1);assert.equal(reads,1);
 const planned=await read(await worker.fetch(new Request(origin+'/api/encrypt/manual-plan/'+slug,{headers:{Cookie:cookie}}),env));assert.ok(planned.files.every(x=>x.repo!==old));assert.equal(planned.files.length,26);
 console.log('PASS: signed-in Worker catalog route uses installed inventory and exact numeric read scope; no write token or GitHub writes; unauthenticated request rejected.');
}finally{globalThis.fetch=origFetch;sql.close();}
