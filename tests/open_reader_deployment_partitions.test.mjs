import assert from 'node:assert/strict';
import {createHash,webcrypto} from 'node:crypto';
import {logicalAsset,lookupChapter,streamedManifest} from '../reusable/worker_addon/deployment_partitions.mjs';
import worker from '../reusable/worker_addon/panel_replacement_worker.mjs';
if(!globalThis.crypto)globalThis.crypto=webcrypto;
const sha=b=>createHash('sha256').update(b).digest('hex');
const root='https://test.example';const files=new Map();
const env={ASSETS:{fetch:async r=>{const k=new URL(r.url).pathname;return files.has(k)?new Response(r.method==='HEAD'?null:files.get(k)):new Response('missing',{status:404});}},READER_ADMIN_PASSWORD:'test-password-long-enough-123',READER_SESSION_HMAC_KEY:'0123456789012345678901234567890123456789'};
const request=p=>new Request(root+p);
const raw=Buffer.from(JSON.stringify({title:'漢字',chapters:[{id:'1',images:[{url:'a'}]},{id:'2',images:[{url:'b'}]}]}));
for(const path of ['/library.json','/source-issues.json','/upload-catalog.json','/comics/test/manifest.json']){
 const parts=[];for(let i=0;i<raw.length;i+=13){const name=`part-${String(parts.length).padStart(6,'0')}.bin`,b=raw.subarray(i,i+13);parts.push({name,bytes:b.length,sha256:sha(b)});files.set(path+'.parts/'+name,b);}
 files.set(path+'.parts/index.json',JSON.stringify({schema:'open-reader-json-parts-v1',bytes:raw.length,sha256:sha(raw),parts}));
 const r=await logicalAsset(request(path),env);assert.equal(r.status,200);assert.equal(sha(Buffer.from(await r.arrayBuffer())),sha(raw));
 assert.equal(await (await logicalAsset(new Request(root+path,{method:'HEAD'}),env)).text(),'');
}
const map={'comics/test/style.css':'reader-shared-assets/'+sha('css')+'/style.css'};
files.set('/reader-shared-assets/index.json',JSON.stringify(map));files.set('/'+map['comics/test/style.css'],'css');
assert.equal(await(await logicalAsset(request('/comics/test/style.css'),env)).text(),'css');
assert.equal((await worker.fetch(request('/comics/test/style.css'),env)).status,401);
assert.equal((await worker.fetch(request('/comics/test/manifest.json.parts/part-000000.bin'),env)).status,401);
const base='/comics/test/chapter-lookup/';files.set(base+'index.json',JSON.stringify({schema:'open-reader-chapter-lookup-v1',complete:true,order:['2','1'],metadata:{title:'test'},chapters:{'1':1,'2':0}}));files.set(base+'000000.json',JSON.stringify({'2':{id:'2',images:[{url:'b'}]}}));files.set(base+'000001.json',JSON.stringify({'1':{id:'1',images:[{url:'a'}]}}));
assert.equal((await lookupChapter(request('/api/image'),env,'test','1')).images[0].url,'a');
const stream=await streamedManifest(request('/comics/test/manifest.json'),env,'test',ch=>{ch.images[0].url+='!'});assert.deepEqual(await stream.json(),{title:'test',chapters:[{id:'2',images:[{url:'b!'}]},{id:'1',images:[{url:'a!'}]}]});
files.delete('/library.json.parts/part-000001.bin');await assert.rejects((await logicalAsset(request('/library.json'),env)).arrayBuffer(),/part unavailable/);
console.log('PASS logical JSON partition round trips, protected aliases, chunked chapter lookup/overlay and missing-part failure');
