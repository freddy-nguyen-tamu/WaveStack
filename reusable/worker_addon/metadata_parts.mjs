// Immutable, verified metadata pieces. Publish the descriptor last using the
// caller's original compare-and-swap SHA; never change an existing piece.
const FORMAT='open-reader-metadata-parts-v2', PART=384*1024, te=new TextEncoder(),td=new TextDecoder();
const validHash=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const digest=async b=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),x=>x.toString(16).padStart(2,'0')).join('');
const fail=(m,status=502)=>{throw Object.assign(Error(m),{status})};
const partPath=(path,i,sha)=>`${path}.parts/${String(i).padStart(6,'0')}-${sha}.bin`;
function descriptor(bytes){try{const j=JSON.parse(td.decode(bytes));return j?.format===FORMAT?j:null}catch{return null}}
export async function readPartitioned(store,path,raw,unpack){
 const d=descriptor(raw);if(!d)return raw;
 if(!Number.isSafeInteger(d.size)||d.size<1||!validHash(d.sha)||!Array.isArray(d.parts)||!d.parts.length)fail('Invalid partitioned metadata descriptor');
 let size=0;for(const p of d.parts){if(!validHash(p.sha)||!Number.isSafeInteger(p.size)||p.size<1||p.size>900*1024||!Number.isSafeInteger(size+p.size))fail('Invalid metadata piece');size+=p.size;}if(size!==d.size)fail('Metadata descriptor size mismatch');
 // Respect the existing per-invocation subrequest budget. A descriptor must
 // never be reported as valid if the Worker cannot verify all its pieces.
 if(d.parts.length>35||size>24*1024*1024)fail('Metadata exceeds single Worker verification budget',413);
 const out=new Uint8Array(size);let at=0;
 for(const [i,p] of d.parts.entries()){
  const candidates=[partPath(path,i,p.sha),`${path}.parts/${String(i).padStart(3,'0')}-${p.sha}.bin`,`${path}.parts/${p.sha}.bin`];
  if(p.path!==undefined){if(typeof p.path!=='string'||!p.path.startsWith(path+'.parts/')||!/^[-a-zA-Z0-9_.\/]+$/.test(p.path)||p.path.split('/').some(x=>x==='..'||x==='.'))fail('Unexpected metadata part path');candidates.unshift(p.path);}
  let f=null;for(const candidate of new Set(candidates)){f=await store.meta(candidate,true);if(f)break;}
  if(!f)fail('Missing metadata piece');const b=unpack(f);if(b.length!==p.size||await digest(b)!==p.sha)fail('Metadata piece integrity mismatch');out.set(b,at);at+=b.length;
 }
 if(await digest(out)!==d.sha)fail('Metadata integrity mismatch');return out;
}
export async function writePartitioned(store,path,bytes,sha,unpack){
 if(!(bytes instanceof Uint8Array))bytes=new Uint8Array(bytes);
 if(bytes.length<=PART)return store.put(path,bytes,sha);
 const count=Math.ceil(bytes.length/PART);if(count>12)fail('Metadata write requires more than one Worker transaction; previous index retained',413);
 const parts=[];
 for(let i=0;i<count;i++){const b=bytes.subarray(i*PART,(i+1)*PART),hash=await digest(b),p=partPath(path,i,hash);let old=await store.meta(p,true);if(!old){try{await store.put(p,b)}catch(e){old=await store.meta(p,true);if(!old)throw e;}if(!old)old=await store.meta(p,true);}
  if(!old)fail('Metadata piece not verified',503);const got=unpack(old);if(got.length!==b.length||await digest(got)!==hash)fail('Immutable metadata piece collision',409);parts.push({path:p,sha:hash,size:b.length});}
 return store.put(path,te.encode(JSON.stringify({format:FORMAT,size:bytes.length,sha:await digest(bytes),parts})),sha);
}
