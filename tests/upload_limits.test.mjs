import assert from 'node:assert/strict';
import {readFile,mkdtemp,writeFile,cp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {providerFetch,providerBudget,normalizeQuota} from '../reusable/worker_addon/provider_retry.mjs';
const pause=async()=>{};
let n=0;const r=await providerFetch('https://api.github.com/x',{method:'PUT'},{fetcher:async()=>{n++;return new Response('oops',{status:503});},pause});assert.equal(r.status,503);assert.equal(n,1);
n=0;assert.equal((await providerFetch('https://api.github.com/x',{}, {fetcher:async()=>new Response('',{status:++n===1?503:200}),pause})).status,200);assert.equal(n,2);
n=0;await providerFetch('https://api.github.com/x',{headers:{Accept:'application/vnd.github.raw+json'}},{fetcher:async()=>{n++;return new Response('',{status:503})},pause});assert.equal(n,1);
assert.equal((await normalizeQuota(new Response('secondary rate limit',{status:403}))).status,429);assert.equal((await normalizeQuota(new Response('forbidden',{status:403}))).status,403);
const b=providerBudget(3,async()=>new Response('ok'));for(let i=0;i<3;i++)await b.fetch('https://api.github.com/x');await assert.rejects(()=>b.fetch('https://api.github.com/x'),e=>e.status===413);assert.equal(b.used,3);
// Use a temporary module mirror solely to resolve same-origin browser imports
// in Node. No filesystem changes to installed site sources.
const dir=await mkdtemp(join(tmpdir(),'or-quota-'));
try{
 const fragment=await readFile(new URL('../browser_quota_fragment.js',import.meta.url),'utf8');
 await writeFile(join(dir,'manual.mjs'),fragment+`\nexport const timedFetch=quotaFetch, limited=async(fn)=>fn(), resourceError=(s)=>s===413; export const sha256=async b=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),x=>x.toString(16).padStart(2,'0')).join(''); function dailyQuota(s){return /daily quota/.test(s)} function waitSeconds(){return 60}`);
 const {quotaFetch}=await import(pathToFileURL(join(dir,'manual.mjs')));let calls=0;globalThis.fetch=async()=>{calls++;return new Response('ok')};
 for(let i=0;i<60;i++)assert.equal((await quotaFetch('https://api.github.com/x',{method:'PUT'})).status,200);assert.equal((await quotaFetch('https://api.github.com/x',{method:'PUT'})).status,429);assert.equal(calls,60);assert.equal((await quotaFetch('https://api.github.com/x')).status,200);
 await cp(new URL('../reusable/tan/',import.meta.url),join(dir,'tan'),{recursive:true});const file=join(dir,'tan','browser-upload.mjs');await writeFile(file,(await readFile(file,'utf8')).replace("'/manual-direct-upload.js'","'../manual.mjs'"));const {Publisher}=await import(pathToFileURL(file));
 const p=new Publisher({cid:'a'.repeat(64)},()=>{});const a=new Uint8Array(600*1024);for(let i=0;i<a.length;i++)a[i]=i%251;const stored=new Map();p.verified=async(volume,bytes,digest)=>{if(bytes.length>310*1024)throw Object.assign(Error('size'),{packTooLarge:true});stored.set(digest,bytes.slice());p.repoByVolume.set(volume,'test');};
 const left=await p.add(new Blob([a.subarray(0,400*1024)]));const right=await p.add(new Blob([a.subarray(400*1024)]));await p.flush();assert.equal(p.n,2);assert.equal(left.parts.length,2);assert.equal(right.parts.length,1);const reconstruct=parts=>Buffer.concat(parts.map(x=>Buffer.from(stored.get(x.pack).subarray(x.offset,x.offset+x.size))));assert.deepEqual(reconstruct(left.parts),Buffer.from(a.subarray(0,400*1024)));assert.deepEqual(reconstruct(right.parts),Buffer.from(a.subarray(400*1024)));
}finally{await rm(dir,{recursive:true,force:true});}
console.log('PASS quota normalization, mutation no-replay, read limits, shared write budget, Tan adaptive split with cross-boundary byte reconstruction');
