import assert from 'node:assert/strict';
import {encryptionRoute} from './reusable/worker_addon/comic_encryption_worker.mjs';
const slug='import-'+'a'.repeat(32),repo=slug+'-vol-997',owner='test-owner',sha='b'.repeat(64),id=42;
async function run(mode,write=false,requestedRepo=repo){
 const refreshes=[],requests=[],scopes=[];
 const meta={id,name:repo,owner:{login:owner},private:true,default_branch:'main'};
 const deps={githubConfigured:()=>true,boundedBody:async r=>new Uint8Array(await r.arrayBuffer()),manualEncryptionPlan:async()=>[{repo,path:'packs/'+sha+'.bin',sha}],githubToken:async(_,refresh)=>{refreshes.push(refresh);return refresh?'fresh':'cached'},githubGuardFetch:async(url,opts)=>{const token=opts.headers.Authorization;requests.push(token);assert.equal(url,`https://api.github.com/repos/${owner}/${repo}`);if(token==='Bearer cached'&&mode!=='normal')return new Response('',{status:mode==='forbidden'?403:404});if(token==='Bearer fresh'&&mode==='missing')return new Response('',{status:404});return Response.json({...meta,...(token==='Bearer fresh'&&mode==='wrong-id'?{private:false}:{})});},githubFailure:async r=>({status:r.status}),mintGithubToken:async(_,scope)=>{scopes.push(scope);return {token:'scoped',expires_at:new Date(Date.now()+3600000).toISOString(),repositories:[{id,name:repo}],permissions:{contents:write?'write':'read',metadata:'read'}}}};
 const r=await encryptionRoute(new Request('https://reader.test/api/encrypt/token',{method:'POST',headers:{Origin:'https://reader.test','Content-Type':'application/json'},body:JSON.stringify({slug,repo:requestedRepo,write})}),{GITHUB_OWNER:owner},deps);
 return {status:r.status,body:await r.json(),refreshes,requests,scopes};
}
let r=await run('normal');assert.equal(r.status,200);assert.deepEqual(r.refreshes,[false]);assert.deepEqual(r.scopes,[{repository_ids:[id],permissions:{contents:'read'}}]);
r=await run('stale');assert.equal(r.status,200);assert.deepEqual(r.refreshes,[false,true]);assert.equal(r.body.token,'scoped');assert(!JSON.stringify(r.body).includes('fresh'));assert.deepEqual(r.scopes,[{repository_ids:[id],permissions:{contents:'read'}}]);
r=await run('missing');assert.equal(r.status,404);assert.deepEqual(r.refreshes,[false,true]);assert.match(r.body.error,/still unavailable after fresh App authorization/);assert.equal(r.scopes.length,0);
r=await run('forbidden');assert.equal(r.status,403);assert.deepEqual(r.refreshes,[false]);assert.equal(r.scopes.length,0);
r=await run('stale',true);assert.equal(r.status,404);assert.deepEqual(r.refreshes,[false]);assert.equal(r.scopes.length,0);
r=await run('wrong-id');assert.notEqual(r.status,200);assert.equal(r.scopes.length,0);
r=await run('normal',false,slug+'-vol-998');assert.equal(r.status,403);assert.equal(r.refreshes.length,0);assert.equal(r.scopes.length,0);
console.log('PASS 7 mocked repository authorization scenarios');
