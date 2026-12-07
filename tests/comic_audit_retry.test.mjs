import test from 'node:test';
import assert from 'node:assert/strict';
import {retryAuthorization,auditReadWaves,retryableAuditError} from '../reusable/encrypt/history.mjs';
import {encryptionRoute} from '../reusable/worker_addon/comic_encryption_worker.mjs';
const pause=async()=>{};
const err=(status,message=`HTTP ${status}`)=>Object.assign(new Error(message),{status});
test('authorization recovers from repeated 503 and timeout and respects Retry-After',async()=>{
 let calls=0,waited=0;const result=await retryAuthorization(async()=>{calls++;if(calls===1)return new Response('Unavailable',{status:503,headers:{'Retry-After':'10'}});if(calls===2)throw new DOMException('signal timed out','TimeoutError');return new Response('{}');},{pause:async ms=>{waited+=ms;}});
 assert.equal(result.status,200);assert.equal(calls,3);assert.ok(waited>=14000);
});
test('do not retry 422 concealed by old Worker 503, or hard authorization denials',async()=>{
 for(const status of [401,403,422,503]){let calls=0;const r=await retryAuthorization(async()=>{calls++;return new Response('GitHub App installation rejected credential: 422',{status});},{pause});assert.equal(calls,1);assert.equal(r.status,status);}
 assert.equal(retryableAuditError(err(503,'GitHub App installation rejected credential: 422')),false);
});
test('deferred failures retry after healthy repos, progress counts once, four waves recover',async()=>{
 const counts=new Map(),settled=[],order=[];const result=await auditReadWaves(['a','b','c'],async item=>{const n=(counts.get(item)||0)+1;counts.set(item,n);order.push(item);if(item==='a'&&n<4)throw err(503);if(item==='b'&&n===1)throw new DOMException('signal timed out','TimeoutError');return item;},{pause,concurrency:1,onSettled:item=>settled.push(item)});
 assert.deepEqual(order.slice(0,3),['a','b','c']);assert.deepEqual(settled,['c','b','a']);assert.equal(result.length,3);assert.ok(result.every(x=>!x.error));assert.equal(counts.get('a'),4);
});
test('permanent errors and exhausted retries remain explicit, never counted as successes',async()=>{
 const counts=new Map();const result=await auditReadWaves(['denied','outage'],async item=>{counts.set(item,(counts.get(item)||0)+1);throw err(item==='denied'?422:503);},{pause});
 assert.equal(counts.get('denied'),1);assert.equal(counts.get('outage'),4);assert.ok(result.every(x=>x.error));
});
test('safe stop interrupts deferred retry wait',async()=>{
 let stopped=false,calls=0;const result=await auditReadWaves(['x'],async()=>{calls++;throw err(503);},{pause:async()=>{stopped=true;},stopped:()=>stopped});assert.equal(calls,1);assert.equal(result.length,0);
});
test('Worker preserves actual 422 rather than reporting temporary 503',async()=>{
 const repo='comic-vol-001',request=new Request('https://reader.test/api/encrypt/token',{method:'POST',headers:{Origin:'https://reader.test'},body:JSON.stringify({slug:'comic',repo,write:false})});
 const response=await encryptionRoute(request,{GITHUB_OWNER:'owner'},{githubConfigured:()=>true,boundedBody:async r=>new Uint8Array(await r.arrayBuffer()),logicalAsset:async r=>new URL(r.url).pathname==='/library.json'?Response.json({comics:[{slug:'comic'}]}):Response.json({chapters:[{images:[{github:{repo,path:'chapters/1/0001.png'},sha256:'a'.repeat(64)}]}]}),getOverrides:async()=>({}),mintGithubToken:async()=>{throw Object.assign(Error('GitHub App installation rejected credential: 422'),{githubFailure:{status:422}});}});assert.equal(response.status,422);
});
