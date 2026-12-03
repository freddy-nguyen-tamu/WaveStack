import assert from 'node:assert/strict';
import worker from '../reusable/worker_addon/panel_replacement_worker.mjs';
const origin='https://open-reader.example.test';
const modules=['/open-reader-save-worker.js','/tiers/pack_upload.mjs','/courses/course_upload.mjs','/courses/archive_zip.mjs','/manual-direct-upload.js'];
const assets=new Map(modules.map(x=>[x,'export const code = true;']));
const env={ASSETS:{fetch:async r=>{const path=new URL(r.url).pathname;return assets.has(path)?new Response(r.method==='HEAD'?null:assets.get(path),{headers:{'Content-Type':'text/javascript','Set-Cookie':'invalid=1'}}):new Response('missing',{status:404});}},READER_SESSION_HMAC_KEY:'test-key'};
const call=(path,method='GET')=>worker.fetch(new Request(origin+path,{method}),env);
for(const path of modules){const r=await call(path);assert.equal(r.status,200,path);assert.match(r.headers.get('Content-Type'),/javascript/);assert.equal(r.headers.has('Set-Cookie'),false);assert.equal(await r.text(),assets.get(path));}
assert.equal((await call(modules[0])).headers.get('Service-Worker-Allowed'),'/');
assert.equal(await (await call(modules[0],'HEAD')).text(),'');
for(const path of ['/api/course-archives/token','/api/tierlists/token','/api/tribute','/api/admin/session','/library.json','/courses/private/People.html','/tiers/app.mjs']){const r=await call(path);assert.equal(r.status,path.endsWith('.html')?302:401,path);}
assert.equal((await call(modules[0],'POST')).status,401);
assets.delete(modules[2]);assert.equal((await call(modules[2])).status,404);
console.log('PASS public static bootstrap graph only; private data and mutation routes remain gated');
