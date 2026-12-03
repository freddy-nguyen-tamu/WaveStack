// Stream the central-directory entries; never inflate the entire archive into memory.
export const PACK=12*1024*1024,MAX_FILE=480*1024*1024;
const decoder=new TextDecoder('utf-8',{fatal:true}), enc=new TextEncoder();
const view=b=>new DataView(b.buffer,b.byteOffset,b.byteLength);
const read=async(file,start,size)=>{if(start<0||size<0||start+size>file.size)throw Error('Truncated ZIP');return new Uint8Array(await file.slice(start,start+size).arrayBuffer());};
export function validPath(s){return typeof s==='string'&&s.length<=2048&&s.split('/').every(x=>x&&x!=='.'&&x!=='..'&&!/[\\\u0000-\u001f\u007f]/.test(x));}
const crcTable=Uint32Array.from({length:256},(_,i)=>{for(let j=0;j<8;j++)i=(i>>>1)^((i&1)?0xedb88320:0);return i>>>0;});
export async function zipEntries(file){
 const length=Math.min(file.size,65557),tail=await read(file,file.size-length,length),v=view(tail);let e=-1;
 for(let i=tail.length-22;i>=0;i--)if(v.getUint32(i,true)===0x06054b50&&i+22+v.getUint16(i+20,true)===tail.length){e=i;break;}
 if(e<0)throw Error('ZIP end-of-directory not found');const count=v.getUint16(e+10,true),cdSize=v.getUint32(e+12,true),cdOffset=v.getUint32(e+16,true);
 if(v.getUint16(e+4,true)||v.getUint16(e+6,true)||v.getUint16(e+8,true)!==count||count===65535||cdSize===0xffffffff||cdOffset===0xffffffff)throw Error('Multi-disk or ZIP64 archives are not supported; use a standard ZIP.');
 if(cdSize>16*1024*1024||cdOffset+cdSize>file.size-length+e)throw Error('Invalid ZIP directory');
 const bytes=await read(file,cdOffset,cdSize),d=view(bytes),out=[],seen=new Set();let p=0;
 for(let i=0;i<count;i++){
  if(p+46>bytes.length||d.getUint32(p,true)!==0x02014b50)throw Error('Invalid ZIP central entry');
  const flags=d.getUint16(p+8,true),method=d.getUint16(p+10,true),crc=d.getUint32(p+16,true),compressed=d.getUint32(p+20,true),size=d.getUint32(p+24,true),nl=d.getUint16(p+28,true),xl=d.getUint16(p+30,true),cl=d.getUint16(p+32,true),attrs=d.getUint32(p+38,true),local=d.getUint32(p+42,true),end=p+46+nl+xl+cl;
  if(end>bytes.length)throw Error('Truncated ZIP entry');const name=decoder.decode(bytes.subarray(p+46,p+46+nl));p=end;
  if(name.endsWith('/')){if(!validPath(name.slice(0,-1)))throw Error('Unsafe ZIP directory');continue;}
  if(!validPath(name)||seen.has(name)||((attrs>>>16)&0xf000)===0xa000)throw Error('Unsafe or duplicate ZIP path: '+name);
  if(flags&1||![0,8].includes(method)||size>MAX_FILE||compressed===0xffffffff||local===0xffffffff)throw Error('Unsupported encrypted, oversized or compressed ZIP entry: '+name);
  seen.add(name);
  const h=view(await read(file,local,30));if(h.getUint32(0,true)!==0x04034b50||h.getUint16(8,true)!==method||h.getUint16(6,true)&1)throw Error('Invalid ZIP local entry: '+name);
  const nn=h.getUint16(26,true),xx=h.getUint16(28,true),start=local+30+nn+xx;if(decoder.decode(await read(file,local+30,nn))!==name||start+compressed>cdOffset)throw Error('ZIP entry name or length mismatch: '+name);
  out.push({path:name,size,async *chunks(){let stream=file.slice(start,start+compressed).stream();if(method===8)stream=stream.pipeThrough(new DecompressionStream('deflate-raw'));let n=0,c=0xffffffff;const reader=stream.getReader();try{while(true){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>size)throw Error('ZIP entry expanded beyond declared size: '+name);for(const x of value)c=crcTable[(c^x)&255]^(c>>>8);yield value;}}finally{reader.releaseLock();}if(n!==size||((c^0xffffffff)>>>0)!==crc)throw Error('ZIP CRC/size mismatch: '+name);}});
 }
 if(p!==bytes.length)throw Error('ZIP directory length mismatch');return out;
}
export function blobEntry(path,file){if(!validPath(path)||file.size>MAX_FILE)throw Error('Invalid or oversized HTML');return {path,size:file.size,async *chunks(){const reader=file.stream().getReader();try{while(true){const {done,value}=await reader.read();if(done)break;yield value;}}finally{reader.releaseLock();}}};}
export async function collect(entry,max=4*1024*1024){if(entry.size>max)throw Error('Entry point too large to add People link');const b=new Uint8Array(entry.size);let p=0;for await(const c of entry.chunks()){b.set(c,p);p+=c.length;}return decoder.decode(b);}
export function textEntry(path,text){return blobEntry(path,new Blob([enc.encode(text)]));}
export async function packFiles(entries,upload,report=()=>{}){
 let parts=[],files=[],buf=new Uint8Array(PACK),used=0,offset=0;
 async function flush(){if(!used)return;parts.push(await upload(buf.subarray(0,used)));buf=new Uint8Array(PACK);used=0;}
 for(const f of entries){report(f.path);files.push({path:f.path,size:f.size,offset});let n=0;for await(const b of f.chunks()){n+=b.length;for(let p=0;p<b.length;){const take=Math.min(PACK-used,b.length-p);buf.set(b.subarray(p,p+take),used);p+=take;used+=take;if(used===PACK)await flush();}}if(n!==f.size)throw Error('File size mismatch: '+f.path);offset+=n;}
 await flush();return {parts,files};
}

export function groupInputs(files){const base=s=>s.replace(/\.(zip|html?)$/i,'');const zips=files.filter(f=>/\.zip$/i.test(f.name)),html=files.filter(f=>/\.html?$/i.test(f.name)),used=new Set(),groups=[];if(zips.length+html.length!==files.length)throw Error('Select ZIP or HTML files only');for(const z of zips){const people=html.find(h=>base(h.name).toLowerCase()===(base(z.name)+' - People').toLowerCase());if(people)used.add(people);groups.push({file:z,people});}for(const h of html)if(!used.has(h))groups.push({file:h});return groups;}
