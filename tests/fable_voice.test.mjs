import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const html=readFileSync(new URL('../reusable/fable/index.html',import.meta.url),'utf8');
const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
new vm.Script(script);
let last, alerts=[], blocked=true, fetchCount=0, mode='audio';
const synth={getVoices:()=>[{name:'Microsoft Jenny',lang:'en-US',localService:true}],cancel(){},resume(){},speak(u){last=u;u.onstart?.()}};
class Utterance{constructor(text){this.text=text}}
class Audio{constructor(url){this.src=url}pause(){}load(){}removeAttribute(){}async play(){if(blocked){blocked=false;throw Object.assign(Error('blocked'),{name:'NotAllowedError'})}}}
const context=vm.createContext({window:{speechSynthesis:synth,SpeechSynthesisUtterance:Utterance},SpeechSynthesisUtterance:Utterance,Audio,URL,AbortController,Response,Blob,console,alert:m=>alerts.push(m),setTimeout,clearTimeout,fetch:async()=>{fetchCount++;return mode==='audio'?new Response(new Uint8Array([73,68,51,0]),{headers:{'Content-Type':'audio/mpeg'}}):Response.json({error:'Missing Fish key'},{status:503})}});
vm.runInContext(script.slice(0,script.indexOf('function isMobileLayout()'))+script.slice(script.indexOf('function stopVoicePlayback()'),script.indexOf('function getSelectedTags()'))+script.slice(script.indexOf('function stripAction('),script.indexOf('async function sendMessage()')),context);
const button=()=>({textContent:'Voice',setAttribute(k,v){this[k]=v}}); const a=button(),b=button();context.a=a;context.b=b;
vm.runInContext('selectedCharacter={id:"test",voice_provider:"edge",voice_id:"Soft-spoken girl"}',context);
await vm.runInContext('playVoice("*smiles* Hello",a)',context);assert.equal(last.text,'Hello');assert.equal(last.voice.name,'Microsoft Jenny');assert.equal(vm.runInContext('voiceSession.utterance',context),last);
const stale=last.onerror;await vm.runInContext('playVoice("Next",b)',context);stale({error:'canceled'});assert.equal(b.textContent,'■ Stop');last.onerror({error:'synthesis-failed'});assert.match(alerts.at(-1),/synthesis-failed/);assert.equal(b.textContent,'🔊 Voice');
vm.runInContext('selectedCharacter.voice_provider="fish"',context);await vm.runInContext('playVoice("Hello",a)',context);assert.equal(a.textContent,'▶ Play');await vm.runInContext('playVoice("Hello",a)',context);assert.equal(a.textContent,'■ Stop');assert.equal(fetchCount,1);vm.runInContext('stopVoicePlayback()',context);
mode='error';await vm.runInContext('playVoice("Hello",a)',context);assert.equal(a.textContent,'🔊 Local voice');assert.match(alerts.at(-1),/Missing Fish key/);await vm.runInContext('playVoice("Hello",a)',context);assert.equal(last.text,'Hello');assert.equal(fetchCount,2);vm.runInContext('stopVoicePlayback()',context);
console.log('PASS retained utterance, voice selection, stale cancellation, visible speech error, autoplay retry without refetch, Fish failure local fallback');
