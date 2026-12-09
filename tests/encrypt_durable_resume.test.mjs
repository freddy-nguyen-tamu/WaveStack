import assert from 'node:assert/strict';
import {GitArchive,gitSha,fileReceipt,receiptKey,receiptMatches,migrateBatchCheckpoint,indexedTree} from '../reusable/encrypt/git.mjs';
import {digest,convertStorage} from '../reusable/encrypt/codec.mjs';
import {scanHistory} from '../reusable/encrypt/history.mjs';
const id=n=>n.toString(16).padStart(40,'0'),repo='comic-vol-001';
const raw=[new Uint8Array([1,2,3]),new Uint8Array([4,5,6])];
const rows=await Promise.all(raw.map(async (b,i)=>({repo,path:`chapters/1/${i}.png`,sha:await digest(b)})));
const encoded=await Promise.all(raw.map(async (b,i)=>(await convertStorage(b,rows[i].sha,true)).bytes));
const hashes=await Promise.all(encoded.map(gitSha));
const entry=(row,sha,size=3)=>({path:row.path,type:'blob',mode:'100644',sha,size});
const entries=rows.map((r,i)=>entry(r,hashes[i]));
const saved=new Map();let head=id(1),tree=id(2),fail=true,live=entries.slice(),blobReads=[],contentsReads=0;
const g=new GitArchive('owner','test-token',{pause:async()=>{}});
const response=v=>new Response(JSON.stringify(v));
g.request=async(url,{method='GET'}={})=>{assert.equal(method,'GET');const p=new URL(url).pathname.split('/').slice(4).join('/');
 if(!p)return response({private:true,name:repo,owner:{login:'owner'},default_branch:'main'});
 if(p==='git/matching-refs/heads/')return response([{ref:'refs/heads/main',object:{sha:head,type:'commit'}}]);
 if(p==='git/matching-refs/tags/')return response([]);
 if(p==='git/commits/'+head)return response({sha:head,tree:{sha:tree}});
 if(p==='git/trees/'+tree)return response({sha:tree,truncated:false,tree:live});
 if(p==='git/trees/'+id(2))return response({sha:id(2),truncated:false,tree:entries});
 if(p.startsWith('contents/')){contentsReads++;throw Error('Unexpected contents lookup');}
 if(p.startsWith('git/blobs/')){const sha=p.split('/').at(-1);blobReads.push(sha);const i=hashes.indexOf(sha);if(i===1&&fail)throw Error('Interrupted mid-batch');if(i>=0)return new Response(encoded[i]);if(sha===await gitSha(raw[0]))return new Response(raw[0]);throw Error('unknown blob');}
 throw Error('Unhandled '+p);
};
const snap=()=>({head,tree,branch:'main'});
let index=await indexedTree(g,repo,tree);
await assert.rejects(g.processBatch(rows,true,{expected:snap(),receipts:saved,treeIndex:index}),/Interrupted mid-batch/);
assert.equal(saved.size,1);assert.deepEqual(blobReads,hashes);
// The first file was checked but its batch never finished. Reload creates a
// new archive client in production; here the receipt map represents IDB.
fail=false;head=id(3);tree=id(4);index=await indexedTree(g,repo,tree);blobReads=[];
let progress=[];await g.processBatch(rows,true,{expected:snap(),receipts:saved,treeIndex:index,onProgress:e=>progress.push(e)});
assert.deepEqual(blobReads,[hashes[1]]);assert.equal(contentsReads,0);assert(progress.some(e=>e.stage==='Previously verified file reused'));
blobReads=[];await g.processBatch(rows,true,{expected:snap(),receipts:saved,treeIndex:index});assert.deepEqual(blobReads,[]);
assert(!receiptMatches(saved.get(receiptKey(rows[0])),rows[0],false,entries[0]));
assert(!receiptMatches(saved.get(receiptKey(rows[0])),{...rows[0],sha:'f'.repeat(64)},true,entries[0]));
assert(!receiptMatches(saved.get(receiptKey(rows[0])),rows[0],true,{...entries[0],sha:id(999)}));
// Legacy checkpoint survives a new repository head. Old tree comparison only
// accepts unchanged file objects, even if the first file has been changed.
const prior={fingerprint:'plan',done:2,head:id(1),tree:id(2)},migrated=new Map();
assert.equal(await migrateBatchCheckpoint(g,repo,rows,true,prior,'plan',index,migrated),2);assert.equal(migrated.size,2);
live=[entry(rows[0],await gitSha(raw[0])),entries[1]];head=id(5);tree=id(6);index=await indexedTree(g,repo,tree);
const changed=new Map();assert.equal(await migrateBatchCheckpoint(g,repo,rows,true,prior,'plan',index,changed),0);assert.equal(changed.size,1);assert(changed.has(receiptKey(rows[1])));
assert.equal(await migrateBatchCheckpoint(g,repo,rows,true,prior,'different-plan',index,new Map()),0);
// Reconstruct the exact old 1,504-file checkpoint at an unchanged tree.
const big=Array.from({length:7429},(_,i)=>({repo,path:`chapters/1/${i}.png`,sha:'a'.repeat(64)}));
const bigIndex={sha:id(2),entries:new Map(big.map((r,i)=>[r.path,entry(r,id(i+100))]))};const old=new Map();
assert.equal(await migrateBatchCheckpoint(g,repo,big,true,{...prior,done:1504},'plan',bigIndex,old),1504);assert.equal(old.size,1504);
// Partial history scan persists validated immutable metadata before a failure.
const root={sha:id(10),entries:[entry({path:'x'},id(90))]},refs=[['refs/heads/main',id(11),'commit']],objects=new Map();
const node=(n,t,parents=[])=>({sha:id(n),commit:{tree:{sha:id(t)}},parents:parents.map(p=>({sha:id(p)}))});
let attempts=[];const history={stopped:()=>false,url:(r,p)=>p,request:async p=>{attempts.push(p);if(p.startsWith('/commits?'))return response([node(11,10,[12]),node(12,13,[14]),node(14,15)]);if(p==='/git/trees/'+id(15))return response({sha:id(15),truncated:false,tree:[entry({path:'old'},id(91))]});if(p==='/git/trees/'+id(13))throw Error('interrupted history');throw Error(p);}};
await assert.rejects(scanHistory(history,repo,root,refs,{objects}),/interrupted history/);
assert(objects.get(repo).trees.some(([sha])=>sha===id(15)));attempts=[];
history.request=async p=>{attempts.push(p);assert.equal(p,'/git/trees/'+id(13));return response({sha:id(13),truncated:false,tree:[entry({path:'older'},id(92))]});};
const result=await scanHistory(history,repo,root,refs,{objects});assert.equal(result.commits,3);assert.equal(result.uniqueBlobs,3);assert.equal(attempts.length,1);
console.log('PASS: interrupted file, exact object reuse after head change, changed source/target/blob invalidation, legacy 1504/7429 resume, partial history resume, zero repeated blob reads');
