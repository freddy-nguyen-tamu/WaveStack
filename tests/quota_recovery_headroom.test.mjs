import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../reusable/manual_direct_upload.js',import.meta.url),'utf8');
const {FREE_QUOTA:b,QUOTA_RECOVERY:h,quotaDelay}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
const hour=3600000, minute=60000, now=Date.UTC(2026,11,8,21,0),github={provider:'github'},worker={provider:'worker',d1:true},catalog={...worker,localCatalog:true};
const fresh=()=>({requests:[],writes:[],points:[]});
const gate=(s,c,t,r=github)=>quotaDelay(s,c,t,r,true);
// Use staggered events: a single free slot would occur after 1s; the new
// deadline must wait for the entire reserve. Persist and restore the ledger
// using its exact serializable shape, not a fresh empty quota window.
let s=fresh();s.requests=Array.from({length:b.requestsHour},(_,i)=>now-hour+1000+i*700);
let g=gate(s,0,now);const deadline=s.requests[h.requestsHour-1]+hour;
assert.equal(g.wait,Math.ceil((deadline-now)/1000));assert.ok(g.wait>1);assert.match(g.reason,/requestsHour/);
assert.equal(s.requests.length,b.requestsHour);assert.equal(s.recovery.requestsHour,true);
s=JSON.parse(JSON.stringify(s));
assert.ok(gate(s,0,now+1000).wait>0);assert.ok(gate(s,0,deadline-1).wait>0);
assert.equal(gate(s,0,now+1000,catalog).wait,0); // UI reads still work
for(let i=0;i<h.requestsHour;i++){let t=deadline+i*b.readGapMs;assert.equal(gate(s,0,t).wait,0);assert.ok(s.requests.length<=b.requestsHour);}
assert.equal(s.recovery.requestsHour,undefined);
// Exhausted point window: weighted event expiry must be counted by points,
// not the number of requests. Recovery is shared between write/read callers.
s=fresh();s.points=Array.from({length:b.pointsMinute/5},(_,i)=>[now-minute+1000+i*200,5]);
g=gate(s,0,now);const ptDeadline=s.points[h.pointsMinute/5-1][0]+minute;
assert.equal(g.wait,Math.ceil((ptDeadline-now)/1000));assert.match(g.reason,/pointsMinute/);
assert.equal(gate(s,1,ptDeadline-1).wait,1);assert.equal(gate(s,1,ptDeadline).wait,0);
for(let i=1;i<h.pointsMinute;i++){
 const t=ptDeadline+i*b.readGapMs;
 if(i>=h.pointsMinute-4)break; // first admitted POST consumes five points
 assert.equal(gate(s,0,t).wait,0);assert.ok(s.points.reduce((n,p)=>n+p[1],0)<=b.pointsMinute);
}
// A write-only cooldown cannot block unrelated reads; switching to a smaller
// write does not bypass a pending recovery. Cost accounting stays unchanged.
s=fresh();s.writes=Array.from({length:b.writesHour},(_,i)=>now-hour+1000+i*5000);s.requests=s.writes.slice();
g=gate(s,1,now);const wDeadline=s.writes[h.writesHour-1]+hour;
assert.equal(g.wait,Math.ceil((wDeadline-now)/1000));assert.match(g.reason,/writesHour/);
assert.equal(gate(s,0,now).wait,0);assert.equal(s.recovery.writesHour,true);
assert.ok(gate(s,1,now+1000).wait>0);assert.equal(gate(s,1,wDeadline).wait,0);
for(let i=1;i<h.writesHour;i++){assert.equal(gate(s,1,wDeadline+i*b.writeGapMs).wait,0);assert.ok(s.writes.length<=b.writesHour);}
// Minute write capacity, with a single expiring slot after 1s.
s=fresh();s.writes=Array.from({length:b.writesMinute},(_,i)=>now-minute+1000+i*500);
g=gate(s,1,now);const mDeadline=s.writes[h.writesMinute-1]+minute;
assert.equal(g.wait,Math.ceil((mDeadline-now)/1000));assert.match(g.reason,/writesMinute/);
assert.ok(gate(s,1,mDeadline-1).wait>0);assert.equal(gate(s,1,mDeadline).wait,0);
for(let i=1;i<h.writesMinute;i++)assert.equal(gate(s,1,mDeadline+i*b.writeGapMs).wait,0);
// Provider deadlines must still win even if local headroom is already ready.
s={...fresh(),until:now+123456,workerUntil:now+234567,d1Until:now+345678};
assert.equal(gate(s,0,now).wait,124);assert.equal(gate(s,0,now,worker).wait,346);assert.equal(gate(s,0,now,catalog).wait,346);
// When hourly and minute budgets are blocked, respect the longer deadline.
s=fresh();s.requests=Array(b.requestsHour).fill(now-1000);s.points=[[now-1000,b.pointsMinute]];
g=gate(s,0,now);assert.equal(g.wait,3599);assert.match(g.reason,/requestsHour/);assert.match(g.reason,/pointsMinute/);
// Recover near-full second budget too, before allowing the next request.
s=fresh();s.requests=Array(b.requestsHour).fill(now-hour+1000);s.points=[[now-1000,b.pointsMinute-1]];
g=gate(s,0,now);assert.equal(g.wait,59);assert.match(g.reason,/requestsHour/);assert.match(g.reason,/pointsMinute/);assert.equal(gate(s,0,now+1000).wait,58);assert.equal(gate(s,0,now+59000).wait,0);
// Provider fetch path + headers, no synthetic denial counted as network traffic.
let clock=now;const realNow=Date.now,realFetch=globalThis.fetch;Date.now=()=>clock;
try{
 const m=await import('data:text/javascript;base64,'+Buffer.from(source+'\nexport const seedLedger=x=>{fallbackQuota=x};').toString('base64'));
 let calls=0;globalThis.fetch=async()=>{calls++;return new Response('ok')};
 s=fresh();s.requests=Array.from({length:b.requestsHour},(_,i)=>now-hour+1000+i*700);m.seedLedger(s);
 let r=await m.quotaFetch('https://api.github.com/repos/o/r');assert.equal(r.status,429);assert.equal(calls,0);assert.match(r.headers.get('X-OR-Cooldown-Reason'),/requestsHour/);
 clock+=1000*Number(r.headers.get('Retry-After'));
 for(let i=0;i<h.requestsHour;i++){r=await m.quotaFetch('https://api.github.com/repos/o/r');assert.equal(r.status,200);clock+=b.readGapMs;}
 assert.equal(calls,h.requestsHour);
}finally{Date.now=realNow;globalThis.fetch=realFetch;}
console.log('PASS staggered hourly recovery (128 consecutive GETs), weighted REST points, minute/hour writes, persisted flags, startup independence, combined deadlines, and simulated network admission');
