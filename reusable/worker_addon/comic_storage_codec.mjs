/* Reversible storage encoding for authorized private archives. A public fixed
 * password is NOT confidentiality. Preserve byte length for packed imports;
 * the existing original SHA-256 is mandatory integrity evidence. */
const te=new TextEncoder();
const hex=b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,'0')).join('');
export const digest=async bytes=>hex(await crypto.subtle.digest('SHA-256',bytes));
let keyPromise;
async function transform(bytes,sha){
 if(!/^[a-f0-9]{64}$/.test(sha))throw Error('Invalid original SHA-256');
 keyPromise??=crypto.subtle.digest('SHA-256',te.encode('open-reader-storage-v1:1234')).then(k=>crypto.subtle.importKey('raw',k,'AES-CTR',false,['encrypt','decrypt']));
 const counter=new Uint8Array(16);for(let i=0;i<12;i++)counter[i]=parseInt(sha.slice(i*2,i*2+2),16);
 return new Uint8Array(await crypto.subtle.encrypt({name:'AES-CTR',counter,length:32},await keyPromise,bytes));
}
export async function inspectStorage(bytes,sha){
 if(!bytes?.byteLength)throw Error('Missing image bytes');
 if(await digest(bytes)===sha)return {encrypted:false,plain:bytes};
 const plain=await transform(bytes,sha);
 if(await digest(plain)!==sha)throw Error('Storage integrity mismatch: neither original nor encoded bytes match the archive');
 return {encrypted:true,plain};
}
export async function restoreStorage(bytes,sha){return (await inspectStorage(bytes,sha)).plain;}
export async function convertStorage(bytes,sha,encrypted){
 const found=await inspectStorage(bytes,sha);
 if(found.encrypted===encrypted)return {bytes,changed:false};
 const next=encrypted?await transform(found.plain,sha):found.plain;
 if(await digest(await restoreStorage(next,sha))!==sha)throw Error('Conversion verification failed');
 return {bytes:next,changed:true};
}
