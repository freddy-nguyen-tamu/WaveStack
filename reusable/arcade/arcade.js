

'use strict';
const $=id=>document.getElementById(id), api='/api/arcade/', MAX=16*1024*1024;
let checkpointKind='', fullCheckpoint=false;
let profile='', active=null, capture=null, ready=false, etag=null, localKey='', lastHash='', blocked=false, running=null, draft=null, timer=null, lastCloud=0;
const hex=b=>Array.from(b,x=>x.toString(16).padStart(2,'0')).join('');
const digest=async b=>hex(new Uint8Array(await crypto.subtle.digest('SHA-256',b)));
const status=(s,bad=false)=>{$('status').textContent=s;$('status').dataset.error=String(bad);};
const req=(url,opts={})=>fetch(api+url,{...opts,credentials:'same-origin',cache:'no-store',headers:{...(profile?{'X-Arcade-Profile':profile}:{}),...opts.headers}});
async function expect(r){if(!r.ok){let error;try{error=(await r.json()).error;}catch{}throw Error(error||`HTTP ${r.status}`);}return r;}
let database;
function db(){return database??=new Promise((resolve,reject)=>{const r=indexedDB.open('open-reader-arcade-v1',1);r.onupgradeneeded=()=>r.result.createObjectStore('drafts');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});}
async function local(mode,value){const d=await db();return new Promise((resolve,reject)=>{const tx=d.transaction('drafts',mode==='get'?'readonly':'readwrite'),store=tx.objectStore('drafts');const r=mode==='get'?store.get(localKey):mode==='put'?store.put(value,localKey):store.delete(localKey);tx.oncomplete=()=>resolve(r.result);tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);});}
async function setDraft(value){draft=value;try{await local('put',value);}catch{status('Local storage unavailable; attempting cloud save.',true);}}
function script(src){return new Promise((resolve,reject)=>{const s=document.createElement('script');s.src=src;s.onload=resolve;s.onerror=()=>reject(Error('Emulator runtime could not load'));document.head.append(s);});}
const route=g=>g.imported?`/games/${g.id}/`:`/arcade/${g.id}/`;
// OPEN_READER_GAME_UX_V7
let libraryRefresh=0;
const catalogURL='/api/arcade/cloud/catalog';
function showLibrary(games){$('library').hidden=false;const grid=$('games'),cards=new Map();grid.replaceChildren();for(const game of games){const c=GameCloud.gameCard(game,route(game));cards.set(game.id,c);grid.append(c.card);}GameCloud.loadCovers(cards);status('Cloud saves connected.');}
async function refreshGameLibrary(){const seq=++libraryRefresh;const data=await (await expect(await fetch(catalogURL,{cache:'no-store'}))).json();if(data.cloudCatalogError)throw Error(data.cloudCatalogError);if(seq!==libraryRefresh)return;GameStatic.setCatalog(data);showLibrary(data.games);return data;}
window.addEventListener('or-game-library-refresh',()=>refreshGameLibrary().catch(e=>status('Library refresh failed: '+e.message,true)));
const savePath=()=>`save/${active.id}/${active.version}`;
const romPath=f=>`${location.origin}${api}rom/${active.id}/${active.version}/${f.name}`;
// Fetch immutable authenticated Cloudflare parts with bounded parallelism.
// Reuse the existing verified local cache keys from v4.
async function loadDisc(game){
 const d=game.disc,files=game.files;
 if(!d||!Array.isArray(d.parts)||!d.parts.length||d.parts.length>100||!Number.isSafeInteger(d.size)||d.size<=0||d.size>700*1024*1024||!/^[a-z0-9-]+\.chd$/.test(d.name))throw Error('Invalid disc catalog');
 const parts=d.parts.map((name,i)=>{const f=files.find(x=>x.name===name);if(name!==`disc-${String(i).padStart(4,'0')}.part`||!f||!Number.isSafeInteger(f.size)||f.size<=0||f.size>8*1024*1024||!/^[a-f0-9]{64}$/.test(f.sha))throw Error('Invalid disc part '+name);return f;});
 if(parts.reduce((n,f)=>n+f.size,0)!==d.size)throw Error('Disc size mismatch');
 let cache=null;try{cache=await caches.open('open-reader-arcade-disc-v1-'+profile);}catch{}
 let received=0,cursor=0,failed=null;const chunks=new Array(parts.length),controller=new AbortController();
 async function fetchPart(f){
  const key=romPath(f)+'?verified='+f.sha;
  const url=`/arcade-disc/${f.sha}/${f.name}`;let bytes=null;
  if(cache)try{const hit=await cache.match(key);if(hit){const b=new Uint8Array(await hit.arrayBuffer());if(b.length===f.size&&await digest(b)===f.sha)bytes=b;else await cache.delete(key);}}catch{}
  if(!bytes){let error;for(let attempt=0;attempt<5;attempt++){
   try{
    if(controller.signal.aborted)throw Object.assign(Error('Disc loading cancelled'),{fatal:true});
    const r=await fetch(url,{credentials:'same-origin',cache:'no-store',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(90000)])});
    if(!r.ok){let detail='';try{detail=(await r.json()).error||'';}catch{}const ray=r.headers.get('cf-ray');throw Object.assign(Error(`${f.name}: Cloudflare HTTP ${r.status}${detail?' — '+detail:''}${ray?' (Ray '+ray+')':''}`),{fatal:[401,403,404].includes(r.status)});}
    if(r.headers.get('X-Arcade-Storage')!=='cloudflare-static-assets')throw Object.assign(Error('Disc route is not running Arcade Cloudflare v5. Redeploy and refresh.'),{fatal:true});
    const b=new Uint8Array(await r.arrayBuffer());if(b.length!==f.size||await digest(b)!==f.sha)throw Error(f.name+': disc part integrity mismatch');bytes=b;break;
   }catch(e){error=e;if(e.fatal||controller.signal.aborted)throw e;if(attempt<4)await new Promise(r=>setTimeout(r,Math.min(12000,1000*2**attempt)));}
  }if(!bytes)throw error;if(cache)try{await cache.put(key,new Response(bytes,{headers:{'Content-Type':'application/octet-stream'}}));}catch{}}
  return bytes;
 }
 async function worker(){while(!failed&&cursor<parts.length){const i=cursor++;try{const b=await fetchPart(parts[i]);chunks[i]=b;received+=b.length;if(!failed)status(`Loading disc from Cloudflare: ${Math.round(received/d.size*100)}% (${Math.round(received/1048576)} / ${Math.round(d.size/1048576)} MiB)`);}catch(e){if(!failed){failed=e;controller.abort();}return;}}}
 await Promise.all(Array.from({length:Math.min(4,parts.length)},worker));if(failed)throw failed;
 const file=new File(chunks,`${profile}-${game.version.slice(0,16)}-${d.name}`,{type:'application/octet-stream'});
 if(file.size!==d.size)throw Error('Disc reconstruction failed');return file;
}

// Compress in the browser, not the Free Worker; local drafts remain raw emulator bytes.
// Compression and base64 work run off the emulation/UI thread. Keep the raw
// checkpoint in IndexedDB first; a blocked worker falls back to the same codec.
async function encodeSave(bytes){
 if(typeof Worker==='function'){
  let w,timeout;
  try{return await new Promise((resolve,reject)=>{
   w=new Worker('/arcade/arcade_codec.js?v=11-save-revision');
   timeout=setTimeout(()=>reject(Error('Save codec worker timed out')),45000);
   w.onmessage=e=>typeof e.data?.wire==='string'?resolve(e.data.wire):reject(Error(e.data?.error||'Invalid codec response'));
   w.onerror=()=>reject(Error('Save codec worker unavailable'));
   w.onmessageerror=()=>reject(Error('Save codec message failed'));
   // Do not transfer the live buffer: draft/checksum and export still own it.
   w.postMessage({bytes});
  });}catch(e){console.warn('ARCADE_CODEC_FALLBACK',e.message);}finally{clearTimeout(timeout);w?.terminate();}
 }
 return ArcadeCodec.encodeSave(bytes);
}
const decodeSave=wire=>ArcadeCodec.decodeSave(wire);
// arcade-save-v7: scoped Flash storage and verified PlayStation checkpoint capture.
const CARD_TAG=new TextEncoder().encode('OR-PSX-CARD-V7\0');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function asBytes(x){if(x instanceof ArrayBuffer)return new Uint8Array(x).slice();if(ArrayBuffer.isView(x))return new Uint8Array(x.buffer,x.byteOffset,x.byteLength).slice();return null;}
function isCard(x){return !!x&&x.length>CARD_TAG.length&&CARD_TAG.every((b,i)=>x[i]===b);}
function wrapCard(x){const out=new Uint8Array(CARD_TAG.length+x.length);out.set(CARD_TAG);out.set(x,CARD_TAG.length);return out;}
function validSOL(v){try{if(typeof v!=='string'||v.length<16||v.length>4*Math.ceil(MAX/3))return false;const h=atob(v.slice(0,16));return h.charCodeAt(0)===0&&h.charCodeAt(1)===191&&h.slice(6,10)==='TCSO';}catch{return false;}}
// OPEN_READER_FLASH_SAVE_V11
function flashStorage(url,initial,imported=false,cloudGame=null){
 const native=window.localStorage,u=new URL(url,location.href),host=u.hostname+'/',path=u.pathname.replace(/^\//,'');
 const root=host+path+'/',folder=host+path.slice(0,path.lastIndexOf('/')+1);
 const cloudHost=cloudGame?.cloudV5&&/^upload-[a-f0-9]{48}$/.test(cloudGame.id)&&/^[a-f0-9]{64}$/.test(cloudGame.version)&&cloudGame.id==='upload-'+cloudGame.version.slice(0,48)?'or-game-'+cloudGame.id.slice(7,39)+'.av-chatbot1.workers.dev/':null;
 const allowed=k=>typeof k==='string'&&(k.startsWith(host)||(cloudHost&&k.startsWith(cloudHost)))&&k.length<4096&&!k.split('/').some(p=>p.startsWith('.'));
 const known=k=>allowed(k)&&(k.startsWith(root)||k.startsWith(folder)||(cloudHost&&k.startsWith(cloudHost))||(!imported&&/chaos[-_ ]?faction[-_ ]?2/i.test(k)));
 const scan=()=>{const m=new Map();for(let i=0;i<native.length;i++){const k=native.key(i);if(allowed(k)){const v=native.getItem(k);if(validSOL(v))m.set(k,v);}}return m;};
 const owned=new Set(),baseline=scan(),externalWrites=new Set();
 window.addEventListener('storage',e=>{if(e.storageArea===native&&e.key&&allowed(e.key)&&!known(e.key)&&!owned.has(e.key))externalWrites.add(e.key);});
 // Restore only validated game save records, never the site's unrelated data.
 // A real native Storage object is required by Ruffle's WebAssembly WebIDL
 // bindings. A Proxy over Storage.prototype can fail native receiver checks.
 if(initial){const data=JSON.parse(new TextDecoder().decode(initial));if(data.format!=='ruffle-sharedobjects-v1'||!Array.isArray(data.entries))throw Error('Unrecognized Flash save');
  for(const p of data.entries){if(!Array.isArray(p)||p.length!==2||!allowed(p[0])||!validSOL(p[1]))throw Error('Invalid Flash SharedObject checkpoint; previous save preserved');owned.add(p[0]);}
  if(!owned.size&&data.entries.length)throw Error('No valid Flash SharedObjects');
  const touched=new Set([...owned,...[...baseline.keys()].filter(known)]);
  const original=new Map([...touched].map(k=>[k,native.getItem(k)]));
  try{for(const [k,v] of data.entries)native.setItem(k,v);for(const k of baseline.keys())if(known(k)&&!owned.has(k))native.removeItem(k);}
  catch(e){for(const [k,v] of original)try{if(v===null)native.removeItem(k);else native.setItem(k,v);}catch{}throw Error('Cannot restore native Flash save: '+e.message);}
 }else for(const k of baseline.keys())if(known(k))owned.add(k);
 let hadNative=owned.size>0,lastSnapshot=null,lastText=null;
 // Game-specific native scope and exact prior cloud keys only. Root-scoped
 // keys newly written by this running Flash instance are detected via native
 // changes since startup. No unrelated site preferences are exported.
 const capture=()=>{const current=scan();for(const [k,v] of current)if(known(k)||((!cloudHost||k.startsWith(host+'/'))&&!externalWrites.has(k)&&(!baseline.has(k)||baseline.get(k)!==v)))owned.add(k);
  const entries=[...owned].filter(k=>current.has(k)).map(k=>[k,current.get(k)]).sort((a,b)=>a[0].localeCompare(b[0]));
  if(entries.length)hadNative=true;if(!hadNative)return null;
  // Do not replace an existing checkpoint with an empty snapshot if the
  // emulator has not yet recreated its storage after load.
  if(!entries.length)return null;
  const text=JSON.stringify({format:'ruffle-sharedobjects-v1',entries});if(text!==lastText){lastText=text;lastSnapshot=new TextEncoder().encode(text);}
  return lastSnapshot;
 };
 return capture;
}
// Imported Flash only: capture the Ruffle instance's own pagehide flush hook.
// Do not dispatch pagehide globally, destroy the player, or fake a save state.
// Ruffle does not expose a stable public flush API. Fail closed if the installed
// build registers no identifiable hook; native storage synchronization remains.
function watchCloudFlashFlush(){
 const original=window.addEventListener,descriptor=Object.getOwnPropertyDescriptor(window,'addEventListener');
 const hooks=new Set();let installed=false,reported=false;
 function wrapped(type,listener,options){
  const result=Reflect.apply(original,this,arguments);
  if(this===window&&type==='pagehide'&&typeof listener==='function'){
   const stack=String(new Error().stack||'');
   if(/\/arcade\/ruffle\/[^\s)]+\.js(?:[:?]|\b)/i.test(stack))hooks.add(listener);
  }
  return result;
 }
 try{window.addEventListener=wrapped;installed=window.addEventListener===wrapped;}catch{}
 return {
  stop(){if(installed&&window.addEventListener===wrapped){if(descriptor)Object.defineProperty(window,'addEventListener',descriptor);else delete window.addEventListener;}},
  flush(){
   if(hooks.size!==1){if(!reported){reported=true;console.info('ARCADE_FLASH_FLUSH_UNAVAILABLE',{hooks:hooks.size});}return false;}
   try{const callback=hooks.values().next().value;callback.call(window,new PageTransitionEvent('pagehide',{persisted:false}));return true;}
   catch(e){if(!reported){reported=true;console.warn('ARCADE_FLASH_FLUSH_FAILED',e?.message);}return false;}
  }
 };
}

async function capturePSX(gm,hasFull){
 let reason='empty state';
 for(let i=0;i<3;i++){
  try{const bytes=asBytes(await gm.getState());if(bytes?.length){if(bytes.length>MAX)throw Error('full state exceeds 16 MiB');return bytes;}reason='core returned zero bytes';}catch(e){reason=e.message||String(e);}
  if(i<2)await sleep(150*(i+1));
 }
 if(hasFull())throw Error('Full PlayStation state unavailable ('+reason+'); previous full checkpoint preserved. Try single-thread compatibility mode after exporting your local checkpoint.');
 try{const card=asBytes(await gm.getSaveFile());if(card?.length===131072&&card[0]===77&&card[1]===67)return wrapCard(card);throw Error('No valid 128 KiB memory card available');}catch(e){throw Error('PlayStation state unavailable ('+reason+'); memory card fallback: '+e.message);}
}
async function restorePSX(gm,bytes){
 if(!isCard(bytes)){await gm.loadState(bytes);return;}
 const card=bytes.subarray(CARD_TAG.length);if(card.length!==131072||card[0]!==77||card[1]!==67)throw Error('Invalid PlayStation memory card checkpoint');
 const p=gm.getSaveFilePath();if(typeof p!=='string'||!p.startsWith('/data/saves/')||p.split('/').includes('..'))throw Error('Unexpected emulator memory card path');
 gm.writeFile(p,card);gm.loadSaveFiles();
}

// Application revisions are opaque database tokens, not HTTP representation
// validators. A CDN can weaken/rewrite an ETag during content encoding.
function canonicalRevision(value){const m=/^(?:W\/)?"([a-f0-9]{32,64})"$/.exec(value||'');return m?'"'+m[1]+'"':null;}
function responseRevision(r){const raw=r.headers.get('X-Arcade-Revision');if(raw!==null){if(!/^[a-f0-9]{32,64}$/.test(raw))throw Error('Invalid cloud save revision');return '"'+raw+'"';}return canonicalRevision(r.headers.get('ETag'));}
async function cloudRead(){const r=await req(savePath());if(r.status===404){if((await r.text()).trim())throw Error('Game save endpoint unavailable (HTTP 404)');return {etag:null,bytes:null};}await expect(r);const tag=responseRevision(r);if(!tag)throw Error('Cloud save missing revision');return {etag:tag,bytes:await decodeSave(await r.text())};}
async function putCheckpoint(bytes,hash,base){
 const wire=await encodeSave(bytes);let lastError;
 if(base!==null&&!canonicalRevision(base))throw Error('Invalid local base revision; export checkpoint before reloading');
 const revision=base?canonicalRevision(base).slice(1,-1):'none';
 for(let attempt=0;attempt<3;attempt++){
  let r;
  try{r=await req(savePath(),{method:'PUT',headers:{'Content-Type':'text/plain; charset=utf-8','X-Arcade-Base-Revision':revision},body:wire,signal:AbortSignal.timeout(60000)});
   if(r.ok){const tag=responseRevision(r);if(tag)return tag;}
   if(r.status===428)throw Error('Cloud save revision protocol rejected (HTTP 428); deploy matching Arcade client and Worker, then refresh');
   if(![409,412,408,500,502,503,504].includes(r.status)&&!r.ok)await expect(r);
   lastError=Error('Cloud write not acknowledged (HTTP '+r.status+')');
  }catch(e){lastError=e;if(r&&!r.ok&&![409,412,408,500,502,503,504].includes(r.status))throw e;}
  // A timed-out write might already have committed. Inspect the current
  // revision and bytes before any retry; never overwrite another device.
  const current=await cloudRead();
  if(current.bytes&&await digest(current.bytes)===hash)return current.etag;
  if(current.etag!==base||r?.status===409||r?.status===412){blocked=true;throw Error('Cloud conflict: another device updated the save; export the local checkpoint');}
  if(attempt<2)await sleep(1000*(attempt+1));
 }
 throw lastError||Error('Cloud checkpoint not acknowledged');
}
async function checkpoint(force=false){
 if(!ready||!capture||blocked){if(force)status(blocked?'Cloud save blocked; resolve the previous error or conflict.':'Game is not ready to save yet.',true);return false;}
 if(running){await running;return force?checkpoint(true):false;}
 running=(async()=>{try{
  if(force)status('Capturing game progress…');const captureStart=performance.now();const raw=await capture();lastCaptureMs=performance.now()-captureStart;console.info("ARCADE_SAVE_TIMING",{game:active.id,captureMs:lastCaptureMs,automatic:!force});if(!raw||!raw.byteLength){if(force)status(active.engine==='ruffle'?(active.cloudV5?'No native Flash save data detected after capture. The game may not have written progress, or this Ruffle build may not expose its flush hook. Complete a level and retry. Ruffle cannot snapshot arbitrary gameplay.':'No native Flash save detected yet. Finish a level or use the in-game save, then retry; Ruffle cannot snapshot arbitrary gameplay.'):'Emulator returned no checkpoint; previous save preserved.',true);return false;}
  checkpointKind=active.engine==='ruffle'?'Flash native progress':isCard(raw)?'PlayStation memory card (in-game progress only)':'Full emulator state';
  const bytes=new Uint8Array(raw);if(bytes.length>MAX)throw Error('Checkpoint exceeds 16 MiB');const hash=await digest(bytes);
  if(hash===lastHash){if(force)status(checkpointKind+' already synced.');return true;}
  await setDraft({bytes,hash,base:etag,pending:true});if(active.engine==='psx'&&!isCard(bytes))fullCheckpoint=true;
  const next=await putCheckpoint(bytes,hash,etag);etag=next;lastHash=hash;lastCloud=Date.now();if(active.engine==='psx'&&!isCard(bytes))fullCheckpoint=true;await setDraft({bytes,hash,base:etag,pending:false});status(checkpointKind+' cloud saved ('+bytes.length.toLocaleString()+' bytes) at '+new Date(lastCloud).toLocaleTimeString()+'. Safe to continue on another device.');return true;
 }catch(e){console.error('ARCADE_SAVE_FAILED',active?.engine,e?.name,e?.message);status('Cloud save not confirmed: '+e.message+'. Local checkpoint retained if browser storage is available.',true);return false;}})();
 try{return await running;}finally{running=null;}
}
// Arcade-only execution settings. No changes to system permissions or site-wide security.
const performanceParams=new URLSearchParams(location.search);
const renderers=['auto','wgpu-webgl','webgl','webgpu','canvas'];
const currentRenderer=()=>renderers.includes(performanceParams.get('renderer'))?performanceParams.get('renderer'):'auto';
const threadedPSX=()=>performanceParams.get('performance')!=='compat'&&window.crossOriginIsolated===true&&typeof SharedArrayBuffer==='function'&&(navigator.hardwareConcurrency||1)>1;
function gpuProbe(){
 const canvas=document.createElement('canvas');let gl=null;
 try{
  const opts={failIfMajorPerformanceCaveat:true,powerPreference:'high-performance'};
  gl=canvas.getContext('webgl2',opts)||canvas.getContext('webgl',opts);
  if(!gl)return {available:false,renderer:'No accelerated WebGL context (blocked, unsupported, or software fallback)'};
  const ext=gl.getExtension('WEBGL_debug_renderer_info');
  const renderer=ext?String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)):String(gl.getParameter(gl.RENDERER));
  const software=/swiftshader|llvmpipe|software raster|softpipe|basic render|lavapipe/i.test(renderer);
  return {available:!software,renderer};
 }catch(e){return {available:false,renderer:'WebGL probe failed: '+e.message};}
 finally{try{gl?.getExtension('WEBGL_lose_context')?.loseContext();}catch{}}
}
let lastCaptureMs=null, autosaveMs=120000;
function configurePerformance(game){
 const psx=game.engine==='psx',flash=game.engine==='ruffle';
 if(!psx&&!flash)return;
 $('performance').hidden=false;
 const gpu=gpuProbe(), mode=psx?(threadedPSX()?'Threaded PlayStation core requested':'Single-thread PlayStation core'):'Ruffle renderer: '+currentRenderer();
 $('hardware-info').textContent=`Local browser execution • ${navigator.hardwareConcurrency||'unknown'} logical CPU threads • ${mode} • ${gpu.renderer}`;
 if(!gpu.available){$('gpu-warning').hidden=false;$('gpu-warning').textContent='Accelerated WebGL was not detected. Check chrome://gpu and enable graphics acceleration in chrome://settings/system, then restart Chrome. This probe does not prove which renderer the game selected.';}
 const selector=$('runtime-mode');selector.replaceChildren();
 for(const [value,label] of psx?[['auto','Local threaded (automatic)'],['compat','Compatibility (single-thread)']]:[['auto','Automatic GPU renderer'],['wgpu-webgl','WGPU / WebGL'],['webgl','Direct WebGL'],['webgpu','WebGPU (experimental)'],['canvas','Canvas (compatibility)']]){
  const option=document.createElement('option');option.value=value;option.textContent=label;selector.append(option);
 }
 $('audio-frameskip-label').hidden=!psx;$('audio-frameskip').checked=performanceParams.get('frameskip')==='auto';
 selector.value=psx?(performanceParams.get('performance')==='compat'?'compat':'auto'):currentRenderer();
 $('apply-runtime').onclick=async()=>{
  const value=selector.value;const url=new URL(location.href);url.searchParams.set(psx?'performance':'renderer',value);if(psx)url.searchParams.set('frameskip',$('audio-frameskip').checked?'auto':'off');
  if(url.href===location.href)return;
  if(ready&&!blocked){if(!await checkpoint(true)&&!confirm('Cloud save not confirmed. Restart the emulator anyway? Recent progress may be lost.'))return;}
  else if(!confirm('Restart the emulator with the selected mode?'))return;
  location.assign(url.href);
 };
 const interval=$('autosave-interval');interval.onchange=()=>{autosaveMs=Number(interval.value);if(![0,30000,120000].includes(autosaveMs))autosaveMs=120000;clearInterval(timer);if(ready&&autosaveMs)timer=setInterval(()=>void checkpoint(),autosaveMs);};
 $('measure').onclick=()=>{
  const button=$('measure');button.disabled=true;let start=performance.now(),prev=start,frames=0,slow=0,longest=0;
  const tick=now=>{const dt=now-prev;prev=now;frames++;if(dt>50)slow++;longest=Math.max(longest,dt);if(now-start<5000&&!document.hidden){requestAnimationFrame(tick);return;}
   const report=`Page animation callbacks: ${(frames*1000/Math.max(1,now-start)).toFixed(1)}/s; ${slow} gaps over 50 ms; longest ${Math.round(longest)} ms. Last save capture: ${lastCaptureMs===null?'not measured':Math.round(lastCaptureMs)+' ms'}. Page callbacks are not game FPS.`;
   $('frame-report').textContent=report;console.info('ARCADE_PERFORMANCE',report);button.disabled=false;};requestAnimationFrame(tick);
 };
}

// OPEN_READER_BULK_STATIC_V3
// OPEN_READER_CLOUD_PLAYBACK_V4
function showStaticNative(game){active=null;$('player').hidden=false;$('title').textContent=game.title;for(const b of ['save','exit','export','full'])$(b).hidden=true;$('leave').textContent='Return to Games';$('stage').hidden=true;const box=document.createElement('article');$('player').append(box);GameStatic.native(game,box,status);}
// OPEN_READER_QUEUED_UX_V2: normal emulator audio restored.
async function start(game){active=game;if(game.engine==='import-native'||(game.imported&&['ps1','psp'].includes(game.platform))){showStaticNative(game);return;}$('player').hidden=false;$('title').textContent=game.title;$('save').disabled=true;$('exit').disabled=true;localKey=profile+'/'+game.id+'/'+game.version;
 configurePerformance(game);status('Checking cloud checkpoint before starting…');const cloud=await cloudRead();etag=cloud.etag;lastHash=cloud.bytes?await digest(cloud.bytes):'';
 try{draft=await local('get');}catch{draft=null;}
 let initial=cloud.bytes;fullCheckpoint=game.engine==='psx'&&!!cloud.bytes&&!isCard(cloud.bytes);
 if(draft?.pending&&draft?.bytes&&draft.hash!==lastHash){if((draft.base===null&&etag===null)||(etag!==null&&canonicalRevision(draft.base)===etag)){if(confirm('A newer unsynced checkpoint exists on this device. Resume it and sync to cloud?'))initial=new Uint8Array(draft.bytes);else await setDraft({bytes:initial,hash:lastHash,base:etag,pending:false});}else{blocked=true;status('An unsynced local checkpoint conflicts with cloud progress. Export it, then choose Reload cloud to discard this local draft.',true);const b=document.createElement('button');b.textContent='Reload cloud (discard local draft)';b.onclick=async()=>{if(confirm('Discard the conflicting local checkpoint?')){await local('delete');location.reload();}};$('player').append(b);return;}}
 if(initial===cloud.bytes && cloud.bytes)await setDraft({bytes:cloud.bytes,hash:lastHash,base:etag,pending:false});
 function begin(){ready=true;$('save').disabled=false;$('exit').disabled=false;status((initial?'Saved checkpoint supplied to emulator. ':'Game started. ')+(autosaveMs?'Cloud autosave enabled.':'Periodic autosave off; use Save now or Save & return.'));if(autosaveMs)timer=setInterval(()=>void checkpoint(),autosaveMs);if(initial&&draft?.pending&&draft.hash!==lastHash)void checkpoint();}
 if(game.engine==='ruffle'){
  const nativeCapture=flashStorage(romPath(game.files[0]),initial,!!game.imported,game.cloudV5?game:null);
  const flushTracker=game.cloudV5?watchCloudFlashFlush():null;
  try{
  const renderer=currentRenderer();const renderConfig=renderer==='auto'?{}:{preferredRenderer:renderer};window.RufflePlayer={config:{autoplay:'on',allowScriptAccess:false,allowNetworking:'internal',...renderConfig}};await script('/arcade/ruffle/ruffle.js');const player=window.RufflePlayer.newest().createPlayer();$('game').append(player);await player.ruffle().load({url:romPath(game.files[0]),autoplay:'on',allowScriptAccess:false,allowNetworking:'internal',...renderConfig});
  }finally{flushTracker?.stop();}
  capture=flushTracker?()=>{flushTracker.flush();return nativeCapture();}:nativeCapture;
  begin();status(initial?'Flash native save restored.':'Flash loaded. Progress syncs after the game writes its native save (if autosave enabled).');if(capture()&&autosaveMs)void checkpoint();
 }else{
  const psx=game.engine==='psx';const gameUrl=psx?await loadDisc(game):game.imported?await GameStatic.file(game,status):romPath(game.files[0]);
  const bios=psx&&game.bios?game.files.find(f=>f.name===game.bios):null;
  const base=game.imported?GameStatic.emulatorBase():'https://cdn.emulatorjs.org/4.2.3/data/';Object.assign(window,{EJS_player:'#game',EJS_core:game.imported?game.core:psx?'pcsx_rearmed':'mame2003_plus',EJS_gameUrl:gameUrl,...(game.imported?{EJS_gameName:game.files[0].name,...(game.platform==='ps1'?{EJS_disableCue:true}:{})}:{}),...(psx?{EJS_gameName:gameUrl.name,EJS_disableCue:true,EJS_defaultOptions:{retroarch_core:'pcsx_rearmed',...(performanceParams.get('frameskip')==='auto'?{pcsx_rearmed_frameskip_type:'auto'}:{})},...(bios?{EJS_biosUrl:romPath(bios)}:{})}:{}),EJS_pathtodata:base,EJS_gameID:parseInt((await digest(new TextEncoder().encode(localKey))).slice(0,8),16),EJS_startOnLoaded:true,EJS_volume:1,EJS_threads:psx&&threadedPSX(),...(game.platform==='psp'?{EJS_threads:!!window.crossOriginIsolated}:{}),EJS_disableDatabases:true,EJS_onGameStart:async()=>{try{const emulator=window.EJS_emulator;const gm=emulator?.gameManager;if(psx&&emulator?.getCore?.()!=='pcsx_rearmed')throw Error('Unexpected PlayStation core; cloud saves disabled to protect compatibility');if(!gm||typeof gm.getState!=='function'||typeof gm.loadState!=='function')throw Error('Save-state API unavailable');if(!psx&&gm.functions?.supportsStates&&!gm.functions.supportsStates())throw Error('This core does not support save states for this ROM');if(initial){if(psx)await restorePSX(gm,initial);else await gm.loadState(initial);status(isCard(initial)?'Memory card restored; use the in-game load menu.':'Checkpoint passed to emulator; verify that the fight resumed.');}if(psx&&initial&&!isCard(initial))fullCheckpoint=true;capture=psx?()=>capturePSX(gm,()=>fullCheckpoint):async()=>{const x=asBytes(await gm.getState());if(!x?.length)throw Error('Core returned empty state');return x;};if(initial&&!isCard(initial)){const b=document.createElement('button');b.textContent='Confirm resumed game & enable autosave';b.onclick=()=>{b.remove();begin();};$('player').querySelector('.actions').append(b);status('Cloud checkpoint loaded into emulator. Confirm that the game resumed before enabling autosave.');}else{begin();if(isCard(initial))status('Cloud memory card restored. Load in-game progress; autosave enabled.');}}catch(e){blocked=true;status('Game save unavailable: '+e.message,true);}}});
  // MAME ZIP keeps its basename; PSX File keeps the original CHD extension.
  await script(base+'loader.js');setTimeout(()=>{if(!ready&&!blocked)status('Emulator did not report game start. Verify the ROM/core combination in browser console.',true);},90000);
 }
}
// arcade-home-return-v6
const homeReturn = $('home-return');
if (homeReturn) {
 let leavingHome = false;
 homeReturn.addEventListener('click', async e => {
  if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0) return;
  e.preventDefault();
  if (leavingHome) return;
  leavingHome = true;
  try {
   if (!active) { location.assign('/'); return; }
   if (ready && !blocked) {
    status('Saving cloud progress before returning…');
    if (await checkpoint(true)) { location.assign('/'); return; }
   }
   if (confirm('Cloud save not confirmed. Return to Open Reader homepage anyway? Recent progress may be lost.')) location.assign('/');
  } catch (err) { status('Unable to return safely: '+err.message,true); }
  finally { leavingHome = false; }
 });
}
$('leave').onclick=e=>{if(active&&!confirm('Leave without waiting for a cloud save? Recent progress may be lost.'))e.preventDefault();};
$('save').onclick=()=>void checkpoint(true);
$('exit').onclick=async()=>{if(await checkpoint(true)||(!blocked&&active?.engine==='ruffle'&&!draft&&!lastHash&&confirm('This Flash game has not written a save yet. Return anyway?')))location.assign('/games/');};
$('export').onclick=()=>{if(!draft?.bytes){status('No local checkpoint available.',true);return;}const url=URL.createObjectURL(new Blob([draft.bytes],{type:'application/octet-stream'})),a=document.createElement('a');a.href=url;a.download=active.id+'-checkpoint.bin';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
$('full').onclick=()=>{if(document.fullscreenElement)document.exitFullscreen();else $('stage').requestFullscreen().catch(e=>status(e.message,true));};
window.addEventListener('online',()=>void checkpoint());document.addEventListener('visibilitychange',()=>{if(document.hidden)void checkpoint();});window.addEventListener('pagehide',()=>{void checkpoint();});
(async()=>{try{const s=await req('session');if(s.status===401){status('Open Reader site session expired. Reload the page to continue.',true);return;}profile=(await (await expect(s)).json()).profile;$('who').textContent='Cloud saves enabled';const data=await (await expect(await fetch(catalogURL,{cache:'no-store'}))).json();const id=location.pathname.split('/')[2];GameStatic.setCatalog(data);if(!id||id==='index.html'){showLibrary(data.games);GameStatic.setup();if(data.cloudCatalogError)status(data.cloudCatalogError,true);}else{const g=data.games.find(g=>g.id===id);if(!g?.ready)throw Error(g?.reason||'Game not available');await start(g);}}catch(e){status(e.message,true);}})();
// OPEN_READER_GAME_BACK_V125
(()=>{
 if(!/^\/(?:games|arcade)\/[^/]+\/(?:index\.html)?$/.test(location.pathname))return;
 const home=document.getElementById('home-return');if(!home)return;
 const header=home.closest('header');if(!header)return;
 // Reuse the staged safe Back link when present (bundled games). Dynamic uploaded
 // routes reuse the library HTML and therefore need a new, separate link.
 const existing=header.querySelector('a[href="/games/"]');
 const back=existing||document.createElement('a');
 back.href='/games/';back.textContent='‹ Back to Games';back.title='Back to Games';
 back.setAttribute('aria-label','Back to Games');back.classList.add('or-parent-back');
 back.style.cssText='display:inline-flex;align-items:center;white-space:nowrap;background:#febd69;color:#17212d;border:1px solid #d6a44f;border-radius:5px;padding:8px 12px;font-weight:600;text-decoration:none';
 home.after(back);
 // Preserve the staged ID, but handle hidden native-player controls safely.
 if(!back.id)back.id='or-game-back-v125';
 back.addEventListener('click',e=>{
  if(e.ctrlKey||e.metaKey||e.shiftKey||e.altKey||e.button!==0)return;
  const player=document.getElementById('player'),exit=document.getElementById('exit');
  if(!player||player.hidden)return;
  e.preventDefault();e.stopImmediatePropagation();
  if(exit&&!exit.hidden&&!exit.disabled){exit.click();return;}
  if(confirm('Return to Games? Any unsaved game progress may be lost.'))location.assign('/games/');
 },true);
})();

