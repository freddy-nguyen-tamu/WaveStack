"""Exact source hooks; all edits planned before writing shared files."""
import re

def replace(s,a,b):
    if s.count(a)!=1:raise RuntimeError('UX integration anchor missing/ambiguous: '+a[:100])
    return s.replace(a,b,1)

def plan(root,r,w):
    changes={}
    def edit(name,fn):
        p=root/name;s=p.read_text(encoding='utf-8');changes[p]=fn(s) if 'OPEN_READER_QUEUED_UX_V2' not in s else s
    r=replace(r,'    partitions.stage_metadata(stage)','    from .open_reader_tierlists import stage_save_queue\n    stage_save_queue(root, stage)\n    partitions.stage_metadata(stage)') if 'stage_save_queue(root, stage)' not in r else r
    if "import { providerFetch }" not in w:
        w="import { providerFetch } from './provider_retry.mjs';\n"+w
        w=replace(w,'    body:JSON.stringify(scope)\n','    body:JSON.stringify(scope),signal:AbortSignal.timeout(20000)\n')
        w=replace(w,"const request=async()=>fetch(url,{method,...(method==='GET'&&/^import-[a-f0-9]{32}-vol-[0-9]{3}$/.test(repo)?{signal:AbortSignal.timeout(30000)}:{}),headers:","const request=async()=>providerFetch(url,{method,headers:")
    def tribute(s):
        s=replace(s,"const api='/api/tribute';","const api='/api/tribute';\n// OPEN_READER_QUEUED_UX_V2\nconst pendingProfile=id=>!!window.ORSave?.pending('tribute:'+id);")
        s=replace(s,"card.type='button';card.className='card';","card.type='button';card.disabled=pendingProfile(p.id);card.className='card';")
        s=replace(s,'name.textContent=p.name;card.append','name.textContent=p.name+(pendingProfile(p.id)?" · Saving…":"");card.append')
        s=replace(s,'function startEditor(p=null){if(working)return;','function startEditor(p=null){if(working||p&&pendingProfile(p.id))return;')
        s=replace(s,"$('edit').disabled=$('delete').disabled=false;notice($('detail-status'));","$('edit').disabled=$('delete').disabled=pendingProfile(p.id);notice($('detail-status'));")
        a=s.index("$('form').onsubmit=");b=s.index("$('add').onclick=",a)
        s=s[:a]+'''$('form').onsubmit=async e=>{e.preventDefault();if(!draft||working||editingBusy)return;const bytes=[draft.avatar,...draft.images].reduce((n,x)=>n+(x?.size||0),0);if(bytes>TOTAL){notice($('form-status'),'New photos exceed 6 MiB per save.',true);return;}working=true;redrawDraft();try{const id=draft.id||crypto.randomUUID(),operationId=crypto.randomUUID(),name=$('name').value;if(!window.ORSave)throw Error('Save queue unavailable; reload this route.');await ORSave.enqueue({id:operationId,key:'tribute:'+id,label:'Tribute: '+name,path:api+(draft.id?'/'+id:''),method:draft.id?'PUT':'POST',body:{clientId:id,operationId,revision:draft.revision,name,body:$('body').value,avatar:wire(draft.avatar),images:draft.images.map(wire)}});working=false;editor.close();render();}catch(e){notice($('form-status'),e.message,true);}finally{working=false;if(draft)redrawDraft();}};
$('delete').onclick=async()=>{if(!active||pendingProfile(active.id)||working||!confirm(`Delete the tribute for “${active.name}”?`))return;const p=active,operationId=crypto.randomUUID();try{await ORSave.enqueue({id:operationId,key:'tribute:'+p.id,label:'Delete tribute: '+p.name,path:api+'/'+p.id,method:'DELETE',body:{revision:p.revision,operationId}});detail.close();render();}catch(e){notice($('detail-status'),e.message,true);}};
const seenJobs=new Set();window.ORSave?.subscribe(jobs=>{let changed=false;for(const j of jobs){if(!j.key.startsWith('tribute:')||j.state!=='done'||seenJobs.has(j.id))continue;seenJobs.add(j.id);changed=true;const p=j.result?.profile;profiles=profiles.filter(x=>x.id!==j.key.slice(8));if(p)profiles.unshift(p);}render();if(changed)void reload();});
'''+s[b:];return s
    edit('reusable/tribute/app.js',tribute)
    def tribute_worker(s):
        s="import {providerFetch} from './provider_retry.mjs';\n// OPEN_READER_QUEUED_UX_V2\n"+s
        s=replace(s,'r=await fetch(base+path,','r=await providerFetch(base+path,')
        s=replace(s,'revision:crypto.randomUUID(),name,','revision:validId(body.operationId)?body.operationId:crypto.randomUUID(),name,')
        s=replace(s,'const body=await payload(req,deps), previous=id?await loadProfile(store,ref,id,index):null;', '''const body=await payload(req,deps), existingId=id||(validId(body.clientId)?body.clientId:null), exists=existingId&&index.profiles.some(x=>x.id===existingId);
   if(method==='DELETE'&&!exists&&validId(body.operationId))return json({ok:true});
   const previous=exists?await loadProfile(store,ref,existingId,index):null;
   if(previous&&validId(body.operationId)&&previous.revision===body.operationId)return json({profile:previous});
   if(method==='POST'&&previous)fail('Profile ID already exists',409);
   if(id&&!previous)fail('Profile not found',404);''')
        s=replace(s,'const ident=id||crypto.randomUUID();','const ident=existingId||crypto.randomUUID();');return s
    edit('reusable/worker_addon/tribute_worker.mjs',tribute_worker)
    def arcade(s):
        a=s.index('// OPEN_READER_SILENT_ARCADE_V1');b=s.index('async function start(game)',a);s=s[:a]+'// OPEN_READER_QUEUED_UX_V2: normal emulator audio restored.\n'+s[b:]
        for a,b in [("if(['bloody-roar-2','chaos-faction-2'].includes(game.id))installSilentArcade();",''),("...(arcadeAudioGuard?{unmuteOverlay:'hidden',volume:0}:{}),",''),('muteRuffle(player);',''),('...(arcadeAudioGuard?{EJS_volume:0}:{}),','EJS_volume:1,'),('muteEJS();',''),('autosaveMs=30000','autosaveMs=120000')]:s=s.replace(a,b)
        s=replace(s,'lastCaptureMs=performance.now()-captureStart;','lastCaptureMs=performance.now()-captureStart;console.info("ARCADE_SAVE_TIMING",{game:active.id,captureMs:lastCaptureMs,automatic:!force});')
        s=replace(s,"EJS_defaultOptions:{retroarch_core:'pcsx_rearmed'}","EJS_defaultOptions:{retroarch_core:'pcsx_rearmed',...(performanceParams.get('frameskip')==='auto'?{pcsx_rearmed_frameskip_type:'auto'}:{})}")
        s=replace(s,"url.searchParams.set(psx?'performance':'renderer',value);","url.searchParams.set(psx?'performance':'renderer',value);if(psx)url.searchParams.set('frameskip',$('audio-frameskip').checked?'auto':'off');")
        s=replace(s,"selector.value=psx?", "$('audio-frameskip-label').hidden=!psx;$('audio-frameskip').checked=performanceParams.get('frameskip')==='auto';\n selector.value=psx?")
        return s
    edit('reusable/arcade/arcade.js',arcade)
    edit('reusable/arcade/index.html',lambda s:replace(replace(replace(s,'v=12-silent-courses','v=13-audio-performance'),'<option value="30000">30 seconds (default)</option><option value="120000">2 minutes</option>','<option value="30000">30 seconds</option><option value="120000" selected>2 minutes (default)</option>'),'<button id="apply-runtime"','<!-- OPEN_READER_QUEUED_UX_V2 --><label id="audio-frameskip-label" hidden><input type="checkbox" id="audio-frameskip"> Automatic PSX frameskip (audio underrun mitigation)</label><button id="apply-runtime"'))
    def artwork(s):
        s=replace(s,"const artworkUrl='/api/comic-artwork/'+encodeURIComponent(slug);","// OPEN_READER_QUEUED_UX_V2\n const artworkUrl='/api/comic-artwork/'+encodeURIComponent(slug),saveKey='artwork:'+slug;")
        s=replace(s,"$('#edit-artwork').onclick=()=>{clearSelection();","$('#edit-artwork').onclick=()=>{if(window.ORSave?.pending(saveKey))return;clearSelection();")
        a=s.index(' async function changeArtwork(');b=s.index(' save.onclick=',a)
        s=s[:a]+''' async function changeArtwork(method){if(busy||ORSave.pending(saveKey)||method==='PUT'&&!selected)return;setBusy(true);try{await ORSave.enqueue({key:saveKey,label:'Artwork: '+slug,path:artworkUrl,method,...(method==='PUT'?{raw:selected}:{body:{}})});editor.close();}catch(e){status.textContent=e.message;}finally{setBusy(false)}}
 const handled=new Set();window.ORSave?.subscribe(jobs=>{$('#edit-artwork').disabled=ORSave.pending(saveKey);for(const j of jobs)if(j.key===saveKey&&j.state==='done'&&!handled.has(j.id)){handled.add(j.id);revision=Date.now();showCover();}});
'''+s[b:];return s
    edit('reusable/comic_landing.js',artwork)
    def fable(s):
        s=replace(s,'async function saveCharacter() {','// OPEN_READER_QUEUED_UX_V2\nasync function saveCharacter() {\n  if(selectedCharacter&&window.ORSave?.pending("fable:"+selectedCharacter.id))return;')
        a=s.index('  const method = selectedCharacter ? "PUT" : "POST";');b=s.index('\nasync function resetMemory()',a)
        s=s[:a]+'''  const id=selectedCharacter?.id||"queued-"+crypto.randomUUID(), method=selectedCharacter?"PUT":"POST";
  try {await ORSave.enqueue({key:"fable:"+id,label:"Character: "+body.name,path:method==="PUT"?"/api/fable/characters/"+id:"/api/fable/characters",method,body:{...body,client_id:id}});closeEditor();renderCharacterList();}catch(e){alert(e.message);}
}
const fableSeen=new Set();window.ORSave?.subscribe(jobs=>{let refresh=false;for(const j of jobs)if(j.key.startsWith("fable:")&&j.state==="done"&&!fableSeen.has(j.id)){fableSeen.add(j.id);refresh=true;}if(refresh)void loadCharacters();else if(document.getElementById("characterList"))renderCharacterList();});
'''+s[b:]
        s=replace(s,'    card.onclick = () => selectCharacter(c.id);','    card.disabled=!!window.ORSave?.pending("fable:"+c.id);\n    card.onclick = () => selectCharacter(c.id);')
        s=replace(s,'async function sendMessage() {','async function sendMessage() {\n  if(selectedCharacter&&window.ORSave?.pending("fable:"+selectedCharacter.id)){alert("This character has a pending save.");return;}')
        s=replace(s,'  await fetch(`/api/fable/characters/${selectedCharacter.id}/memory`, {method: "DELETE"});\n  await loadHistory();','  try{await ORSave.enqueue({key:"fable:"+selectedCharacter.id,label:"Reset memory: "+selectedCharacter.name,path:`/api/fable/characters/${selectedCharacter.id}/memory`,method:"DELETE"});}catch(e){alert(e.message);}')
        s=replace(s,'  await fetch(`/api/fable/characters/${selectedCharacter.id}`, {method: "DELETE"});','  try{await ORSave.enqueue({key:"fable:"+selectedCharacter.id,label:"Delete character: "+selectedCharacter.name,path:`/api/fable/characters/${selectedCharacter.id}`,method:"DELETE"});}catch(e){alert(e.message);return;}')
        return s
    edit('reusable/fable/index.html',fable)
    def fable_worker(s):
        s='// OPEN_READER_QUEUED_UX_V2\n'+s
        s=replace(s,"const raw=await body(req),id=clean(raw.name,45).toLowerCase().replace(/[^a-z0-9_-]+/g,'-').replace(/^-+|-+$/g,'')+'-'+uid().slice(0,8),p=profile(raw,id)","const raw=await body(req),queued=typeof raw.client_id==='string'&&/^queued-[0-9a-f-]{36}$/.test(raw.client_id),id=queued?raw.client_id:clean(raw.name,45).toLowerCase().replace(/[^a-z0-9_-]+/g,'-').replace(/^-+|-+$/g,'')+'-'+uid().slice(0,8);if(queued){const existing=await stmt(db,'SELECT * FROM fable_character_v1 WHERE id=?',id).first();if(existing){if(existing.state!=='active')fail('Character identity conflict',409);return json(parse(existing.profile));}}const p=profile(raw,id)")
        return s
    edit('reusable/worker_addon/fable_worker.mjs',fable_worker)
    return r,w,changes
