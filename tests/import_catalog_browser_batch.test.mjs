import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const slug='import-'+'a'.repeat(32),repo=slug+'-vol-996';
const sources=Array.from({length:26},(_,i)=>i.toString(16).padStart(64,'0'));
function handler({split=false,healthy=false}={}){
 const calls=[];let failed=false;
 const invoke=async body=>{calls.push(body);if(body.mode==='list')return {repos:[repo]};if(body.mode==='scan')return {missing:healthy?[]:sources};assert.equal(body.mode,'repair-batch');assert.ok(body.sources.length<=4);if(split&&!failed){failed=true;const e=Error('resource');e.status=413;throw e;}return {results:body.sources.map(source=>({state:'repaired',source,from:repo,repo,pages:1}))};};
 return {calls,invoke};
}
const encrypt=fs.readFileSync(new URL('../reusable/encrypt/app.mjs',import.meta.url),'utf8');
const fn=encrypt.slice(encrypt.indexOf('async function verifyImportCatalog('),encrypt.indexOf('async function plan('));
assert.ok(fn.startsWith('async function verifyImportCatalog'));
for(const opts of [{},{split:true},{healthy:true}]){
 const {calls,invoke}=handler(opts),changes=[];
 const ctx=vm.createContext({stopped:false,limited:fn=>fn(),quotaFetch:async(_url,request)=>{try{return Response.json(await invoke(JSON.parse(request.body)));}catch(e){return Response.json({error:e.message},{status:e.status});}},status:()=>{},logActivity:()=>{},addChange:x=>changes.push(x)});
 const check=vm.runInContext(fn+'\nverifyImportCatalog',ctx);
 await check({slug:'native-comic'});assert.equal(calls.length,0);
 await check({slug});assert.equal(changes.length,opts.healthy?0:26);
 assert.equal(calls.filter(x=>x.mode==='repair-batch').length,opts.healthy?0:opts.split?14:7);
}
const manual=fs.readFileSync(new URL('../reusable/manual_import_browser.js',import.meta.url),'utf8');
const start=manual.indexOf('async function checkStorage(');const end=manual.indexOf('\n',start);
const checkFn=manual.slice(start,end);assert.ok(checkFn.endsWith('}'));
for(const opts of [{},{split:true},{healthy:true}]){
 const {calls,invoke}=handler(opts),messages=[];
 const ctx=vm.createContext({busy:false,endpoint:'/api/manual-comics',setBusy:()=>{},api:async(_p,_m,b)=>invoke(b),notice:(...x)=>messages.push(x),progress:()=>{}});
 const check=vm.runInContext(checkFn+'\ncheckStorage',ctx);await check({slug});
 assert.equal(messages.at(-1)[1],'success');assert.match(messages.at(-1)[0],new RegExp(`${opts.healthy?0:26} page location`));
 assert.equal(calls.filter(x=>x.mode==='repair-batch').length,opts.healthy?0:opts.split?14:7);
}
console.log('PASS both browser callers: 7 batches for 26 objects, no repairs for healthy catalogs, smaller batches on 413, native comics bypass import recovery');
