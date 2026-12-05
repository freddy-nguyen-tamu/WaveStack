import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {Scanner} from '../reusable/tan/browser-scan.mjs';
const require=createRequire(import.meta.url),JSZip=require('../reusable/tan/vendor/jszip.min.js');
globalThis.JSZip=JSZip;globalThis.document={createElement:()=>({}),head:{append:s=>s.onload()}};
const inner=new JSZip();inner.file('inside/a.txt','hello');inner.folder('empty');const outer=new JSZip();outer.file('nested.zip',await inner.generateAsync({type:'uint8array'}));outer.file('b.json','{}');
const scan=new Scanner();await scan.scan([{path:['DriveFiles','outer.zip'],blob:new Blob([await outer.generateAsync({type:'uint8array'})])}]);
const files=scan.records.filter(r=>r.kind==='file');assert.equal(files.length,2);assert.deepEqual(files.map(r=>r.path.join('/')).sort(),['DriveFiles/outer.zip/b.json','DriveFiles/outer.zip/nested.zip/inside/a.txt']);assert.equal(await scan.sources.get(files.find(r=>r.name==='a.txt').id).text(),'hello');assert.ok(scan.records.some(r=>r.name==='empty'));assert.equal(scan.total,7);await scan.cleanup();console.log('Browser scanner: nested ZIP, paths, bytes and empty folders PASS');
