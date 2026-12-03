// Match the CLI's read retry / write reconciliation rule. Never replay a
// non-idempotent mutation after an ambiguous connection or server failure.
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
export function retryAfter(r, now=Date.now()){
 const v=r.headers.get('Retry-After'),n=Number(v),reset=r.headers.get('X-RateLimit-Remaining')==='0'?Number(r.headers.get('X-RateLimit-Reset'))*1000:0;
 return Math.max(60,Number.isFinite(n)?n:0, v&&!/^\d+$/.test(v)?Math.ceil((Date.parse(v)-now)/1000)||0:0,Math.ceil((reset-now)/1000)+3);
}
export async function providerFetch(url,opts={}, {fetcher=fetch,pause=sleep,readAttempts=3,timeout=20000}={}){
 const read=['GET','HEAD'].includes((opts.method||'GET').toUpperCase());
 for(let i=0;;i++){let r;try{r=await fetcher(url,{...opts,signal:opts.signal||AbortSignal.timeout(timeout)});}catch(e){if(!read||i>=readAttempts-1)throw e;await pause(500*2**i);continue;}
  if(!read||i>=readAttempts-1||![408,500,502,503,504].includes(r.status))return r;
  await r.body?.cancel().catch(()=>{});await pause(500*2**i);
 }
}
