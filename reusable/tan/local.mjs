import {review,el} from './review.mjs';
const $=id=>document.getElementById(id);let active='';
const token=await fetch('/session',{cache:'no-store'}).then(r=>r.json()).then(x=>x.token);
async function call(path,body){const r=await fetch(path,{cache:'no-store',...(body!==undefined?{method:'POST',headers:{'Content-Type':'application/json','X-Tan-Token':token},body:JSON.stringify(body)}:{headers:{'X-Tan-Token':token}})});const d=await r.json();if(!r.ok)throw Error(d.error||'Local HTTP '+r.status);return d;}
async function choose(kind){try{const r=await call('/choose',{kind});if(r.paths.length)$('source').value=[$('source').value.trim(),...r.paths].filter(Boolean).join('\n');}catch(e){$('status').textContent=e.message;}}
$('choose-folder').onclick=()=>choose('folder');$('choose-files').onclick=()=>choose('files');$('scan').onclick=async()=>{try{await call('/scan',{paths:$('source').value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean)});$('question-panel').hidden=true;active='';}catch(e){$('status').textContent=e.message;}};
let pollBusy=false;async function poll(){if(pollBusy)return;pollBusy=true;try{const s=await call('/status');if(!$('source').value&&s.paths?.length)$('source').value=s.paths.join('\n');$('log').textContent=s.log.join('\n');$('log').scrollTop=$('log').scrollHeight;$('status').textContent=s.message;$('scan').disabled=['scanning','uploading'].includes(s.phase);for(const id of ['choose-folder','choose-files'])$(id).disabled=$('scan').disabled;
 if(s.phase==='review'&&active!==s.scanId){active=s.scanId;$('question-panel').hidden=false;$('title').value=s.title;$('stats').textContent=`${s.files} files · ${s.folders} folders · ${s.bytes.toLocaleString()} bytes`;
 const data=await call('/records');review($('questions'),data.records,data.kept,async kept=>{try{await call('/publish',{kept,title:$('title').value,allowPreviewErrors:$('fallback').checked});$('question-panel').hidden=true;active='';}catch(e){$('status').textContent=e.message;}},{requireAll:!data.answered});}
 if(s.phase==='upload-error'&&active!==s.scanId+'retry'){active=s.scanId+'retry';$('question-panel').hidden=false;const data=await call('/records');review($('questions'),data.records,data.kept,async kept=>{try{await call('/publish',{kept,title:$('title').value,allowPreviewErrors:$('fallback').checked});$('question-panel').hidden=true;active='';}catch(e){$('status').textContent=e.message;}},{requireAll:false});}
 if(s.phase==='complete')$('question-panel').hidden=true;
 }catch(e){$('status').textContent=e.message;}finally{pollBusy=false;setTimeout(poll,1000);}}
poll();
