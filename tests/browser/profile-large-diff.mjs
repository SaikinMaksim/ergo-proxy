// node --expose-gc tests/browser/profile-large-diff.mjs unified [path/to/baseline-review.js]
// Run again with "split". Measures DOM construction in happy-dom, excluding paint and layout.
import {readFile} from 'node:fs/promises';
import {cpus} from 'node:os';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {Window} from 'happy-dom';

const [layout='unified', baseline]=process.argv.slice(2);
if (!['unified','split'].includes(layout) || !global.gc) {
  throw new Error('Use node --expose-gc and choose unified or split.');
}
const publicDir=new URL('../../public/',import.meta.url);
const file=baseline ? pathToFileURL(resolve(baseline)) : new URL('review.js',publicDir);
const source=await readFile(file,'utf8');
if (!source.includes('function patchBody(')) throw new Error('Cannot instrument patchBody in '+file);
let lastPatchMs=0;
globalThis.recordPatchDuration=ms=>{ lastPatchMs=ms; };
const instrumented=source
  .replace(/from (['"])(\.\/[^'"]+)\1/g,(_,quote,ref)=>'from '+quote+new URL(ref,publicDir)+quote)
  .replace('function patchBody(',`function patchBody(...args) {
    const start=performance.now();
    const body=measuredPatchBody(...args);
    globalThis.recordPatchDuration(performance.now()-start);
    return body;
  }
  function measuredPatchBody(`);
const w=new Window({url:'https://large-diff.test'});
globalThis.document=w.document;
globalThis.localStorage=w.localStorage;
globalThis.sessionStorage=w.sessionStorage;
globalThis.window=w;
w.localStorage.setItem('relay-review-layout',layout);
const view=await import('data:text/javascript;base64,'+Buffer.from(instrumented).toString('base64'));

const count=2000;
const lines=prefix=>Array.from({length:count},(_,i)=>prefix+i+'\n').join('');
const diff='@@ -1,2000 +1,2000 @@\n'+lines('-a')+lines('+b');
const change={path:'dense.txt',status:'M',added:count,removed:count,diff};
const container=document.body.appendChild(document.createElement('main'));
Object.defineProperty(container,'clientWidth',{value:900});
const options={files:[change],session:{id:'profile'}};
const miB=1024**2;

async function measure() {
  global.gc();
  const base=process.memoryUsage().heapUsed;
  const start=performance.now();
  view.renderReview(container,options);
  const reviewMs=performance.now()-start;
  const nodes=container.querySelector('.rv-patch').querySelectorAll('*').length;
  const gutters=container.querySelectorAll('.rv-annotate').length;
  const heapOpenMiB=(process.memoryUsage().heapUsed-base)/miB;
  view.releaseReview?.(container);
  container.replaceChildren();
  await new Promise(resolve=>setImmediate(resolve));
  global.gc();
  return {patchMs:lastPatchMs,reviewMs,nodes,gutters,heapOpenMiB,heapAfterCloseMiB:(process.memoryUsage().heapUsed-base)/miB};
}
await measure(); // warm up
const samples=[];
for (let i=0;i<5;i++) samples.push(await measure());
const medians={};
for (const key of Object.keys(samples[0])) {
  const values=samples.map(sample=>sample[key]).sort((a,b)=>a-b);
  medians[key]=Number(values[2].toFixed(2));
}
console.log(JSON.stringify({layout,fixtureBytes:Buffer.byteLength(diff),platform:process.platform+' '+process.arch,
  node:process.version,cpu:cpus()[0]?.model,medianOf:samples.length,...medians},null,2));
await w.happyDOM.abort();
