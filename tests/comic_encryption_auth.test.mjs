import assert from 'node:assert/strict';
import {GitArchive} from '../reusable/encrypt/git.mjs';
import {encryptionRoute} from '../reusable/worker_addon/comic_encryption_worker.mjs';
const repo='comic-vol-001',owner='owner',sha='a'.repeat(64),expires=()=>new Date(Date.now()+3600000).toISOString();
let minted=0,requests=0;const credentials=async r=>({repo:r,owner,token:'token'+(++minted),expires_at:expires()});
const g=new GitArchive(owner,credentials,{fetcher:async(url,opts)=>{requests++;if(opts.headers.Authorization==='Bearer token1')return new Response('Bad credentials',{status:401});assert.equal(opts.headers.Authorization,'Bearer token2');return Response.json({name:repo,private:true,owner:{login:owner},default_branch:'main'});}});
assert.equal(await g.repo(repo),'main');assert.equal(minted,2);assert.equal(requests,2);await g.request(g.url(repo));assert.equal(minted,2);g.clearCredentials();assert.equal(g.credentials.size,0);
let calls=0;const denied=new GitArchive(owner,credentials,{fetcher:async()=>{calls++;return new Response('Bad credentials',{status:401});}});await assert.rejects(denied.repo(repo),e=>e.status===401);assert.equal(calls,2);
let count=0,permission='read',privateRepo=true,scopeValid=true;
const env={GITHUB_OWNER:owner};const deps={githubConfigured:()=>true,boundedBody:async r=>new Uint8Array(await r.arrayBuffer()),logicalAsset:async r=>new URL(r.url).pathname==='/library.json'?Response.json({comics:[{slug:'comic'}]}):Response.json({chapters:[{images:[{github:{repo,path:'chapters/1/0001.png'},sha256:sha}]}]}),getOverrides:async()=>({}),mintGithubToken:async(e,scope)=>{count++;assert.deepEqual(scope,{repositories:[repo],permissions:{contents:permission}});return {token:'scoped',expires_at:expires(),repositories:[{id:1,name:scopeValid?repo:'wrong-repo'}],permissions:{contents:permission,metadata:'read'}};},githubGuardFetch:async()=>Response.json({id:1,name:repo,private:privateRepo,owner:{login:owner},default_branch:'main',size:12345})};
const call=(body,origin='https://reader.test')=>encryptionRoute(new Request('https://reader.test/api/encrypt/token',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(body)}),env,deps);
const data={slug:'comic',repo,write:false};let r=await call(data);assert.equal(r.status,200);const authorized=await r.json();assert.equal(authorized.token,'scoped');assert.equal(authorized.repository_size_kib,12345);assert.equal(r.headers.get('Cache-Control'),'no-store');permission='write';assert.equal((await call({...data,write:true})).status,200);assert.equal((await call({...data,repo:'comic-vol-999'})).status,403);assert.equal((await call(data,'https://other.test')).status,403);assert.equal(count,2);privateRepo=false;assert.equal((await call({...data,write:true})).status,503);privateRepo=true;scopeValid=false;assert.equal((await call({...data,write:true})).status,503);
console.log('PASS existing App authentication, token scope, private repository gate, unindexed repo denial, origin check, single 401 retry and token reuse');
// The upstream gateway can supply a delay even without a 429. Preserve it
// through the Worker so the browser's token-specific retry waits correctly.
const originalMint=deps.mintGithubToken;scopeValid=true;
for(const [status,expected,retry] of [[520,503,'17'],[401,401,null],[422,422,null]]){
 deps.mintGithubToken=async()=>{const e=Error('GitHub App installation rejected credential: '+status);e.githubFailure={status,throttled:false,retry:'17'};throw e;};
 const response=await call({...data,write:true});assert.equal(response.status,expected);assert.equal(response.headers.get('Retry-After'),retry);assert.match((await response.json()).error,new RegExp(String(status)));
}
deps.mintGithubToken=originalMint;
console.log('PASS upstream temporary authorization delay forwarded, permanent failures preserved');
