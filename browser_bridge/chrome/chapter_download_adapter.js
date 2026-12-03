globalThis.__comicArchiverNativePlan = {digest:"0231ee66d2de65d6a59ec63d885aa502b1202b87ddd575cf9c191be2ad1035b9", plan:((() => {
 const url=document.querySelector('link[rel="canonical"]')?.href||location.href;
 const empty=()=>({url,items:[],loaded:0,total:0});
 if(!/^https:\/\/toonz\.to\/manhwa\/(where-tangents-meet|spirit-fingers|dead-days|super-secret)\/chapter\/\d+(?:\.\d+)?$/.test(url)) return empty();
 const roots=document.querySelectorAll('main div.fixed.inset-0.overflow-y-auto.bg-black');
 if(roots.length!==1) return empty();
 const root=roots[0], wrappers=[...root.querySelectorAll('[data-page-index]')];
 let total=0,strip=wrappers.length>0;
 if(strip){
   if(wrappers.some((w,i)=>w.getAttribute('data-page-index')!==String(i))) return empty();
   total=wrappers.length;
 } else {
   const counters=new Set([...root.querySelectorAll('span.tabular-nums')].map(el=>el.textContent.trim().match(/^(\d+)\s*\/\s*(\d+)$/)).filter(Boolean).map(m=>Number(m[1])+'/'+Number(m[2])));
   if(counters.size!==1) return empty();
   const [cur,count]=[...counters][0].split('/').map(Number);
   if(!Number.isInteger(cur)||cur<1||cur>count) return empty();
   total=count;
 }
 if(!Number.isInteger(total)||total<1||total>2000) return empty();
 const items=Array.from({length:total},(_,i)=>{const key=String(i+1);return {key,order:i+1,url:url+'#reader-page-'+key,filename:key.padStart(4,'0')+'.png',selector:strip?'[data-page-index="'+i+'"] > img[data-dimmable]':'img[data-dimmable][alt="Page '+key+'"]'};});
 const loaded=items.filter(x=>{const im=root.querySelector(x.selector);return im?.complete&&im.naturalWidth>0&&im.naturalHeight>0&&!im.currentSrc.startsWith('data:');}).length;
 return {url,items,loaded,total};
})())};
