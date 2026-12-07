import assert from 'node:assert/strict';
import {openAsBlob} from 'node:fs';
import {Scanner} from '../reusable/tan/browser-scan.mjs';
// Fixture: four deflated files of 257 MiB each. Run with a local ZIP path.
const archive=await openAsBlob(process.argv[2]);let bytes=0,closed=0,files=0,largest=0;
const scan=new Scanner();
scan.setup=async()=>{scan.stage={async getFileHandle(name){let size=0;return {name,async createWritable(){return {async write(b){size+=b.byteLength;largest=Math.max(largest,b.byteLength);},async close(){closed++;},async abort(){}};},async getFile(){return {size};}};},async removeEntry(){}};};
scan.member=async(_folder,_path,blob)=>{assert.equal(blob.size,257*1024**2);files++;bytes+=blob.size;};
await scan.scan([{path:['large.zip'],blob:archive}]);
assert.equal(files,4);assert.equal(closed,4);assert.equal(bytes,1028*1024**2);assert.equal(scan.expanded,bytes);assert.ok(largest<8*1024**2);console.log('PASS: streamed 4 x 257 MiB members, 1,028 MiB total, no whole-member buffering; mocked disk sink, actual decompression and CRC');
