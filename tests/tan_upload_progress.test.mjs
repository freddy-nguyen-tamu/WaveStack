import assert from 'node:assert/strict';
import {mkdtemp,cp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),dir=await mkdtemp(join(tmpdir(),'tan-progress-'));
const events=[];class Elem{constructor(tag){this.tag=tag;this.listeners={};this.children=[];this.hidden=false;this.disabled=false;this.classList={toggle(){},add(){}};}append(...x){this.children.push(...x)}replaceChildren(...x){this.children=x}addEventListener(n,f){this.listeners[n]=f}removeAttribute(n){delete this[n]}showModal(){this.open=true}close(){this.open=false}click(){this.clicks=(this.clicks||0)+1;return this.onclick?.()}set value(v){this._value=v;if(this.tag==='upload-progress')events.push(v)}get value(){return this._value} }
const ids=new Map(),$=id=>{if(!ids.has(id))ids.set(id,new Elem(id));return ids.get(id)};
const wait=async(fn)=>{for(let n=0;n<500;n++){if(fn())return;await new Promise(r=>setTimeout(r,10))}throw Error('Timeout '+$('upload-status').textContent)};
try{
 await cp(new URL('../reusable/tan/',import.meta.url),join(dir,'tan'),{recursive:true});
 const f=join(dir,'tan','browser-upload.mjs');await writeFile(f,(await readFile(f,'utf8')).replace("'/manual-direct-upload.js'","'../manual.mjs'"));
 await writeFile(join(dir,'manual.mjs'),`export const limited=async fn=>fn(),timedFetch=async()=>new Response('{}'),resourceError=()=>false;`);
 globalThis.window=globalThis;globalThis.addEventListener=()=>{};globalThis.document={getElementById:$,createElement:n=>new Elem(n),head:{append:s=>s.onload()}};globalThis.JSZip=require('../reusable/tan/vendor/jszip.min.js');
 const {initUpload,Publisher}=await import(pathToFileURL(f));const {Scanner}=await import(pathToFileURL(join(dir,'tan','browser-scan.mjs')));
 const u=initUpload({onDone:async()=>{}});u.open();$('choose-folder').click();assert.equal($('folder-input').clicks,1);
 const file=new File(['hello'],'one.txt');Object.defineProperty(file,'webkitRelativePath',{value:'DriveFiles/docs/one.txt'});$('folder-input').listeners.change({target:{files:[file],value:'x'}});assert.equal($('upload-activity').hidden,false);assert.equal($('close-upload').disabled,true);await wait(()=>$('upload-status').textContent.includes('1 files · 2 folders ready for review')&&$('upload-activity').hidden);assert.ok(events.includes(1));assert.equal($('upload-review').hidden,false);
 // Alternate directory picker: spinner visible BEFORE enumeration completes.
 let release;globalThis.showDirectoryPicker=async()=>({name:'Empty',async *values(){await new Promise(r=>release=r);}});const pending=$('choose-folder-fallback').click();await wait(()=>!!release);assert.equal($('upload-activity').hidden,false);assert.match($('upload-status').textContent,/Discovering folder contents/);release();await pending;assert.match($('upload-status').textContent,/0 files · 1 folders ready/);
 globalThis.showDirectoryPicker=async()=>({name:'Bad',async *values(){yield {kind:'file',name:'bad.txt',getFile:async()=>{throw new DOMException('Permission revoked','AbortError')}}}});await $('choose-folder-fallback').click();assert.match($('upload-status').textContent,/Scan stopped: Permission revoked/);assert.equal($('upload-activity').hidden,true);
 globalThis.showDirectoryPicker=async()=>{throw new DOMException('Cancelled','AbortError')};await $('choose-folder-fallback').click();assert.match($('upload-status').textContent,/cancelled or blocked/);
 // Actual packing and publication control flow with a simulated GitHub store.
 const scan=new Scanner();await scan.scan([{path:['x.txt'],blob:new Blob([new Uint8Array(600*1024)])}]);const progress=[];const publisher=new Publisher(scan,()=>{},(...args)=>progress.push(args));publisher.verified=async(volume,b)=>{if(b.length>310*1024)throw Object.assign(Error('size'),{packTooLarge:true});publisher.repoByVolume.set(volume,'repo');};publisher.object=async()=> 'a'.repeat(64);publisher.site=async()=>({});await publisher.run([],'test');const orig=progress.filter(x=>x[0]==='Uploading and verifying originals');assert.deepEqual(orig.map(x=>x[1]),[0,300*1024,600*1024]);assert.ok(progress.some(x=>x[0]==='Generating local previews'&&x[1]===1));assert.ok(progress.some(x=>x[0]==='Publishing verified metadata'));await scan.cleanup();console.log('PASS native input and review, delayed folder discovery, visible errors, cancellation, verified-byte progress with adaptive split, preview progress');
}finally{await rm(dir,{recursive:true,force:true})}
