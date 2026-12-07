import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {GitArchive,commitRoot} from '../reusable/encrypt/git.mjs';
const {limited,waitSeconds,quotaFetch}=await import('data:text/javascript;base64,'+readFileSync(new URL('../reusable/manual_direct_upload.js',import.meta.url)).toString('base64'));
test('explicit cooldown does not grow with repeated local quota denials',async()=>{
 let now=Date.now(),calls=0,waited=0;const reports=[];
 const result=await limited(async()=>++calls<=4?new Response('{}',{status:429,headers:{'Retry-After':'3','X-OR-Cooldown-Source':'local shared quota'}}):new Response('{}'),s=>reports.push(s),{clock:()=>now,pause:async ms=>{now+=ms;waited+=ms;}});
 assert.equal(result.status,200);assert.equal(waited,12000);assert.equal(reports.filter(s=>s.includes('cooldown ended')).length,4);assert.ok(reports.some(s=>s.includes('local shared quota')));
 assert.equal(waitSeconds(new Response('',{status:429}),2,now),240);
});
test('GitHub request honors supplied deadline and reports actual retries',async()=>{
 let now=Date.now(),calls=0,waited=0;const reports=[];const git=new GitArchive('owner','token',{clock:()=>now,pause:async ms=>{now+=ms;waited+=ms;},report:s=>reports.push(s),fetcher:async()=>++calls<=3?new Response('',{status:429,headers:{'Retry-After':'2'}}):new Response('{}')});
 assert.equal((await git.request(git.url('repo'))).status,200);assert.equal(waited,6000);assert.equal(reports.filter(s=>s.includes('cooldown ended')).length,3);
});
test('read-only audit defers repeated throttles and honors safe stop',async()=>{
 let now=Date.now();const git=new GitArchive('owner','token',{clock:()=>now,pause:async ms=>{now+=ms;},maxReadCooldowns:1,fetcher:async()=>new Response('',{status:429,headers:{'Retry-After':'1'}})});await assert.rejects(()=>git.request(git.url('repo')),e=>e.status===429);
 let calls=0,stop=false;await assert.rejects(()=>limited(async()=>{calls++;return new Response('',{status:429,headers:{'Retry-After':'10'}})},()=>{},{stopped:()=>stop,pause:async()=>{stop=true;}}),/Stopped/);assert.equal(calls,1);
});
test('snapshot identity comes from the immutable commit root, not commit SHA',async()=>{
 const head='a'.repeat(40),tree='b'.repeat(40);let path;const git={url:(repo,p)=>p,request:async p=>{path=p;return Response.json({sha:head,tree:{sha:tree}})}};assert.equal(await commitRoot(git,'repo',head),tree);assert.equal(path,'/git/commits/'+head);
});
test('activity modal and local authenticated event stream wired',()=>{
 const html=readFileSync(new URL('../reusable/encrypt/index.html',import.meta.url),'utf8'),js=readFileSync(new URL('../reusable/encrypt/app.mjs',import.meta.url),'utf8');for(const id of ['activity-open','activity-dialog','activity-current','activity-local','activity-copy','activity-export','activity-follow','activity-lines'])assert.ok(html.includes(`id="${id}"`));assert.ok(js.includes('showModal()'));assert.ok(js.includes('127.0.0.1:18767/events'));assert.ok(js.includes('X-OR-Maintenance'));assert.ok(!html.includes('aria-live="polite"'));
});
