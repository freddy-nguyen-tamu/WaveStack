globalThis.__comicArchiverNativePlan = {digest:"6c69d61cb9309d2421ffc2926426a37ea3ca91515dd385a7c01c2f36b82fd056", plan:((() => {
 const u=new URL(location.href); let url=location.href, nodes=[],selector,loaded=0;
 if(u.origin==='https://comix.to'){
  const m=u.pathname.match(/^\/title\/(mjlr0-sirens-lament|81rl8-afterschool-military-activity|221k2-hive)\/(\d+)-chapter-(\d+(?:\.\d+)?)$/);
  const read=JSON.parse(document.querySelector('#initial-data').textContent).read;
  if(!m||read.mangaHid!==m[1].split('-')[0]||read.chapterId!==Number(m[2])||read.chapterNumber!==Number(m[3]))throw Error('Wrong chapter');
  const roots=document.querySelectorAll('main.rpage-main .rpage-main__inner');if(roots.length!==1)throw Error('Reader root missing');
  nodes=[...roots[0].querySelectorAll(':scope > .rpage-page[data-page]')];
  const progress=[...document.querySelectorAll('.rpage-progress .rpage-progress__seg')];if(nodes.length!==progress.length)throw Error('Native count mismatch');
  selector=(n,i)=>{if(nodes[i].dataset.page!==n||progress[i].getAttribute('aria-label')!=='Go to page '+n)throw Error('Native order mismatch');const imgs=nodes[i].querySelectorAll(':scope > img.rpage-page__img');if(imgs.length>1||(imgs.length&&imgs[0].alt!=='Page '+n))throw Error('Native image mismatch');return '.rpage-page[data-page="'+n+'"] > img.rpage-page__img';};
 }else if(u.origin==='https://hentairead.com'&&/^\/hentai\/bulmaxoolong\/english\/(?:p\/\d+\/?)?$/.test(u.pathname)){
  url=document.querySelector('link[rel="canonical"]').href;
  const roots=document.querySelectorAll('#readingImages');if(roots.length!==1)throw Error('Native reader root absent');
  nodes=[...roots[0].querySelectorAll(':scope > .reading-page')];
  const countText=document.querySelector('#totalPage')?.textContent.trim()||'';
  let total=/^[1-9]\d*$/.test(countText)?Number(countText):null;
  const menu=[...document.querySelectorAll('#pagesList > [data-paged]')];
  if(menu.length){if(menu.some((row,i)=>row.dataset.paged!==String(i+1)||row.textContent.trim()!==String(i+1)))throw Error('Native page menu sequence invalid');if(total!==null&&total!==menu.length)throw Error('Native page menu/counter disagree');total=menu.length;}
  if(total===null)total=Number((document.title.match(/Page\s+\d+\s+of\s+(\d+)/i)||[])[1]);
  if(!total||nodes.length!==total)throw Error('Native page wrappers not ready: '+nodes.length+'/'+total);
  selector=(n,i)=>{const imgs=nodes[i].querySelectorAll(':scope > img');if(nodes[i].dataset.page!==n||imgs.length>1||(imgs.length&&imgs[0].dataset.page!==n))throw Error('Native page order mismatch');return ':scope > .reading-page[data-page="'+n+'"] > img[data-page="'+n+'"]';};
 }else if(u.origin==='https://ww6.readchainsawman.com'){
  const m=u.pathname.match(/^\/chapter\/chainsaw-man-colored-chapter-(\d+(?:\.\d+)?)\/$/);if(!m)throw Error('Wrong chapter');
  const roots=document.querySelectorAll('.js-pages-container');if(roots.length!==1)throw Error('Reader root missing');nodes=[...roots[0].querySelectorAll(':scope > .text-center > img.js-page')];
  selector=(n,i)=>{const alt='Chainsaw Man Colored Chapter '+m[1]+' - Page '+n;if(nodes[i].alt!==alt)throw Error('Native page order mismatch');return ':scope > .text-center > img.js-page[alt="'+alt+'"]';};
 }else throw Error('Unconfigured reader');
 if(!nodes.length)throw Error('Reader slots absent');
 const items=nodes.map((node,i)=>{const n=String(i+1),sel=selector(n,i),im=node.tagName==='IMG'?node:node.querySelector('img');if(im?.complete&&im.naturalWidth>0&&im.naturalHeight>0&&!im.currentSrc.startsWith('data:'))loaded++;return {key:n,order:i+1,url:url+'#reader-page-'+n,filename:n.padStart(4,'0')+'.png',selector:sel};});
 return {url,items,total:items.length,loaded};
})())};
