import {sha256,PACK_MAX_BYTES} from '/manual-direct-upload.js';
const $=id=>document.getElementById(id), api='/api/tierlists', uid=()=>crypto.randomUUID(), copy=x=>structuredClone(x), te=new TextEncoder();
const say=s=>$('status').textContent=s, hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
let board=null, base=null, catalog=[], packs=[], pendingBytes=[], pendingSize=0, history=[], selected=null, dirty=false, busy=false, openSeq=0, jobSeen=new Set();
const colors=['#ff7f7f','#ffbf7f','#ffff7f','#bfff7f','#7fff7f','#7fffff','#7fbfff'];
const row=(label,i=0)=>({id:uid(),label,color:colors[i%colors.length],items:[]});
const newBoard=()=>({schema:'open-reader-tierlists-v1',id:uid(),revision:uid(),title:'Untitled',description:'',category:'',visibility:'private',kind:'custom',migration:'complete',source:'',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),rows:['S','A','B','C','D','F'].map(row),bank:[],images:{},background:'#242424',fit:'cover',orientation:'square',tileSize:80,pin:false,pinBank:true,thumbnail:null,preview:null});
const url=a=>a?.local||`${api}/image/${a.pack}/${a.sha}/${a.offset}/${a.size}.${a.ext}`;
async function request(path=''){const r=await fetch(api+path,{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(45000)});if(!r.ok){let x;try{x=(await r.json()).error;}catch{}throw Error(x||'HTTP '+r.status);}return r.json();}
function mutate(fn){if(!board||busy)return;history.push(copy(board));if(history.length>30)history.shift();fn();dirty=true;render();}
const items=id=>id==='bank'?board.bank:board.rows.find(r=>r.id===id)?.items;
function remove(id){for(const a of [board.bank,...board.rows.map(r=>r.items)]){const i=a.indexOf(id);if(i>=0)a.splice(i,1);}}
function move(id,dest,before=null){if(id===before||!board.images[id]||!items(dest))return;mutate(()=>{remove(id);const a=items(dest),i=before?a.indexOf(before):-1;a.splice(i<0?a.length:i,0,id);selected=null;});}
function button(text,fn,title){const b=document.createElement('button');b.type='button';b.textContent=text;b.title=title||text;b.onclick=fn;return b;}
let catalogLoaded=false;
function showCards(){
  const q=$('search').value.trim().toLowerCase(), cards=$('cards');
  const matches=catalog.filter(a=>a.title.toLowerCase().includes(q));
  const fragment=document.createDocumentFragment();
  for(const a of matches){
    const b=button('',()=>open(a.id),a.title); b.className='tl-card';
    const cover=document.createElement('span');cover.className='tl-card-cover';
    const asset=a.thumbnail||a.preview;
    if(asset){const img=new Image();img.src=url(asset);img.loading='lazy';img.decoding='async';img.alt='';img.onerror=()=>{img.remove();cover.classList.add('no-image');};cover.append(img);}else cover.classList.add('no-image');
    const h=document.createElement('strong');h.className='tl-card-name';h.textContent=a.title;
    b.append(cover,h);
    const state=window.ORSave?.pending('tier:'+a.id)?'Saving…':a.migration==='preview-only'?'Preview only':a.migration==='template-only'?'Template only':'';
    if(state){const s=document.createElement('small');s.className='tl-card-state';s.textContent=state;b.append(s);}
    fragment.append(b);
  }
  if(!matches.length){const p=document.createElement('p');p.className='tl-empty';p.textContent=!catalogLoaded?'Loading tier lists…':q?'No matching tier lists':'No tier lists yet';fragment.append(p);}
  cards.replaceChildren(fragment);
}
async function refresh(){
  try{catalog=(await request()).boards;catalogLoaded=true;showCards();}
  catch(e){say(e.message);if(!catalogLoaded){const p=document.createElement('p');p.className='tl-empty';p.textContent='Could not load tier lists. Select Refresh to retry.';$('cards').replaceChildren(p);}}
}
function form(){for(const k of ['title','category','visibility','orientation','fit','background'])$(k).value=board[k];$('desc').value=board.description;$('size').value=board.tileSize;syncPins();}
// Hide chrome without destroying the DOM, changing the ranking, or saving a preference.
let sortingFocus=false, focusEpoch=0, focusAnimations=[];
const chromeNodes=()=>[$('top-chrome'),$('tools')];
function cancelFocusAnimations(){for(const a of focusAnimations)a.cancel();focusAnimations=[];}
function resetSortingFocus(){++focusEpoch;cancelFocusAnimations();sortingFocus=false;document.body.classList.remove('sorting-focus');for(const el of chromeNodes()){el.hidden=false;el.inert=false;} $('focus-navigation').hidden=true;$('start-sort').setAttribute('aria-expanded','true');$('restore-controls').setAttribute('aria-expanded','false');$('start-sort').disabled=false;$('back').href='/';}
function chromeFrames(el,collapse){
  const cs=getComputedStyle(el),h=el.getBoundingClientRect().height;
  const open={height:h+'px',minHeight:'0px',paddingTop:cs.paddingTop,paddingBottom:cs.paddingBottom,borderTopWidth:cs.borderTopWidth,borderBottomWidth:cs.borderBottomWidth,marginTop:cs.marginTop,marginBottom:cs.marginBottom,overflow:'hidden',opacity:1,transform:'translateY(0)'};
  const closed={height:'0px',minHeight:'0px',paddingTop:'0px',paddingBottom:'0px',borderTopWidth:'0px',borderBottomWidth:'0px',marginTop:'0px',marginBottom:'0px',overflow:'hidden',opacity:0,transform:`translateY(-${Math.min(h,120)}px)`};
  return collapse?[open,closed]:[closed,open];
}
async function setSortingFocus(active){
  if(!board||active===sortingFocus||focusAnimations.length)return;
  const epoch=++focusEpoch,nodes=chromeNodes(),duration=matchMedia('(prefers-reduced-motion: reduce)').matches?0:280;
  sortingFocus=active;
  if(active){$('focus-navigation').hidden=false;$('restore-controls').focus({preventScroll:true});for(const el of nodes)el.inert=true;}
  else{document.body.classList.remove('sorting-focus');for(const el of nodes){el.hidden=false;el.inert=true;} // Show the complete navigation again, even if sorting had scrolled far down.
    window.scrollTo({top:0,behavior:'instant'});}
  $('start-sort').setAttribute('aria-expanded',String(!active));$('restore-controls').setAttribute('aria-expanded',String(!active));
  focusAnimations=nodes.map(el=>el.animate(chromeFrames(el,active),{duration,easing:'cubic-bezier(.25,.8,.25,1)',fill:'both'}));
  await Promise.allSettled(focusAnimations.map(a=>a.finished));
  if(epoch!==focusEpoch)return;
  if(active){for(const el of nodes)el.hidden=true;document.body.classList.add('sorting-focus');}
  else{for(const el of nodes)el.inert=false;$('focus-navigation').hidden=true;}
  cancelFocusAnimations();
  if(!active)$('start-sort').focus({preventScroll:true});
}
$('start-sort').onclick=()=>{document.body.classList.remove('presentation');setSortingFocus(true);};
$('restore-controls').onclick=()=>setSortingFocus(false);
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&sortingFocus&&!$('imageedit').open){e.preventDefault();setSortingFocus(false);}});
function start(b,rev){resetSortingFocus();document.body.classList.remove('presentation');board=b;board.pin=false;$('back').hidden=false;$('back').href='/tiers/';base=rev;dirty=false;history=[];selected=null;packs=[];pendingBytes=[];pendingSize=0;form();$('library').hidden=true;$('editor').hidden=false;render();window.scrollTo(0,0);}
async function open(id){if(window.ORSave?.pending('tier:'+id)){say('This tier list has a pending save. Other lists remain available.');return;}const seq=++openSeq,done=window.ORNavigation?.begin('Open tier list')||(()=>{});try{const b=await request('/'+id);if(seq===openSeq)start(b,b.revision);}catch(e){if(seq===openSeq)say(e.message);}finally{done();}}
function tile(id,dest){const a=board.images[id],b=button('',()=>{if(selected&&selected!==id){move(selected,dest,id);return;}selected=selected===id?null:id;render();},a.name||'Image');b.className='tl-tile '+board.orientation+(selected===id?' selected':'');b.draggable=false;b.dataset.id=id;const im=new Image();im.src=url(a);im.loading='lazy';im.decoding='async';im.alt=a.name||'';im.style.objectFit=a.fit==='inherit'?board.fit:a.fit;im.style.objectPosition=`${a.x}% ${a.y}%`;im.style.transform=`rotate(${a.rotation}deg) scale(${a.zoom})`;b.append(im);b.ondblclick=e=>{e.preventDefault();editImage(id);};b.onkeydown=e=>{if(e.key==='F2'){e.preventDefault();editImage(id);}};b.oncontextmenu=e=>{e.preventDefault();editImage(id);};return b;}
function target(el,id,ids){el.replaceChildren();el.dataset.row=id;const q=$('filter').value.toLowerCase();for(const key of ids)if(!q||(board.images[key].name+' '+board.images[key].notes).toLowerCase().includes(q))el.append(tile(key,id));el.onclick=e=>{if(e.target===el&&selected)move(selected,id);};}
// Dragula-style mirror + moving shadow, with FLIP animation for wrapped rows.
// Never mutate the board, history, or GitHub during a hover preview.
let drag=null, dragRAF=0, suppressClickUntil=0;
const dragRoot=$('editor'), reducedMotion=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
const anims=new WeakMap();
function flip(containers,change){
  const nodes=[...new Set(containers.filter(Boolean).flatMap(c=>[...c.querySelectorAll(':scope > .tl-tile')]))];
  const first=new Map(nodes.map(n=>[n,n.getBoundingClientRect()]));
  for(const n of nodes)anims.get(n)?.cancel();
  change();
  if(reducedMotion())return;
  for(const n of nodes){if(!n.isConnected||n===drag?.tile)continue;const a=first.get(n),b=n.getBoundingClientRect(),dx=a.left-b.left,dy=a.top-b.top;if(Math.abs(dx)+Math.abs(dy)<1)continue;const animation=n.animate([{transform:`translate(${dx}px,${dy}px)`},{transform:'translate(0,0)'}],{duration:170,easing:'cubic-bezier(.2,.75,.25,1)'});anims.set(n,animation);}
}
function beginDrag(d){
  const r=d.tile.getBoundingClientRect();d.started=true;d.w=r.width;d.h=r.height;d.dx=d.startX-r.left;d.dy=d.startY-r.top;
  const shadow=document.createElement('div');shadow.className='tl-insertion';shadow.style.width=r.width+'px';shadow.style.height=r.height+'px';d.shadow=shadow;
  const mirror=d.tile.cloneNode(true);mirror.removeAttribute('data-id');mirror.classList.add('tl-drag-mirror');mirror.classList.remove('selected');mirror.setAttribute('aria-hidden','true');mirror.tabIndex=-1;mirror.style.width=r.width+'px';mirror.style.height=r.height+'px';d.mirror=mirror;
  document.body.append(mirror);d.tile.replaceWith(shadow);document.body.classList.add('tl-dragging');dragRoot.setPointerCapture(d.pointer);positionMirror(d);
}
function positionMirror(d){d.mirror.style.transform=`translate3d(${d.x-d.dx}px,${d.y-d.dy}px,0)`;}
function targetAt(d){return document.elementsFromPoint(d.x,d.y).map(n=>n.closest('.tl-items')).find(n=>n&&dragRoot.contains(n))||null;}
function beforeAt(dest,d){
  // Project the flex layout WITHOUT the shadow. Hit testing against displaced
  // tiles causes the gap to chase itself when dragging across a row or a wrap.
  const nodes=[...dest.children].filter(n=>n.classList.contains('tl-tile'));if(!nodes.length)return null;
  const r=dest.getBoundingClientRect(),css=getComputedStyle(dest),px=v=>parseFloat(v)||0;
  const left=r.left+dest.clientLeft+px(css.paddingLeft),right=r.left+dest.clientLeft+dest.clientWidth-px(css.paddingRight);
  const gap=px(css.columnGap),rowGap=px(css.rowGap);let x=left,y=r.top+dest.clientTop+px(css.paddingTop),line=0;
  for(const n of nodes){const w=n.offsetWidth,h=n.offsetHeight;if(x>left+.5&&x+w>right+.5){x=left;y+=line+rowGap;line=0;}
    if(d.y<y||d.y<=y+h&&d.x<x+w/2)return n;
    x+=w+gap;line=Math.max(line,h);
  }
  return null;
}
function previewDrag(d){
  const dest=targetAt(d),old=d.shadow.parentElement;
  if(!dest){if(old)flip([old],()=>d.shadow.remove());d.dest=null;return;}
  const before=beforeAt(dest,d);if(old===dest&&d.shadow.nextElementSibling===before){d.dest=dest;return;}
  flip([old,dest],()=>dest.insertBefore(d.shadow,before));d.dest=dest;
}
function tickDrag(){dragRAF=0;const d=drag;if(!d?.started)return;positionMirror(d);previewDrag(d);
  // Scroll the pinned bank internally first; otherwise scroll the document near edges.
  const bank=$('bank'),r=bank.getBoundingClientRect(),edge=46;let scrolled=false;
  if(bank.classList.contains('pinned')&&d.x>=r.left&&d.x<=r.right&&d.y>=r.top&&d.y<=r.bottom&&bank.scrollHeight>bank.clientHeight){const dy=d.y<r.top+edge?-12:d.y>r.bottom-edge?12:0;if(dy){const old=bank.scrollTop;bank.scrollTop+=dy;scrolled=bank.scrollTop!==old;}}
  if(!scrolled){const dy=d.y<65?-14:d.y>innerHeight-65?14:0;if(dy){const y=window.scrollY;window.scrollBy(0,dy);scrolled=window.scrollY!==y;}}
  if(scrolled)scheduleDrag();
}
function scheduleDrag(){if(drag?.started&&!dragRAF)dragRAF=requestAnimationFrame(tickDrag);}
window.addEventListener('scroll',scheduleDrag,{capture:true,passive:true});
window.addEventListener('resize',scheduleDrag);
function cancelDrag(commit=false){
  const d=drag;if(!d)return;drag=null;cancelAnimationFrame(dragRAF);dragRAF=0;
  if(!d.started)return;
  const dest=commit?d.dest:null,before=d.shadow.nextElementSibling?.dataset.id||null;
  if(d.shadow.isConnected)d.shadow.remove();d.mirror.remove();document.body.classList.remove('tl-dragging');
  if(d.source.isConnected)d.source.insertBefore(d.tile,d.next?.parentElement===d.source?d.next:null);
  try{if(dragRoot.hasPointerCapture(d.pointer))dragRoot.releasePointerCapture(d.pointer);}catch{}
  suppressClickUntil=performance.now()+400;
  if(dest&&board&&!busy){const rowId=dest.dataset.row;if(rowId===d.source.dataset.row&&before===(d.next?.dataset.id||null))return;move(d.id,rowId,before);}
}
dragRoot.addEventListener('pointerdown',e=>{const tile=e.target.closest('.tl-tile');if(!tile||!board||busy||!e.isPrimary||e.button!==0||drag)return;drag={id:tile.dataset.id,tile,source:tile.parentElement,next:tile.nextElementSibling,pointer:e.pointerId,startX:e.clientX,startY:e.clientY,x:e.clientX,y:e.clientY,started:false};});
window.addEventListener('pointermove',e=>{const d=drag;if(!d||e.pointerId!==d.pointer)return;d.x=e.clientX;d.y=e.clientY;if(!d.started&&Math.hypot(d.x-d.startX,d.y-d.startY)>=5){beginDrag(d);}if(d.started){e.preventDefault();scheduleDrag();}},{passive:false});
window.addEventListener('pointerup',e=>{if(drag?.pointer!==e.pointerId)return;if(drag.started){drag.x=e.clientX;drag.y=e.clientY;previewDrag(drag);}cancelDrag(true);});
window.addEventListener('pointercancel',e=>{if(drag?.pointer===e.pointerId)cancelDrag();});
window.addEventListener('blur',()=>cancelDrag());
dragRoot.addEventListener('lostpointercapture',()=>cancelDrag());
dragRoot.addEventListener('click',e=>{if(performance.now()<suppressClickUntil&&e.target.closest('.tl-items')){e.stopImmediatePropagation();e.preventDefault();}},true);
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&drag){e.stopImmediatePropagation();e.preventDefault();cancelDrag();}},true);
function render(){cancelDrag();if(!board)return;syncPins();const ed=$('editor');ed.style.setProperty('--tile',board.tileSize+'px');ed.style.setProperty('--board',board.background);ed.style.setProperty('--fit',board.fit);$('tools').classList.toggle('sticky',board.pin);$('bank').classList.toggle('pinned',board.pinBank);$('board').replaceChildren();board.rows.forEach((r,i)=>{const wrap=document.createElement('div');wrap.className='tl-row';const label=document.createElement('div');label.className='tl-label';label.style.background=r.color;const t=document.createElement('input');t.value=r.label;t.maxLength=200;t.setAttribute('aria-label','Row label');t.onchange=()=>mutate(()=>r.label=t.value);const c=document.createElement('input');c.type='color';c.value=r.color;c.onchange=()=>mutate(()=>r.color=c.value);const a=document.createElement('div');a.className='tl-row-actions';a.append(button('↑',()=>mutate(()=>{if(i>0)board.rows.splice(i-1,0,board.rows.splice(i,1)[0]);}),'Move up'),button('↓',()=>mutate(()=>{if(i<board.rows.length-1)board.rows.splice(i+1,0,board.rows.splice(i,1)[0]);}),'Move down'),button('+',()=>mutate(()=>board.rows.splice(i+1,0,row('New',i+1))),'Add below'),button('×',()=>{if(board.rows.length>1&&confirm('Delete row and move its images to Unsorted?'))mutate(()=>{board.bank.push(...r.items);board.rows.splice(i,1);});},'Delete row'));label.append(t,c,a);const cells=document.createElement('div');cells.className='tl-items';target(cells,r.id,r.items);wrap.append(label,cells);$('board').append(wrap);});target($('bankitems'),'bank',board.bank);$('migration').hidden=board.migration==='complete';$('migration').textContent=board.migration==='preview-only'?'Original ranking preview preserved. Editable positions were not available; use the image bank to reconstruct it.':'Template only; saved ranking positions unavailable.';$('preview').replaceChildren();if(board.preview&&board.migration==='preview-only'){const im=new Image();im.src=url(board.preview);im.alt='Original saved ranking';$('preview').append(im);} $('save').disabled=busy;const edit=$('edit-selected');if(edit)edit.disabled=!selected||busy;}
for(const [id,key,convert] of [['title','title',String],['desc','description',String],['category','category',String],['visibility','visibility',String],['orientation','orientation',String],['fit','fit',String],['background','background',String],['size','tileSize',Number]])$(id).onchange=e=>mutate(()=>board[key]=convert(e.target.type==='checkbox'?e.target.checked:e.target.value));$('filter').oninput=render;
function syncPins(){if(!board)return;for(const [id,k,label] of [['pin','pin','tools'],['pinbank','pinBank','unsorted images']]){const b=$(id),on=Boolean(board[k]);b.setAttribute('aria-pressed',String(on));b.title=(on?'Unpin ':'Pin ')+label;b.setAttribute('aria-label',b.title);}}
$('pin').onclick=()=>mutate(()=>board.pin=!board.pin);$('pinbank').onclick=()=>mutate(()=>board.pinBank=!board.pinBank);
$('edit-selected').onclick=()=>{if(selected)editImage(selected);};$('new').onclick=()=>start(newBoard(),null);$('search').oninput=showCards;$('refresh').onclick=refresh;$('addrow').onclick=()=>mutate(()=>board.rows.push(row('New',board.rows.length)));$('clearbank').onclick=()=>{if(confirm('Remove every unsorted image?'))mutate(()=>{for(const id of board.bank)delete board.images[id];board.bank=[];});};$('reset').onclick=()=>{if(confirm('Move all ranked images back to Unsorted?'))mutate(()=>{board.bank.push(...board.rows.flatMap(r=>r.items));board.rows.forEach(r=>r.items=[]);});};$('undo').onclick=()=>{if(history.length&&!busy){board=history.pop();dirty=true;form();render();}};$('present').onclick=()=>document.body.classList.toggle('presentation');
function goBack(){if(busy){say('Finish preparing the current save before leaving.');return;}if(dirty&&!confirm('Leave without queueing the current changes?'))return;cancelDrag();board=null;$('back').hidden=true;resetSortingFocus();document.body.classList.remove('presentation');$('editor').hidden=true;$('library').hidden=false;window.scrollTo(0,0);refresh();}$('back').onclick=$('focus-back').onclick=e=>{if(!board)return;e.preventDefault();goBack();};
function editImage(id){const a=board.images[id];if(!a)return;$('imagepreview').src=url(a);for(const [k,v] of [['iname',a.name],['inotes',a.notes],['isource',a.source],['irot',a.rotation],['ifit',a.fit],['ix',a.x],['iy',a.y],['iz',a.zoom]])$(k).value=v;$('imove').replaceChildren(new Option('Keep current',''),new Option('Unsorted','bank'),...board.rows.map(r=>new Option(r.label,r.id)));$('applyimage').onclick=()=>{mutate(()=>{Object.assign(a,{name:$('iname').value,notes:$('inotes').value,source:$('isource').value,rotation:+$('irot').value,fit:$('ifit').value,x:+$('ix').value,y:+$('iy').value,zoom:+$('iz').value});const dest=$('imove').value;if(dest){remove(id);items(dest).push(id);}});$('imageedit').close();};$('removeimage').onclick=()=>{if(confirm('Remove image from this tier list?')){mutate(()=>{remove(id);delete board.images[id];});$('imageedit').close();}};$('imageedit').showModal();}
async function flush(){if(!pendingSize)return;const b=new Uint8Array(pendingSize);let n=0;for(const p of pendingBytes){b.set(p.bytes,n);n+=p.bytes.length;}const sha=await sha256(b),prefix=te.encode(`blob ${b.length}\0`),gitBytes=new Uint8Array(prefix.length+b.length);gitBytes.set(prefix);gitBytes.set(b,prefix.length);const git=hex(await crypto.subtle.digest('SHA-1',gitBytes));for(const p of pendingBytes){p.asset.pack=sha;p.asset.git=git;}packs.push({sha,git,blob:new Blob([b])});pendingBytes=[];pendingSize=0;}
async function addAsset(f){const ext={'image/png':'png','image/jpeg':'jpg','image/webp':'webp','image/gif':'gif','image/avif':'avif'}[f.type];if(!ext||!f.size||f.size>PACK_MAX_BYTES)throw Error('Choose an image smaller than 12 MiB');const bmp=await createImageBitmap(f);bmp.close();const bytes=new Uint8Array(await f.arrayBuffer());if(pendingSize+bytes.length>PACK_MAX_BYTES)await flush();const asset={pack:'',git:'',sha:await sha256(bytes),offset:pendingSize,size:bytes.length,ext,local:URL.createObjectURL(f)};pendingBytes.push({bytes,asset});pendingSize+=bytes.length;return asset;}
async function addFiles(files,thumb){if(!board||busy)return;busy=true;try{history.push(copy(board));for(const f of files){const a=await addAsset(f);if(thumb){board.thumbnail=a;break;}const id=uid();board.images[id]=Object.assign(a,{name:f.name,notes:'',source:'',rotation:0,fit:'inherit',x:50,y:50,zoom:1});board.bank.push(id);dirty=true;}await flush();dirty=true;render();}catch(e){say(e.message);}finally{busy=false;render();}}$('addimages').onclick=()=>$('images').click();$('thumb').onclick=()=>$('thumbnail').click();$('images').onchange=e=>{addFiles([...e.target.files],false);e.target.value='';};$('thumbnail').onchange=e=>{addFiles([...e.target.files],true);e.target.value='';};
function clean(b){const v=copy(b);for(const a of [...Object.values(v.images),v.thumbnail,v.preview].filter(Boolean))delete a.local;return v;}
$('save').onclick=async()=>{if(!board||busy)return;busy=true;try{await flush();const b=clean(board);b.title=b.title.trim()||'Untitled';b.revision=uid();b.updatedAt=new Date().toISOString();if(te.encode(JSON.stringify(b)).length>3900*1024)throw Error('Tier list metadata exceeds 3.8 MiB; split this board.');await window.ORSave.enqueue({key:'tier:'+b.id,label:b.title,method:'PUT',path:api+'/'+b.id,body:{base,board:b},packs});dirty=false;busy=false;cancelDrag();board=null;$('back').hidden=true;resetSortingFocus();document.body.classList.remove('presentation');$('editor').hidden=true;$('library').hidden=false;say('Save queued');refresh();}catch(e){say(e.message);busy=false;render();}};$('delete').onclick=async()=>{if(!board||!confirm('Delete this tier list?'))return;if(base){try{await window.ORSave.enqueue({key:'tier:'+board.id,label:'Delete '+board.title,method:'DELETE',path:api+'/'+board.id,body:{base}});}catch(e){say(e.message);return;}}dirty=false;goBack();};
window.ORSave?.subscribe(jobs=>{for(const j of jobs.filter(x=>x.state==='done'&&x.key.startsWith('tier:'))){if(!jobSeen.has(j.id)){jobSeen.add(j.id);refresh();}}showCards();});
function download(blob,ext){const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=(board.title.replace(/[\\/:*?"<>|]/g,'_')||'tier-list')+'.'+ext;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);}
async function dataURL(a){const r=await fetch(url(a));if(!r.ok)throw Error("Image export HTTP "+r.status);const b=await r.blob();return await new Promise((res,rej)=>{const r=new FileReader();r.onload=()=>res(r.result);r.onerror=rej;r.readAsDataURL(b);});}
async function exportBoard(format){if(format==='JSON'){download(new Blob([JSON.stringify(clean(board),null,2)],{type:'application/json'}),'json');return;}const images={};for(const [id,a] of Object.entries(board.images))images[id]=await dataURL(a);if(format==='HTML'){const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));const state=JSON.stringify({board:clean(board),images}).replace(/</g,'\\u003c');const html=`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(board.title)}</title><style>body{font:16px system-ui;margin:20px}section{display:flex;min-height:80px;background:#242424;border:1px solid black}label{width:120px;padding:10px;color:#111}div{flex:1;min-width:40px}img{width:80px;height:80px;object-fit:cover;cursor:grab}</style><h1>${esc(board.title)}</h1><p>Drag images between rows. Changes are local to this exported page.</p><main></main><script>const s=${state};let src;for(const row of [...s.board.rows,{label:'Unsorted',color:'#ddd',items:s.board.bank}]){const section=document.createElement('section'),label=document.createElement('label'),items=document.createElement('div');label.textContent=row.label;label.contentEditable=true;label.style.background=row.color;section.append(label,items);for(const id of row.items){const im=new Image();im.src=s.images[id];im.alt=s.board.images[id].name;im.draggable=true;im.ondragstart=()=>src=im;items.append(im)}items.ondragover=e=>e.preventDefault();items.ondrop=e=>{e.preventDefault();if(src)items.insertBefore(src,e.target.tagName==='IMG'?e.target:null)};document.querySelector('main').append(section)}</script>`;download(new Blob([html],{type:'text/html'}),'html');return;}const W=1400,T=board.tileSize,L=160,C=Math.max(1,Math.floor((W-L)/T));const heights=board.rows.map(r=>Math.max(1,Math.ceil(r.items.length/C))*T);const H=heights.reduce((a,b)=>a+b,0);if(H>16000||W*H>40e6)throw Error('Image export exceeds canvas budget. Use HTML or reduce tile size.');const c=document.createElement('canvas');c.width=W;c.height=H;const x=c.getContext('2d');let y=0;for(let i=0;i<board.rows.length;i++){const r=board.rows[i];x.fillStyle=board.background;x.fillRect(0,y,W,heights[i]);x.fillStyle=r.color;x.fillRect(0,y,L,heights[i]);x.fillStyle='#111';x.font='bold 18px sans-serif';x.textAlign='center';x.textBaseline='middle';x.fillText(r.label,L/2,y+heights[i]/2,L-12);for(let j=0;j<r.items.length;j++){const im=new Image();im.src=images[r.items[j]];await im.decode();const a=board.images[r.items[j]],left=L+j%C*T,top=y+Math.floor(j/C)*T;const scale=(a.fit==='contain'||a.fit==='inherit'&&board.fit==='contain'?Math.min:Math.max)(T/im.width,T/im.height)*a.zoom;x.save();x.beginPath();x.rect(left,top,T,T);x.clip();x.translate(left+T/2,top+T/2);x.rotate(a.rotation*Math.PI/180);x.drawImage(im,-im.width*scale*a.x/100,-im.height*scale*a.y/100,im.width*scale,im.height*scale);x.restore();}y+=heights[i];}const type='image/'+(format==='JPEG'?'jpeg':format.toLowerCase());const blob=await new Promise(r=>c.toBlob(r,type,.93));if(!blob)throw Error('Image export failed');download(blob,format==='JPEG'?'jpg':format.toLowerCase());}
$('export').onchange=async e=>{const f=e.target.value;e.target.value='';if(!f)return;try{say('Exporting…');await exportBoard(f);say('Export ready');}catch(err){say(err.message);}};window.addEventListener('beforeunload',e=>{if(dirty||busy){e.preventDefault();e.returnValue='';}});showCards();if(window.ORNavigation)void window.ORNavigation.run(refresh,'Tier Lists catalogue');else refresh();
