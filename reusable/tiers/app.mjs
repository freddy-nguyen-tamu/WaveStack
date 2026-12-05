import {sha256,PACK_MAX_BYTES} from '/manual-direct-upload.js';
const $=id=>document.getElementById(id), api='/api/tierlists', uid=()=>crypto.randomUUID(), copy=x=>structuredClone(x), te=new TextEncoder();
const say=s=>{ $('status').textContent=s; $('editor-status').textContent=s; }, hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
let saveSession=null;
let board=null, base=null, catalog=[], packs=[], pendingBytes=[], pendingSize=0, history=[], selected=null, dirty=false, busy=false, openSeq=0, jobSeen=new Set();
const colors=['#ff7f7f','#ffbf7f','#ffff7f','#bfff7f','#7fff7f','#7fffff','#7fbfff'];
const row=(label,i=0)=>({id:uid(),label,color:colors[i%colors.length],items:[]});
const newBoard=()=>({schema:'open-reader-tierlists-v1',id:uid(),revision:uid(),title:'Untitled',description:'',category:'',visibility:'private',kind:'custom',migration:'complete',source:'',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),rows:['S','A','B','C','D','F'].map(row),bank:[],images:{},background:'#242424',fit:'cover',orientation:'square',tileSize:80,pin:false,pinBank:false,thumbnail:null,preview:null});
const url=a=>a?.local||`${api}/image/${a.pack}/${a.sha}/${a.offset}/${a.size}.${a.ext}`;
async function request(path=''){const r=await fetch(api+path,{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(45000)});if(!r.ok){let x;try{x=(await r.json()).error;}catch{}throw Error(x||'HTTP '+r.status);}return r.json();}
function mutate(fn){if(!board||busy||exportFormat)return;history.push(copy(board));if(history.length>30)history.shift();fn();dirty=true;render();}
const items=id=>id==='bank'?board.bank:board.rows.find(r=>r.id===id)?.items;
function remove(id){for(const a of [board.bank,...board.rows.map(r=>r.items)]){const i=a.indexOf(id);if(i>=0)a.splice(i,1);}}
function move(id,dest,before=null){if(exportFormat||id===before||!board.images[id]||!items(dest))return;mutate(()=>{remove(id);const a=items(dest),i=before?a.indexOf(before):-1;a.splice(i<0?a.length:i,0,id);selected=null;});}
function button(text,fn,title){const b=document.createElement('button');b.type='button';b.textContent=text;b.title=title||text;b.onclick=fn;return b;}
let catalogLoaded=false;
// Catalogue recency comes from persisted board timestamps, never UI preferences.
function boardRecency(b){const dates=[b.updatedAt,b.createdAt].map(x=>typeof x==='string'?Date.parse(x):NaN).filter(Number.isFinite);return dates.length?Math.max(...dates):Number.NEGATIVE_INFINITY;}
// Pinning is temporary view state, never a board edit or saved preference.
// Every editor entry starts unpinned, even for legacy boards with pinBank=true.
let uiPins={pin:false,pinBank:false};
function initialPins(){return {pin:false,pinBank:false};}
function togglePin(key){if(!board)return;uiPins[key]=!uiPins[key];syncPins();}
function showCards(){
  const q=$('search').value.trim().toLowerCase(), cards=$('cards');
  const matches=catalog.filter(a=>a.title.toLowerCase().includes(q)).sort((a,b)=>{const x=boardRecency(a),y=boardRecency(b);return x===y?0:x>y?-1:1;});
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
function form(){for(const k of ['title','category','visibility','orientation','fit','background'])$(k).value=board[k];$('desc').value=board.description;$('size').value=board.tileSize;updateSizePreview();syncPins();}
// One editor navigation row. Collapse changes only the view, never the saved board.
let navCollapsed=false, exportFormat=null, exportRunning=false, exportScroll=0;
function setNavCollapsed(active,instant=false){navCollapsed=!!active;const nav=$('focus-navigation'),panel=$('editor-nav-panel'),toggle=$('collapse-nav');if(instant)nav.classList.add('tl-no-transition');nav.classList.toggle('nav-collapsed',navCollapsed);panel.inert=navCollapsed;toggle.setAttribute('aria-expanded',String(!navCollapsed));toggle.setAttribute('aria-label',navCollapsed?'Show navigation':'Collapse navigation');toggle.title=toggle.getAttribute('aria-label');if(instant){void nav.offsetHeight;nav.classList.remove('tl-no-transition');}}
$('collapse-nav').onclick=()=>setNavCollapsed(!navCollapsed);
// F toggles the same animated navigation panel as the arrow. View state only.
// Leave text entry, modal controls, export presentation, drag and browser shortcuts alone.
document.addEventListener('keydown',e=>{
  if(e.defaultPrevented||e.isComposing||e.repeat||e.ctrlKey||e.metaKey||e.altKey||e.shiftKey||e.key.toLowerCase()!=='f')return;
  if(!board||$('editor').hidden||exportFormat||drag||document.querySelector('dialog[open]'))return;
  if(e.composedPath().some(n=>n instanceof HTMLElement&&(n.isContentEditable||n.matches('input,textarea,select,[role="textbox"]'))))return;
  e.preventDefault();setNavCollapsed(!navCollapsed);
});
function resetEditorView(){setNavCollapsed(false,true);document.body.classList.remove('tier-editor-open','presentation');$('export-confirm').hidden=true;exportFormat=null;for(const id of ['metadata-dialog','thumbnail-dialog','export-dialog','imageedit'])if($(id).open)$(id).close();}
function start(b,rev){resetEditorView();board=b;uiPins=initialPins(b);base=rev;saveSession={boardId:b.id,confirmed:rev,entries:new Map()};dirty=false;history=[];selected=null;packs=[];pendingBytes=[];pendingSize=0;$('filter').value='';$('library').hidden=true;$('editor').hidden=false;document.body.classList.add('tier-editor-open');say('');form();render();window.scrollTo(0,0);}
async function open(id){if(window.ORSave?.pending('tier:'+id)){say('This tier list has a pending save. Other lists remain available.');return;}const seq=++openSeq,done=window.ORNavigation?.begin('Open tier list')||(()=>{});try{const b=await request('/'+id);if(seq===openSeq)await start(b,b.revision);}catch(e){if(seq===openSeq)say(e.message);}finally{done();}}
function tile(id,dest){const a=board.images[id],b=button('',()=>{if(exportFormat)return;if(selected&&selected!==id){move(selected,dest,id);return;}selected=selected===id?null:id;render();},a.name||'Image');b.className='tl-tile '+board.orientation+(selected===id?' selected':'');b.draggable=false;b.dataset.id=id;const im=new Image();im.src=url(a);im.loading='lazy';im.decoding='async';im.alt=a.name||'';im.style.objectFit=a.fit==='inherit'?board.fit:a.fit;im.style.objectPosition=`${a.x}% ${a.y}%`;im.style.transform=`rotate(${a.rotation}deg) scale(${a.zoom})`;b.append(im);b.ondblclick=e=>{e.preventDefault();editImage(id);};b.onkeydown=e=>{if(e.key==='F2'){e.preventDefault();editImage(id);}};b.oncontextmenu=e=>{e.preventDefault();editImage(id);};return b;}
function target(el,id,ids){el.replaceChildren();el.dataset.row=id;const q=exportFormat?'':$('filter').value.toLowerCase();for(const key of ids)if(!q||(board.images[key].name+' '+board.images[key].notes).toLowerCase().includes(q))el.append(tile(key,id));el.onclick=e=>{if(e.target===el&&selected)move(selected,id);};}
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
dragRoot.addEventListener('pointerdown',e=>{const tile=e.target.closest('.tl-tile');if(!tile||!board||busy||exportFormat||!e.isPrimary||e.button!==0||drag)return;drag={id:tile.dataset.id,tile,source:tile.parentElement,next:tile.nextElementSibling,pointer:e.pointerId,startX:e.clientX,startY:e.clientY,x:e.clientX,y:e.clientY,started:false};});
window.addEventListener('pointermove',e=>{const d=drag;if(!d||e.pointerId!==d.pointer)return;d.x=e.clientX;d.y=e.clientY;if(!d.started&&Math.hypot(d.x-d.startX,d.y-d.startY)>=5){beginDrag(d);}if(d.started){e.preventDefault();scheduleDrag();}},{passive:false});
window.addEventListener('pointerup',e=>{if(drag?.pointer!==e.pointerId)return;if(drag.started){drag.x=e.clientX;drag.y=e.clientY;previewDrag(drag);}cancelDrag(true);});
window.addEventListener('pointercancel',e=>{if(drag?.pointer===e.pointerId)cancelDrag();});
window.addEventListener('blur',()=>cancelDrag());
dragRoot.addEventListener('lostpointercapture',()=>cancelDrag());
dragRoot.addEventListener('click',e=>{if(performance.now()<suppressClickUntil&&e.target.closest('.tl-items')){e.stopImmediatePropagation();e.preventDefault();}},true);
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&drag){e.stopImmediatePropagation();e.preventDefault();cancelDrag();}},true);
function render(){cancelDrag();if(!board)return;syncPins();const ed=$('editor');ed.style.setProperty('--tile',board.tileSize+'px');ed.style.setProperty('--board',board.background);ed.style.setProperty('--fit',board.fit);$('board').replaceChildren();board.rows.forEach((r,i)=>{const wrap=document.createElement('div');wrap.className='tl-row';const label=document.createElement('div');label.className='tl-label';label.style.background=r.color;const t=document.createElement('input');t.value=r.label;t.maxLength=200;t.setAttribute('aria-label','Row label');t.onchange=()=>mutate(()=>r.label=t.value);const c=document.createElement('input');c.type='color';c.value=r.color;c.onchange=()=>mutate(()=>r.color=c.value);const a=document.createElement('div');a.className='tl-row-actions';a.append(button('↑',()=>mutate(()=>{if(i>0)board.rows.splice(i-1,0,board.rows.splice(i,1)[0]);}),'Move up'),button('↓',()=>mutate(()=>{if(i<board.rows.length-1)board.rows.splice(i+1,0,board.rows.splice(i,1)[0]);}),'Move down'),button('+',()=>mutate(()=>board.rows.splice(i+1,0,row('New',i+1))),'Add below'),button('×',()=>{if(board.rows.length>1&&confirm('Delete row and move its images to Unsorted?'))mutate(()=>{board.bank.push(...r.items);board.rows.splice(i,1);});},'Delete row'));label.append(t,c,a);const cells=document.createElement('div');cells.className='tl-items';target(cells,r.id,r.items);wrap.append(label,cells);$('board').append(wrap);});target($('bankitems'),'bank',board.bank);$('migration').hidden=board.migration==='complete';$('migration').textContent=board.migration==='preview-only'?'Original ranking preview preserved. Editable positions were not available; use the image bank to reconstruct it.':'Template only; saved ranking positions unavailable.';$('preview').replaceChildren();if(board.preview&&board.migration==='preview-only'){const im=new Image();im.src=url(board.preview);im.alt='Original saved ranking';$('preview').append(im);} $('save').disabled=busy; $('undo').disabled=busy||!history.length; if($('metadata-dialog').open)updateMetadataPreview();const edit=$('edit-selected');if(edit)edit.disabled=!selected||busy;}
for(const [id,key,convert] of [['desc','description',String],['category','category',String],['visibility','visibility',String],['orientation','orientation',String],['fit','fit',String],['background','background',String]])$(id).onchange=e=>mutate(()=>board[key]=convert(e.target.value));$('filter').oninput=render;
// Live CSS preview (no rebuilding the board, and one undo entry per slider gesture).
let sizeGesture=false;
function updateSizePreview(){if(!board)return;$('size-value').textContent=board.tileSize+' px';$('editor').style.setProperty('--tile',board.tileSize+'px');const sample=$('size-preview');sample.style.setProperty('--tile',board.tileSize+'px');sample.style.setProperty('--board',board.background);sample.style.setProperty('--fit',board.fit);}
$('size').oninput=e=>{if(!board||busy||exportFormat)return;const n=Number(e.target.value);if(n===board.tileSize)return;if(!sizeGesture){history.push(copy(board));if(history.length>30)history.shift();sizeGesture=true;}board.tileSize=n;dirty=true;$('undo').disabled=false;updateSizePreview();};$('size').onchange=$('size').onblur=()=>{sizeGesture=false;};
function updateMetadataPreview(){const box=$('size-preview');box.replaceChildren();if(!board)return;const ids=[...board.rows.flatMap(r=>r.items),...board.bank].slice(0,3);for(const id of ids){const a=board.images[id];if(!a)continue;const t=document.createElement('span');t.className='tl-preview-tile '+board.orientation;const im=new Image();im.src=url(a);im.alt='';im.style.objectFit=a.fit==='inherit'?board.fit:a.fit;im.style.objectPosition=`${a.x}% ${a.y}%`;im.style.transform=`rotate(${a.rotation}deg) scale(${a.zoom})`;t.append(im);box.append(t);}if(!ids.length){const t=document.createElement('span');t.className='tl-preview-tile '+board.orientation;box.append(t);}updateSizePreview();}
$('metadata').onclick=()=>{if(!board||busy)return;form();updateMetadataPreview();$('metadata-dialog').showModal();};$('close-metadata').onclick=()=>$('metadata-dialog').close();$('metadata-dialog').addEventListener('close',()=>{sizeGesture=false;});
$('title').onfocus=()=>{nameTyping=false;};$('title').onblur=()=>{nameTyping=false;};let nameTyping=false;$('title').oninput=()=>{if(!board||busy)return;const value=$('title').value;if(value===board.title)return;if(!nameTyping){history.push(copy(board));if(history.length>30)history.shift();nameTyping=true;}board.title=value;dirty=true;$('undo').disabled=false;};
function syncPins(){if(!board)return;const b=$('pinbank'),on=Boolean(uiPins.pinBank);b.setAttribute('aria-pressed',String(on));b.title=(on?'Unpin ':'Pin ')+'unsorted images';b.setAttribute('aria-label',b.title);$('bank').classList.toggle('pinned',on);}
$('pinbank').onclick=()=>togglePin('pinBank');
$('edit-selected').onclick=()=>{if(selected){$('metadata-dialog').close();editImage(selected);}};$('new').onclick=()=>start(newBoard(),null);$('search').oninput=showCards;$('refresh').onclick=refresh;$('addrow').onclick=()=>mutate(()=>board.rows.push(row('New',board.rows.length)));$('clearbank').onclick=()=>{if(board.bank.length&&confirm('Remove every unsorted image?'))mutate(()=>{for(const id of board.bank)delete board.images[id];board.bank=[];selected=null;});};$('reset').onclick=()=>{if(confirm('Move all ranked images back to Unsorted?'))mutate(()=>{board.bank.push(...board.rows.flatMap(r=>r.items));board.rows.forEach(r=>r.items=[]);});};$('undo').onclick=()=>{if(history.length&&!busy){board=history.pop();dirty=true;form();render();}};
function goBack(){if(busy){say('Finish preparing the current save before leaving.');return;}if(dirty&&!confirm('Leave without queueing the current changes?'))return;dirty=false;cancelDrag();board=null;saveSession=null;resetEditorView();$('editor').hidden=true;$('library').hidden=false;window.scrollTo(0,0);refresh();}$('focus-back').onclick=e=>{if(!board)return;e.preventDefault();goBack();};
function editImage(id){if(exportFormat)return;const a=board.images[id];if(!a)return;$('imagepreview').src=url(a);for(const [k,v] of [['iname',a.name],['inotes',a.notes],['isource',a.source],['irot',a.rotation],['ifit',a.fit],['ix',a.x],['iy',a.y],['iz',a.zoom]])$(k).value=v;$('imove').replaceChildren(new Option('Keep current',''),new Option('Unsorted','bank'),...board.rows.map(r=>new Option(r.label,r.id)));$('applyimage').onclick=()=>{mutate(()=>{Object.assign(a,{name:$('iname').value,notes:$('inotes').value,source:$('isource').value,rotation:+$('irot').value,fit:$('ifit').value,x:+$('ix').value,y:+$('iy').value,zoom:+$('iz').value});const dest=$('imove').value;if(dest){remove(id);items(dest).push(id);}});$('imageedit').close();};$('removeimage').onclick=()=>{if(confirm('Remove image from this tier list?')){mutate(()=>{remove(id);delete board.images[id];});$('imageedit').close();}};$('imageedit').showModal();}
async function flush(){if(!pendingSize)return;const b=new Uint8Array(pendingSize);let n=0;for(const p of pendingBytes){b.set(p.bytes,n);n+=p.bytes.length;}const sha=await sha256(b),prefix=te.encode(`blob ${b.length}\0`),gitBytes=new Uint8Array(prefix.length+b.length);gitBytes.set(prefix);gitBytes.set(b,prefix.length);const git=hex(await crypto.subtle.digest('SHA-1',gitBytes));for(const p of pendingBytes){p.asset.pack=sha;p.asset.git=git;}packs.push({sha,git,blob:new Blob([b])});pendingBytes=[];pendingSize=0;}
async function addAsset(f){const ext={'image/png':'png','image/jpeg':'jpg','image/webp':'webp','image/gif':'gif','image/avif':'avif'}[f.type];if(!ext||!f.size||f.size>PACK_MAX_BYTES)throw Error('Choose an image smaller than 12 MiB');const bmp=await createImageBitmap(f);bmp.close();const bytes=new Uint8Array(await f.arrayBuffer());if(pendingSize+bytes.length>PACK_MAX_BYTES)await flush();const asset={pack:'',git:'',sha:await sha256(bytes),offset:pendingSize,size:bytes.length,ext,local:URL.createObjectURL(f)};pendingBytes.push({bytes,asset});pendingSize+=bytes.length;return asset;}
async function addFiles(files,thumb){if(!board||busy||!files.length)return false;busy=true;try{history.push(copy(board));for(const f of files){const a=await addAsset(f);if(thumb){board.thumbnail=a;dirty=true;break;}const id=uid();board.images[id]=Object.assign(a,{name:f.name,notes:'',source:'',rotation:0,fit:'inherit',x:50,y:50,zoom:1});board.bank.push(id);dirty=true;}await flush();dirty=true;render();return true;}catch(e){say(e.message);if(thumb)$('thumbnail-status').textContent=e.message;return false;}finally{busy=false;render();}}$('addimages').onclick=()=>{if(board&&!busy)$('images').click();};function showThumbnail(){const im=$('current-thumbnail'),a=board?.thumbnail;im.hidden=!a;$('no-thumbnail').hidden=!!a;if(a)im.src=url(a);else im.removeAttribute('src');} $('thumb').onclick=()=>{if(!board||busy)return;showThumbnail();$('thumbnail-status').textContent='';$('thumbnail-dialog').showModal();};$('upload-thumbnail').onclick=()=>{if(!busy)$('thumbnail').click();};$('close-thumbnail').onclick=()=>$('thumbnail-dialog').close();$('images').onchange=e=>{addFiles([...e.target.files],false);e.target.value='';};$('thumbnail').onchange=async e=>{const files=[...e.target.files];e.target.value='';if(!files.length)return;$('upload-thumbnail').disabled=true;$('thumbnail-status').textContent='Preparing thumbnail…';try{const ok=await addFiles(files,true);showThumbnail();if(ok)$('thumbnail-status').textContent='Thumbnail ready to save.';}finally{$('upload-thumbnail').disabled=false;}};
function clean(b){const v=copy(b);for(const a of [...Object.values(v.images),v.thumbnail,v.preview].filter(Boolean))delete a.local;return v;}
// Queue immutable revisions, but do not navigate away from the active editor.
// The next save uses the latest durable queued revision as its optimistic base.
// Keep local pack bytes until this editor closes, so discarded jobs can be rebuilt.
function reconcileSaves(jobs){
  const session=saveSession;if(!session||!board||session.boardId!==board.id)return;
  const byId=new Map(jobs.map(j=>[j.id,j]));let discarded=false,failed=false,pending=false,completed=false;
  for(const [id,entry] of session.entries){
    const j=byId.get(id);
    if(j){entry.observed=true;entry.state=j.state;
      if(j.state==='done'){session.confirmed=entry.revision;session.entries.delete(id);completed=true;}
      else{pending=true;if(j.state==='failed')failed=true;}
    }else if(entry.observed){session.entries.delete(id);discarded=true;}
  }
  base=[...session.entries.values()].at(-1)?.revision??session.confirmed;
  if(discarded){dirty=true;say('A queued save was discarded. Save again after resolving any remaining queued saves.');}
  else if(failed)say('Save failed. Retry or discard it in the Saves queue.');
  else if(pending)say('Save queued');
  else if(completed)say(dirty?'Saved earlier changes; current edits are unsaved.':'Saved');
}
async function saveBoard(){
  if(!board||busy||exportFormat||drag||$('imageedit').open||$('export-dialog').open||$('thumbnail-dialog').open)return;
  // Text and color inputs may commit on blur rather than input.
  if(document.activeElement instanceof HTMLElement)document.activeElement.blur();
  if(base&&!dirty){say(saveSession?.entries.size?'Save queued':'Already saved');return;}
  const session=saveSession;busy=true;$('save').disabled=true;cancelDrag();
  const editor=$('editor');editor.inert=true;
  try{
    await flush();const b=clean(board);b.title=b.title.trim()||'Untitled';b.revision=uid();b.updatedAt=new Date().toISOString();
    if(te.encode(JSON.stringify(b)).length>3900*1024)throw Error('Tier list metadata exceeds 3.8 MiB; split this board.');
    const id=uid(),entry={revision:b.revision,observed:false,state:'queued'};
    const parent=base;session.entries.set(id,entry);
    try{await window.ORSave.enqueue({id,key:'tier:'+b.id,label:b.title,method:'PUT',path:api+'/'+b.id,body:{base:parent,board:b},packs:[...packs]});}
    catch(e){session.entries.delete(id);base=[...session.entries.values()].at(-1)?.revision??session.confirmed;throw e;}
    // Enqueue acknowledges durable local storage, not successful GitHub publication.
    base=[...session.entries.values()].at(-1)?.revision??session.confirmed;
    board.title=b.title;board.revision=b.revision;board.updatedAt=b.updatedAt;$('title').value=b.title;
    dirty=false;nameTyping=false;sizeGesture=false;say(session.entries.size?'Save queued':'Saved');
    // The worker may have completed before enqueue's acknowledgement reached us.
    if(Array.isArray(window.ORSave.jobs))reconcileSaves(window.ORSave.jobs);
  }catch(e){dirty=true;say(e.message);}
  finally{busy=false;editor.inert=false;$('save').disabled=false;$('undo').disabled=!history.length;}
}
$('save').onclick=saveBoard;
document.addEventListener('keydown',e=>{
  if(!board||$('editor').hidden||!(e.ctrlKey||e.metaKey)||e.altKey||e.shiftKey||e.key.toLowerCase()!=='s')return;
  // Prevent Chrome's Save Page dialog even with the toolbar collapsed or an input focused.
  e.preventDefault();if(!e.repeat&&!e.isComposing)void saveBoard();
},true);
$('delete').onclick=async()=>{if(!board||busy||!confirm('Delete this tier list?'))return;if(base){try{await window.ORSave.enqueue({key:'tier:'+board.id,label:'Delete '+board.title,method:'DELETE',path:api+'/'+board.id,body:{base}});}catch(e){say(e.message);return;}}dirty=false;goBack();};
window.ORSave?.subscribe(jobs=>{reconcileSaves(jobs);for(const j of jobs.filter(x=>x.state==='done'&&x.key.startsWith('tier:'))){if(!jobSeen.has(j.id)){jobSeen.add(j.id);refresh();}}showCards();});
function download(blob,ext){const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=(board.title.replace(/[\\/:*?"<>|]/g,'_')||'tier-list')+'.'+ext;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);}
async function dataURL(a){const r=await fetch(url(a));if(!r.ok)throw Error("Image export HTTP "+r.status);const b=await r.blob();return await new Promise((res,rej)=>{const r=new FileReader();r.onload=()=>res(r.result);r.onerror=rej;r.readAsDataURL(b);});}
async function exportBoard(format){if(format==='JSON'){download(new Blob([JSON.stringify(clean(board),null,2)],{type:'application/json'}),'json');return;}const images={};for(const id of (format==='HTML'?Object.keys(board.images):board.rows.flatMap(r=>r.items)))images[id]=await dataURL(board.images[id]);if(format==='HTML'){const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));const state=JSON.stringify({board:clean(board),images}).replace(/</g,'\\u003c');const html=`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(board.title)}</title><style>body{font:16px system-ui;margin:20px}section{display:flex;min-height:80px;background:#242424;border:1px solid black}label{width:120px;padding:10px;color:#111}div{flex:1;min-width:40px}img{width:80px;height:80px;object-fit:cover;cursor:grab}</style><h1>${esc(board.title)}</h1><p>Drag images between rows. Changes are local to this exported page.</p><main></main><script>const s=${state};let src;for(const row of [...s.board.rows,{label:'Unsorted',color:'#ddd',items:s.board.bank}]){const section=document.createElement('section'),label=document.createElement('label'),items=document.createElement('div');label.textContent=row.label;label.contentEditable=true;label.style.background=row.color;section.append(label,items);for(const id of row.items){const im=new Image();im.src=s.images[id];im.alt=s.board.images[id].name;im.draggable=true;im.ondragstart=()=>src=im;items.append(im)}items.ondragover=e=>e.preventDefault();items.ondrop=e=>{e.preventDefault();if(src)items.insertBefore(src,e.target.tagName==='IMG'?e.target:null)};document.querySelector('main').append(section)}</script>`;download(new Blob([html],{type:'text/html'}),'html');return;}const root=$('board');await Promise.all([...root.querySelectorAll('.tl-tile img')].map(im=>{im.loading='eager';return im.decode();}));const rr=root.getBoundingClientRect(),W=Math.ceil(rr.width),H=Math.ceil(rr.height);if(!W||!H||W>16000||H>16000||W*H>40e6)throw Error('Image export exceeds canvas budget. Use HTML or reduce tile size.');const c=document.createElement('canvas');c.width=W;c.height=H;const x=c.getContext('2d');x.fillStyle='#080808';x.fillRect(0,0,W,H);const rect=e=>{const r=e.getBoundingClientRect();return {left:r.left-rr.left,top:r.top-rr.top,width:r.width,height:r.height};};for(const [i,el] of [...root.querySelectorAll('.tl-row')].entries()){const r=board.rows[i],q=rect(el),l=rect(el.querySelector('.tl-label'));x.fillStyle=board.background;x.fillRect(q.left,q.top,q.width,q.height-1);x.fillStyle=r.color;x.fillRect(l.left,l.top,l.width,l.height);x.fillStyle='#111';x.font='bold 15px Arial';x.textAlign='center';x.textBaseline='middle';x.fillText(r.label,l.left+l.width/2,l.top+l.height/2,Math.max(1,l.width-12));for(const tile of el.querySelectorAll('.tl-tile')){const id=tile.dataset.id,a=board.images[id],p=rect(tile),im=new Image();im.src=images[id];await im.decode();const w=p.width,h=p.height,fit=a.fit==='inherit'?board.fit:a.fit,scale=(fit==='contain'?Math.min:Math.max)(w/im.width,h/im.height),dw=im.width*scale,dh=im.height*scale;const offsetX=(w-dw)*a.x/100,offsetY=(h-dh)*a.y/100;x.save();x.beginPath();x.rect(p.left,p.top,w,h);x.clip();x.fillStyle='#171717';x.fillRect(p.left,p.top,w,h);x.translate(p.left+w/2,p.top+h/2);x.rotate(a.rotation*Math.PI/180);x.scale(a.zoom,a.zoom);x.drawImage(im,offsetX-w/2,offsetY-h/2,dw,dh);x.restore();}}const type='image/'+(format==='JPEG'?'jpeg':format.toLowerCase());const blob=await new Promise(r=>c.toBlob(r,type,.93));if(!blob)throw Error('Image export failed');download(blob,format==='JPEG'?'jpg':format.toLowerCase());}
$('export').onclick=()=>{if(board&&!busy)$('export-dialog').showModal();};$('close-export').onclick=()=>$('export-dialog').close();
function beginExport(format){if(!board||busy||exportFormat)return;$('export-dialog').close();cancelDrag();exportScroll=window.scrollY;exportFormat=format;document.body.classList.add('presentation');$('board').inert=true;$('export-question').textContent=`Save this as ${format}?`;$('export-status').textContent='';$('export-confirm').hidden=false;render();window.scrollTo(0,0);$('export-yes').focus({preventScroll:true});}
function finishExport(){if(exportRunning)return;exportFormat=null;$('export-confirm').hidden=true;document.body.classList.remove('presentation');$('board').inert=false;render();window.scrollTo(0,exportScroll);$('export').focus({preventScroll:true});}
for(const b of $('export-dialog').querySelectorAll('[data-format]'))b.onclick=()=>beginExport(b.dataset.format);
$('export-no').onclick=finishExport;$('export-yes').onclick=async()=>{if(!exportFormat||exportRunning)return;exportRunning=true;$('export-yes').disabled=$('export-no').disabled=true;$('export-status').textContent='Preparing download…';let ok=false;try{await exportBoard(exportFormat);ok=true;}catch(e){$('export-status').textContent=e.message;}finally{exportRunning=false;$('export-yes').disabled=$('export-no').disabled=false;if(ok)finishExport();}};
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&exportFormat&&!exportRunning){e.preventDefault();finishExport();}});
window.addEventListener('beforeunload',e=>{if(dirty||busy){e.preventDefault();e.returnValue='';}});showCards();if(window.ORNavigation)void window.ORNavigation.run(refresh,'Tier Lists catalogue');else refresh();
