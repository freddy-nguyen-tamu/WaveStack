import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {GitArchive,gitSha,indexedTree,sizeSaveBatch,repositorySnapshot} from '../reusable/encrypt/git.mjs';
import {digest,convertStorage} from '../reusable/encrypt/codec.mjs';
const repo='sample-vol-001',path='chapters/1/a.png',keepPath='README.md',plain=Uint8Array.of(1,2,3,4,5),original=await digest(plain),encoded=(await convertStorage(plain,original,true)).bytes;
const row={repo,path,sha:original};
function fixture({already=false,rootOnly=false,lost=false,bad=false,staleReads=0,foreign=false,extraRef=false,changeBefore=false,throttleBefore=false,stopOnWait=false}={}){
 const dir=mkdtempSync(join(tmpdir(),'or-snapshot-'));let now=Date.now(),stopped=false,changedHead=null,throttled=false,published=false;const requests=[],events=[],delays=[];
 const env={...process.env,GIT_AUTHOR_NAME:'Open Reader Test',GIT_AUTHOR_EMAIL:'test@example.invalid',GIT_COMMITTER_NAME:'Open Reader Test',GIT_COMMITTER_EMAIL:'test@example.invalid',GIT_INDEX_FILE:join(dir,'test-index')};
 function git(args,input,raw=false){const p=spawnSync('git',args,{cwd:dir,env,input,maxBuffer:8*1024*1024});if(p.status!==0)throw Error('git '+args.join(' ')+': '+p.stderr);return raw?p.stdout:p.stdout.toString().trim();}
 git(['init','--bare','-q']);
 const blob=bytes=>git(['hash-object','-w','--stdin'],Buffer.from(bytes));
 function tree(base,changes){git(base?['read-tree',base]:['read-tree','--empty']);for(const x of changes)git(['update-index','--add','--cacheinfo',`${x.mode},${x.sha},${x.path}`]);return git(['write-tree']);}
 const makeCommit=(root,parents=[])=>git(['commit-tree',root,...parents.flatMap(p=>['-p',p]),'-m','Test snapshot']);
 const oldBlob=blob(Uint8Array.of(99,98)),originalBlob=blob(plain),encodedBlob=blob(encoded),keepBlob=blob(Buffer.from('keep this metadata'));
 const oldTree=tree(null,[{path,mode:'100755',sha:oldBlob},{path:keepPath,mode:'100644',sha:keepBlob}]);
 const old=makeCommit(oldTree),root=tree(oldTree,[{path,mode:'100755',sha:already?encodedBlob:originalBlob}]);
 const initial=makeCommit(root,rootOnly?[]:[old]);git(['update-ref','refs/heads/main',initial]);
 if(extraRef)git(['update-ref','refs/heads/extra',old]);
 const current=()=>git(['rev-parse','refs/heads/main']);
 function commit(sha){const lines=git(['cat-file','-p',sha]).split('\n');return {sha,tree:{sha:lines[0].slice(5)},parents:lines.filter(x=>x.startsWith('parent ')).map(x=>({sha:x.slice(7)}))};}
 function rows(sha){return git(['ls-tree','-r','-t','-l','-z',sha],undefined,true).toString().split('\0').filter(Boolean).map(x=>{const [left,path]=x.split('\t'),[mode,type,sha,size]=left.trim().split(/\s+/);return {path,mode,type,sha,...(size==='-'?{}:{size:Number(size)})};});}
 const alter=()=>{changedHead=makeCommit(root,[current()]);git(['update-ref','refs/heads/main',changedHead]);};
 const json=(data,status=200)=>Response.json(data,{status});
 const fetcher=async(url,options)=>{const u=new URL(url),route=u.pathname.split('/').slice(4).join('/'),method=options.method,body=options.body?JSON.parse(options.body):undefined;requests.push({route,method,body});
  if(!route)return json({private:true,owner:{login:'testowner'},name:repo,default_branch:'main',size:1});
  if(route==='git/matching-refs/heads/'){
   if(changeBefore&&requests.some(x=>x.route==='git/commits'&&x.method==='POST')&&!changedHead)alter();
   const visible=published&&staleReads-->0?initial:published&&foreign?old:current();return json([{ref:'refs/heads/main',object:{sha:visible,type:'commit'}},...(extraRef?[{ref:'refs/heads/extra',object:{sha:old,type:'commit'}}]:[])]);
  }
  if(route==='git/matching-refs/tags/')return json([]);
  if(route==='git/ref/heads/main')return json({ref:'refs/heads/main',object:{sha:current(),type:'commit'}});
  if(route.startsWith('git/commits/')&&method==='GET')return json(commit(route.split('/').at(-1)));
  if(route.startsWith('git/blobs/')&&method==='GET')return new Response(git(['cat-file','blob',route.split('/').at(-1)],undefined,true));
  if(route==='git/blobs'&&method==='POST')return json({sha:blob(Buffer.from(body.content,'base64'))},201);
  if(route==='git/trees'&&method==='POST'){const changes=body.tree.slice();if(bad)changes.push({path:keepPath,mode:'100644',sha:oldBlob});return json({sha:tree(body.base_tree,changes)},201);}
  if(route.startsWith('git/trees/')&&method==='GET'){const sha=route.split('/').at(-1);return json({sha,truncated:false,tree:rows(sha)});}
  if(route==='git/commits'&&method==='POST'){assert.deepEqual(body.parents,[]);const sha=makeCommit(body.tree,body.parents);return json(commit(sha),201);}
  if(route==='git/refs/heads/main'&&method==='PATCH'){
   assert.equal(body.force,true);if(throttleBefore&&!throttled){throttled=true;alter();return new Response('limit',{status:429,headers:{'Retry-After':'2'}});}
   git(['update-ref','refs/heads/main',body.sha]);published=true;if(lost)throw new TypeError('lost response');return json({ref:'refs/heads/main',object:{sha:body.sha,type:'commit'}});}
  throw Error('Unhandled '+method+' '+route);
 };
 const g=new GitArchive('testowner','test-token',{fetcher,clock:()=>now,pause:async ms=>{delays.push(ms);now+=ms;if(stopOnWait&&published)stopped=true;},stopped:()=>stopped});
 return {g,requests,events,delays,oldBlob,originalBlob,encodedBlob,keepBlob,initial,root,current,git,commit,close:()=>rmSync(dir,{recursive:true,force:true}),run:(opts={})=>g.processBatch([row],true,{expected:{repo,head:initial,tree:root,branch:'main'},onProgress:e=>events.push(e),...opts})};
}
for(const opts of [{},{lost:true},{staleReads:3},{already:true},{already:true,rootOnly:true}]){
 const f=fixture(opts);try{const r=await f.run();assert.equal(r.snapshot.parentCount,0);assert.equal(r.snapshot.refs,1);assert.equal(f.git(['rev-list','--count','main']),'1');assert.equal(r.changed,opts.already?0:1);assert.equal(f.git(['rev-parse','main:'+path]),f.encodedBlob);assert.equal(f.git(['rev-parse','main:'+keepPath]),f.keepBlob);assert.equal(f.git(['ls-tree','main',path]).split(' ')[0],'100755');assert(!f.git(['rev-list','--objects','main']).includes(f.oldBlob));assert(!f.git(['rev-list','--objects','main']).includes(f.originalBlob));assert.equal(f.requests.filter(x=>x.method==='PATCH').length,opts.already&&opts.rootOnly?0:1);assert.equal(f.events.at(-1).checkpoint,1);if(opts.staleReads)assert.equal(f.events.filter(e=>e.stage.startsWith('Waiting for GitHub')).length,3);
 const again=await f.g.processBatch([row],true,{expected:r.snapshot,treeIndex:r.treeIndex});assert.equal(again.snapshot.head,r.snapshot.head);assert.equal(f.git(['rev-list','--count','main']),'1');
 }finally{f.close();}
}
for(const [opts,err] of [[{bad:true},/unexpected object/],[{extraRef:true},/exactly one branch/],[{changeBefore:true},/changed before snapshot replacement/],[{throttleBefore:true},/changed before snapshot replacement/],[{foreign:true},/readback conflict/],[{staleReads:100},/not yet visible/]]){
 const f=fixture(opts);try{await assert.rejects(f.run(),err);assert(!f.events.some(e=>e.checkpoint===1));if(opts.bad||opts.extraRef||opts.changeBefore)assert.equal(f.requests.filter(x=>x.method==='PATCH').length,0);if(opts.throttleBefore||opts.foreign||opts.staleReads)assert.equal(f.requests.filter(x=>x.method==='PATCH').length,1);}finally{f.close();}
}
{
 const f=fixture();try{await assert.rejects(f.run({reserveBytes:async()=>{throw Error('capacity exhausted');}}),/capacity exhausted/);assert(!f.requests.some(x=>x.method!=='GET'));const snap=await repositorySnapshot(f.g,repo);const idx=await indexedTree(f.g,repo,snap.tree);const r=await f.g.processBatch([],true,{expected:snap,treeIndex:idx});assert.equal(r.snapshot.tree,snap.tree);assert.equal(r.snapshot.parentCount,0);assert.equal(f.git(['rev-list','--count','main']),'1');assert(!f.requests.some(x=>x.route==='git/blobs'&&x.method==='POST'));}finally{f.close();}
}
const files=Array.from({length:100},(_,i)=>({...row,path:`chapters/1/${i}.png`}));const index={entries:new Map(files.map((f,i)=>[f.path,{type:'blob',mode:'100644',size:i<2?40:10}]))};assert.equal(sizeSaveBatch(files,0,index,{byteBudget:85,writeBudget:60}).rows.length,2);assert.equal(sizeSaveBatch(files,2,index,{byteBudget:85,writeBudget:60}).rows.length,8);assert.equal(sizeSaveBatch(files,2,index,{byteBudget:10000,writeBudget:60}).rows.length,57);assert.throws(()=>sizeSaveBatch(files,0,index,{byteBudget:39,writeBudget:60}),/headroom/);
console.log('PASS actual local Git objects: root snapshots, old blob reachability removed, mode and unrelated file preservation, no-op, old history cleanup, lost/stale responses, conflict and extra-ref refusal, cooldown recheck, capacity guard, byte and write budget');
