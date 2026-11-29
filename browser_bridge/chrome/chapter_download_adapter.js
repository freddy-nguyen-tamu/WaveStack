globalThis.__comicArchiverNativePlan = {digest:"9393172407e938b88592176027f175e56ec3e36d4ad8395cdfb5418e80e52367", plan:((() => {
 const rules=[{"host":"manhwaread.com","prefix":"/manhwa/red-light/","root":"#imagesList","slots":".image-page[data-page]","child":" > img.reading-image","attr":"data-page","first":1,"key":"red-light"},{"host":"www.toongod.org","prefix":"/webtoon/cohabitation/","root":".reading-content","slots":".page-break > img.wp-manga-chapter-img[id]","child":"","attr":"id","first":0,"key":"cohabitation"},{"host":"toonily.com","prefix":"/serie/can-i-help-you-7638c564/","root":".reading-content","slots":".page-break > img.wp-manga-chapter-img[id]","child":"","attr":"id","first":0,"key":"can-i-help-you-ajeossi"},{"host":"toonz.to","prefix":"/manga/loser-team-201/","root":"main div:has(> div[data-page-index])","slots":":scope > div[data-page-index]","child":" > img[data-dimmable]","attr":"data-page-index","first":0,"key":"loser-team-201"}];
 const c=document.querySelector('link[rel="canonical"]');
 if(!c)throw Error('Missing canonical chapter');
 const url=c.href,u=new URL(url);
 const rule=rules.find(r=>u.hostname===r.host&&u.pathname.startsWith(r.prefix));
 if(!rule||u.origin!==location.origin)throw Error('Outside declared series');
 const roots=[...document.querySelectorAll(rule.root)];
 if(roots.length!==1)throw Error('Expected one reader root');
 const nodes=[...roots[0].querySelectorAll(rule.slots)];
 if(!nodes.length)throw Error('Native page slots absent');
 let loaded=0;
 const items=nodes.map((node,i)=>{
   const n=i+rule.first,v=node.getAttribute(rule.attr)||'';
   const good=rule.attr==='id'?v==='image-'+n:rule.attr==='alt'?v.endsWith(' Page '+n):v===String(n);
   if(!good)throw Error('Native slot order invalid at '+(i+1));
   const ims=rule.child?[...node.querySelectorAll(rule.child.trim().slice(1).trim())]:[node];
   if(ims.length>1||(rule.key==='red-light'&&(ims.length!==1||ims[0].alt!=='Page '+n))||(rule.key==='loser-team-201'&&ims.length&&ims[0].alt!=='Page '+(i+1)))throw Error('Native slot identity mismatch');
   if(ims[0]?.complete&&ims[0].naturalWidth>0&&ims[0].naturalHeight>0)loaded++;
   const selector=rule.slots.replace(/\[(?:data-page|data-page-index|id|alt)\]$/, '['+rule.attr+'='+JSON.stringify(v)+']')+rule.child;
   const k=String(i+1);return {key:k,order:i+1,url:url+'#reader-page-'+k,filename:k.padStart(4,'0')+'.png',selector};
 });
 return {url,items,total:items.length,loaded};
})())};
