import {makeAPI,uploadMovie} from './upload.mjs';
let paused=false,busy=false;
self.onmessage=async({data:m})=>{if(m.type==='pause'){paused=true;return;}if(m.type!=='upload'||busy)return;busy=true;paused=false;const report=d=>self.postMessage({type:'progress',...d});try{const id=await uploadMovie(m.file,m.meta,makeAPI('',{report,stopped:()=>paused}),{report,stopped:()=>paused});self.postMessage({type:'done',id});}catch(e){self.postMessage({type:'error',message:e.message,code:e.code,paused});}finally{busy=false;}};
