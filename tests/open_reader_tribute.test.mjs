import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {tributeRoute} from '../reusable/worker_addon/tribute_worker.mjs';
const origin='https://reader.example.test', base='https://api.github.com/repos/test-owner/open-reader-tribute';
const schema='open-reader-tribute-v1', blobs=new Map(), trees=new Map(), commits=new Map();
let counter=1;const sha=()=>String(counter++).padStart(40,'0'), initial=sha();let head=initial, tree=sha();
let files=new Map([['index.json',Buffer.from(JSON.stringify({schema,profiles:[]}))]]);trees.set(tree,files);commits.set(head,tree);
let conflict=false, repoPrivate=true, requests=[];
const json=(x,status=200)=>Response.json(x,{status});
globalThis.fetch=async (url,opts)=>{assert.ok(url.startsWith(base),'fixed repository only');assert.equal(opts.headers.Authorization,'Bearer scoped');const u=new URL(url),p=u.pathname.slice(new URL(base).pathname.length),m=opts.method,data=opts.body?JSON.parse(opts.body):null;requests.push([m,p]);
 if(p==='')return json({private:repoPrivate,id:123,name:'open-reader-tribute',owner:{login:'test-owner'},default_branch:'main'});
 if(p==='/git/ref/heads/main')return json({object:{sha:head}});
 if(p.startsWith('/contents/')){const t=commits.get(u.searchParams.get('ref')),f=trees.get(t)?.get(decodeURIComponent(p.slice(10)));return f?json({type:'file',size:f.length,encoding:'base64',content:f.toString('base64')}):json({},404);}
 if(p.startsWith('/git/commits/')&&m==='GET')return json({tree:{sha:commits.get(p.split('/').at(-1))}});
 if(p==='/git/blobs'){const b=Buffer.from(data.content,'base64'),h=createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex');blobs.set(h,b);return json({sha:h},201);}
 if(p==='/git/trees'){const next=new Map(trees.get(data.base_tree));for(const e of data.tree){if(e.sha===null)assert.ok(next.delete(e.path));else next.set(e.path,blobs.get(e.sha));}const h=sha();trees.set(h,next);return json({sha:h},201);}
 if(p==='/git/commits'){const h=sha();commits.set(h,data.tree);return json({sha:h},201);}
 if(p==='/git/refs/heads/main'){assert.equal(data.force,false);if(conflict){conflict=false;return json({},422);}head=data.sha;files=trees.get(commits.get(head));return json({object:{sha:head}});}
 throw Error('Unexpected '+m+' '+p);
};
const deps={githubConfigured:()=>true,mintGithubToken:async(env,scope)=>{assert.deepEqual(scope,{repositories:['open-reader-tribute'],permissions:{contents:'write'}});return {token:'scoped',permissions:{contents:'write'},repositories:[{name:'open-reader-tribute',id:123}],expires_at:new Date(Date.now()+3600000).toISOString()};},boundedBody:async(req,max)=>{const b=new Uint8Array(await req.arrayBuffer());return b.length<=max?b:null;}};
const env={GITHUB_OWNER:'test-owner',GITHUB_APP_ID:'1',GITHUB_APP_INSTALLATION_ID:'2'};
const call=(suffix='',method='GET',body,source=origin)=>tributeRoute(new Request(origin+'/api/tribute'+suffix,{method,headers:{Origin:source,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})}),env,deps);
const image={base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aAWsAAAAASUVORK5CYII='};
let r=await call();assert.equal(r.status,200);assert.deepEqual((await r.json()).profiles,[]);
const draft={name:'Same name',body:'Details https://example.com <script>no</script>',avatar:image,images:[image]};
r=await call('','POST',draft);assert.equal(r.status,201);const first=(await r.json()).profile;assert.ok(first.id);assert.ok(first.avatar.endsWith('.png'));assert.equal(files.size,3,'same image deduplicated within profile');
r=await call('','POST',draft);assert.equal(r.status,201);const second=(await r.json()).profile;assert.notEqual(first.id,second.id);
r=await call();assert.equal((await r.json()).profiles.length,2);
r=await call('/'+first.id+'/image/'+first.avatar);assert.equal(r.status,200);assert.equal(r.headers.get('Content-Type'),'image/png');assert.equal(Buffer.from(await r.arrayBuffer()).toString('base64'),image.base64);
r=await call('/'+first.id);assert.equal((await r.json()).profile.body,draft.body);
const edited={name:'Renamed',body:'Updated',avatar:first.avatar,images:[],revision:first.revision};
r=await call('/'+first.id,'PUT',edited);assert.equal(r.status,200);const updated=(await r.json()).profile;assert.equal(updated.name,'Renamed');assert.notEqual(updated.revision,first.revision);assert.equal(updated.avatar,first.avatar);
r=await call('/'+first.id,'PUT',edited);assert.equal(r.status,409);
r=await call('/'+first.id,'DELETE',{revision:first.revision});assert.equal(r.status,409);
r=await call('','POST',draft,'https://other.test');assert.equal(r.status,403);
r=await call('','POST',{...draft,avatar:{base64:Buffer.from('<svg>test</svg>').toString('base64')}});assert.equal(r.status,415);
r=await call('','POST',{...draft,avatar:first.avatar});assert.equal(r.status,400);
const unchanged=head;conflict=true;r=await call('/'+first.id,'PUT',{...edited,revision:updated.revision});assert.equal(r.status,409);assert.equal(head,unchanged);
r=await call('/'+first.id,'DELETE',{revision:updated.revision});assert.equal(r.status,200);assert.ok(![...files.keys()].some(k=>k.startsWith('profiles/'+first.id+'/')));
r=await call('/'+first.id);assert.equal(r.status,404);r=await call('/'+first.id+'/image/'+first.avatar);assert.equal(r.status,404);
r=await call('/'+second.id);assert.equal(r.status,200,'same-name second profile survives');
repoPrivate=false;r=await call();assert.equal(r.status,503);repoPrivate=true;
assert.equal(await tributeRoute(new Request(origin+'/api/other'),env,deps),null);
console.log('PASS Tribute repository CRUD, UUID duplicates, image bytes, revisions, CSRF, media validation, conflict, delete, private-only repository and route isolation');
