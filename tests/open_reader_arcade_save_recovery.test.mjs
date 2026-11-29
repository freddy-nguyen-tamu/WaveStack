import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {arcadeRoute} from '../reusable/worker_addon/arcade_worker.mjs';
if(!globalThis.crypto)globalThis.crypto=webcrypto;
const code=readFileSync(new URL('../reusable/arcade/arcade.js',import.meta.url),'utf8');
const codec=readFileSync(new URL('../reusable/arcade/arcade_codec.js',import.meta.url),'utf8');
vm.runInThisContext(codec);
const origin='https://reader.example.test',host='reader.example.test/',rom=origin+'/api/arcade/rom/chaos-faction-2/'+ 'a'.repeat(64)+'/game.swf';
const scoped=host+'api/arcade/rom/chaos-faction-2/'+ 'a'.repeat(64)+'/game.swf/progress';
const makeSOL=n=>{const b=Buffer.alloc(18,n);b[0]=0;b[1]=191;b.write('TCSO',6);return b.toString('base64')};
const v1=makeSOL(1),v2=makeSOL(2),v3=makeSOL(3);
const m=new Map([['unrelated-site-setting','yes'],[host+'another-game/foo',v3]]);
const native={get length(){return m.size},key:i=>[...m.keys()][i]??null,getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)};
let storageListener;const ctx={window:{localStorage:native,addEventListener:(type,fn)=>{if(type==='storage')storageListener=fn}},location:{href:origin},MAX:16*1024*1024,URL,TextEncoder,TextDecoder,atob,ArrayBuffer,Uint8Array};
vm.runInNewContext(code.slice(code.indexOf('function validSOL('),code.indexOf('async function capturePSX('))+'\nglobalThis.flash=flashStorage;',ctx);
const cap=ctx.flash(rom,null);assert.equal(cap(),null);native.setItem(scoped,v1);assert.equal(ctx.window.localStorage,native);
const parsed=()=>JSON.parse(new TextDecoder().decode(cap()));assert.deepEqual(parsed().entries,[[scoped,v1]]);
native.setItem(scoped,v2);assert.deepEqual(parsed().entries,[[scoped,v2]]);
const foreign=host+'unrelated/new-save';native.setItem(foreign,v3);storageListener({storageArea:native,key:foreign});assert.deepEqual(parsed().entries,[[scoped,v2]]);
const saved=cap();native.setItem(scoped,v1);const restored=ctx.flash(rom,saved);assert.equal(native.getItem(scoped),v2);assert.deepEqual(JSON.parse(new TextDecoder().decode(restored())).entries,[[scoped,v2]]);assert.equal(native.getItem('unrelated-site-setting'),'yes');assert.equal(native.getItem(foreign),v3);
// Exact deployed SQL executed by real local SQLite; D1 binding is emulated only at its interface.
const sqlite=new DatabaseSync(':memory:');sqlite.exec('CREATE TABLE arcade_checkpoint_v1 (object_key TEXT, part INTEGER, revision TEXT, saved_at TEXT, payload TEXT, PRIMARY KEY(object_key,part))');
const db={prepare(sql){return {bind(...args){return {all:async()=>({success:true,results:sqlite.prepare(sql).all(...args)}),run:()=>({success:true,meta:{changes:Number(sqlite.prepare(sql).run(...args).changes)}})}}}},batch:async statements=>{sqlite.exec('BEGIN');try{const out=statements.map(s=>s.run());sqlite.exec('COMMIT');return out}catch(e){sqlite.exec('ROLLBACK');throw e}}};
const ver='a'.repeat(64);const games=[{id:'chaos-faction-2',version:ver,ready:true},{id:'bloody-roar-2',version:ver,ready:true}];
const env={ARCADE_DB:db,ASSETS:{fetch:async()=>new Response(JSON.stringify({games}))}};
const call=(path,opts={})=>arcadeRoute(new Request(origin+'/api/arcade/'+path,opts),env,{});
const profile=(await (await call('session')).json()).profile;
const dg=async b=>Buffer.from(await crypto.subtle.digest('SHA-256',b)).toString('hex');
for(const game of games){
 const path=`save/${game.id}/${ver}`;const bytes=game.id==='chaos-faction-2'?new Uint8Array(saved):new Uint8Array(1500000).map((_,i)=>i%251);
 const wire=await ArcadeCodec.encodeSave(bytes);const headers={'X-Arcade-Profile':profile,Origin:origin,'If-None-Match':'*'};
 const first=await call(path,{method:'PUT',headers,body:wire});assert.equal(first.status,200);const tag=first.headers.get('ETag');assert.ok(tag);
 const read=await call(path,{headers:{'X-Arcade-Profile':profile}});assert.deepEqual(await ArcadeCodec.decodeSave(await read.text()),bytes);
 const duplicate=await call(path,{method:'PUT',headers,body:wire});assert.equal(duplicate.status,412);
 // Test the actual browser upload-recovery helper against the SQL-backed route.
 const h=await dg(bytes);let lost=true,requests=0;
 const helper={req:async(path,opts={})=>{
   const headers=new Headers({'X-Arcade-Profile':profile,Origin:origin,...opts.headers});
   // Simulate an intermediary removing HTTP conditional headers and rewriting
   // representation ETags (including a suffix that cannot be normalized).
   headers.delete('If-Match');headers.delete('If-None-Match');
   const r=await call(path,{...opts,headers});
   if(opts.method==='PUT'){requests++;assert.ok(headers.has('X-Arcade-Base-Revision'));if(lost){lost=false;throw Error('simulated lost acknowledgement');}}
   const out=new Headers(r.headers);if(out.has('ETag'))out.set('ETag','W/"proxy-encoded"');
   return new Response(r.body,{status:r.status,headers:out});
 },savePath:()=>path,encodeSave:b=>ArcadeCodec.encodeSave(b),decodeSave:w=>ArcadeCodec.decodeSave(w),digest:dg,expect:async r=>{if(!r.ok)throw Error('HTTP '+r.status);return r},sleep:async()=>{},blocked:false,AbortSignal};
 vm.runInNewContext(code.slice(code.indexOf('function canonicalRevision('),code.indexOf('async function checkpoint('))+'\nglobalThis.put=putCheckpoint;globalThis.read=cloudRead;globalThis.normalize=canonicalRevision;',helper);
 const observed=await helper.read();assert.equal(observed.etag,tag);assert.deepEqual(observed.bytes,bytes);
 assert.equal(helper.normalize('W/'+tag),tag);assert.equal(helper.normalize('W/"invalid-gzip"'),null);
 const newTag=await helper.put(bytes,h,tag);assert.notEqual(newTag,tag);assert.equal(requests,1);
 const conflictBytes=Uint8Array.of(2,3,4,5);await assert.rejects(helper.put(conflictBytes,await dg(conflictBytes),tag),/Cloud conflict/);assert.equal(helper.blocked,true);
 // Explicit first-save tokens, malformed and missing revisions, legacy weak
 // tokens, and conflicts must all use the same atomic SQL compare-and-swap.
 const plain={'X-Arcade-Profile':profile,Origin:origin};
 for(const extra of [{},{'X-Arcade-Base-Revision':'garbage'},{'X-Arcade-Base-Revision':newTag.slice(1,-1),'If-Match':tag}]){
  assert.equal((await call(path,{method:'PUT',headers:{...plain,...extra},body:wire})).status,428);
 }
 assert.equal((await call(path,{method:'PUT',headers:{...plain,'X-Arcade-Base-Revision':'none'},body:wire})).status,412);
 const legacy=await call(path,{method:'PUT',headers:{...plain,'If-Match':'W/'+newTag},body:wire});assert.equal(legacy.status,200);
 assert.ok(legacy.headers.get('X-Arcade-Revision'));assert.equal(legacy.headers.get('ETag'),'"'+legacy.headers.get('X-Arcade-Revision')+'"');
 const current=await helper.read();assert.deepEqual(current.bytes,bytes);
 // New protocol on an empty save, followed by an ordinary acknowledged update.
 sqlite.exec('DELETE FROM arcade_checkpoint_v1');helper.blocked=false;
 const empty=await helper.read();assert.equal(empty.etag,null);assert.equal(empty.bytes,null);
 const firstNew=await helper.put(bytes,h,null);assert.ok(firstNew);
 const nextNew=await helper.put(conflictBytes,await dg(conflictBytes),firstNew);assert.notEqual(firstNew,nextNew);
 assert.deepEqual((await helper.read()).bytes,conflictBytes);
}
sqlite.close();
// Failed gzip must preserve the previous wire protocol and data.
const noGzip={CompressionStream:function(){throw Error('unsupported gzip')},Uint8Array,Blob,Response,atob,btoa};vm.runInNewContext(codec,noGzip);
const raw=new Uint8Array(4096).fill(42);const fallback=await noGzip.ArcadeCodec.encodeSave(raw);assert.ok(fallback.startsWith('raw:'));assert.deepEqual(await noGzip.ArcadeCodec.decodeSave(fallback),raw);
console.log('PASS native-storage capture/restore, exclusion of unrelated data, both games real SQLite save roundtrip, lost acknowledgement recovery, conflict preservation, codec fallback, explicit revision protocol across ETag rewriting, legacy weak ETags, first save and stale-write protection');
