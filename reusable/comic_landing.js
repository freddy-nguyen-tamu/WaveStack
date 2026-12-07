
/* Reusable catalogue landing, not loaded by the image-only chapter reader. */
(() => {
 'use strict';
 const root=document.documentElement;
 const match=location.pathname.match(/^\/comics\/([a-z0-9-]+)\/overview\/(?:index\.html)?$/);
 if(!match)return;
 const slug=match[1];
 const storageKey='open-reader:progress:v1:'+slug;
 const $=s=>document.querySelector(s);
 const chapterUrl=id=>'/comics/'+encodeURIComponent(slug)+'/?chapter='+encodeURIComponent(id);
 let saved={};
 try{const v=JSON.parse(localStorage.getItem(storageKey)||'{}');if(v&&typeof v==='object')saved=v}catch{}
 let chapters=[];
 let navigationTimer=0;
 // The cover is separate metadata, never a chapter image or manifest rewrite.
 // OPEN_READER_QUEUED_UX_V2
 const artworkUrl='/api/comic-artwork/'+encodeURIComponent(slug),saveKey='artwork:'+slug;
 const artwork=$('#comic-artwork'), editor=$('#artwork-dialog'), preview=$('#artwork-preview');
 const save=$('#artwork-save'), remove=$('#artwork-remove'), file=$('#artwork-file'), status=$('#artwork-status');
 let currentCover=false, selected=null, objectUrl=null, busy=false, revision=Date.now(), selection=0;
 function setPreview(url){preview.hidden=!url;$('#artwork-preview-empty').hidden=!!url;if(url)preview.src=url;else preview.removeAttribute('src')}
 function showCover(){artwork.hidden=true;artwork.src=artworkUrl+'?v='+revision;}
 artwork.onload=()=>{currentCover=true;artwork.hidden=false;if(!busy)remove.disabled=false};
 artwork.onerror=()=>{currentCover=false;artwork.hidden=true;remove.disabled=true};
 function clearSelection(){selection++;selected=null;file.value='';if(objectUrl)URL.revokeObjectURL(objectUrl);objectUrl=null;save.disabled=true;}
 function setBusy(on){busy=on;file.disabled=on;save.disabled=on||!selected;remove.disabled=on||!currentCover;$('#artwork-cancel').disabled=on;}
 $('#edit-artwork').onclick=()=>{if(window.ORSave?.pending(saveKey))return;clearSelection();status.textContent='';setPreview(currentCover?artwork.src:null);remove.disabled=!currentCover;editor.showModal()};
 editor.addEventListener('cancel',e=>{if(busy)e.preventDefault()});
 editor.addEventListener('close',()=>{clearSelection();setPreview(null)});
 async function encodeCover(input){
   if(!input.type.startsWith('image/')||input.type==='image/svg+xml'||input.size>32*1024*1024)throw Error('Choose a raster image under 32 MiB.');
   const bitmap=await createImageBitmap(input);try{
     if(!bitmap.width||!bitmap.height)throw Error('Invalid image.');
     const scale=Math.min(1,600/bitmap.width,900/bitmap.height), canvas=document.createElement('canvas');
     canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
     const context=canvas.getContext('2d');context.fillStyle='#fff';context.fillRect(0,0,canvas.width,canvas.height);context.drawImage(bitmap,0,0,canvas.width,canvas.height);
     for(const quality of [.9,.8,.65,.5]){const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));if(blob?.type==='image/jpeg'&&blob.size<=500*1024)return blob;}
     throw Error('Could not compress artwork to 500 KiB.');
   }finally{bitmap.close()}
 }
 file.onchange=async()=>{const generation=++selection;selected=null;save.disabled=true;if(objectUrl)URL.revokeObjectURL(objectUrl);objectUrl=null;setPreview(currentCover?artwork.src:null);const chosen=file.files?.[0];if(!chosen)return;status.textContent='Preparing artwork…';try{const blob=await encodeCover(chosen);if(generation!==selection||!editor.open)return;selected=blob;objectUrl=URL.createObjectURL(blob);setPreview(objectUrl);save.disabled=false;status.textContent='Ready to save.';}catch(e){if(generation===selection)status.textContent=e.message||'Could not open image.'}};
 const artworkFeedback=document.createElement('p');
 artworkFeedback.className='meta';artworkFeedback.setAttribute('role','status');artworkFeedback.setAttribute('aria-live','polite');
 artworkFeedback.hidden=true;$('#edit-artwork').after(artworkFeedback);
 function feedback(message){artworkFeedback.textContent=message;artworkFeedback.hidden=!message;}
 async function directArtwork(method,blob){
   const {quotaFetch}=await import('/manual-direct-upload.js');
   const response=await quotaFetch(artworkUrl,{method,credentials:'same-origin',cache:'no-store',...(method==='PUT'?{headers:{'Content-Type':'image/jpeg'},body:blob}:{})},30000);
   const result=await response.json().catch(()=>null);
   if(!response.ok||result?.ok!==true)throw Error(result?.error||'Artwork save failed (HTTP '+response.status+')');
   return result;
 }
 async function changeArtwork(method){
   const queue=window.ORSave;
   if(busy||queue?.pending(saveKey)||method==='PUT'&&!selected)return;
   const blob=selected;setBusy(true);status.textContent='Saving artwork…';
   try{
     let usable=!!queue;
     if(usable&&queue.ensureReady){try{await queue.ensureReady()}catch{usable=false}}
     if(usable){
       // Once enqueue has been attempted, never send an independent duplicate
       // request: the queue may have persisted the job before an ACK was lost.
       await queue.enqueue({key:saveKey,label:'Artwork: '+slug,path:artworkUrl,method,...(method==='PUT'?{raw:blob}:{body:{}})});
       feedback('Artwork save queued.');
     }else{
       await directArtwork(method,blob);revision=Date.now();showCover();feedback(method==='PUT'?'Artwork saved.':'Artwork removed.');
     }
     editor.close();
   }catch(e){status.textContent=e?.message||'Artwork could not be saved. Try again.';feedback(status.textContent);}
   finally{setBusy(false)}
 }
 const handled=new Set();window.ORSave?.subscribe(jobs=>{
   $('#edit-artwork').disabled=window.ORSave.pending(saveKey);
   const latest=jobs.filter(j=>j.key===saveKey).sort((a,b)=>(b.created||0)-(a.created||0))[0];
   if(!latest)return;
   if(latest.state==='done'&&!handled.has(latest.id)){handled.add(latest.id);revision=Date.now();showCover();feedback('Artwork saved.');}
   else if(latest.state==='failed')feedback('Artwork save failed: '+(latest.error||'Open Saves to retry or discard.'));
   else if(latest.state==='waiting')feedback('Artwork save waiting for provider cooldown.');
   else if(latest.state==='queued'||latest.state==='running')feedback('Saving artwork…');
 });
 save.onclick=()=>changeArtwork('PUT');remove.onclick=()=>{if(currentCover&&confirm('Remove this comic’s artwork?'))changeArtwork('DELETE')};
 showCover();

 function resetPageTurn(){
   clearTimeout(navigationTimer);navigationTimer=0;
   root.classList.remove('is-turning');
 }
 // BFCache restores the original DOM and JS state, including finished overlays.
 window.addEventListener('pagehide',resetPageTurn);
 window.addEventListener('pageshow',resetPageTurn);
 function navigateChapter(event) {
   if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.altKey||event.shiftKey)return;
   const anchor=event.currentTarget;
   if(!anchor.href||!anchor.href.startsWith(location.origin+'/comics/'))return;
   event.preventDefault();
   const reduced=window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
   if(reduced){location.assign(anchor.href);return}
   if(root.classList.contains('is-turning'))return;
   root.classList.add('is-turning');
   navigationTimer=window.setTimeout(()=>{
     navigationTimer=0;
     location.assign(anchor.href);
   },500);
 }
 function attachLink(a){a.addEventListener('click',navigateChapter)}
 function render(){
   const q=$('#chapter-search').value.trim().toLocaleLowerCase();
   const list=$('#chapter-list');list.replaceChildren();
   let n=0;
   for(const ch of chapters){
     const label=String(ch.title||ch.label||'Chapter '+ch.id).trim();
     if(q&&!`${label} ${ch.id} ${ch.number||''}`.toLocaleLowerCase().includes(q))continue;
     const a=document.createElement('a');a.className='chapter-card'+(ch.id===saved.chapter?' is-current':'');
     a.href=chapterUrl(ch.id);
     const title=document.createElement('strong');title.textContent=label;
     const hint=document.createElement('span');hint.textContent=ch.source_unavailable===true?'Some panels missing · Read available pages':ch.id===saved.chapter?'Continue here · Open chapter':'Read chapter';
     if(ch.source_unavailable===true)a.classList.add('chapter-unavailable');
     a.append(title,hint);attachLink(a);list.append(a);n++;
   }
   if(!n){const empty=document.createElement('div');empty.className='empty';empty.textContent='No matching chapters';list.append(empty)}
   $('#chapter-count').textContent=chapters.length+' chapters';
 }
 fetch('../manifest.json',{cache:'no-cache'}).then(r=>{if(!r.ok)throw Error('Manifest unavailable (HTTP '+r.status+')');return r.json()}).then(data=>{
   if(!Array.isArray(data.chapters)||!data.chapters.length)throw Error('No published chapters');
   chapters=data.chapters.filter(x=>x&&typeof x.id==='string'&&x.id);
   const title=String(data.title||slug.replace(/-/g,' '));
   document.title=title+' · open-reader';
   $('#comic-title').textContent=title;
   $('#breadcrumb-title').textContent=title;
   $('#read-start').href=chapterUrl(chapters[0].id);
   const found=chapters.find(ch=>ch.id===saved.chapter);
   const cont=$('#continue');
   if(found){
     cont.href=chapterUrl(found.id)+'&resume=1';
     cont.removeAttribute('aria-disabled');
     $('#resume-note').textContent='Saved on this device · '+String(found.title||found.label||'Chapter '+found.id);
   }else{
     cont.setAttribute('aria-disabled','true');cont.removeAttribute('href');
     $('#resume-note').textContent='Continue reading becomes available after you open a chapter on this device.';
   }
   $('#chapter-search').addEventListener('input',render);attachLink($('#read-start'));attachLink(cont);
   render();
 }).catch(e=>{$('#chapter-list').textContent='Unable to load chapters: '+String(e.message||e)});
})();



