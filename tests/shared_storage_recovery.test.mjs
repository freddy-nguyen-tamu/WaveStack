import assert from 'node:assert/strict';
import {webcrypto,createHash} from 'node:crypto';
import {test} from 'node:test';
if(!globalThis.crypto)globalThis.crypto=webcrypto;
import {readPartitioned,writePartitioned} from '../reusable/worker_addon/metadata_parts.mjs';
import {locationValid,resolvePack,volumeEndpoint} from '../reusable/worker_addon/upload_volumes.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
const git=b=>createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex');
const te=new TextEncoder();
test('metadata publishes descriptor last and verifies pieces; retries reuse immutable parts',async()=>{
 const files=new Map(),writes=[];const store={meta:async p=>files.get(p),put:async(p,b,sha)=>{const old=files.get(p);assert.equal(old?.sha,sha);files.set(p,{sha:git(b),bytes:b.slice()});writes.push(p)}};
 const a=te.encode(JSON.stringify({data:'a'.repeat(810000)}));await writePartitioned(store,'index.json',a,undefined,x=>x.bytes);
 assert.equal(writes.at(-1),'index.json');const meta=files.get('index.json');assert.deepEqual(await readPartitioned(store,'index.json',meta.bytes,x=>x.bytes),a);
 const n=writes.length;await writePartitioned(store,'index.json',a,meta.sha,x=>x.bytes);assert.equal(writes.length,n+1);
 const p=[...files.keys()].find(x=>x.includes('.parts/'));files.get(p).bytes[0]^=1;await assert.rejects(()=>readPartitioned(store,'index.json',meta.bytes,x=>x.bytes),/integrity/);
});
test('volume locator restores original order, refuses wrong scope, and verifies contents',async()=>{
 const a=te.encode('first'),b=te.encode('second'),all=Buffer.concat([a,b]),repo='or-tier-'+'a'.repeat(32)+'-1',owner='owner';
 const d={schema:'open-reader-pack-location-v1',sha:hash(all),size:all.length,parts:[a,b].map(x=>({repo,sha:hash(x),git:git(x),size:x.length}))};
 const env={GITHUB_OWNER:owner,GITHUB_APP_ID:'1',GITHUB_APP_INSTALLATION_ID:'2'};let corrupt=false;
 const deps={githubConfigured:()=>true,mintGithubToken:async(e,scope)=>({token:'mock',expires_at:new Date(Date.now()+600000).toISOString(),repositories:[{id:11,name:repo}],permissions:{contents:scope.permissions?.contents||'write'}}),providerFetch:async url=>{if(url.endsWith('/'+repo))return Response.json({id:11,name:repo,private:true,owner:{login:owner},default_branch:'main',description:'Private Open Reader Tan archive'});const match=url.match(/packs\/([a-f0-9]{64})/);const bytes=[a,b].find(x=>hash(x)===match?.[1]);return new Response(corrupt?te.encode('xxxxx'):bytes)}};
 assert.equal(locationValid(d,'tier',d.sha),true);assert.equal(locationValid(d,'tribute',d.sha),false);
 const raw=te.encode(JSON.stringify(d));assert.deepEqual(Buffer.from(await resolvePack(raw,'tier',d.sha,100,env,deps)),all);
 const r=await volumeEndpoint(new Request('https://reader.invalid/token',{method:'POST',headers:{Origin:'https://reader.invalid'}}),env,deps,'tier',repo);assert.equal((await r.json()).repo,repo);
 corrupt=true;await assert.rejects(()=>resolvePack(raw,'tier',d.sha,100,env,deps),/integrity/);
});
