import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {retryAuthorization,retryableAuditError} from '../reusable/encrypt/history.mjs';
// The staged browser filename differs from the source filename. Import the
// actual quota helper, not a replacement retry implementation.
const helpers=await import('data:text/javascript;base64,'+readFileSync(new URL('../reusable/manual_direct_upload.js',import.meta.url)).toString('base64'));
const app=readFileSync(new URL('../reusable/encrypt/app.mjs',import.meta.url),'utf8');
const code=app.slice(app.indexOf('function retryableScopedAuthorization('),app.indexOf('// One in-page progress surface'));
const tokenPath='/api/encrypt/token', tokenBody={slug:'sample',repo:'sample-vol-001',write:true};
const json=(error,status=503,headers={})=>Response.json({error},{status,headers});
const ok=()=>Response.json({token:'scoped-test-token',branch:'main'});
function fixture(responses,{stopOnPause=false}={}){
 let now=100000;const calls=[],pauses=[],logs=[];
 const context={busy:true,stopped:false,Date,Error,Number,String,JSON,Promise,retryAuthorization,retryableAuditError,resourceError:helpers.resourceError,dailyQuota:helpers.dailyQuota,quotaFetch:async(url,options)=>{calls.push({url,options});const r=responses.shift();if(r instanceof Error)throw r;if(!r)throw Error('Unexpected request');return r;},limited:(request,report,options)=>helpers.limited(request,report,{...options,clock:()=>now,pause:async ms=>{now+=ms;pauses.push(ms);if(stopOnPause)context.stopped=true;}}),setTimeout:(f,ms)=>{pauses.push(ms);now+=ms;if(stopOnPause)context.stopped=true;f();},logActivity:s=>logs.push(s),status:()=>{}};
 vm.createContext(context);vm.runInContext(code+'\nthis.call=site;',context);return {context,calls,pauses,logs};
}
test('exact reported 503 wrapping upstream 520 retries the same scoped authorization',async()=>{
 const f=fixture([json('GitHub App installation rejected credential: 520'),ok()]);const r=await f.context.call(tokenPath,tokenBody);assert.equal(r.token,'scoped-test-token');assert.equal(f.calls.length,2);assert.deepEqual(f.calls[0],f.calls[1]);assert.equal(f.pauses.reduce((a,b)=>a+b,0),2000);assert.ok(f.logs.some(x=>x.includes('HTTP 503')));assert.ok(f.logs.some(x=>x.includes('HTTP 200')));
});
test('retry-after is observed before another token request',async()=>{const f=fixture([json('GitHub App installation rejected credential: 520',503,{'Retry-After':'15'}),ok()]);await f.context.call(tokenPath,tokenBody);assert.equal(f.pauses.reduce((a,b)=>a+b,0),15000);assert.equal(f.calls.length,2);});
test('network timeout is retried; retry budget is bounded at six requests',async()=>{const f=fixture([Object.assign(Error('timeout'),{name:'TimeoutError'}),ok()]);await f.context.call(tokenPath,tokenBody);assert.equal(f.calls.length,2);const bad=fixture(Array.from({length:6},()=>json('GitHub App installation rejected credential: 520')));await assert.rejects(bad.context.call(tokenPath,tokenBody),/520/);assert.equal(bad.calls.length,6);});
test('permanent scope/authorization failures and resource failures do not retry',async()=>{for(const [msg,code] of [['GitHub App installation rejected credential: 401',503],['GitHub App installation rejected credential: 422',503],['Existing GitHub App not configured',503],['GitHub did not confirm repository-scoped access',503],['Imported repository identity mismatch; refusing access',503],['Worker resource limit',503],['Refusing unexpected or non-private archive repository',503],['Forbidden',403],['Repository not in verified comic catalog',403]]){const f=fixture([json(msg,code)]);await assert.rejects(f.context.call(tokenPath,tokenBody));assert.equal(f.calls.length,1,msg);}});
test('state mutations are not replayed on a temporary POST error',async()=>{const f=fixture([json('temporary failure')]);await assert.rejects(f.context.call('/api/encrypt/state',{slug:'sample',status:'verified'}));assert.equal(f.calls.length,1);});
test('Stop safely during backoff prevents the next request',async()=>{const f=fixture([json('GitHub App installation rejected credential: 520'),ok()],{stopOnPause:true});await assert.rejects(f.context.call(tokenPath,tokenBody),/Stopped/);assert.equal(f.calls.length,1);});
test('existing local and provider cooldown handling is retained',async()=>{const f=fixture([json('Shared quota cooldown',429,{'Retry-After':'3','X-OR-Cooldown-Source':'local shared quota'}),json('GitHub App rate limit',429,{'Retry-After':'4'}),ok()]);await f.context.call(tokenPath,tokenBody);assert.equal(f.calls.length,3);assert.ok(f.pauses.reduce((a,b)=>a+b,0)>=7000);});
