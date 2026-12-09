import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../reusable/manual_direct_upload.js',import.meta.url),'utf8');
const {quotaFetch,FREE_QUOTA:b,seed,ledger,quotaRoute}=await import('data:text/javascript;base64,'+Buffer.from(source+'\nexport {quotaRoute};export const seed=s=>fallbackQuota=s;export const ledger=()=>fallbackQuota;').toString('base64'));
let now=Date.UTC(2026,11,8,14),calls=[];const oldNow=Date.now,oldFetch=globalThis.fetch;
const slug='import-'+'a'.repeat(32),catalog='/api/manual-comics/'+slug+'/catalog-check';
const workerOnly=[['/api/encrypt/manifest/annoying-alice'],['/api/encrypt/manual-plan/'+slug],['/api/encrypt/state',{method:'POST',body:'{}'}],[catalog,{method:'POST',body:JSON.stringify({mode:'list'})}],['/api/comic-artwork/example',{method:'DELETE'}],['/api/encrypt/config'],['/api/encrypt/state'],['/api/manual-library'],['/api/comic-artwork']];
const dependent=[['https://api.github.com/repos/o/r'],['/api/encrypt/overrides/annoying-alice'],['/api/encrypt/token',{method:'POST',body:'{}'}],[catalog,{method:'POST',body:JSON.stringify({mode:'scan'})}],[catalog,{method:'POST',body:JSON.stringify({mode:'repair-batch'})}]];
try{
 Date.now=()=>now;globalThis.fetch=async(url,options)=>{calls.push([url,options.method||'GET']);return new Response('ok')};
 const initial=()=>({requests:Array(b.requestsHour).fill(now-1000),writes:Array(b.writesHour).fill(now-1000),points:[[now-1000,b.pointsMinute]],until:now+3600000,workerDay:Math.floor(now/86400000),workerRequests:0});
 seed(initial());const before=JSON.stringify([ledger().requests,ledger().writes,ledger().points]);
 for(const [url,opts] of workerOnly){assert.equal((await quotaFetch(url,opts,1000,{pause:async ms=>{now+=ms;}})).status,200,url);}
 assert.equal(calls.length,workerOnly.length);assert.equal(ledger().workerRequests,workerOnly.length);assert.equal(JSON.stringify([ledger().requests,ledger().writes,ledger().points]),before);
 for(const [url,opts] of dependent){assert.equal((await quotaFetch(url,opts)).status,429,url);}
 assert.equal(calls.length,workerOnly.length);
 // Do not incorrectly classify unknown/malformed endpoints as local reads.
 assert.equal(quotaRoute(catalog,'POST','bad json').localCatalog,undefined);
 assert.equal(quotaRoute('/api/encrypt/overrides/example','GET').localCatalog,undefined);
 // Provider and daily limits continue to block local-only routes as applicable.
 seed({...initial(),d1Until:now+60000});assert.equal((await quotaFetch('/api/encrypt/state',{method:'POST',body:'{}'})).status,429);
 assert.equal((await quotaFetch('/api/encrypt/manifest/example')).status,200); // no D1 query
 seed({...initial(),workerRequests:b.workerDay});assert.equal((await quotaFetch('/api/encrypt/manifest/example')).status,429);
 seed({...initial(),workerUntil:now+60000});assert.equal((await quotaFetch('/api/encrypt/config')).status,429);
 // A real D1 error on a state write sets D1 cooldown without extending GitHub.
 seed({writes:[],requests:[],points:[]});globalThis.fetch=async()=>new Response('D1 daily row write limit exceeded',{status:503});
 assert.equal((await quotaFetch('/api/encrypt/state',{method:'POST',body:'{}'})).status,429);assert.ok(ledger().d1Until>now);assert.equal(ledger().until,undefined);
 console.log('PASS nine Worker-only operations bypass GitHub budgets, five actual GitHub paths remain blocked, unchanged old ledger, D1/Worker deadlines and daily caps retained');
}finally{Date.now=oldNow;globalThis.fetch=oldFetch;}
