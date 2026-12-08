'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),crypto=require('node:crypto');
const src=fs.readFileSync(path.join(__dirname,'../reusable/browser_bridge_extension/background.js'),'utf8');
const url='https://reader.example.test/chapter/1/',token='a'.repeat(32),digest='test',cdn='https://images.example.test/a.png';
const items=[{key:'1',order:1,url:url+'#reader-page-1',filename:'0001.png',selector:'img[data-index="1"]'}];
const tab={id:7,url,status:'complete'};let canon=url,fetchCount=0,canvasCount=0,blobExpired=false,tainted=false,changed=false,scrolls=0,missingPhase=null,lookupError=false,slotAbsent=false,slotDuplicate=false,duplicateKind='distinct';
const im={tagName:'IMG',complete:true,naturalWidth:10,naturalHeight:20,currentSrc:'blob:https://reader.example.test/temporary',closest:()=>null,scrollIntoView:()=>{scrolls++;tab.url=url+'2/';},getBoundingClientRect:()=>({width:10,height:20})};
const duplicate={...im};
const imageBlob=new Blob([new Uint8Array([137,80,78,71])],{type:'image/png'});
const document={querySelector:()=>({href:canon}),querySelectorAll:()=>{if(lookupError)throw Error('fixture lookup error');return [{querySelectorAll:()=>slotAbsent?[]:slotDuplicate?[im,Object.assign(duplicate,im,{currentSrc:duplicateKind==='same'?im.currentSrc:im.currentSrc+'-other',hidden:duplicateKind==='hidden',complete:duplicateKind!=='unloaded',differentPixels:duplicateKind==='distinct'})]:[im]}];},createElement:()=>({getContext:()=>{let drawn;return {drawImage:e=>{drawn=e;canvasCount++;},getImageData:()=>{if(tainted){const e=new Error('tainted');e.name='SecurityError';throw e;}return {data:new Uint8Array([drawn?.differentPixels?2:1])};}};},toBlob(cb){if(tainted){const e=new Error('tainted');e.name='SecurityError';throw e;}cb(imageBlob);}})};
let networkEvent,resourceMode='none',resourceCalls=[],resourceURL='https://rotating.example.net/image.png';
const chrome={debugger:{attach(t,v,cb){cb();},onEvent:{addListener(fn){networkEvent=fn;}},sendCommand(t,method,params,cb){resourceCalls.push({method,params});if(method==='Page.getResourceTree')cb({frameTree:{frame:{id:'top',loaderId:'doc'},resources:resourceMode==='tree'?[{type:'Image',url:resourceURL}]:[],childFrames:resourceMode==='child'?[{frame:{id:'other',loaderId:'childdoc'},resources:[{type:'Image',url:resourceURL}]}]:[]}});else if(method==='Page.getResourceContent')cb({base64Encoded:true,content:'iVBORw=='});else if(method==='Network.getResponseBody')cb({base64Encoded:true,body:'iVBORw=='});else cb({});}},runtime:{id:'test',lastError:null,getManifest:()=>({host_permissions:['https://reader.example.test/*','https://images.example.test/*'],content_scripts:[{matches:['https://reader.example.test/*']}]}),onStartup:{addListener(){}},onInstalled:{addListener(){}},onMessage:{addListener(){}}},tabs:{get(_id,cb){cb(tab);}},storage:{local:{get(k,cb){cb({});},set(d,cb){cb();}}},alarms:{create(){},onAlarm:{addListener(){}}},scripting:{executeScript:async ({files,func,args})=>{if(func?.toString().includes('timeOrigin:performance.timeOrigin'))return [{frameId:0,documentId:'active-doc',result:{url:tab.url,ready:tab.domReady||'interactive',timeOrigin:1,hasBody:true}}];if(files){box.__comicArchiverNativePlan={digest,plan:{url,items,total:items.length,loaded:1}};return [{}];}if(args?.[4]===missingPhase){missingPhase=null;return [{}];}return [{result:await func(...(args||[]))}];}}};
const box={chrome,URL,Map,Set,Promise,Date,JSON,Number,Math,Error,String,console,setTimeout,clearTimeout,Uint8Array,Blob,AbortSignal,crypto,document,location:{origin:'https://reader.example.test',href:url},getComputedStyle:e=>({display:'block',visibility:'visible',opacity:e.hidden?'0':'1'}),fetch:async()=>{fetchCount++;if(blobExpired)throw Error('revoked');return {ok:true,blob:async()=>imageBlob};},createImageBitmap:async()=>({width:10,height:20,close(){}}),btoa:s=>Buffer.from(s,'binary').toString('base64')};
vm.createContext(box);vm.runInContext(src.replace('setTimeout(()=>autoConnect(),200);','// unit test')+`\nstate={tabId:7};globalThis.exec=execute;globalThis.capture=(url,b64,loader='doc')=>capturedImages.set(url,{base64:b64,size:4,provenance:{epoch:imageMemoryEpoch,frameId:'top',loaderId:loader}});globalThis.deny=url=>imageNetworkStatus.set(url,{status:403});globalThis.clearStatus=()=>imageNetworkStatus.clear();globalThis.clearPlan=()=>{orderedDomPlan=null;scopedResourceDocument=null;};`,box);
(async()=>{const exec=(action,payload)=>box.exec({action,payload});assert.equal((await exec('script_capabilities',{})).orderedDom,true);
// Chrome can remain loading indefinitely even after the reader is mounted.
tab.status='loading';tab.domReady='loading';
await assert.rejects(exec('script_dom_plan',{url,digest,reader_selectors:['.reader']}),/unexpected managed document/);
tab.domReady='interactive';tab.pendingUrl=url+'pending';
await assert.rejects(exec('script_dom_plan',{url,digest,reader_selectors:['.reader']}),/unexpected managed document/);
delete tab.pendingUrl;
await exec('script_dom_plan',{url,digest,reader_selectors:['.reader']});const payload={url,token,item:items[0],position:true};
let r=await exec('script_dom_read',payload);assert.equal(r.via,'reader-blob-original');assert.equal(fetchCount,1);assert.equal(canvasCount,0);assert.equal(scrolls,1);assert.equal(tab.url,url+'2/');assert.equal(tab.status,'loading');tab.status='complete';
blobExpired=true;r=await exec('script_dom_read',{...payload,position:false});assert.equal(r.via,'reader-decoded-png');assert.equal(canvasCount,1);
tainted=true;r=await exec('script_dom_read',payload);assert.equal(r.state,'denied');assert.match(r.reason,/SecurityError/);tainted=false;
im.currentSrc=cdn;box.capture(cdn,'iVBORw==');let before=fetchCount;r=await exec('script_dom_read',payload);assert.equal(r.via,'reader-https-original');assert.equal(fetchCount,before);
box.deny(cdn);r=await exec('script_dom_read',payload);assert.equal(r.state,'denied');assert.equal(fetchCount,before);box.clearStatus();
box.capture(cdn,'iVBORw==','old');tainted=true;r=await exec('script_dom_read',payload);assert.equal(r.state,'denied');tainted=false;
im.currentSrc='https://unapproved.example.test/a.png';r=await exec('script_dom_read',payload);assert.equal(r.via,'reader-decoded-png');assert.equal(fetchCount,before);tainted=true;r=await exec('script_dom_read',payload);assert.equal(r.state,'denied');assert.match(r.reason,/SecurityError/);tainted=false;
for(const invalid of ['https://user:pass@unknown.example/a.png','https://unknown.example:444/a.png','http://unknown.example/a.png']) {im.currentSrc=invalid;r=await exec('script_dom_read',payload);assert.notEqual(r.state,'complete');}
// A rotating CDN is not a host grant. Only exact scoped DOM + top-frame
// browser resource proof can retrieve original bytes; no new fetch or download.
im.currentSrc=resourceURL;resourceMode='tree';resourceCalls=[];r=await exec('script_dom_read',payload);assert.equal(r.via,'reader-https-original');assert.equal(fetchCount,before);assert.ok(resourceCalls.some(c=>c.method==='Page.getResourceContent'&&c.params.url===resourceURL&&c.params.frameId==='top'));
resourceMode='child';resourceCalls=[];tainted=true;r=await exec('script_dom_read',payload);assert.equal(r.state,'denied');assert.ok(!resourceCalls.some(c=>c.method==='Page.getResourceContent'||c.method==='Network.getResponseBody'));tainted=false;
resourceMode='none';resourceCalls=[];const event=(method,params,tabId=7)=>networkEvent({tabId},method,params);
const observed=(id,frameId,loaderId,status=200,tabId=7)=>{event('Network.responseReceived',{type:'Image',response:{url:resourceURL,status},requestId:id,frameId,loaderId},tabId);event('Network.loadingFinished',{requestId:id},tabId);};
observed('unrelated-tab','top','doc',200,8);observed('other-frame','other','childdoc');observed('stale-document','top','old');assert.ok(!resourceCalls.some(c=>c.method==='Network.getResponseBody'));r=await exec('script_dom_read',payload);assert.equal(r.via,'reader-decoded-png');assert.ok(!resourceCalls.some(c=>c.method==='Network.getResponseBody'));
resourceCalls=[];observed('current-image','top','doc');assert.ok(!resourceCalls.some(c=>c.method==='Network.getResponseBody'));r=await exec('script_dom_read',payload);assert.equal(r.via,'reader-https-original');assert.ok(resourceCalls.some(c=>c.method==='Network.getResponseBody'&&c.params.requestId==='current-image'));assert.equal(fetchCount,before);
resourceCalls=[];observed('denied-image','top','doc',403);r=await exec('script_dom_read',payload);assert.equal(r.state,'denied');assert.match(r.reason,/HTTP 403/);assert.ok(!resourceCalls.some(c=>c.method==='Network.getResponseBody'));assert.equal(fetchCount,before);
// A decodable HTTP error illustration must not become a verified page.
observed('decoded-error','top','doc',404);r=await exec('script_dom_read',payload);assert.equal(r.state,'pending');assert.equal(r.serverEvidence.network.status,404);assert.equal(r.serverEvidence.dom.httpErrorBody,true);assert.equal(r.base64,undefined);
// A lazy data-URI placeholder cannot be archived instead of its declared HTTPS image.
const previousSrc=im.currentSrc,previousGet=im.getAttribute;
im.currentSrc='data:image/gif;base64,AA==';im.getAttribute=k=>k==='data-src'?resourceURL:null;
r=await exec('script_dom_read',payload);assert.equal(r.state,'pending');assert.equal(r.serverEvidence.network.status,404);assert.equal(r.base64,undefined);
im.currentSrc=previousSrc;im.getAttribute=previousGet;
// Only a broken exact IMG with a completed current-loader HTTP response can
// carry evidence. A stale loader or undecoded lazy image cannot authorize a gap.
const beforeBroken={w:im.naturalWidth,h:im.naturalHeight,src:im.currentSrc};
im.naturalWidth=im.naturalHeight=0;im.complete=true;im.currentSrc=resourceURL;
box.clearPlan();observed('early-missing','top','doc',410);await exec('script_dom_plan',{url,digest,reader_selectors:['.reader']});r=await exec('script_dom_read',payload);assert.equal(r.serverEvidence.network.status,410);
observed('missing-current','top','doc',404);r=await exec('script_dom_read',payload);assert.equal(r.state,'pending');assert.equal(r.serverEvidence.network.status,404);assert.equal(r.serverEvidence.url,resourceURL);assert.equal(r.base64,undefined);
im.complete=false;r=await exec('script_dom_read',payload);assert.equal(r.serverEvidence.network.status,404);
event('Network.requestWillBeSent',{type:'Image',request:{url:resourceURL},requestId:'fresh-retry',frameId:'top',loaderId:'doc'});r=await exec('script_dom_read',payload);assert.equal(r.serverEvidence,undefined);
event('Network.responseReceived',{type:'Image',response:{url:resourceURL,status:404},requestId:'fresh-retry',frameId:'top',loaderId:'doc'});r=await exec('script_dom_read',payload);assert.equal(r.serverEvidence,undefined);
event('Network.loadingFinished',{requestId:'fresh-retry'});r=await exec('script_dom_read',payload);assert.equal(r.serverEvidence.network.status,404);
event('Network.requestWillBeSent',{type:'Image',request:{url:resourceURL},requestId:'error-terminal',frameId:'top',loaderId:'doc'});event('Network.responseReceived',{type:'Image',response:{url:resourceURL,status:404},requestId:'error-terminal',frameId:'top',loaderId:'doc'});event('Network.loadingFailed',{requestId:'error-terminal',errorText:'net::ERR_HTTP_RESPONSE_CODE_FAILURE'});r=await exec('script_dom_read',payload);assert.equal(r.serverEvidence.network.status,404);

im.complete=true;observed('missing-limit','top','doc',429);r=await exec('script_dom_read',payload);assert.equal(r.state,'denied');assert.equal(r.status,429);
im.naturalWidth=beforeBroken.w;im.naturalHeight=beforeBroken.h;im.currentSrc=beforeBroken.src;
im.currentSrc='blob:https://elsewhere.example.test/a';r=await exec('script_dom_read',payload);assert.equal(r.state,'denied');
im.currentSrc='blob:https://reader.example.test/replaced';im.complete=false;r=await exec('script_dom_read',payload);assert.equal(r.state,'pending');im.complete=true;
// Chrome can omit InjectionResult.result for a page-side exception or
// transient execution failure. No data should be accepted for that receipt.
for(const phase of ['position','inspect','export']) {
  missingPhase=phase;r=await exec('script_dom_read',payload);
  assert.equal(r.state,'pending');assert.match(r.reason,new RegExp('missing '+phase+' receipt'));
  assert.equal(r.key,'1');assert.equal(r.base64,undefined);
  r=await exec('script_dom_read',payload);assert.equal(r.state,'complete');
}
lookupError=true;r=await exec('script_dom_read',payload);assert.equal(r.state,'unavailable');assert.match(r.reason,/locate: Error: fixture lookup error/);lookupError=false;
slotAbsent=true;r=await exec('script_dom_read',payload);assert.equal(r.state,'pending');assert.match(r.reason,/temporarily absent/);slotAbsent=false;
slotDuplicate=true;r=await exec('script_dom_read',payload);assert.equal(r.state,'pending');assert.match(r.reason,/different decoded pixels/);assert.match(r.reason,/"matches":2/);assert.match(r.reason,/"phase":"inspect"/);assert.equal(r.base64,undefined);
for(const kind of ['hidden','same','equivalent']) {duplicateKind=kind;r=await exec('script_dom_read',payload);assert.equal(r.state,'complete',kind);}
duplicateKind='equivalent';tainted=true;r=await exec('script_dom_read',payload);assert.equal(r.state,'denied');assert.match(r.reason,/SecurityError/);tainted=false;
duplicateKind='unloaded';r=await exec('script_dom_read',payload);assert.equal(r.state,'pending');assert.match(r.reason,/ambiguous/);
slotDuplicate=false;
// Regression: a known zero-layout placeholder is precisely the image whose
// normal lazy loader must be activated. Never require decoded pixels to scroll.
const normalRect=im.getBoundingClientRect, normalScroll=im.scrollIntoView;
const normalQuery=document.querySelectorAll;
const source=im.currentSrc;
const unloaded=()=>{im.complete=false;im.naturalWidth=0;im.naturalHeight=0;im.currentSrc='';im.getBoundingClientRect=()=>({width:0,height:0,top:6161.625,left:0});};
const loaded=()=>{im.complete=true;im.naturalWidth=10;im.naturalHeight=20;im.currentSrc=source;im.getBoundingClientRect=normalRect;};
let parentScrolls=0,zeroScrolls=0,nestedScrolls=0,documentScrolls=0;
const root={querySelectorAll:()=>[im],contains:e=>e===im};
document.querySelectorAll=()=>[root];
unloaded();
const wrapper={parentElement:root,getBoundingClientRect:()=>({width:720,height:80,top:6161}),scrollIntoView:()=>{parentScrolls++;loaded();}};
im.parentElement=wrapper;im.scrollIntoView=()=>{throw Error('zero-layout image should use wrapper');};
r=await exec('script_dom_read',payload);assert.equal(r.state,'complete');assert.equal(parentScrolls,1);
unloaded();im.parentElement=root;im.scrollIntoView=()=>{zeroScrolls++;loaded();};
r=await exec('script_dom_read',payload);assert.equal(r.state,'complete');assert.equal(zeroScrolls,1);
// A real scroll range can activate the reader even if both the slot and its
// wrapper currently have zero layout. A positioning receipt alone is not data.
unloaded();im.getBoundingClientRect=()=>({width:0,height:0,top:0,left:0});
im.scrollIntoView=()=>{throw Error('no anchor');};
const style=box.getComputedStyle;box.getComputedStyle=e=>({...style(e),overflowY:e.overflowY||'visible'});
Object.assign(root,{overflowY:'auto',clientHeight:500,scrollHeight:5000,scrollTop:0,scrollTo:({top})=>{nestedScrolls++;root.scrollTop=top;}});
r=await exec('script_dom_read',payload);assert.equal(r.state,'pending');assert.match(r.reason,/position=nested-reader-step/);assert.equal(r.base64,undefined);assert.equal(nestedScrolls,1);assert.equal(root.scrollTop,400);
root.scrollTo=({top})=>{nestedScrolls++;root.scrollTop=top;loaded();};
r=await exec('script_dom_read',payload);assert.equal(r.state,'complete');assert.equal(nestedScrolls,2);
// Document scrolling is the last fallback when no nested reader scrolls.
unloaded();im.getBoundingClientRect=()=>({width:0,height:0,top:0,left:0});root.overflowY='visible';
document.scrollingElement={clientHeight:600,scrollHeight:3000,scrollTop:0,scrollTo:({top})=>{documentScrolls++;assert.equal(top,480);loaded();}};
r=await exec('script_dom_read',payload);assert.equal(r.state,'complete');assert.equal(documentScrolls,1);
// Hidden or unloaded content must never be accepted merely because it was positioned.
unloaded();im.parentElement=wrapper;wrapper.scrollIntoView=()=>{parentScrolls++;};
r=await exec('script_dom_read',payload);assert.equal(r.state,'pending');assert.equal(r.base64,undefined);assert.match(r.reason,/position=slot-ancestor/);
loaded();im.parentElement=undefined;im.scrollIntoView=normalScroll;document.querySelectorAll=normalQuery;delete document.scrollingElement;box.getComputedStyle=style;
r=await exec('script_dom_read',payload);assert.equal(r.state,'complete');
im.tagName='DIV';r=await exec('script_dom_read',payload);assert.equal(r.state,'unavailable');assert.match(r.reason,/"tag":"DIV"/);im.tagName='IMG';
im.closest=()=>({});r=await exec('script_dom_read',payload);assert.equal(r.state,'unavailable');assert.match(r.reason,/"invalidAncestor":true/);im.closest=()=>null;
await assert.rejects(exec('script_dom_read',{...payload,item:{...items[0],selector:'img'}}),/differs/);
// Virtualized readers declare a wrapper even before the exact IMG is mounted.
items[0].selector=':scope > div[data-index="1"] > img[data-index="1"]';
await exec('script_dom_plan',{url,digest,reader_selectors:['.reader']});
let mounted=false,wrapperPositions=0;
const anchor={tagName:'DIV',isConnected:true,closest:()=>null,scrollIntoView:()=>{wrapperPositions++;mounted=true;}};
const originalQuery=document.querySelectorAll;
document.querySelectorAll=()=>[{querySelectorAll:sel=>sel===items[0].selector?(mounted?[im]:[]):sel===':scope > div[data-index="1"]'?[anchor]:[]}];
r=await exec('script_dom_read',{...payload,item:items[0]});assert.equal(r.state,'complete');assert.equal(wrapperPositions,1);
mounted=false;anchor.scrollIntoView=()=>{wrapperPositions++;};
r=await exec('script_dom_read',{...payload,item:items[0]});assert.equal(r.state,'pending');assert.match(r.reason,/unmounted-slot-wrapper/);assert.equal(r.base64,undefined);
document.querySelectorAll=originalQuery;

canon='https://reader.example.test/chapter/2/';await assert.rejects(exec('script_dom_read',payload),/document replaced/);
// Complete large catalogs must not be rejected by an arbitrary slot cap.
canon=url;tab.url=url;tab.status='complete';
items.splice(0,items.length,...Array.from({length:2501},(_,i)=>({key:String(i+1),order:i+1,url:url+'#reader-page-'+(i+1),filename:String(i+1).padStart(4,'0')+'.png',selector:'img[data-index=\"'+(i+1)+'\"]'})));
assert.equal((await exec('script_dom_plan',{url,digest,reader_selectors:['.reader']})).total,2501);
items[2500].selector=items[0].selector;
await assert.rejects(exec('script_dom_plan',{url,digest,reader_selectors:['.reader']}),/invalid native slot/);
console.log('PASS 2501-slot ordered catalog; duplicate selector still rejected');
console.log('PASS original blob, revoked blob PNG, tainted canvas, loaded HTTPS, denial, host scope, pending load, route changes, wrong slot and document');})().catch(e=>{console.error(e);process.exitCode=1});
