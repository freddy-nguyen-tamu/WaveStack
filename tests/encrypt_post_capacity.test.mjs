import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {webcrypto} from 'node:crypto';
const source=readFileSync(new URL('../reusable/encrypt/app.mjs',import.meta.url),'utf8');
const code=source.slice(source.indexOf('function historyAdvisory('),source.indexOf('async function start(mode)'));
const c={slug:'comic',title:'Test comic'},repo='comic-vol-001';
const rows=Array.from({length:65},(_,i)=>({repo,path:`chapters/1/${i}.png`,sha:'a'.repeat(64)}));
function fixture({failAt=0,hardIssue=false,history=false,postIssue=false}={}){
 const state=[],calls=[],progressEvents=[],cache=new Map(),dirty=new Set([c.slug]);let head=0,batchNo=0,reads=0;
 const snapshot=async()=>({repo,branch:'main',head:'head-'+head,tree:'tree-'+head,refs:1});
 const ctx={te:new TextEncoder(),Date,URL,Promise,setTimeout,clearInterval,location:{href:'https://example.invalid/encrypt/'},busy:false,stopped:false,activityLast:new Map(),currentWork:null,paintOverall(){},paintWork(){},beginWork(repo,total){ctx.currentWork={repo,total,processed:0,checkpoint:0};},browserProgress:e=>progressEvents.push(e),comics:[c],dirty,desired:new Map([[c.slug,true]]),owner:'owner',progress:{hidden:false,removeAttribute(){},value:0},$:()=>({hidden:true}),logActivity(){},addChange(){},snapshotEvidence:r=>structuredClone(r),render(){},status(){},digest:async bytes=>Buffer.from(await webcrypto.subtle.digest('SHA-256',bytes)).toString('hex'),metadataCache:key=>({get:async k=>cache.get(key+':'+k),set:async(k,v)=>cache.set(key+':'+k,v)}),AUDIT_LIMITS:{repoBytes:1e10},
   verifyImportCatalog:async()=>{},indexedTree:async(_,repo,tree)=>({sha:tree,entries:new Map()}),migrateBatchCheckpoint:async()=>0,plan:async()=>structuredClone(rows),record:async(_,target,status)=>state.push(status),repositorySnapshot:snapshot,GitArchive:class{clearCredentials(){}async processBatch(batch,target,{expected,onProgress}){assert.equal(expected.head,'head-'+head);batchNo++;calls.push(batch.length);onProgress({repo,stage:'Hashing',processed:1,checkpoint:0});if(batchNo===failAt)throw Error('Network failure');const before=await snapshot();head++;return {snapshot:await snapshot(),before,processed:batch.length};}},
   auditRepository:async()=>({...await snapshot(),liveBytes:100,reachableBlobBytes:100,issues:hardIssue||postIssue&&++reads===2?['Live volume exceeds 700 MiB rotation target']:history?['Obsolete reachable blobs remain in history']:[]})};
 vm.createContext(ctx);vm.runInContext(code+'\nthis.execute=run;',ctx);return {ctx,state,calls,progressEvents,dirty};
}
const ok=fixture({history:true});await ok.ctx.execute('save');assert.equal(ok.state.at(-1),'verified');assert.equal(ok.dirty.size,0);assert.deepEqual(ok.calls,[32,32,1]);assert.equal(ok.ctx.progress.value,65);assert(ok.progressEvents.some(e=>e.processed===33));
const fail=fixture({failAt:2});await fail.ctx.execute('save');assert.equal(fail.state.at(-1),'pending');assert.equal(fail.ctx.progress.value,32);assert.equal(fail.dirty.size,1);await fail.ctx.execute('save');assert.equal(fail.state.at(-1),'verified');assert.deepEqual(fail.calls,[32,32,32,1]);assert.equal(fail.ctx.progress.value,65);assert(fail.progressEvents.some(x=>x.stage==='Verified checkpoint resumed'&&x.checkpoint===32));
const blocked=fixture({hardIssue:true});await blocked.ctx.execute('save');assert.equal(blocked.state.at(-1),'pending');assert.equal(blocked.calls.length,0);
const post=fixture({postIssue:true});await post.ctx.execute('save');assert.equal(post.state.at(-1),'pending');assert.equal(post.dirty.size,1);assert.equal(post.ctx.progress.value,65);
console.log('PASS: terminal-free Save, 32-file batches, remote progress, checkpoint resume, capacity refusal, post-save verification and explicit history advisories');
