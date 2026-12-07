// Shared GitHub transport: bounded read retries; mutations are never replayed
// here. Callers reconcile immutable writes/read back checkpoints themselves.
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
export function retryAfter(r, now=Date.now()){
 const v=r.headers.get('Retry-After'),n=Number(v),reset=r.headers.get('X-RateLimit-Remaining')==='0'?Number(r.headers.get('X-RateLimit-Reset'))*1000:0;
 return Math.ceil(Math.max(60,Number.isFinite(n)?n:0,v&&!/^\d+$/.test(v)?(Date.parse(v)-now)/1000||0:0,(reset-now)/1000+3));
}
export async function normalizeQuota(r){
 if(![403,429,503].includes(r.status))return r;
 const detail=r.status===429?'':await r.clone().text().catch(()=>''),daily=/(?:daily|per day).{0,60}(?:request|row|quota|limit)|(?:error(?: code)?[\s:"']*1027\b)/i.test(detail);
 if(r.status!==429&&!daily&&!r.headers.has('Retry-After')&&r.headers.get('X-RateLimit-Remaining')!=='0'&&!/secondary rate limit|abuse detection|rate limit exceeded|error(?: code)?[\s:"']*1015\b/i.test(detail))return r;
 const h=new Headers(r.headers);h.set('Retry-After',String(Math.max(retryAfter(r),daily?Math.ceil((86400000-Date.now()%86400000)/1000)+5:0)));return new Response(r.body,{status:429,headers:h});
}
export async function providerFetch(url,opts={}, {fetcher=fetch,pause=sleep,readAttempts=2,timeout=20000}={}){
 const read=['GET','HEAD'].includes((opts.method||'GET').toUpperCase());
 // Large raw reads are retried by the next ranged request, not by a streaming
 // response whose remaining subrequest budget may already be exhausted.
 if(/github\.raw/i.test(new Headers(opts.headers).get('Accept')||''))readAttempts=1;
 for(let i=0;;i++){let r;try{r=await fetcher(url,{...opts,signal:opts.signal||AbortSignal.timeout(timeout)});}catch(e){if(!read||i>=readAttempts-1||e.status===413)throw e;await pause(500*2**i);continue;}
  r=await normalizeQuota(r);if(!read||i>=readAttempts-1||![408,500,502,503,504].includes(r.status))return r;
  await r.body?.cancel().catch(()=>{});await pause(500*2**i);
 }
}
// Per invocation, not global mutable request context. Leave six requests for
// authentication and other existing Worker services; every retry is counted.
export function providerBudget(max=44,fetcher=fetch){let count=0;return {get used(){return count;},get remaining(){return max-count;},fetch:(url,opts)=>providerFetch(url,opts,{fetcher:(u,o)=>{if(count>=max)throw Object.assign(Error('Worker subrequest budget reached; retry from verified checkpoint or request a smaller range'),{status:413});count++;return fetcher(u,o);}})};}
// Existing core transport already has its own retries/reconciliation; only
// normalize the upstream throttling response, without introducing new retries.
export async function githubGuardFetch(url,opts={}){return normalizeQuota(await fetch(url,opts));}

