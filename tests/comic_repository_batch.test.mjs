import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
if(!globalThis.crypto)globalThis.crypto=webcrypto;
import {GitArchive,gitSha} from '../reusable/encrypt/git.mjs';
import {digest,restoreStorage} from '../reusable/encrypt/codec.mjs';
const id=n=>n.toString(16).padStart(40,'0');
test('shared repository writes a single non-forced commit and preserves unrelated entries',async()=>{
 const repo='open-reader',path='overrides/comic/one.png',raw=new Uint8Array([1,2,3,4]),sha=await digest(raw);let head=id(1),tree=id(2),blob=await gitSha(raw),encoded=raw,updates=0,commits=0;
 const git=new GitArchive('owner','token',{pause:async()=>{},fetcher:async(url,opts)=>{
  const u=new URL(url),p=u.pathname.replace('/repos/owner/open-reader',''),body=opts.body?JSON.parse(opts.body):null;
  if(p==='')return Response.json({name:repo,private:true,owner:{login:'owner'},default_branch:'main'});
  if(p==='/git/matching-refs/heads/')return Response.json([{ref:'refs/heads/main',object:{sha:head,type:'commit'}}]);
  if(p==='/git/matching-refs/tags/')return Response.json([]);
  if(p.startsWith('/git/commits/')&&opts.method==='GET')return Response.json({sha:head,tree:{sha:tree}});
  if(p.startsWith('/git/trees/')&&opts.method==='GET')return Response.json({sha:tree,tree:[],truncated:false});
  if(p.startsWith('/contents/'))return Response.json({type:'file',path,size:raw.length,sha:blob});
  if(p.startsWith('/git/blobs/'))return new Response(encoded);
  if(p==='/git/blobs'){encoded=Uint8Array.from(atob(body.content),c=>c.charCodeAt(0));blob=await gitSha(encoded);return Response.json({sha:blob});}
  if(p==='/git/trees'){assert.equal(body.base_tree,id(2));assert.equal(body.tree[0].path,path);return Response.json({sha:id(3)});}
  if(p==='/git/commits'){assert.deepEqual(body.parents,[id(1)]);assert.equal(body.tree,id(3));commits++;return Response.json({sha:id(4)});}
  if(p==='/git/refs/heads/main'){assert.equal(body.force,false);assert.equal(body.sha,id(4));updates++;head=id(4);tree=id(3);return Response.json({});}
  throw Error('Unexpected '+p);
 }});
 await git.processBatch([{repo,path,sha}],true);assert.equal(updates,1);assert.equal(commits,1);assert.deepEqual(await restoreStorage(encoded,sha),raw);
 await git.processBatch([{repo,path,sha}],true);assert.equal(updates,1);
});
