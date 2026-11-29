import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {fableRoute} from '../reusable/worker_addon/fable_worker.mjs';
const raw=new DatabaseSync(':memory:');raw.exec(readFileSync(new URL('../reusable/fable/schema.sql',import.meta.url),'utf8'));
class Statement{constructor(q,v=[]){this.q=q;this.v=v}bind(...v){return new Statement(this.q,v)}async first(){return raw.prepare(this.q).get(...this.v)||null}async all(){return {success:true,results:raw.prepare(this.q).all(...this.v)}}run(){return {success:true,meta:{changes:Number(raw.prepare(this.q).run(...this.v).changes)}}}}
const db={prepare:q=>new Statement(q),async batch(stmts){raw.exec('BEGIN');try{const r=stmts.map(s=>s.run());raw.exec('COMMIT');return r}catch(e){raw.exec('ROLLBACK');throw e}}};
const env={FABLE_DB:db,FABLE_ARCHIVE_KEY:'ab'.repeat(32),FABLE_GROQ_KEYS:'["test-key","other-key"]',FABLE_GROQ_MODEL:'test-model'};
const files=new Map();let failRead=false;const deps={privateArchive:async()=>true,gh:async(e,method,repo,path,{data})=>{assert.equal(repo,'open-reader');files.set(path,Uint8Array.from(atob(data.content),c=>c.charCodeAt(0)));return {status:201}},githubFile:async(e,repo,path)=>failRead?{status:404}:{status:200,body:files.get(path)}};
const origin='https://open-reader.test.workers.dev';
async function call(path,method='GET',data,expected=200,requestOrigin=origin){const r=await fableRoute(new Request(origin+'/api/fable/'+path,{method,headers:{Origin:requestOrigin,'Content-Type':'application/json'},...(data===undefined?{}:{body:JSON.stringify(data)})}),env,deps);assert.equal(r.status,expected,await r.clone().text());return r.json()}
const p={id:'sample',name:'Sample',intro:'A fictional person.',greeting:'Hello.',gender:'Unknown',tags:{},profile_picture:'',voice_provider:'edge',voice_id:'Soft-spoken girl',created_at:'2025-01-01T00:00:00Z',updated_at:'2025-01-01T00:00:00Z'};
const m={character_id:p.id,summary:'The prior summary.',facts:['Fact'],recent_messages:[],created_at:p.created_at,updated_at:p.updated_at};
const rows=[{id:'row0',role:'assistant',content:'Hello.',heart_whisper:'',meta:{},created_at:p.created_at},{id:'row1',role:'user',content:'Good morning.',heart_whisper:'',meta:{},created_at:p.created_at},{id:'row2',role:'assistant',content:'Old response.',heart_whisper:'I remember.',meta:{},created_at:p.created_at}];
const hash='c'.repeat(64);
await call('migration','POST',{id:p.id,hash,total:rows.length,profile:p,memory:m},403,'https://elsewhere.test');
assert.deepEqual(await call('migration','POST',{id:p.id,hash,total:rows.length,profile:p,memory:m}),{count:0,done:false});
assert.deepEqual(await call('characters'),[]);
await call('migration/sample','POST',{hash,finish:true},409);
assert.equal((await call('migration/sample','POST',{hash,offset:0,rows:rows.slice(0,2)})).count,2);
assert.equal((await call('migration','POST',{id:p.id,hash,total:rows.length,profile:p,memory:m})).count,2);
await call('migration/sample','POST',{hash,offset:2,rows:rows.slice(2)});
assert.deepEqual((await call('migration/sample','POST',{hash,verify:true,offset:0})).rows,rows);
assert.deepEqual(await call('migration/sample','POST',{hash,verify:true,profile_only:true}),{profile:p,memory:m});
assert.deepEqual(await call('migration/sample','POST',{hash,finish:true}),{count:3,done:true});
const before=await call('characters/sample/history');assert.deepEqual(before.rows,rows);
failRead=true;await call('cold','POST',{},503);assert.equal(raw.prepare('SELECT COUNT(*) n FROM fable_message_v1 WHERE payload IS NOT NULL').get().n,3);
failRead=false;assert.equal((await call('cold','POST',{})).moved,3);assert.equal(raw.prepare('SELECT COUNT(*) n FROM fable_message_v1 WHERE payload IS NOT NULL').get().n,0);
assert.equal((await call('cold','POST',{})).moved,0);assert.deepEqual((await call('characters/sample/history')).rows,before.rows);assert.deepEqual(await call('characters/sample/memory'),m);assert.deepEqual(await call('characters/sample'),p);
for(const v of files.values())assert(!new TextDecoder().decode(v).includes('Old response.'));
// Real branch edit after cold transfer; the model receives retained history only.
const originalFetch=globalThis.fetch;globalThis.fetch=async(url,opts)=>{assert(url.startsWith('https://api.groq.com/'));const x=JSON.parse(opts.body);assert(!JSON.stringify(x.messages).includes('Old response.'));assert(JSON.stringify(x.messages).includes('A fictional person.'));return Response.json({choices:[{message:{content:JSON.stringify({action:'smiles',speech:'New response.',heart_whisper:'I feel happy.',memory_update:['New fact']})}}]})};
try{const edited=await call('characters/sample/messages/row1','PUT',{content:'New branch.'});assert.equal(edited.deleted_future_messages,1);const h=await call('characters/sample/history');assert.equal(h.rows[0].id,'row0');assert.equal(h.rows[1].id,'row1');assert.equal(h.rows[1].content,'New branch.');assert.equal(h.rows.length,3);assert(!JSON.stringify(h).includes('Old response.'));assert((await call('migration','POST',{id:p.id,hash,total:rows.length,profile:p,memory:m})).done);assert.equal((await call('characters/sample/history')).rows[1].content,'New branch.');}finally{globalThis.fetch=originalFetch}
const photo='data:image/png;base64,iVBORw0KGgo=';const updated=await call('characters/sample','PUT',{...p,profile_picture:photo});assert.equal(updated.profile_picture,photo);assert.equal((await call('characters/sample')).profile_picture,photo);await call('characters/sample','PUT',{...p,profile_picture:'javascript:alert(1)'},400);
console.log('PASS Fable D1 staging, idempotent migration, encrypted GitHub readback, failure retention, cold history equality, branch edit, photo and same-origin gate');

// Fish TTS returns sanitized error information, never an HTML body labeled audio.
await call('characters/sample','PUT',{...p,voice_provider:'fish',voice_id:'fixture-voice'});
await call('tts','POST',{character_id:'sample',text:'Hello'},503);
env.FABLE_FISH_API_KEY='fixture-key';
try{
 globalThis.fetch=async()=>new Response('not audio',{headers:{'Content-Type':'text/html'}});
 await call('tts','POST',{character_id:'sample',text:'Hello'},502);
 globalThis.fetch=async()=>new Response('denied',{status:401});
 assert.match((await call('tts','POST',{character_id:'sample',text:'Hello'},502)).error,/401/);
 globalThis.fetch=async()=>new Response(new Uint8Array([73,68,51,0]),{headers:{'Content-Type':'audio/mpeg'}});
 const r=await fableRoute(new Request(origin+'/api/fable/tts',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({character_id:'sample',text:'Hello'})}),env,deps);
 assert.equal(r.status,200);assert.equal(r.headers.get('Content-Type'),'audio/mpeg');assert.equal((await r.arrayBuffer()).byteLength,4);
}finally{globalThis.fetch=originalFetch;delete env.FABLE_FISH_API_KEY}
console.log('PASS Fish missing secret, invalid MIME, provider denial and MP3 response');
