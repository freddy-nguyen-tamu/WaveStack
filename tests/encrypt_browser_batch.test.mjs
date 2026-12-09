import assert from 'node:assert/strict';
import {GitArchive,gitSha} from '../reusable/encrypt/git.mjs';
import {digest,convertStorage} from '../reusable/encrypt/codec.mjs';
const plain=new Uint8Array([1,2,3,4,5]);
const original=await digest(plain), originalBlob=await gitSha(plain), encoded=(await convertStorage(plain,original,true)).bytes, encodedBlob=await gitSha(encoded);
const repo='sample-vol-001',path='chapters/1/a.png',row={repo,path,sha:original};
const old='a'.repeat(40),next='b'.repeat(40),root='c'.repeat(40),newTree='d'.repeat(40);
function fixture({already=false,lost=false,bad=false,staleReads=0,foreign=false,stopOnWait=false}={}){
 let head=old,tree=root,currentBlob=already?encodedBlob:originalBlob,requests=[],events=[];const blobs=new Map([[originalBlob,plain],[encodedBlob,encoded]]);
 let stopped=false;const delays=[];const g=new GitArchive('testowner','test-token',{pause:async ms=>{delays.push(ms);if(stopOnWait)stopped=true;},stopped:()=>stopped});
 const obj=x=>new Response(JSON.stringify(x));
 g.request=async(url,{method='GET',body}={})=>{
  const route=new URL(url).pathname.split('/').slice(4).join('/');requests.push({route,method,body});
  if(!route)return obj({private:true,owner:{login:'testowner'},name:repo,default_branch:'main'});
  if(route==='git/matching-refs/heads/'){const visible=head===next&&staleReads-->0?old:head===next&&foreign?'e'.repeat(40):head;return obj([{ref:'refs/heads/main',object:{sha:visible,type:'commit'}}]);}
  if(route==='git/matching-refs/tags/')return obj([]);
  if(route.startsWith('git/commits/')&&method==='GET'){const visible=route.split('/').at(-1);return obj({sha:visible,tree:{sha:visible===old?root:visible===next?newTree:'f'.repeat(40)}});}
  if(route.startsWith('contents/'))return obj({type:'file',path,sha:currentBlob,size:plain.length});
  if(route.startsWith('git/blobs/')&&method==='GET')return new Response(blobs.get(route.split('/').at(-1)));
  if(route==='git/blobs'&&method==='POST'){assert.equal(Buffer.from(body.content,'base64').compare(Buffer.from(encoded)),0);return obj({sha:encodedBlob});}
  if(route==='git/trees'&&method==='POST'){assert.equal(body.base_tree,root);assert.equal(body.tree[0].sha,encodedBlob);return obj({sha:newTree});}
  if(route==='git/commits'&&method==='POST'){assert.deepEqual(body.parents,[old]);assert.equal(body.tree,newTree);return obj({sha:next});}
  if(route==='git/refs/heads/main'&&method==='PATCH'){assert.equal(body.force,false);head=next;tree=newTree;currentBlob=encodedBlob;if(lost)throw Error('lost response');return obj({});}
  if(route==='git/trees/'+tree)return obj({sha:tree,truncated:false,tree:[{type:'blob',mode:'100644',path,sha:bad?originalBlob:currentBlob,size:plain.length}]});
  throw Error('Unhandled '+method+' '+route);
 };return {g,requests,events,delays,run:()=>g.processBatch([row],true,{expected:{head:old,tree:root,branch:'main'},onProgress:e=>events.push(e)})};
}
for(const opts of [{},{lost:true},{already:true}]){const f=fixture(opts),r=await f.run();assert.equal(r.processed,1);assert.equal(r.changed,opts.already?0:1);assert.equal(r.snapshot.head,opts.already?old:next);assert(f.events.some(x=>x.stage.includes('Checking original hash')));assert(f.events.some(x=>x.processed===1&&x.checkpoint===0));assert.equal(f.events.at(-1).checkpoint,1);assert.equal(f.requests.filter(x=>x.method==='PATCH').length,opts.already?0:1);}
const corrupt=fixture({bad:true});await assert.rejects(corrupt.run(),/Published file identity differs/);assert(!corrupt.events.some(e=>e.checkpoint===1));
const changed=fixture();await assert.rejects(changed.g.processBatch([row],true,{expected:{head:next,tree:root,branch:'main'}}),/changed before batch/);assert(!changed.requests.some(r=>r.method!=='GET'));
console.log('PASS: browser batch, no-op, lost response reconciliation, per-file progress, remote proof, conflict refusal, non-force commit');

// Reproduce the log: accepted non-force update followed by old ref/commit
// visibility. Wait for convergence without replaying any mutations.
for(const opts of [{staleReads:3},{staleReads:3,lost:true}]){
 const f=fixture(opts),r=await f.run();assert.equal(r.snapshot.head,next);assert.equal(r.snapshot.tree,newTree);
 assert.equal(f.delays.reduce((a,b)=>a+b,0),7000);
 assert.equal(f.requests.filter(x=>x.method==='PATCH').length,1);
 assert.equal(f.requests.filter(x=>x.method==='POST').length,3);
 assert.equal(f.events.filter(x=>x.stage.startsWith('Waiting for GitHub branch readback')).length,3);
 assert.equal(f.events.at(-1).checkpoint,1);
}
const stale=fixture({staleReads:100});await assert.rejects(stale.run(),/not yet visible after readback retries/);assert.equal(stale.delays.reduce((a,b)=>a+b,0),120000);assert.equal(stale.requests.filter(x=>x.method==='PATCH').length,1);assert(!stale.events.some(x=>x.checkpoint===1));
const foreign=fixture({foreign:true});await assert.rejects(foreign.run(),/readback conflict/);assert.equal(foreign.delays.length,0);assert.equal(foreign.requests.filter(x=>x.method==='PATCH').length,1);assert(!foreign.events.some(x=>x.checkpoint===1));
const cancelled=fixture({staleReads:100,stopOnWait:true});await assert.rejects(cancelled.run(),/Stopped/);assert.equal(cancelled.delays.length,1);assert(!cancelled.events.some(x=>x.checkpoint===1));
console.log('PASS: accepted update with delayed references, lost response, bounded stale readback, unrelated commit conflict, stop during retry; no replay or false checkpoint');
