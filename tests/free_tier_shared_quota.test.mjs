import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {GitArchive} from '../reusable/encrypt/git.mjs';
const source=readFileSync(new URL('../reusable/manual_direct_upload.js',import.meta.url),'utf8');
let counter=0;
const load=()=>import('data:text/javascript;base64,'+Buffer.from(source+'\n// instance '+ ++counter).toString('base64'));
const {FREE_QUOTA:b,quotaDelay,limited}=await load();
let now=Date.UTC(2026,11,8,14),state;
const github={provider:'github'},worker={provider:'worker',d1:true};
const fresh=()=>({writes:[],requests:[],points:[]});
// Direct reads, write points, rolling windows, old persisted state and UTC daily reset.
state=fresh();state.requests=Array(b.requestsHour).fill(now-1000);assert.equal(quotaDelay(state,0,now,github),3599);
assert.equal(quotaDelay(state,0,now+3599000,github),0);
state=fresh();state.points=[[now-1000,b.pointsMinute]];assert.equal(quotaDelay(state,0,now,github),59);
state=fresh();state.writes=Array(b.writesHour).fill(now-120000);assert.equal(quotaDelay(state,1,now,github),3480);
assert.equal(quotaDelay(state,0,now,github),0);
state=fresh();state.writes=Array(b.writesMinute).fill(now-1000);assert.equal(quotaDelay(state,1,now,github),59);
state={writes:[now-100],until:now+125000};assert.equal(quotaDelay(state,0,now,github),125);assert.equal(state.writes.length,1);assert.equal(state.requests.length,1);
state=fresh();assert.equal(quotaDelay(state,1,now,github),0);assert.equal(quotaDelay(state,1,now+1000,github),1);assert.equal(quotaDelay(state,0,now+200,github),0);
state={...fresh(),workerDay:Math.floor(now/86400000),workerRequests:b.workerDay};assert.equal(quotaDelay(state,0,now,worker),36005);assert.equal(quotaDelay(state,0,now,github),0);assert.equal(quotaDelay(state,0,now+36005000,worker),0);
state={...fresh(),d1Until:now+9000};assert.equal(quotaDelay(state,0,now,worker),9);assert.equal(quotaDelay(state,0,now,github),0);
// Exercise the actual transport with controlled wall time and no live GitHub calls.
const origFetch=globalThis.fetch,origNow=Date.now;Date.now=()=>now;
try{
 let m=await load(),calls=0;globalThis.fetch=async()=>{calls++;return new Response('ok',{headers:{'X-RateLimit-Remaining':'0','X-RateLimit-Reset':String(now/1000+120)}})};
 assert.equal((await m.quotaFetch('https://api.github.com/repos/o/r')).status,200);
 let r=await m.quotaFetch('https://api.github.com/repos/o/other');assert.equal(r.status,429);assert.equal(r.headers.get('Retry-After'),'125');assert.equal(calls,1);
 now+=125000;globalThis.fetch=async()=>{calls++;return new Response('forbidden',{status:403})};assert.equal((await m.quotaFetch('https://api.github.com/repos/o/r')).status,403);assert.equal(calls,2);
 m=await load();calls=0;globalThis.fetch=async()=>{calls++;return new Response('secondary rate limit',{status:403,headers:{'Retry-After':'2','X-RateLimit-Remaining':'9000'}})};
 for(let i=0;i<5;i++){r=await m.quotaFetch('https://api.github.com/repos/o/r',{method:'POST'});assert.equal(r.status,429);assert.equal(Number(r.headers.get('Retry-After')),60*2**i);const held=await m.quotaFetch('https://api.github.com/repos/o/other');assert.equal(held.headers.get('X-OR-Cooldown-Source'),'local shared quota');assert.equal(calls,i+1);now+=60*2**i*1000;}
 await assert.rejects(()=>m.quotaFetch('https://api.github.com/repos/o/r',{method:'POST'}),e=>e.name==='ProviderCooldownStop');assert.equal(calls,6);assert.equal((await m.quotaFetch('https://api.github.com/repos/o/r')).headers.get('Retry-After'),'1920');assert.equal(calls,6);
 m=await load();calls=0;globalThis.fetch=async()=>{calls++;return new Response('daily row read limit exceeded D1',{status:503})};r=await m.quotaFetch('/api/manual-comics/x');assert.equal(r.status,429);assert.equal(Number(r.headers.get('Retry-After')),Math.ceil((86400000-now%86400000)/1000)+5);assert.equal((await m.quotaFetch('/api/manual-comics/y')).status,429);assert.equal(calls,1);
 m=await load();calls=0;let inFlight=0,peak=0;globalThis.fetch=async()=>{calls++;peak=Math.max(peak,++inFlight);await new Promise(r=>setTimeout(r,5));inFlight--;return new Response('ok')};const res=await Promise.all(Array.from({length:12},()=>m.quotaFetch('https://api.github.com/repos/o/r',{},120000,{pause:async ms=>{now+=ms;}})));assert.equal(calls,12);assert.equal(peak,1);assert.equal(res.filter(r=>r.status===429).length,0);
 // Local wait is not a provider strike, including read-only mode's zero retry budget.
 let tries=0;const local=()=>new Response('',{status:429,headers:{'Retry-After':'1','X-OR-Cooldown-Source':'local shared quota'}});
 r=await limited(async()=>++tries<4?local():new Response('ok'),()=>{},{maxCooldowns:0,clock:()=>now,pause:async ms=>{now+=ms;}});assert.equal(r.status,200);assert.equal(tries,4);
 tries=0;const git=new GitArchive('owner','token',{maxReadCooldowns:0,clock:()=>now,pause:async ms=>{now+=ms;},fetcher:async()=>++tries<4?local():new Response('ok')});assert.equal((await git.request(git.url('repo'))).status,200);assert.equal(tries,4);
}finally{globalThis.fetch=origFetch;Date.now=origNow;}
console.log('PASS free-tier rolling request/point/write budgets, spacing, old ledger, UTC D1/Worker reset, primary reset, secondary exponential cooldown, six-strike stop, permission denial, serialization and local waits');
