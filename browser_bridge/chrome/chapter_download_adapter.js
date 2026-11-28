globalThis.__comicArchiverNativePlan = {digest:"51cd14b17e89198b64b0f747fd447b7bd2db4311476a320abf9952a390697c42", plan:((() => {
 const url=location.href;
 const progress=document.querySelector('.reader-progress[role="progressbar"][aria-valuemax]');
 const root=document.querySelector('.reader__paged');
 if(!progress||!root) throw Error('Missing native reader controls');
 const total=Number(progress.getAttribute('aria-valuemax'));
 const controls=[...progress.querySelectorAll('button.reader-progress__seg')];
 if(!Number.isInteger(total)||total<1||total>2000||controls.length!==total||
    controls.some((b,i)=>b.getAttribute('aria-label')!=='Page '+(i+1))) throw Error('Incomplete native page controls');
 const items=controls.map((_,i)=>{const n=String(i+1);return {key:n,order:i+1,url:url+'#reader-page-'+n,
 filename:n.padStart(4,'0')+'.png',selector:'.swiper-slide-active img.reader-img[alt="page '+n+'"]'};});
 return {url,items,total,loaded:[...root.querySelectorAll('img.reader-img')].filter(im=>im.complete&&im.naturalWidth>0&&im.naturalHeight>0).length};
})())};
