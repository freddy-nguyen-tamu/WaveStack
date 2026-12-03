import assert from 'node:assert/strict';
import {readdir} from 'node:fs/promises';
import {openAsBlob} from 'node:fs';
import {basename,join} from 'node:path';
import {zipEntries,blobEntry,packFiles,groupInputs,PACK} from '../reusable/courses/archive_zip.mjs';
import {createHash} from 'node:crypto';
const root=process.argv[2];if(!root)throw Error('Supply directory containing the original Canvas exports');
const names=(await readdir(root)).filter(n=>/\.zip$| - People\.html$/i.test(n)&&!n.startsWith('ComicArchiver_')&&!n.startsWith('OpenReader_'));
const files=[];for(const name of names){const blob=await openAsBlob(join(root,name));Object.defineProperties(blob,{name:{value:name},lastModified:{value:1}});files.push(blob);}
const groups=groupInputs(files);assert.equal(groups.length,9);assert.equal(groups.filter(x=>x.people).length,3);
let n=0,total=0,packCount=0;
for(const {file,people} of groups){const entries=await zipEntries(file);assert(entries.some(x=>x.path==='index.html'));if(people)entries.push(blobEntry('People.html',people));const expected=entries.reduce((a,x)=>a+x.size,0);let sum=0;const result=await packFiles(entries,async b=>{sum+=b.length;packCount++;return {sha:createHash('sha256').update(b).digest('hex'),size:b.length};});assert.equal(sum,expected);assert.equal(result.files.length,entries.length);assert(result.parts.every((p,i)=>p.size<=PACK&&(i===result.parts.length-1||p.size===PACK)));total+=sum;n+=entries.length;console.log('PASS archive',file.name,entries.length,'entries',sum,'bytes');}
console.log('Verified',groups.length,'courses,',n,'entries,',packCount,'packs,',total,'bytes');
