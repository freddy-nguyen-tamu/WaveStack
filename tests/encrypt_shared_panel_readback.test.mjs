import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {webcrypto} from 'node:crypto';
import {digest,convertStorage,restoreStorage} from '../reusable/worker_addon/comic_storage_codec.mjs';
if(!globalThis.crypto)globalThis.crypto=webcrypto;
const source=readFileSync(new URL('../reusable/worker_addon/panel_replacement_worker.mjs',import.meta.url),'utf8');
const code=source.slice(source.indexOf('async function addOverride('),source.indexOf('async function overlayGithubManifest('));
const png=Uint8Array.from([137,80,78,71,13,10,26,10,...Array(40).fill(42)]),sha=await digest(png),encoded=(await convertStorage(png,sha,true)).bytes;
async function simulate(stored){
 let writes=0;const key='sample:1:1',ctx={restoreStorage,shaHex:digest,overrideKey:(s,c,i)=>`${s}:${c}:${i}`,btoa,unescape,encodeURIComponent,Date,overridesMemo:{time:0,value:{},blob:null},getOverrides:async()=>{},githubFile:async()=>({status:200,body:stored}),gh:async(e,method,repo,path)=>{if(path==='overrides.json'){writes++;return Response.json({content:{sha:'x'}});}return new Response('',{status:422});},sameOriginPost:()=>true,validSession:async()=>true,githubConfigured:()=>true,locate:async()=>({}),boundedBody:async()=>png,MAX_BYTES:1024,images:{'image/png':()=>true},guessMime:b=>b[0]===137?'image/png':null,readCurrent:async()=>({sha,src:ctx.overridesMemo.value[key]}),error:(error,status)=>({error,status}),json:x=>x};
 vm.createContext(ctx);vm.runInContext(code+'\nthis.upload=uploadGithubImage;',ctx);
 const r=await ctx.upload(new Request('https://reader.test',{method:'POST',headers:{'Content-Type':'image/png'}}),{},'sample','1',1);return {r,writes};
}
for(const bytes of [png,encoded]){const result=await simulate(bytes);assert.equal(result.r.ok,true);assert.equal(result.r.readback_verified,true);assert.equal(result.writes,1);}
const corrupt=encoded.slice();corrupt[0]^=1;const fail=await simulate(corrupt);assert.equal(fail.r.status,502);assert.equal(fail.writes,0);
console.log('PASS original and encoded existing override readback; corruption rejected before index changes');
