'use strict';
// Local-only save codec. Keep the existing wire format and size bounds.
(function(scope){
const MAX=16*1024*1024;
function to64(bytes){if(typeof bytes.toBase64==='function')return bytes.toBase64();let out='';for(let i=0;i<bytes.length;i+=24576)out+=btoa(String.fromCharCode(...bytes.subarray(i,i+24576)));return out;}
function from64(s){if(typeof Uint8Array.fromBase64==='function')return Uint8Array.fromBase64(s);const raw=atob(s),b=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)b[i]=raw.charCodeAt(i);return b;}
async function encodeSave(bytes){if(typeof CompressionStream==='function'&&bytes.length>=1024){try{const gz=new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());if(gz.length<bytes.length)return 'gzip:'+to64(gz);}catch{ /* preserve valid raw save */ }}return 'raw:'+to64(bytes);}
async function decodeSave(wire){const prefix=wire.startsWith('raw:')?4:wire.startsWith('gzip:')?5:0;if(!prefix||wire.length>4*Math.ceil(MAX/3)+5)throw Error('Invalid cloud checkpoint encoding');const bytes=from64(wire.slice(prefix));if(prefix===4){if(bytes.length>MAX)throw Error('Checkpoint too large');return bytes;}if(typeof DecompressionStream!=='function')throw Error('Browser does not support gzip save restoration');const reader=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();let n=0,parts=[];try{while(true){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>MAX){await reader.cancel();throw Error('Checkpoint too large');}parts.push(value);}}finally{reader.releaseLock();}const out=new Uint8Array(n);let offset=0;for(const part of parts){out.set(part,offset);offset+=part.length;}return out;}

scope.ArcadeCodec={encodeSave,decodeSave};
if(typeof WorkerGlobalScope!=='undefined'&&scope instanceof WorkerGlobalScope)scope.onmessage=async e=>{try{const wire=await encodeSave(e.data.bytes);scope.postMessage({wire});}catch(err){scope.postMessage({error:String(err.message||err)});}};
})(globalThis);
