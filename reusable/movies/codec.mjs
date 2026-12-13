// Python data containers, not executable programs. Compatible key derivation
// with Open Reader comic codec. Fixed public password is NOT confidentiality.
export const PART=8*1024*1024, PER_VOLUME=40, MAX_VIDEO=16*1024**3;
const te=new TextEncoder(),td=new TextDecoder();
export const hex=b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join('');
export const sha=async b=>hex(await crypto.subtle.digest('SHA-256',b));
export function base64(b){if(typeof Buffer!=='undefined')return Buffer.from(b).toString('base64');const a=[];for(let i=0;i<b.length;i+=16384)a.push(String.fromCharCode(...b.subarray(i,i+16384)));return btoa(a.join(''));}
export function unbase64(s){if(typeof Buffer!=='undefined')return new Uint8Array(Buffer.from(s,'base64'));return Uint8Array.from(atob(s),c=>c.charCodeAt(0));}
export const pathFor=i=>`parts/part-${String(i).padStart(6,'0')}.py`;
export const repoFor=(id,v)=>`or-movie-${id}-${String(v).padStart(3,'0')}`;
export const partCount=size=>Math.ceil(size/PART);
export const volumeCount=size=>Math.ceil(partCount(size)/PER_VOLUME);
export function volumePlan(size,v){if(!Number.isSafeInteger(size)||size<1||size>MAX_VIDEO||!Number.isInteger(v)||v<0||v>=volumeCount(size))throw Error('Invalid movie volume');return Array.from({length:Math.min(PER_VOLUME,partCount(size)-v*PER_VOLUME)},(_,n)=>{const i=v*PER_VOLUME+n;return {i,size:Math.min(PART,size-i*PART),path:pathFor(i)};});}
let key;
async function transform(bytes,digest){if(!/^[a-f0-9]{64}$/.test(digest))throw Error('Bad plaintext hash');key??=crypto.subtle.digest('SHA-256',te.encode('open-reader-storage-v1:1234')).then(k=>crypto.subtle.importKey('raw',k,'AES-CTR',false,['encrypt']));const counter=new Uint8Array(16);for(let i=0;i<12;i++)counter[i]=parseInt(digest.slice(i*2,i*2+2),16);return new Uint8Array(await crypto.subtle.encrypt({name:'AES-CTR',counter,length:32},await key,bytes));}
export async function gitSha(b){const prefix=te.encode(`blob ${b.length}\0`),all=new Uint8Array(prefix.length+b.length);all.set(prefix);all.set(b,prefix.length);return hex(await crypto.subtle.digest('SHA-1',all));}
export const header='# Open Reader encrypted video data; not executable media or source code.\nPAYLOAD = "';
export const wrapperSize=n=>header.length+4*Math.ceil(n/3)+2;
export async function encode(bytes){const plain=await sha(bytes),cipher=await transform(bytes,plain),wrapped=te.encode(header+base64(cipher)+'"\n');return {bytes:wrapped,plain,git:await gitSha(wrapped),size:bytes.length};}
export async function decode(wrapped,part){if(wrapped.length!==wrapperSize(part.size)||await gitSha(wrapped)!==part.git)throw Error('Movie part Git integrity mismatch');const s=td.decode(wrapped);if(!s.startsWith(header)||!s.endsWith('"\n'))throw Error('Invalid Python data container');const cipher=unbase64(s.slice(header.length,-2)),plain=await transform(cipher,part.plain);if(plain.length!==part.size||await sha(plain)!==part.plain)throw Error('Movie plaintext checksum mismatch');return plain;}
// Full-content identity: hash bounded parts and then hash the ordered digests.
// This avoids ambiguous first/last sample collisions without buffering a movie.
export async function fingerprint(file,onProgress=()=>{},stopped=()=>false){const digests=[];for(let start=0;start<file.size;start+=PART){if(stopped())throw Error('Paused while identifying video');const b=new Uint8Array(await file.slice(start,start+PART).arrayBuffer());if(b.length!==Math.min(PART,file.size-start))throw Error('Source file changed');digests.push(await sha(b));onProgress(start+b.length,file.size);}return sha(te.encode(`or-movie-v1:${file.size}:${digests.join(':')}`));}
