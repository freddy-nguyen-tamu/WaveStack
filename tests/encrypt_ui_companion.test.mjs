import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {webcrypto} from 'node:crypto';
const src=readFileSync(new URL('../reusable/encrypt/app.mjs',import.meta.url),'utf8');
const code=src.slice(src.indexOf('const COMPANION_ID='),src.indexOf("$('#search').oninput=render"));
function fixture({installed=true,fail=false}={}){
 const slugs=['sample'],dirty=new Set(slugs),states=new Map(),sent=[],requests=[],logs=[],statuses=[],storage=new Map();let message,disconnect;
 const port={onMessage:{addListener(fn){message=fn;}},onDisconnect:{addListener(fn){disconnect=fn;}},disconnect(){},postMessage(m){sent.push(m);if(m.type==='start'){
  queueMicrotask(()=>{if(fail){message({type:'done',ok:false,error:'Host unavailable'});return;}
    message({type:'request',id:'r1',path:'/api/encrypt/config',data:null});});
 }else if(m.type==='reply'&&m.id==='r1'){
  queueMicrotask(()=>message({type:'request',id:'r2',path:'/api/encrypt/token',data:{slug:'sample',repo:'sample-vol-001',write:true}}));
 }else if(m.type==='reply'&&m.id==='r2'){
  queueMicrotask(()=>message({type:'request',id:'bad',path:'/api/admin/login',data:{slug:'sample'}}));
 }else if(m.type==='reply'&&m.id==='bad'){
  queueMicrotask(()=>message({type:'progress',repo:'sample-vol-001',stage:'Remote snapshot verified',total:3,processed:3,checkpoint:3}));
  queueMicrotask(()=>message({type:'request',id:'r3',path:'/api/encrypt/state',data:{slug:'sample',status:'verified',desired:true}}));
 }else if(m.type==='reply'&&m.id==='r3')queueMicrotask(()=>message({type:'done',ok:true}));}};
 const ctx={busy:false,stopped:false,comics:[{slug:'sample'}],owner:'testowner',dirty,desired:new Map([['sample',true]]),states,crypto:webcrypto,location:{origin:'https://open-reader.av-chatbot1.workers.dev'},currentWork:null,progress:{removeAttribute(){},hidden:true,value:0,max:0},$:()=>({hidden:false}),confirm:()=>true,localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)},nativeQuotaSnapshot:async()=>({}),nativeFileReceipts:async()=>[],mergeNativeGitCooldown:async()=>{},metadataCache:()=>({get:async()=>null}),verifyImportCatalog:async()=>{},site:async(path,data)=>{requests.push([path,data]);return {ok:true};},render(){},logActivity:s=>logs.push(s),status:(...s)=>statuses.push(s),beginWork:(repo,total)=>{ctx.currentWork={repo,total};},browserProgress(){},paintOverall(){},setTimeout,clearTimeout,navigator:{locks:{request:async(_,opts,fn)=>fn({})}},run:()=>{throw Error('Old REST Save must never run');},...(installed?{chrome:{runtime:{connect:(id,opts)=>{assert.equal(id,'lahgofpadmmgloeemobmikbohiohjbgd');assert.equal(opts.name,'encrypt-git-v1');return port;}}}}:{})};
 vm.createContext(ctx);vm.runInContext(code+'\nthis.clickSave=()=>start("save");',ctx);return {ctx,dirty,sent,requests,logs,statuses};
}
const x=fixture();await x.ctx.clickSave();assert.equal(x.dirty.size,0);assert.equal(x.ctx.progress.value,3);assert.equal(x.sent[0].type,'start');assert.equal(x.sent[0].job.authorized,true);assert.equal(x.sent[0].job.jobs[0].slug,'sample');assert.equal(x.sent.find(m=>m.id==='bad').ok,false);assert.deepEqual(x.requests.map(r=>r[0]),['/api/encrypt/config','/api/encrypt/token','/api/encrypt/state']);assert.equal(x.statuses.at(-1)[0],'All selected work verified.');
const y=fixture({fail:true});await y.ctx.clickSave();assert.equal(y.dirty.size,1);assert.equal(y.statuses.at(-1)[0],'Save paused or failed.');
const z=fixture({installed:false});await assert.rejects(z.ctx.clickSave(),/Install\/enable/);assert.equal(z.dirty.size,1);
console.log('PASS UI Save uses native port, no downloaded jobs, authorized RPC allowlist, progress, dirty-state recovery and no REST fallback');
