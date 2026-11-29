import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {Worker} from 'node:worker_threads';
import worker from '../reusable/worker_addon/panel_replacement_worker.mjs';
if(!globalThis.crypto)globalThis.crypto=webcrypto;
const origin='https://reader.example.test',password='test-reader-password-123456',key='test-long-key-123456789012345678901234567890';
const paths=['/','/arcade/bloody-roar-2/','/arcade/bloody-roar-2/index.html','/arcade/chaos-faction-2/','/arcade/arcade_codec.js','/fable/'];
const env={ASSETS:{fetch:async req=>paths.includes(new URL(req.url).pathname)?new Response('fixture',{headers:{'Content-Type':new URL(req.url).pathname.endsWith('.js')?'application/javascript':'text/html'}}):new Response('missing',{status:404})},READER_ADMIN_PASSWORD:password,READER_SESSION_HMAC_KEY:key};
const call=(path,opts={})=>worker.fetch(new Request(origin+path,opts),env);
assert.equal((await call('/arcade/bloody-roar-2/')).status,302);
assert.equal((await call('/arcade/arcade_codec.js')).status,401);
const login=await call('/api/admin/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({password})});assert.equal(login.status,200);
const cookie=login.headers.get('set-cookie').split(';')[0];
for(const path of paths){const response=await call(path,{headers:{Cookie:cookie}});assert.equal(response.status,200,path);const psx=path.startsWith('/arcade/bloody-roar-2/');assert.equal(response.headers.get('Cross-Origin-Opener-Policy'),psx?'same-origin':null,path);assert.equal(response.headers.get('Cross-Origin-Embedder-Policy'),psx||path.endsWith('.js')?'credentialless':null,path);}
const fallback=await call('/arcade/bloody-roar-2/?performance=compat',{headers:{Cookie:cookie}});assert.equal(fallback.status,200);assert.equal(fallback.headers.get('Cross-Origin-Opener-Policy'),null);
const code=readFileSync(new URL('../reusable/arcade/arcade.js',import.meta.url),'utf8');
const selection=code.slice(code.indexOf('const performanceParams='),code.indexOf('function gpuProbe()'))+'\nresult={renderer:currentRenderer(),threads:threadedPSX()};';
for(const [search,isolated,cores,renderer,threads] of [['',true,8,'auto',true],['?performance=compat',true,8,'auto',false],['',false,8,'auto',false],['',true,1,'auto',false],['?renderer=webgl',true,4,'webgl',true],['?renderer=invalid',false,4,'auto',false]]){
 const c={location:{search},window:{crossOriginIsolated:isolated},navigator:{hardwareConcurrency:cores},SharedArrayBuffer,URLSearchParams};vm.runInNewContext(selection,c);assert.equal(c.result.renderer,renderer);assert.equal(c.result.threads,threads);
}
const codec=readFileSync(new URL('../reusable/arcade/arcade_codec.js',import.meta.url),'utf8');
vm.runInThisContext(codec);
const raw=new Uint8Array(1000000).fill(17);const wire=await ArcadeCodec.encodeSave(raw);assert.ok(wire.startsWith('gzip:'));assert.deepEqual(await ArcadeCodec.decodeSave(wire),raw);
const tiny=Uint8Array.of(1,2,3,4);assert.deepEqual(await ArcadeCodec.decodeSave(await ArcadeCodec.encodeSave(tiny)),tiny);
await assert.rejects(ArcadeCodec.decodeSave('unknown:abc'));
// Real separate Node worker exercises the exact browser worker handler via a small adapter.
const encoded=await new Promise((resolve,reject)=>{const w=new Worker(`const {parentPort}=require('node:worker_threads');global.WorkerGlobalScope=Object;global.postMessage=x=>parentPort.postMessage(x);${codec}\nparentPort.on('message',data=>global.onmessage({data}));`,{eval:true});w.once('message',m=>{w.terminate();m.error?reject(Error(m.error)):resolve(m.wire)});w.once('error',reject);w.postMessage({bytes:raw});});
assert.deepEqual(await ArcadeCodec.decodeSave(encoded),raw);
assert.match(code,/EJS_threads:psx&&threadedPSX\(\)/);assert.match(code,/preferredRenderer:renderer/);assert.match(code,/X-Arcade-Base-Revision/);assert.match(code,/Confirm resumed game/);
console.log('PASS arcade isolation/auth scope, compatibility route, runtime selection, exact cloud wire roundtrip, real separate codec worker, save safeguards');
