import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {webcrypto} from 'node:crypto';
const src=readFileSync(new URL('../reusable/encrypt/app.mjs',import.meta.url),'utf8');
const code=src.slice(src.indexOf('const COMPANION_ID='),src.indexOf("$('#search').oninput=render"));
async function fixture(stop=false){
 let listener;const replies=[],requests=[],logs=[],statuses=[],dirty=new Set(['sample','other']);
 const msg=m=>queueMicrotask(()=>listener({type:'request',data:null,...m}));
 const plan=(id,slug)=>msg({id,operation:'plan',slug,write:true,offset:0});
 const consent=(id,slug,count)=>msg({id,operation:'shared-consent',slug,count});
 const token=(id,slug)=>msg({id,path:'/api/encrypt/token',data:{slug,repo:'open-reader',write:true}});
 const done=ok=>queueMicrotask(()=>listener({type:'done',ok,error:ok?undefined:'Stopped'}));
 const port={onMessage:{addListener(fn){listener=fn;}},onDisconnect:{addListener(){}},disconnect(){},postMessage(m){
 if(m.type==='start'){assert.equal(m.job.authorized,true);assert.deepEqual(Array.from(m.job.jobs,x=>x.slug),['sample','other']);plan('plan1','sample');return;}
 if(m.type!=='reply')return;replies.push(m);
 switch(m.id){
 case 'plan1': token('early','sample');break;
 case 'early': consent('wrong','sample',2);break;
 case 'wrong': consent('foreign','unselected',1);break;
 case 'foreign': if(stop)ctx.stopped=true;consent('scope1','sample',1);break;
 case 'scope1': msg({id:'capacity1',operation:'capacity',repo:'open-reader'});break;
 case 'capacity1': token('token1','sample');break;
 case 'token1': if(stop){done(false);break;}msg({id:'state1',path:'/api/encrypt/state',data:{slug:'sample',desired:true,status:'verified'}});break;
 case 'state1': plan('plan2','other');break;
 case 'plan2': token('stale','sample');break;
 case 'stale': token('early2','other');break;
 case 'early2': consent('scope2','other',1);break;
 case 'scope2': token('token2','other');break;
 case 'token2': msg({id:'state2',path:'/api/encrypt/state',data:{slug:'other',desired:true,status:'verified'}});break;
 case 'state2': done(true);break;
 }
 }};
 const ctx={busy:false,stopped:false,comics:[{slug:'sample',title:'Sample'},{slug:'other',title:'Other'},{slug:'unselected',title:'Unselected'}],owner:'testowner',dirty,desired:new Map([['sample',true],['other',true]]),states:new Map(),crypto:webcrypto,location:{origin:'https://open-reader.av-chatbot1.workers.dev'},currentWork:null,progress:{removeAttribute(){},hidden:true,value:0,max:0},$:()=>({hidden:false}),confirm(){throw Error('Modal confirm must never run during Save');},alert(){throw Error('Modal alert must never run during Save');},prompt(){throw Error('Modal prompt must never run during Save');},localStorage:{getItem:()=>null,setItem(){}},nativeQuotaSnapshot:async()=>({}),metadataCache:()=>({get:async()=>null}),plan:async c=>[{repo:'open-reader',path:`overrides/${c.slug}/1/1.png`,sha:'a'.repeat(64)}],te:new TextEncoder(),digest:async b=>Buffer.from(await webcrypto.subtle.digest('SHA-256',b)).toString('hex'),site:async(path,data)=>{requests.push([path,data]);return {ok:true};},render(){},logActivity:s=>logs.push(s),status:(...v)=>statuses.push(v),setTimeout,clearTimeout,navigator:{locks:{request:async(_,opts,fn)=>fn({})}},chrome:{runtime:{connect:()=>port}}};
 vm.createContext(ctx);vm.runInContext(code+'\nthis.clickSave=()=>start("save");',ctx);await ctx.clickSave();
 const by=Object.fromEntries(replies.map(r=>[r.id,r]));
 for(const id of ['early','wrong','foreign'])assert.equal(by[id].ok,false,id);
 assert.equal(by.scope1.ok,!stop);assert.equal(by.capacity1.ok,!stop);assert.equal(by.token1.ok,!stop);
 if(!stop){assert.equal(by.scope1.result.authorized,true);assert.equal(by.stale.ok,false);assert.equal(by.early2.ok,false);assert.equal(by.scope2.result.authorized,true);assert.equal(by.token2.ok,true);assert.equal(dirty.size,0);assert.equal(statuses.at(-1)[0],'All selected work verified.');assert.equal(logs.filter(s=>s.includes('Save authorized')).length,2);}
 else{assert.equal(dirty.size,2);assert.equal(statuses.at(-1)[0],'Save paused or failed.');}
 assert.equal(requests.filter(x=>x[0]==='/api/encrypt/token').length,stop?0:2);
}
await fixture();await fixture(true);
assert.doesNotMatch(code,/\b(?:confirm|alert|prompt)\s*\(/);
console.log('PASS unattended multi-comic Save, scope mismatch rejection, stale approval rejection, stop safety, no modal dialogs');
