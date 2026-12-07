import test from 'node:test';
import assert from 'node:assert/strict';
import {scanHistory,retryAuthorization,historyRefs} from '../reusable/encrypt/history.mjs';
import {auditRepository} from '../reusable/encrypt/git.mjs';
const id=n=>n.toString(16).padStart(40,'0');
const file=(path,n,size)=>({path,type:'blob',mode:'100644',sha:id(n),size});
const tree=(path,n)=>({path,type:'tree',mode:'040000',sha:id(n)});
const root={sha:id(1),entries:[tree('pages',2),file('pages/a',3,80),file('pages/b',3,80)]};
const refs=[['refs/heads/main',id(10),'commit'],['refs/heads/other',id(11),'commit']];
const commit=(n,t)=>({sha:id(n),commit:{tree:{sha:id(t)}}});
function mock(data){const calls=[];return {calls,owner:'owner',stopped:()=>false,url:(repo,path='')=>repo+path,request:async path=>{calls.push(path);assert.ok(path in data,path);return {json:async()=>data[path]};}};}
const hist={['r/commits?sha='+id(10)+'&per_page=100&page=1']:[commit(10,1),commit(11,4)],['r/git/trees/'+id(4)]:{sha:id(4),truncated:false,tree:[tree('pages',5)]},['r/git/trees/'+id(5)]:{sha:id(5),truncated:false,tree:[file('old',6,90),file('duplicate',3,80)]}};
test('history counts unique reachable blobs, not every copy or commit, and skips current subtrees and redundant ancestor tip',async()=>{const g=mock(hist);const r=await scanHistory(g,'r',root,refs);assert.equal(r.commits,2);assert.equal(r.reachableBlobBytes,170);assert.equal(r.historicalOnlyBytes,90);assert.equal(r.uniqueBlobs,2);assert.equal(g.calls.length,3);assert.ok(g.calls.every(p=>!p.includes('/blobs/')));});
test('503 is retried and 401 is returned immediately',async()=>{let n=0;const r=await retryAuthorization(async()=>({status:++n===1?503:200}),{pause:async()=>{}});assert.equal(r.status,200);assert.equal(n,2);n=0;await retryAuthorization(async()=>({status:++n===1?401:200}),{pause:async()=>{}});assert.equal(n,1);});
test('ref listing includes branches and annotated tags',async()=>{const g=mock({'r/git/matching-refs/heads/':[{ref:'refs/heads/main',object:{sha:id(10),type:'commit'}}],'r/git/matching-refs/tags/':[{ref:'refs/tags/v1',object:{sha:id(20),type:'tag'}}]});assert.equal((await historyRefs(g,'r')).length,2);});
test('stopped cooldown cannot issue another request',async()=>{let stopped=false,n=0;await assert.rejects(()=>retryAuthorization(async()=>{n++;return {status:503};},{pause:async()=>{stopped=true},stopped:()=>stopped}),/Stopped/);assert.equal(n,1);});
test('rejects truncated historical tree',async()=>{const g=mock({...hist,['r/git/trees/'+id(4)]:{sha:id(4),truncated:true,tree:[]}});await assert.rejects(()=>scanHistory(g,'r',root,refs),/Incomplete/);});
test('completed audit is reused only when current ref and index fingerprint match',async()=>{const repo='comic-vol-001',head={ref:'refs/heads/main',object:{sha:id(10),type:'commit'}},info={name:repo,private:true,owner:{login:'owner'},default_branch:'main',size:1};const g=mock({[repo]:info,[repo+'/git/matching-refs/heads/']:[head],[repo+'/git/matching-refs/tags/']:[],[repo+'/git/commits/'+id(10)]:{sha:id(10),tree:{sha:id(1)}},[repo+'/git/trees/'+id(1)+'?recursive=1']:{sha:id(1),truncated:false,tree:root.entries},[repo+'/commits?sha='+id(10)+'&per_page=100&page=1']:[commit(10,1)]});const cache=new Map();await auditRepository(g,repo,new Set(['pages/a']),{history:true,cache});const count=g.calls.length;const r=await auditRepository(g,repo,new Set(['pages/a']),{history:true,cache});assert.equal(r.cached,true);assert.equal(g.calls.length-count,3);assert.equal(r.reachableBlobBytes,80);});

test('historical blob budget triggers repair only for dedicated single-ref volumes with safe live tree',async()=>{
 const {historyBudget}=await import('../reusable/encrypt/git.mjs');
 const limits={volumeBytes:700,repoBytes:10000,volumeFiles:18000,width:3000,depth:50};
 const r={repo:'comic-vol-001',issues:[],reachableBlobBytes:1000,historicalOnlyBytes:400,liveBytes:600,files:10,refs:1,reportedBytes:500,missing:[],largeObjects:0,maxWidth:20,maxDepth:2};
 assert.equal(historyBudget({...r},limits).compactionCandidate,true);
 assert.match(historyBudget({...r},limits).issues.join(' '),/Accumulated reachable history/);
 for(const change of [{refs:2},{repo:'open-reader'},{liveBytes:701},{missing:['file']},{historicalOnlyBytes:0}])assert.equal(historyBudget({...r,...change},limits).compactionCandidate,false);
});

const node=(n,t,parents=[])=>({...commit(n,t),parents:parents.map(p=>({sha:id(p)}))});
test('incremental append reuses full verified ancestry and historical subtrees, even beyond 100 commits',async()=>{
 const repo='r',objects=new Map(),count=220,oldTip=1000+count,newTip=oldTip+1,oldTree=2000+count,newTree=oldTree+1;
 const live=(n)=>({sha:id(2000+n),entries:[tree('pages',500),file('pages/static',501,80),file('new',3000+n,n)]});
 const rows=Array.from({length:count},(_,i)=>node(1000+count-i,2000+count-i,count-i>1?[1000+count-i-1]:[]));
 const data={};for(let page=1;page<=3;page++)data[`r/commits?sha=${id(oldTip)}&per_page=100&page=${page}`]=rows.slice((page-1)*100,page*100);
 for(let n=1;n<count;n++)data[`r/git/trees/${id(2000+n)}`]={sha:id(2000+n),truncated:false,tree:[tree('pages',500),file('new',3000+n,n)]};
 const original=mock(data),a=await scanHistory(original,repo,live(count),[['refs/heads/main',id(oldTip),'commit']],{objects});
 assert.equal(a.commits,count);assert.equal(a.reachableBlobBytes,80+count*(count+1)/2);assert.equal(original.calls.length,222);
 const append=mock({[`r/commits?sha=${id(newTip)}&per_page=100&page=1`]:[node(newTip,newTree,[oldTip]),...rows.slice(0,99)]});
 const b=await scanHistory(append,repo,live(count+1),[['refs/heads/main',id(newTip),'commit']],{objects});
 assert.equal(b.commits,count+1);assert.equal(b.reachableBlobBytes,a.reachableBlobBytes+count+1);assert.equal(b.historicalOnlyBytes,a.historicalOnlyBytes+count);assert.equal(append.calls.length,1);assert.ok(b.metadataCacheHits>=count);
 const repeat=mock({});const c=await scanHistory(repeat,repo,live(count+1),[['refs/heads/main',id(newTip),'commit']],{objects});assert.equal(c.commits,b.commits);assert.equal(c.reachableBlobBytes,b.reachableBlobBytes);assert.equal(repeat.calls.length,0);
});
test('cached unreachable commits are excluded after history rewrite; live tree remains exact',async()=>{
 const objects=new Map(),g=mock({...hist,['r/commits?sha='+id(10)+'&per_page=100&page=1']:[node(10,1,[11]),node(11,4)]});
 const a=await scanHistory(g,'r',root,[refs[0]],{objects});assert.equal(a.historicalOnlyBytes,90);
 const rewrite=mock({['r/commits?sha='+id(30)+'&per_page=100&page=1']:[node(30,1)]});const b=await scanHistory(rewrite,'r',root,[['refs/heads/main',id(30),'commit']],{objects});
 assert.equal(b.commits,1);assert.equal(b.reachableBlobBytes,80);assert.equal(b.historicalOnlyBytes,0);assert.equal(objects.get('r').graph.length,1);assert.equal(rewrite.calls.length,1);
});
test('merge and separate tag ancestry count all reachable commits without double counting',async()=>{
 const objects=new Map(),r=[['refs/heads/main',id(10),'commit'],['refs/tags/side',id(40),'tag']];
 const data={['r/git/tags/'+id(40)]:{object:{sha:id(14),type:'commit'}},['r/commits?sha='+id(10)+'&per_page=100&page=1']:[node(10,1,[11,12]),node(11,4,[13]),node(12,1,[13]),node(13,1)],['r/commits?sha='+id(14)+'&per_page=100&page=1']:[node(14,4,[13]),node(13,1)],['r/git/trees/'+id(4)]:{sha:id(4),truncated:false,tree:[file('old',6,90)]}};
 const a=await scanHistory(mock(data),'r',root,r,{objects});assert.equal(a.commits,5);assert.equal(a.tags,1);assert.equal(a.reachableBlobBytes,170);
 const unchanged=mock({});const b=await scanHistory(unchanged,'r',root,r,{objects});assert.equal(b.commits,5);assert.equal(b.reachableBlobBytes,170);assert.equal(unchanged.calls.length,0);
});
test('incomplete commit ancestry cannot report a completed audit',async()=>{
 const g=mock({['r/commits?sha='+id(10)+'&per_page=100&page=1']:[node(10,1,[11])]});await assert.rejects(()=>scanHistory(g,'r',root,[refs[0]]),/Incomplete commit ancestry/);
});

test('single-snapshot policy repairs obsolete blobs below capacity and multi-commit histories even without unique-byte growth',async()=>{
 const {historyBudget}=await import('../reusable/encrypt/git.mjs');
 const limits={volumeBytes:700,repoBytes:10000,volumeFiles:18000,width:3000,depth:50};
 const r={repo:'comic-vol-001',issues:[],reachableBlobBytes:620,historicalOnlyBytes:20,historicalOnlyBlobs:1,commits:3,liveBytes:600,files:10,refs:1,reportedBytes:400,missing:[],largeObjects:0,maxWidth:20,maxDepth:2};
 const first=historyBudget({...r},limits);assert.equal(first.compactionCandidate,true);assert.match(first.issues.join(' '),/Obsolete reachable blobs/);
 assert.equal(historyBudget({...r,historicalOnlyBytes:0,historicalOnlyBlobs:0},limits).compactionCandidate,true);
 const root=historyBudget({...first,commits:1,historicalOnlyBytes:0,historicalOnlyBlobs:0},limits);assert.equal(root.compactionCandidate,false);assert.equal(root.issues.length,0);
 assert.equal(historyBudget({...r,repo:'open-reader'},limits).compactionCandidate,false);
 assert.equal(historyBudget({...r,refs:2},limits).compactionCandidate,false);
 assert.equal(historyBudget({...r,liveBytes:701},limits).redistributionCandidate,true);
});

test('cached bad tree cannot enter repair: refresh only that repository with immutable root',async()=>{
 const repo='comic-vol-001',head={ref:'refs/heads/main',object:{sha:id(10),type:'commit'}},info={name:repo,private:true,owner:{login:'owner'},default_branch:'main',size:1};
 const g=mock({[repo]:info,[repo+'/git/matching-refs/heads/']:[head],[repo+'/git/matching-refs/tags/']:[],[repo+'/git/commits/'+id(10)]:{sha:id(10),tree:{sha:id(1)}},[repo+'/git/trees/'+id(1)+'?recursive=1']:{sha:id(1),truncated:false,tree:root.entries},[repo+'/commits?sha='+id(10)+'&per_page=100&page=1']:[node(10,1,[11]),node(11,1)]});const cache=new Map();const paths=new Set(['pages/a']);
 const a=await auditRepository(g,repo,paths,{history:true,cache});assert.equal(a.compactionCandidate,true);cache.get(repo).result.tree=id(10);
 const b=await auditRepository(g,repo,paths,{history:true,cache});assert.equal(b.tree,id(1));assert.equal(b.cached,undefined);assert.equal(b.commits,2);
});
test('resume skips only previously clean summaries for matching index; never certifies them as fresh',async()=>{
 const {previouslyCleanSummary}=await import('../reusable/encrypt/git.mjs');const repo='comic-vol-001',paths=new Set(['pages/a']);const fp=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([...paths])))).toString('hex');const prior={key:JSON.stringify(['main',[],fp]),result:{repo,issues:[],commits:1,reachableBlobBytes:20}};
 const r=await previouslyCleanSummary(repo,paths,prior);assert.equal(r.previouslyClean,true);assert.equal(r.repaired,false);
 assert.equal(await previouslyCleanSummary(repo,new Set(['different']),prior),null);assert.equal(await previouslyCleanSummary(repo,paths,{...prior,result:{...prior.result,issues:['Oversized']}}),null);assert.equal(await previouslyCleanSummary(repo,paths,null),null);
});
