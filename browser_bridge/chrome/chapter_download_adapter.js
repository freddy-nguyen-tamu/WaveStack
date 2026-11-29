globalThis.__comicArchiverNativePlan = {digest:"5c60e2fa7c29ffde0e41c87b2b409d38067f0c9b158fe9e96f3e34b993caf9ec", plan:((() => {
 const canonical=document.querySelector('link[rel="canonical"]');
 const roots=[...document.querySelectorAll('.reading-content')];
 if(!canonical||roots.length!==1)throw Error('Missing native reader');
 const url=canonical.href;
 const images=[...roots[0].querySelectorAll('.page-break > img.wp-manga-chapter-img')];
 const ids=images.map(im=>im.id);
 if(!ids.length||ids.some(id=>!/^image-\d+$/.test(id)))throw Error('Missing native reader image IDs');
 const nums=ids.map(id=>Number(id.slice(6)));
 if(![0,1].includes(nums[0])||nums.some((n,i)=>n!==nums[0]+i)||new Set(ids).size!==ids.length)throw Error('Incomplete native reader slots');
 const items=ids.map((id,i)=>{const n=String(i+1);return {key:n,order:i+1,url:url+'#reader-page-'+n,filename:n.padStart(4,'0')+'.png',selector:'.page-break > img.wp-manga-chapter-img[id="'+id+'"]'};});
 return {url,items,total:items.length,loaded:images.filter(im=>im.complete&&im.naturalWidth>0&&im.naturalHeight>0).length};
})())};
