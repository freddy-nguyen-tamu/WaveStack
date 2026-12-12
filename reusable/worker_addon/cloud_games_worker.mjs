// OPEN_READER_GAME_DELETE_V10
// OPEN_READER_LARGE_FLASH_V9
// Windows V5 cloud upload storage. Separate private asset Worker per game; the main site is never redeployed by uploads.
const HEX=/^[a-f0-9]{64}$/, HASH=/^[a-f0-9]{32}$/, ID=/^upload-[a-f0-9]{48}$/;
const ORIGIN='https://open-reader.av-chatbot1.workers.dev', ACCOUNT='472a957ec92f9ba8843f6891220945cd', SUB='av-chatbot1';
const MAX=4*1024**3, PART=8*1024**2, LIMIT=40, CAP=12*1024**3;
const LARGE_FLASH_MAX=256*1024**2;
const types={'.gba':['gba','mgba'],'.nds':['nds','melonds'],'.smc':['snes','snes9x'],'.sfc':['snes','snes9x'],'.swf':['flash',null],'.iso':['disc',null],'.cso':['psp',null],'.chd':['disc',null],'.apk':['android',null],'.xapk':['android-split',null]};
const json=(o,status=200)=>new Response(JSON.stringify(o),{status,headers:{'Content-Type':'application/json','Cache-Control':'private,no-store','X-Content-Type-Options':'nosniff'}});
const hex=b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join('');
const sha=async x=>hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(x)));
const hmac=async (key,text)=>hex(await crypto.subtle.sign('HMAC',await crypto.subtle.importKey('raw',new TextEncoder().encode(key),{name:'HMAC',hash:'SHA-256'},false,['sign']),new TextEncoder().encode(text)));
const workerName=id=>'or-game-'+id.slice(7,39);
function err(s,status=400){throw Object.assign(new Error(s),{status});}
async function schema(db){await db.prepare('CREATE TABLE IF NOT EXISTS arcade_cloud_game_v5 (id TEXT PRIMARY KEY,game TEXT NOT NULL,secret TEXT NOT NULL,state TEXT NOT NULL,jwt TEXT,missing TEXT,lease TEXT,updated INTEGER NOT NULL,size INTEGER NOT NULL)').run();await db.prepare('CREATE TABLE IF NOT EXISTS arcade_cloud_rate_v5 (id INTEGER PRIMARY KEY,last_ms INTEGER NOT NULL)').run();}
async function throttle(db){for(let i=0;i<5;i++){const now=Date.now(),r=await db.prepare('INSERT INTO arcade_cloud_rate_v5(id,last_ms) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET last_ms=excluded.last_ms WHERE arcade_cloud_rate_v5.last_ms<=?').bind(now,now-1000).run();if(r.meta.changes)return;await new Promise(r=>setTimeout(r,1050));}err('Cloudflare upload pacing; retry shortly',429);}
const row=(db,id)=>db.prepare('SELECT * FROM arcade_cloud_game_v5 WHERE id=?').bind(id).first();
// OPEN_READER_GAME_RECOVERY_V8
function cfStage(path,method){if(method==='DELETE')return 'Delete game Worker';if(path==='/workers/scripts')return 'Check account Worker access';if(path.endsWith('/assets-upload-session'))return 'Create asset upload session';if(path.startsWith('/workers/assets/upload'))return 'Transfer asset batch';if(path.endsWith('/subdomain'))return 'Enable published game URL';if(method==='PUT')return 'Create or publish game Worker';return 'Cloudflare API';}
async function cf(env,path,method,body,token,ctype){
 await throttle(env.ARCADE_DB);const credential=String(token||env.GAME_CF_API_TOKEN||'').trim(),stage=cfStage(path,method);if(!credential)throw Object.assign(Error('Administrator must configure GAME_CF_API_TOKEN once'),{status:403,stage,accessDenied:true});
 const headers={Authorization:'Bearer '+credential};if(ctype)headers['Content-Type']=ctype;
 const r=await fetch('https://api.cloudflare.com/client/v4/accounts/'+ACCOUNT+path,{method,headers,body,...(method==='DELETE'?{signal:AbortSignal.timeout(30000)}:{})});let data;try{const text=await r.text();data=text?JSON.parse(text):null;if(method==='DELETE'&&r.ok&&!text)return {data:null,status:r.status};}catch{data=null;}
 if(!r.ok||!data?.success){const codes=Array.isArray(data?.errors)?data.errors:[];let msg=codes.map(e=>[e.code,e.message].filter(v=>v!==undefined&&v!==null&&v!=='').join(': ')).join('; ')||'Cloudflare HTTP '+r.status;msg=msg.split(credential).join('[redacted]').slice(0,400);const denied=[401,403].includes(r.status)||/no access to the specified resource|authentication error|not authorized|permission denied|invalid api token|invalid access token/i.test(msg);const hint=denied?(token?' — asset session authorization rejected; renew the session after checking account access.':' — check the account scope and Workers Scripts Edit permission of GAME_CF_API_TOKEN.'):'';
 throw Object.assign(new Error(stage+' (Cloudflare HTTP '+r.status+'): '+msg+hint),{status:denied?403:r.status===429?429:502,providerStatus:r.status,stage,accessDenied:denied,retry:r.headers.get('Retry-After')||'2'});}
 return {data:data.result,status:r.status};}

async function body(req){if(Number(req.headers.get('Content-Length')||0)>350000)err('Manifest too large',413);const t=await req.text();if(t.length>350000)err('Manifest too large',413);return JSON.parse(t);}
export async function normalize(d){const name=String(d.name||'');const ext=name.slice(name.lastIndexOf('.')).toLowerCase();if(!types[ext]||name.length>240||/[\x00-\x1f\\/]/.test(name))err('Unsupported file name');const size=d.size;if(!Number.isSafeInteger(size)||size<1||size>MAX||!Array.isArray(d.parts)||d.parts.length!==Math.ceil(size/PART))err('Invalid size/parts');let total=0;const parts=d.parts.map((p,i)=>{if(!HEX.test(p.sha)||!HASH.test(p.cf)||!Number.isSafeInteger(p.size)||p.size!==Math.min(PART,size-i*PART))err('Invalid chunk');total+=p.size;return{sha:p.sha,cf:p.cf,size:p.size};});if(total!==size)err('Invalid length');let [platform,core]=types[ext];if(ext==='.iso'){platform=d.platform;if(!['ps1','ps2','psp','pc','disc'].includes(platform))err('Choose ISO platform');}if(platform==='flash'&&size>LARGE_FLASH_MAX)err('Flash files over 256 MiB exceed the large-Flash safety limit',413);const version=await sha(JSON.stringify(parts.map(p=>[p.sha,p.size]))),id='upload-'+version.slice(0,48);return{id,version,title:name.slice(0,-ext.length),original:name,size,platform,core,engine:platform==='flash'?'ruffle':core?'import-ejs':'import-native',imported:true,cloudV5:true,ready:true,parts,files:[{name:'game'+ext,sha:version,size}]};}
// A per-game HMAC ticket covers only reads of immutable chunks. Asset-first routing MUST be disabled.
function legacyStorageScript(){return `const O=${JSON.stringify(ORIGIN)};const hex=b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join('');export default {async fetch(req,env){const u=new URL(req.url),o=req.headers.get('Origin'),h={'Access-Control-Allow-Origin':O,'Access-Control-Allow-Methods':'GET, HEAD, OPTIONS','Access-Control-Allow-Headers':'Range','Cross-Origin-Resource-Policy':'cross-origin','Cache-Control':'private,no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'};if(req.method==='OPTIONS'&&o===O)return new Response(null,{status:204,headers:h});if(!['GET','HEAD'].includes(req.method)||!/^\\/chunk\\/[a-f0-9]{64}\\.part$/.test(u.pathname))return new Response('Not found',{status:404,headers:h});const e=u.searchParams.get('e')||'',s=u.searchParams.get('s')||'';if(!/^\\d{10}$/.test(e)||Number(e)<Date.now()/1000||Number(e)>Date.now()/1000+7200||!/^([a-f0-9]{64})$/.test(s))return new Response('Forbidden',{status:403,headers:h});const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(env.READ_KEY),{name:'HMAC',hash:'SHA-256'},false,['verify']);const sig=new Uint8Array(s.match(/../g).map(x=>parseInt(x,16)));if(!await crypto.subtle.verify('HMAC',key,sig,new TextEncoder().encode(e)))return new Response('Forbidden',{status:403,headers:h});const r=await env.ASSETS.fetch(new Request(u.origin+u.pathname,{method:req.method,headers:req.headers.has('Range')?{'Range':req.headers.get('Range')}:undefined}));const headers=new Headers(r.headers);for(const [k,v] of Object.entries(h))headers.set(k,v);headers.set('Content-Type','application/octet-stream');return new Response(req.method==='HEAD'?null:r.body,{status:r.status,headers});}};`;}
// V9: only new, multi-part Flash games receive this additional storage route.
// This function is embedded in their storage Worker; it has no external dependencies.
function streamLargeFlash(req,env,baseHeaders,parts){
 const total=parts.reduce((n,p)=>n+p.size,0);
 const headers=new Headers(baseHeaders);
 headers.set('Content-Type','application/x-shockwave-flash');
 headers.set('Content-Length',String(total));
 headers.set('X-Open-Reader-Game-Size',String(total));
 headers.set('Access-Control-Expose-Headers','X-Open-Reader-Game-Size');
 // This endpoint delivers the complete SWF (Range requests are deliberately ignored).
 // Ruffle uses the regular ROM URL. No Blob URL or save namespace change is needed.
 if(req.method==='HEAD')return new Response(null,{headers});
 let index=0,reader=null,received=0,cancelled=false;
 const aborter=new AbortController();
 const stream=new ReadableStream({
  async pull(controller){
   try{
    while(!cancelled){
     if(!reader){
      if(index===parts.length){controller.close();return;}
      const p=parts[index],url=new URL('/chunk/'+p.sha+'.part',req.url);
      const r=await env.ASSETS.fetch(new Request(url,{method:'GET',headers:{'Accept-Encoding':'identity'},signal:aborter.signal}));
      if(cancelled){await r.body?.cancel();return;}
      if(r.status!==200||!r.body){await r.body?.cancel();throw Error('Flash chunk '+(index+1)+' unavailable (HTTP '+r.status+')');}
      reader=r.body.getReader();received=0;
     }
     const {done,value}=await reader.read();
     if(cancelled)return;
     if(done){reader.releaseLock();reader=null;if(received!==parts[index].size)throw Error('Flash chunk '+(index+1)+' length mismatch');index++;continue;}
     if(!value?.byteLength)continue;
     received+=value.byteLength;if(received>parts[index].size)throw Error('Flash chunk '+(index+1)+' exceeded its declared length');
     controller.enqueue(value);return;
    }
   }catch(e){aborter.abort();if(reader){try{await reader.cancel(e);}catch{}try{reader.releaseLock();}catch{}reader=null;}if(!cancelled)controller.error(e);}
  },
  async cancel(reason){cancelled=true;aborter.abort();if(reader){try{await reader.cancel(reason);}catch{}try{reader.releaseLock();}catch{}reader=null;}}
 });
 // Cloudflare may use chunked transfer for custom streams; do not rely on the
 // Content-Length header being preserved on GET. The exact length is checked above.
 return new Response(stream,{headers});
}
export function storageScript(game){
 const base=legacyStorageScript();
 if(!game||game.platform!=='flash'||game.size<=PART)return base;
 if(game.size>LARGE_FLASH_MAX||!Array.isArray(game.parts)||game.parts.length!==Math.ceil(game.size/PART)||game.parts.some((p,i)=>!HEX.test(p.sha)||p.size!==Math.min(PART,game.size-i*PART)))throw Error('Invalid large Flash manifest');
 const gate=".test(u.pathname))return new Response('Not found'", afterGate=".test(u.pathname)&&u.pathname!=='/flash/game.swf')return new Response('Not found'";
 const asset='const r=await env.ASSETS.fetch(', afterAuth="if(u.pathname==='/flash/game.swf')return streamLargeFlash(req,env,h,FLASH_PARTS);"+asset;
 if(!base.includes(gate)||!base.includes(asset))throw Error('Storage script anchors missing');
 return 'const FLASH_PARTS='+JSON.stringify(game.parts.map(p=>({sha:p.sha,size:p.size})))+';\n'+streamLargeFlash.toString()+'\n'+base.replace(gate,afterGate).replace(asset,afterAuth);
}

// OPEN_READER_GAME_DELETE_V10: only dedicated cloud upload Workers are deletable.
async function deleteCloudGame(req,env,db,id){
 if(req.method!=='DELETE')err('Method not allowed',405);
 if(!ID.test(id||''))err('Only individually uploaded cloud games can be deleted here',400);
 if(!String(env.GAME_CF_API_TOKEN||'').trim())err('Administrator must configure GAME_CF_API_TOKEN',403);
 const old=await row(db,id);
 if(!old)return json({ok:true,deleted:true,alreadyAbsent:true});
 const g=JSON.parse(old.game);
 if(g.id!==id||g.cloudV5!==true||g.imported!==true||!HEX.test(g.version)||id!=='upload-'+g.version.slice(0,48))err('Not an independently uploaded game',409);
 if(!['ready','deleting'].includes(old.state))err('Wait for this upload to finish before deleting',409);
 const name=workerName(id),lock=crypto.randomUUID(),now=Date.now();
 // Pre-create auxiliary tables before the provider operation, so cleanup can be atomic.
 await db.prepare('CREATE TABLE IF NOT EXISTS arcade_game_artwork_v1 (id TEXT PRIMARY KEY,jpeg TEXT NOT NULL,revision TEXT NOT NULL)').run();
 await db.prepare('CREATE TABLE IF NOT EXISTS arcade_cloud_upload_error_v7 (id TEXT PRIMARY KEY,message TEXT NOT NULL,updated INTEGER NOT NULL)').run();
 // No uploading/republication while the deletion is pending; only one deletion at a time.
 const claimed=await db.prepare("UPDATE arcade_cloud_game_v5 SET state='deleting',lease=?,updated=? WHERE id=? AND (state='ready' OR (state='deleting' AND (lease IS NULL OR updated<?)))").bind(lock,now,id,now-600000).run();
 if(!claimed.meta.changes)err('Another deletion is in progress. Retry in a moment.',409);
 try{
  // Only target the server-derived name; never use a browser-provided Worker name or force=true.
  try{await cf(env,`/workers/scripts/${name}`,'DELETE');}
  catch(e){if(e.providerStatus!==404||e.accessDenied)throw e;
   // Confirm absence from the account inventory; do not mistake an unrelated 404 for deletion.
   const list=await cf(env,'/workers/scripts','GET');
   if(!Array.isArray(list.data)||list.data.some(w=>w.id===name||w.name===name))throw e;
  }
  // Keep cloud checkpoints intentionally. They remain recoverable if the same ROM is uploaded again.
  const guarded="EXISTS(SELECT 1 FROM arcade_cloud_game_v5 WHERE id=? AND state='deleting' AND lease=?)";
  const results=await db.batch([
   db.prepare('DELETE FROM arcade_game_artwork_v1 WHERE id=? AND '+guarded).bind(id,id,lock),
   db.prepare('DELETE FROM arcade_cloud_upload_error_v7 WHERE id=? AND '+guarded).bind(id,id,lock),
   db.prepare("DELETE FROM arcade_cloud_game_v5 WHERE id=? AND state='deleting' AND lease=?").bind(id,lock)
  ]);
  if(!results[2]?.meta?.changes)err('Deletion checkpoint changed; retry to reconcile',409);
  return json({ok:true,deleted:true,id});
 }catch(e){
  // Ambiguous provider errors may follow a successful deletion. Keep a visible retry card.
  await db.prepare("UPDATE arcade_cloud_game_v5 SET lease=NULL,updated=? WHERE id=? AND state='deleting' AND lease=?").bind(Date.now(),id,lock).run();
  throw e;
 }
}

export async function mergedCatalog(req,env){const r=await env.ASSETS.fetch(new Request(new URL('/arcade/games.json',req.url)));if(!r.ok)throw Error('Arcade catalog unavailable');const c=await r.json();try{if(!env.ARCADE_DB)throw Error('Arcade DB unavailable');await schema(env.ARCADE_DB);const rows=await env.ARCADE_DB.prepare("SELECT game,state FROM arcade_cloud_game_v5 WHERE state IN ('ready','deleting') ORDER BY updated DESC").all();const ids=new Set(c.games.map(g=>g.id));for(const x of rows.results){const g=JSON.parse(x.game);if(x.state==='deleting'){g.ready=false;g.cloudDeletePending=true;}if(!ids.has(g.id)){c.games.push(g);ids.add(g.id);}}}catch(e){console.error('GAME_CATALOG',e.message);c.cloudCatalogError='Cloud game catalog unavailable: '+e.message.slice(0,300);}return c;}
const PUBLISHED='v7-script-published';
const groupsOf=r=>{const m=JSON.parse(r.missing||'[]');return m.length&&typeof m[0]==='string'?m.map(h=>[h]):m;};
const sessionResult=(id,lease,buckets)=>({id,lease,buckets,missing:buckets.flat()});
async function assetSession(env,g,lease){const manifest={};for(const p of g.parts)manifest['/chunk/'+p.sha+'.part']={hash:p.cf,size:p.size};const a=await cf(env,`/workers/scripts/${workerName(g.id)}/assets-upload-session`,'POST',JSON.stringify({manifest}),null,'application/json');if(!a.data?.jwt||!Array.isArray(a.data.buckets))err('Invalid Cloudflare asset session',502);const buckets=a.data.buckets;const known=new Set(g.parts.map(p=>p.cf));const flat=buckets.flat();if(buckets.some(b=>!Array.isArray(b)||!b.length)||flat.some(h=>!known.has(h))||new Set(flat).size!==flat.length)err('Invalid Cloudflare upload buckets',502);const q=await env.ARCADE_DB.prepare('UPDATE arcade_cloud_game_v5 SET jwt=?,missing=?,updated=? WHERE id=? AND lease=? AND state=\'pending\'').bind(a.data.jwt,JSON.stringify(buckets),Date.now(),g.id,lease).run();if(!q.meta.changes)err('Upload lease changed',409);return sessionResult(g.id,lease,buckets);}
async function createStub(env,g){const stub=new FormData();stub.append('metadata',new Blob([JSON.stringify({main_module:'main.mjs',compatibility_date:'2025-06-01'})],{type:'application/json'}),'metadata.json');stub.append('main.mjs',new Blob(["export default {fetch(){return new Response('Not published',{status:404});}}"],{type:'application/javascript+module'}),'main.mjs');await cf(env,`/workers/scripts/${workerName(g.id)}`,'PUT',stub);}
async function openSession(env,g,lease,old){if(!old||(!old.jwt&&old.updated===0)){await createStub(env,g);return assetSession(env,g,lease);}try{return await assetSession(env,g,lease);}catch(e){if(e.providerStatus!==404)throw e;await createStub(env,g);return assetSession(env,g,lease);}}
async function uploadError(db,id,error){if(!ID.test(id||''))return;try{await db.prepare('CREATE TABLE IF NOT EXISTS arcade_cloud_upload_error_v7 (id TEXT PRIMARY KEY,message TEXT NOT NULL,updated INTEGER NOT NULL)').run();await db.prepare('INSERT INTO arcade_cloud_upload_error_v7(id,message,updated) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET message=excluded.message,updated=excluded.updated').bind(id,String(error.message||error).slice(0,500),Date.now()).run();}catch(e){console.error('GAME_UPLOAD_DIAGNOSTIC',e.message);}}
async function clearUploadError(db,id){try{await db.prepare('DELETE FROM arcade_cloud_upload_error_v7 WHERE id=?').bind(id).run();}catch{}}
// OPEN_READER_GAME_UX_V7
// V7 shared game artwork: dedicated D1 table; no game data or upload token required.
const ART_ID=/^[a-z0-9-]{1,60}$/, ART_MAX=256*1024, ART_PATH='/api/arcade/cloud/artwork';
export function jpegCoverDimensions(b){if(b.length<16||b[0]!==255||b[1]!==216||b[b.length-2]!==255||b[b.length-1]!==217)return null;let i=2;while(i+3<b.length){if(b[i++]!==255)return null;while(b[i]===255)i++;const m=b[i++];if(m===218||m===217)return null;if(m===1||m>=208&&m<=215)continue;const n=(b[i]<<8)|b[i+1];if(n<2||i+n>b.length)return null;if([192,193,194].includes(m)){if(n<8)return null;const height=(b[i+3]<<8)|b[i+4],width=(b[i+5]<<8)|b[i+6];return width&&height?{width,height}:null;}i+=n;}return null;}
async function artworkBody(req){if(Number(req.headers.get('Content-Length')||0)>ART_MAX)return null;if(!req.body)return null;const reader=req.body.getReader(),chunks=[];let size=0;try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>ART_MAX){await reader.cancel();return null;}chunks.push(value);}}finally{reader.releaseLock();}const b=new Uint8Array(size);let offset=0;for(const c of chunks){b.set(c,offset);offset+=c.length;}return b;}
function artworkBase64(b){let s='';for(let i=0;i<b.length;i+=8192)s+=String.fromCharCode(...b.subarray(i,i+8192));return btoa(s);}
async function gameArtwork(req,env){const u=new URL(req.url),path=u.pathname;if(path!==ART_PATH&&!path.startsWith(ART_PATH+'/'))return null;const list=path===ART_PATH,id=path.slice(ART_PATH.length+1),method=req.method;if(!list&&!ART_ID.test(id))return json({error:'Invalid game identity'},404);if(list?method!=='GET':!['GET','HEAD','PUT','DELETE'].includes(method))return json({error:'Method not allowed'},405);if(['PUT','DELETE'].includes(method)&&req.headers.get('Origin')!==u.origin)return json({error:'Same-origin required'},403);if(!env.ARCADE_DB)return json({error:'Game artwork storage unavailable'},503);
 try{const db=env.ARCADE_DB;await db.prepare('CREATE TABLE IF NOT EXISTS arcade_game_artwork_v1 (id TEXT PRIMARY KEY,jpeg TEXT NOT NULL,revision TEXT NOT NULL)').run();if(list){const r=await db.prepare('SELECT id,revision FROM arcade_game_artwork_v1 ORDER BY id').all();return json({covers:r.results||[]});}if(method==='GET'||method==='HEAD'){const row=await db.prepare('SELECT jpeg,revision FROM arcade_game_artwork_v1 WHERE id=?').bind(id).first();if(!row)return json({error:'No game cover'},404);const bytes=Uint8Array.from(atob(row.jpeg),c=>c.charCodeAt(0));return new Response(method==='HEAD'?null:bytes,{headers:{'Content-Type':'image/jpeg','Content-Length':String(bytes.length),'Cache-Control':'private,no-store','X-Content-Type-Options':'nosniff'}});}
 const catalog=await mergedCatalog(req,env);if(!catalog.games.some(g=>g.id===id))return json({error:'Game not found'},404);if(method==='DELETE'){await db.prepare('DELETE FROM arcade_game_artwork_v1 WHERE id=?').bind(id).run();return json({ok:true});}if(req.headers.get('Content-Type')!=='image/jpeg')return json({error:'Artwork must be JPEG'},415);const b=await artworkBody(req);if(!b)return json({error:'Artwork exceeds 256 KiB or is missing'},413);const d=jpegCoverDimensions(b);if(!d||d.width>600||d.height>900)return json({error:'Invalid JPEG or dimensions exceed 600 × 900'},400);const rev=crypto.randomUUID();await db.prepare('INSERT INTO arcade_game_artwork_v1(id,jpeg,revision) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET jpeg=excluded.jpeg,revision=excluded.revision').bind(id,artworkBase64(b),rev).run();return json({ok:true,revision:rev});}catch(e){console.error('GAME_ARTWORK',e.message);return json({error:'Game artwork storage unavailable'},503);}}

export async function cloudGameRoute(req,env){const u=new URL(req.url),path=u.pathname;const art=await gameArtwork(req,env);if(art)return art;if(path==='/arcade/games.json'&&req.method==='GET')return json(await mergedCatalog(req,env));if(/^\/games\/upload-[a-f0-9]{48}\/(?:index\.html)?$/.test(path)&&['GET','HEAD'].includes(req.method)){const a=await env.ASSETS.fetch(new Request(new URL('/games/',req.url),{method:req.method}));const h=new Headers(a.headers);h.set('Cross-Origin-Opener-Policy','same-origin');h.set('Cross-Origin-Embedder-Policy','credentialless');h.set('Cache-Control','private,no-store');return new Response(req.method==='HEAD'?null:a.body,{status:a.status,headers:h});}const flash=path.match(/^\/api\/arcade\/rom\/(upload-[a-f0-9]{48})\/([a-f0-9]{64})\/game\.swf$/);if(flash&&env.ARCADE_DB&&['GET','HEAD'].includes(req.method)){await schema(env.ARCADE_DB);const r=await row(env.ARCADE_DB,flash[1]);if(r?.state==='ready'){const g=JSON.parse(r.game);if(g.version!==flash[2]||g.platform!=='flash')return json({error:'Unknown Flash file'},404);const e=String(Math.floor(Date.now()/1000)+3600),sig=await hmac(r.secret,e);return new Response(null,{status:302,headers:{Location:`https://${workerName(g.id)}.${SUB}.workers.dev${g.size>PART?'/flash/game.swf':'/chunk/'+g.parts[0].sha+'.part'}?e=${e}&s=${sig}`,'Cache-Control':'private,no-store','Referrer-Policy':'no-referrer'}});}}if(!path.startsWith('/api/arcade/cloud/'))return null;
 try{if(!env.ARCADE_DB)err('Arcade DB unavailable',503);const db=env.ARCADE_DB;if(path.endsWith('/catalog')&&req.method==='GET')return json(await mergedCatalog(req,env));await schema(db);if(req.method!=='GET'&&req.headers.get('Origin')!==u.origin)err('Same-origin required',403);if(path.endsWith('/status')&&req.method==='GET')return json({configured:!!String(env.GAME_CF_API_TOKEN||'').trim(),revision:10});if(path.endsWith('/uploads')&&req.method==='GET'){await db.prepare('CREATE TABLE IF NOT EXISTS arcade_cloud_upload_error_v7 (id TEXT PRIMARY KEY,message TEXT NOT NULL,updated INTEGER NOT NULL)').run();const rows=await db.prepare("SELECT g.id,g.game,g.missing,g.updated,e.message FROM arcade_cloud_game_v5 g LEFT JOIN arcade_cloud_upload_error_v7 e ON e.id=g.id WHERE g.state='pending' ORDER BY g.updated DESC").all();return json({pending:rows.results.map(r=>{const g=JSON.parse(r.game),m=groupsOf(r).flat(),left=r.missing===null?g.size:g.parts.reduce((n,p)=>n+(m.includes(p.cf)?p.size:0),0);return {id:r.id,title:g.title,size:g.size,confirmed:g.size-left,error:r.message||null};})});}const id=u.searchParams.get('id');if(path==='/api/arcade/cloud/delete')return await deleteCloudGame(req,env,db,id);if(path.endsWith('/ticket')&&req.method==='GET'){if(!ID.test(id||''))err('Invalid game');const r=await row(db,id);if(!r||r.state!=='ready')err('Game not published',404);const e=String(Math.floor(Date.now()/1000)+3600);return json({base:`https://${workerName(id)}.${SUB}.workers.dev`,query:'?e='+e+'&s='+await hmac(r.secret,e)});}
 if(req.method!=='POST')err('Method not allowed',405);if(!String(env.GAME_CF_API_TOKEN||'').trim())err('Administrator must configure GAME_CF_API_TOKEN once',403);
 if(path.endsWith('/preflight')){await cf(env,'/workers/scripts','GET');await cf(env,'/workers/scripts/open-reader/assets-upload-session','POST',JSON.stringify({manifest:{}}),null,'application/json');return json({ok:true,revision:10,accountAccess:true,assetSessionAccess:true});}
 if(path.endsWith('/begin')){const input=await body(req),g=await normalize(input),old=await row(db,g.id);if(old?.state==='deleting')err('Finish deleting this game before uploading it again',409);if(old?.state==='ready')return json({ready:true,id:g.id});const candidate=String(input.clientLease||'');if(candidate&& !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(candidate))err('Invalid upload lease');const lease=candidate||crypto.randomUUID(),now=Date.now(),secret=old?.secret||hex(crypto.getRandomValues(new Uint8Array(32)));if(old&&candidate&&old.lease===candidate){if(old.jwt===PUBLISHED)return json(sessionResult(g.id,lease,[]));return json(await openSession(env,JSON.parse(old.game),lease,old));}if(old&&old.updated>now-3600000)err('An upload is already active; wait for its one-hour lease to expire or resume with the original tab',409);
 const ins=await db.prepare("INSERT INTO arcade_cloud_game_v5(id,game,secret,state,lease,updated,size) SELECT ?,?,?,'pending',?,?,? WHERE (SELECT count(*) FROM arcade_cloud_game_v5 WHERE id<>?)< ? AND (SELECT coalesce(sum(size),0) FROM arcade_cloud_game_v5 WHERE id<>?)+?<=? ON CONFLICT(id) DO UPDATE SET game=excluded.game,lease=excluded.lease,updated=excluded.updated,jwt=NULL,missing=NULL WHERE arcade_cloud_game_v5.state='pending' AND arcade_cloud_game_v5.updated<?").bind(g.id,JSON.stringify(g),secret,lease,now,g.size,g.id,LIMIT,g.id,g.size,CAP,now-3600000).run();if(!ins.meta.changes)err('Game quota reached or another upload active',409);
 try{return json(await openSession(env,g,lease,old));}catch(e){await db.prepare("UPDATE arcade_cloud_game_v5 SET updated=0,jwt=NULL,missing=NULL WHERE id=? AND lease=? AND state='pending'").bind(g.id,lease).run();await uploadError(db,g.id,e);throw e;}}
 if(!ID.test(id||''))err('Invalid game');const r=await row(db,id);if(r?.state==='ready'&&(path.endsWith('/finish')||path.endsWith('/resume')))return json({ready:true,id});if(!r||r.state!=='pending'||r.lease!==req.headers.get('X-Game-Lease'))err('Upload lease missing; select the original file in its original browser or retry after the lease expires',409);const g=JSON.parse(r.game),buckets=groupsOf(r),missing=buckets.flat();
 if(path.endsWith('/resume')){if(r.jwt===PUBLISHED)return json(sessionResult(id,r.lease,[]));return json(await openSession(env,g,r.lease,r));}
 if(path.endsWith('/part')||path.endsWith('/bucket')){if(!r.jwt||r.jwt===PUBLISHED)err('Upload session needs renewal; reselect the file',409);const requested=(u.searchParams.get('hashes')||u.searchParams.get('hash')||'').split(',');if(!requested.length||requested.some(h=>!HASH.test(h)||!g.parts.some(p=>p.cf===h))||new Set(requested).size!==requested.length)err('Invalid chunk group',409);if(requested.every(h=>!missing.includes(h)))return json({remaining:missing.length});const index=buckets.findIndex(b=>b.length===requested.length&&b.every(h=>requested.includes(h)));if(index<0)err('Upload must follow Cloudflare requested batches; reselect the file to resume',409);const ctype=req.headers.get('Content-Type')||'',raw=requested.reduce((n,h)=>n+g.parts.find(p=>p.cf===h).size,0);if(!ctype.startsWith('multipart/form-data; boundary=')||Math.ceil(raw/3)*4+requested.length*1024>95*1024**2||Number(req.headers.get('Content-Length')||0)>95*1024**2)err('Cloudflare upload batch exceeds request size limit',413);const a=await cf(env,'/workers/assets/upload?base64=true','POST',req.body,r.jwt,ctype);const next=buckets.filter((_,i)=>i!==index);if(next.length===0&&(!a.data?.jwt||a.status!==201))err('Cloudflare did not return a completion token; reselect to renew the session',502);if(next.length&&a.status===201)err('Cloudflare reported unexpected completion; reselect to reconcile the session',502);const q=await db.prepare('UPDATE arcade_cloud_game_v5 SET missing=?,jwt=?,updated=? WHERE id=? AND lease=? AND jwt=? AND missing=?').bind(JSON.stringify(next),next.length?r.jwt:a.data.jwt,Date.now(),id,r.lease,r.jwt,r.missing).run();if(!q.meta.changes)err('Upload changed during request; resume to reconcile',409);return json({remaining:next.flat().length});}
 if(path.endsWith('/finish')){if(missing.length)err('Some chunks are missing',409);if(!r.jwt)err('Upload session missing; reselect the file to recover',409);const name=workerName(id);if(r.jwt!==PUBLISHED){const meta={main_module:'main.mjs',compatibility_date:'2025-06-01',assets:{jwt:r.jwt,config:{run_worker_first:true,html_handling:'none',not_found_handling:'none'}},bindings:[{type:'assets',name:'ASSETS'},{type:'secret_text',name:'READ_KEY',text:r.secret}]};const form=new FormData();form.append('metadata',new Blob([JSON.stringify(meta)],{type:'application/json'}),'metadata.json');form.append('main.mjs',new Blob([storageScript(g)],{type:'application/javascript+module'}),'main.mjs');await cf(env,`/workers/scripts/${name}`,'PUT',form);const checkpoint=await db.prepare("UPDATE arcade_cloud_game_v5 SET jwt=?,updated=? WHERE id=? AND lease=? AND state='pending'").bind(PUBLISHED,Date.now(),id,r.lease).run();if(!checkpoint.meta.changes)err('Publication checkpoint failed; resume to reconcile',409);}await cf(env,`/workers/scripts/${name}/subdomain`,'POST',JSON.stringify({enabled:true,previews_enabled:false}),null,'application/json');const q=await db.prepare("UPDATE arcade_cloud_game_v5 SET state='ready',jwt=NULL,missing=NULL,lease=NULL,updated=? WHERE id=? AND lease=? AND state='pending'").bind(Date.now(),id,r.lease).run();const final=await row(db,id);if(final?.state!=='ready')err('Game publication succeeded but catalog registration failed; resume to retry',503);await clearUploadError(db,id);return json({ready:true,id});}
 err('Unknown upload action',404);}catch(e){if(env.ARCADE_DB&&req.method==='POST')await uploadError(env.ARCADE_DB,u.searchParams.get('id'),e);const response=json({error:e.message||'Upload failed',stage:e.stage||null,providerStatus:e.providerStatus||null,accessDenied:!!e.accessDenied},e.status||500);if(e.status===429)response.headers.set('Retry-After',e.retry||'2');return response;}}
