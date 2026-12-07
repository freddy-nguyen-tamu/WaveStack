import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const source=readFileSync(new URL('../reusable/encrypt/app.mjs',import.meta.url),'utf8');
const html=readFileSync(new URL('../reusable/encrypt/index.html',import.meta.url),'utf8');
assert(!/127\.0\.0\.1|maintenanceCode|maintenance-open|maintenance-dialog|\bprompt\s*\(/.test(source+html));
assert(source.includes('write:mode===\'save\''));
const runCode=source.slice(source.indexOf('async function run(mode)'),source.indexOf('async function start(mode)'));
function fixture(){
 const reports=[];const repo='comic-vol-001',c={slug:'comic',title:'Comic'};
 const context={busy:false,stopped:false,owner:'owner',comics:[c],dirty:new Set(),desired:new Map(),activityLast:new Map(),currentWork:null,paintOverall(){},paintWork(){},progress:{removeAttribute(){}},$:()=>({hidden:true}),render(){},status(){},logActivity(){},showAudit:(...x)=>reports.push(x),plan:async()=>[{repo,path:'page.png'}],metadataCache:()=>({get:async()=>null,set:async()=>{}}),localStorage:{getItem:()=>null},previouslyCleanSummary:async()=>null,GitArchive:class{clearCredentials(){}},auditRepository:async()=>({repo,issues:['old history'],compactionCandidate:true}),auditReadWaves:async(items,fn,options)=>{const out=[];for(const item of items){options.onStart(item,0);const result=await fn(item);const entry={item,result};options.onSettled(item,entry);out.push(entry);}return out;},setInterval:()=>1,clearInterval(){},setTimeout,Date,URL};
 vm.createContext(context);vm.runInContext(runCode+'\nthis.execute=run;',context);return {context,reports};
}
for(const mode of ['audit','resume']){const f=fixture();await f.context.execute(mode);assert.equal(f.reports.length,1);assert.equal(f.reports[0][1].length,0);assert.equal(f.reports[0][0][0].issues[0],'old history');}
console.log('PASS: no terminal/pairing UI, read-only audit and resume, existing GitHub App authorization');
