globalThis.__comicArchiverNativePlan = {digest:"1ba40637a9d2f42ea6dde07892c1bfffceb68df2819902e394194ab3e52881fc", plan:((() => {
const routes=[{"key": "shin-cau-be-but-chi", "host": "truyentuoitho.com", "path": "/manga/shin-cau-be-but-chi/tap-(\\d+)/?", "root": "#comic-wrap"}, {"key": "ban-cung-lop-dam-dang", "host": "www.dede.city", "path": "/story/ban-cung-lop-dam-dang/(01-70)-649/?", "root": ".chapter-content"}, {"key": "freshman", "host": "manga18.club", "path": "/manhwa/freshman/chap-(\\d+(?:\\.\\d+)?)/?", "root": "#chapter_boxImages"}, {"key": "sweat-and-soap", "host": "toonz.to", "path": "/manga/sweat-and-soap(?:-3ol8w)?/chapter/(\\d+(?:\\.\\d+)?)(?:-[a-z0-9]+)?/?", "root": "main div.fixed.inset-0.overflow-y-auto.bg-black"}, {"key": "partner-roulette", "host": "manhwaread.com", "path": "/manhwa/partner-roulette/chapter-(\\d+(?:\\.\\d+)?)(?:-[a-z0-9]+)*/?", "root": "#imagesList"}, {"key": "fight-class-3", "host": "www.fightclass3.com", "path": "/manga/fight-class-3-chapter-(\\d+(?:[-.]\\d+)?)/?", "root": ".chapter-content"}], match=routes.filter(r=>location.host===r.host&&new RegExp('^(?:'+r.path+')$').test(location.pathname));
if(match.length!==1)throw Error('Native chapter route is outside installed adapter catalog');
const {key,root:rootSel}=match[0], root=document.querySelector(rootSel), url=location.origin+location.pathname;
if(!root||document.querySelectorAll(rootSel).length!==1)throw Error('Native reader root unavailable');
let nodes=[],selectors=[];
const q=s=>JSON.stringify(s), all=s=>[...root.querySelectorAll(s)];
if(key==='shin-cau-be-but-chi'){
 nodes=all('.page-box img[alt*="Trang "]'); selectors=nodes.map((x,i)=>{if(!new RegExp('\\bTrang\\s+'+(i+1)+'$').test(x.alt))throw Error('Shin slot numbering');return '.page-box img[alt='+q(x.alt)+']:not(.mtp-blur-wrapper img)';});
}else if(key==='ban-cung-lop-dam-dang'){
 nodes=all('.chapter-content__p > img').filter(x=>/\/\d+\.webp$/.test(x.getAttribute('data-src')||x.getAttribute('src')||''));
 selectors=nodes.map(x=>{const u=x.getAttribute('data-src')||x.getAttribute('src');const p=x.parentElement;if(p.parentElement!==root||p.tagName!=='P')throw Error('Unexpected combined reader wrapper');const n=[...root.children].filter(y=>y.tagName==='P').indexOf(p)+1;return 'p.chapter-content__p:nth-of-type('+n+') > img[src='+q(u)+']';});
}else if(key==='freshman'){
 nodes=all('.imageChap > img.image-chapter'); selectors=nodes.map((x,i)=>{const u=x.getAttribute('data-src')||x.getAttribute('src');if(!u)throw Error('Freshman slot missing identity');return '.imageChap > img.image-chapter:is([data-src='+q(u)+'],[src='+q(u)+'])';});
}else if(key==='sweat-and-soap'){
 nodes=all('[data-page-index]');selectors=nodes.map((x,i)=>{if(x.getAttribute('data-page-index')!==String(i))throw Error('Toonz slot numbering');return '[data-page-index="'+i+'"] > img[data-dimmable]';});
}else if(key==='partner-roulette'){
 nodes=all('.image-page[data-page]');selectors=nodes.map((x,i)=>{if(x.getAttribute('data-page')!==String(i+1))throw Error('Partner slot numbering');return '.image-page[data-page="'+(i+1)+'"] > img.reading-image';});
}else{
 nodes=all('img.chapter-img.wp-manga-chapter-img');selectors=nodes.map((x,i)=>{if(!new RegExp('\\bImage\\s+'+(i+1)+'$').test(x.alt))throw Error('Fight slot numbering');return 'img.chapter-img.wp-manga-chapter-img[alt='+q(x.alt)+']';});
}
if(!nodes.length||new Set(selectors).size!==nodes.length)throw Error('Empty/duplicate page slots');
let loaded=0; const items=selectors.map((selector,i)=>{const im=root.querySelector(selector);if(im?.complete&&im.naturalWidth&&im.naturalHeight&&!im.currentSrc.includes('/placeholder.jpg'))loaded++;const k=String(i+1);return {key:k,order:i+1,url:url+'#reader-page-'+k,filename:k.padStart(4,'0')+'.png',selector};});
return {url,items,total:items.length,loaded};
})())};
