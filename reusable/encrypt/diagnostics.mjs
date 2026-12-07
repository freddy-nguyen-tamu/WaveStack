// Read-only diagnostics. No archive changes, no cache-busting image requests.
export function sampleOrdered(items, max) {
 const n=Math.min(items.length,max);if(!n)return [];if(n===1)return [items[0]];
 return Array.from({length:n},(_,i)=>items[Math.round(i*(items.length-1)/(n-1))]);
}
export function readerSamples(manifest, max=6) {
 if(!Array.isArray(manifest?.chapters))throw Error('Reader manifest has no chapters');
 const pages=[];for(const ch of manifest.chapters){if(!Array.isArray(ch.images))throw Error('Reader chapter has no ordered images');for(let i=0;i<ch.images.length;i++){const p=ch.images[i];if(p?.placeholder===true)continue;pages.push({chapter:String(ch.id),page:i+1,url:p?.url,sha256:p?.sha256});}}
 return {total:pages.length,samples:sampleOrdered(pages,max)};
}
export function snapshotEvidence(r){if(!r)return null;return Object.fromEntries(['repo','head','tree','branch','commits','liveBytes','reachableBlobBytes','historicalOnlyBytes','reportedBytes','files','indexed','issues'].filter(k=>r[k]!==undefined).map(k=>[k,Array.isArray(r[k])?[...r[k]]:r[k]]));}
export async function verifyReaderPage(sample,{origin,fetcher,digest}){
 const base=new URL(origin),url=new URL(sample.url,base);
 if(url.origin!==base.origin||!/^\/api\/(?:github-image|manual-image)\//.test(url.pathname))throw Error('Sample is not a same-origin GitHub reader route');
 if(!/^[a-f0-9]{64}$/.test(sample.sha256||''))throw Error('Manifest has no valid image digest');
 const r=await fetcher(url.href,{method:'GET',credentials:'same-origin',cache:'no-store',redirect:'error'});
 if(!r.ok)throw Error('Reader HTTP '+r.status+(r.headers.get('Retry-After')?' · retry-after '+r.headers.get('Retry-After'):''));
 if(!/^image\//i.test(r.headers.get('Content-Type')||''))throw Error('Reader did not return an image');
 const bytes=new Uint8Array(await r.arrayBuffer());if(!bytes.length||await digest(bytes)!==sample.sha256)throw Error('Reader image digest mismatch');
 return {bytes:bytes.length,sha256:sample.sha256};
}
