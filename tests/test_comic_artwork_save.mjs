import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const original=fs.readFileSync(new URL('../reusable/comic_landing.js',import.meta.url),'utf8');
// Run the real UI script, substituting only the browser-absolute module URL.
const moduleURL='data:text/javascript,'+encodeURIComponent('export const quotaFetch=(...args)=>globalThis.__coverFetch(...args);');
const source=original.replace("'/manual-direct-upload.js'",JSON.stringify(moduleURL));
function element(){return {hidden:false,disabled:false,value:'',files:[],open:false,textContent:'',listeners:{},setAttribute(){},removeAttribute(){},append(){},after(){},replaceChildren(){},addEventListener(n,f){this.listeners[n]=f;},showModal(){this.open=true},close(){this.open=false;this.listeners.close?.()},getContext(){return {fillRect(){},drawImage(){}}},toBlob(fn){fn(new Blob(['jpeg'],{type:'image/jpeg'}))}};}
async function fixture({queue,reply=()=>Response.json({ok:true,revision:'r'})}={}){
 const els=new Map(),get=k=>{if(!els.has(k))els.set(k,element());return els.get(k);};
 const calls=[];globalThis.__coverFetch=async(...args)=>{calls.push(args);return reply()};
 const context={window:{ORSave:queue,addEventListener(){}},document:{documentElement:{},querySelector:get,createElement:element},location:{pathname:'/comics/import-'+'a'.repeat(32)+'/overview/'},localStorage:{getItem(){return '{}'}},URL,Blob,createImageBitmap:async()=>({width:20,height:30,close(){}}),fetch:async()=>Response.json({chapters:[{id:'1'}]}),Date,console};
 new vm.Script(source,{importModuleDynamically:vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER}).runInNewContext(context);
 get('#edit-artwork').onclick();get('#artwork-file').files=[new Blob(['image'],{type:'image/png'})];await get('#artwork-file').onchange();assert.equal(get('#artwork-save').disabled,false);await get('#artwork-save').onclick();return {get,calls};
}
let f=await fixture();assert.equal(f.calls.length,1);assert.equal(f.calls[0][1].method,'PUT');assert.equal(f.calls[0][1].body.type,'image/jpeg');assert.equal(f.get('#artwork-dialog').open,false);
f=await fixture({reply:()=>Response.json({error:'Quota exhausted'},{status:429})});assert.equal(f.get('#artwork-dialog').open,true);assert.match(f.get('#artwork-status').textContent,/Quota exhausted/);assert.equal(f.get('#artwork-save').disabled,false);
let jobs=[];f=await fixture({queue:{pending:()=>false,subscribe(){},async ensureReady(){},async enqueue(j){jobs.push(j)}}});assert.equal(jobs.length,1);assert.equal(f.calls.length,0);assert.equal(f.get('#artwork-dialog').open,false);
f=await fixture({queue:{pending:()=>false,subscribe(){},async ensureReady(){throw Error('no worker')},async enqueue(){throw Error('must not enqueue')}}});assert.equal(f.calls.length,1);
f=await fixture({queue:{pending:()=>false,subscribe(){},async ensureReady(){},async enqueue(){throw Error('ACK lost')}}});assert.equal(f.calls.length,0);assert.equal(f.get('#artwork-dialog').open,true);assert.match(f.get('#artwork-status').textContent,/ACK lost/);
console.log('PASS: missing queue, API failure, normal queue, worker startup failure, uncertain queue acknowledgement');
