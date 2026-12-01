import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import os from 'node:os';
import {Window} from 'happy-dom';

// Run from the checkout. The baseline can be supplied as an untouched copy of chat.js.
const publicDirectory = new URL('../../public/',import.meta.url);
const name = process.argv[2] ? resolve(process.argv[2]) : new URL('chat.js',publicDirectory);
const window = new Window({url:'http://localhost'});
for (const key of ['window','document','localStorage','requestAnimationFrame','cancelAnimationFrame']) {
  globalThis[key] = key === 'window' ? window : typeof window[key] === 'function' ? window[key].bind(window) : window[key];
}
// Time the application renderer without sleeps, HTTP, paint or animation-frame scheduling.
let source = (await readFile(name,'utf8')).replace(/from '\.\/(.*?)'/g,(_,file)=>"from '"+new URL(file,publicDirectory).href+"'")
  .replace('isRunning, send, applyReviewDraft,','renderThread, isRunning, send, applyReviewDraft,');
// Observe actual inputs to the two Markdown tokenizers and bodies built. The
// previous renderer built every operation body inside operationCard itself.
source = source.replace('function inline(text) {','function inline(text) { profile.inline += text.length;')
  .replace('function codeMarkup(text) {','function codeMarkup(text) { profile.code += text.length;')
  .replace('function assistantContent(message,index,live,reviewRequestId) {',
    'function assistantContent(message,index,live,reviewRequestId) { profile.assistantCalls++;');
const body = source.includes('function operationBody(')
  ? /function operationBody\(([^\n]*?)\) \{/
  : /function operationCard\(([^\n]*?)\) \{/;
source = source.replace(body,match=>match+' profile.bodies++;');
source += '\nexport {runs,appendText}; export const profile = {inline:0,code:0,bodies:0,assistantCalls:0};';
const {mountChat,runs,appendText,profile} = await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
const chunks = Array.from({length:48},(_,i)=>
  [`## Pass ${i}\n\n`, 'Deterministic **response** about a table and `values`. '.repeat(3)+'\n\n',
  '| Column | Value |\n| --- | --- |\n| result | 12 |\n\n',
  '```js\nconst value = 12;\nreturn value;\n```\n\n'].join(''));
function run(cards,open,updates=chunks) {
  const assistant={role:'assistant',text:'',parts:[],tools:[]};
  const session={id:crypto.randomUUID(),title:'Profile',messages:[assistant]};
  for(let i=0;i<cards;i++){
    assistant.parts.push({type:'tool',index:i});
    assistant.tools.push({id:'c'+i,name:'Bash',initiallyCollapsed:!open,input:{command:'cat fixture.txt'},output:'Output <>& 040\n'.repeat(160)});
  }
  runs.set(session.id,{id:'fixture',controller:new AbortController()});
  const container=document.createElement('main'); document.body.append(container);
  profile.inline = profile.code = profile.bodies = profile.assistantCalls = 0;
  const started=performance.now();
  const chat=mountChat(container,{session,request(){throw new Error('unexpected network request');}});
  const initial=performance.now()-started;
  const start=performance.now();
  for(const chunk of updates){appendText(assistant,chunk); chat.renderThread();}
  runs.delete(session.id); chat.renderThread();
  const elapsed=performance.now()-start;
  const bodyNodes=Array.from(container.querySelectorAll('.rch-operation-body')).reduce((n,body)=>n+body.querySelectorAll('*').length,0);
  const content=container.querySelector('.rch-markdown').textContent.length;
  chat.destroy(); container.remove();
  return {initial,elapsed,bodyNodes,content,inlineChars:profile.inline,codeChars:profile.code,bodies:profile.bodies,assistantCalls:profile.assistantCalls};
}
const median=values=>values.sort((a,b)=>a-b)[Math.floor(values.length/2)];
console.log(os.type(),os.arch(),process.version, '48 updates',chunks.join('').length,'characters');
for(const [cards,open] of [[0,false],[20,false],[20,true]]) {
  const results=Array.from({length:3},()=>run(cards,open));
  console.log({cards,open,initialMs:median(results.map(r=>r.initial)),renderMs:median(results.map(r=>r.elapsed)),
    bodyNodes:results[0].bodyNodes,textContentLength:results[0].content,
    assistantCalls:results[0].assistantCalls,bodies:results[0].bodies,inlineChars:results[0].inlineChars,codeChars:results[0].codeChars});
}
const line = Array(96).fill('**value**'.repeat(32));
const fence = ['```js\n', ...Array(96).fill('let value = 42; '.repeat(16)), '\n```'];
for (const [label,updates] of [['one long line',line],['one long fenced line',fence]]) {
  const {inlineChars,codeChars} = run(0,false,updates);
  console.log({label,updates:updates.length,sourceChars:updates.join('').length,inlineChars,codeChars});
}
await window.happyDOM.abort();
