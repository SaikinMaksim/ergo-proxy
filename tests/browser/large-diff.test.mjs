import test from 'node:test';
import assert from 'node:assert/strict';
import {Window} from 'happy-dom';
import {renderReview,releaseReview} from '../../public/review.js';

test('large diff ranges keep both sides, review anchors, caret, and the complete copyable patch', async t=>{
  const w=new Window({url:'https://large-diff.test'});
  let notify, copied, disconnects=0;
  class Observer {
    constructor(callback) { notify=width=>callback([{contentRect:{width}}]); }
    observe() {}
    disconnect() { disconnects++; }
  }
  for (const [name,value] of Object.entries({document:w.document,localStorage:w.localStorage,
    sessionStorage:w.sessionStorage,ResizeObserver:Observer,navigator:{clipboard:{writeText:async text=>{copied=text;}}}})) {
    const original=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{value,configurable:true});
    t.after(()=>original ? Object.defineProperty(globalThis,name,original) : delete globalThis[name]);
  }
  t.after(()=>w.happyDOM.abort());

  const main=w.document.body.appendChild(w.document.createElement('main'));
  Object.defineProperty(main,'clientWidth',{value:900});
  const get=selector=>main.querySelector(selector);
  const num=2000;
  const changes=prefix=>Array.from({length:num},(_,i)=>prefix+(i+1)).join('\n');
  const diff='@@ -1,2000 +1,2000 @@\n'+changes('-old ')+'\n'+changes('+new ')+'\n\\ No newline at end of file\n';
  const file={path:'dense.txt',status:'M',added:num,removed:num,diff};
  const options={files:[file],session:{id:'dense'}};
  const editor=()=>get('.rv-note-input');
  const goToPage=i=>{
    const picker=get('.rv-page-select');
    picker.value=String(i);
    picker.dispatchEvent(new w.Event('change',{bubbles:true}));
  };
  const lastLine='[aria-label="Review new line 2000 of dense.txt"]';
  renderReview(main,options);
  assert.ok(main.querySelectorAll('.rv-annotate').length<=120);
  const lastPage=get('.rv-page-select').options.length-1;
  goToPage(lastPage);
  assert.equal(get(lastLine).parentElement.querySelector('code').textContent,'+new 2000');
  assert.match(get('.rv-eof-note').textContent,/No newline/);
  get(lastLine).focus();
  get(lastLine).click();
  editor().value='Keep this result';
  editor().dispatchEvent(new w.Event('input',{bubbles:true}));
  editor().setSelectionRange(3,8);

  get('[aria-label="Side-by-side diff"]').click();
  const pair=get(lastLine).closest('.rv-split-row');
  assert.deepEqual([...pair.querySelectorAll('code')].map(code=>code.textContent),['-old 2000','+new 2000']);
  assert.ok(main.querySelectorAll('.rv-annotate').length<=240);
  notify(390);
  assert.ok(get('[aria-label="Side-by-side diff"]').disabled);
  assert.equal(w.document.activeElement,editor());
  assert.deepEqual([editor().selectionStart,editor().selectionEnd],[3,8]);
  assert.equal(editor().closest('.rv-thread-row').previousElementSibling.querySelector('code').textContent,'+new 2000');
  get('.rv-note-done').click();

  goToPage(0);
  assert.equal(get(lastLine),null);
  get('[aria-label="Go to note on dense.txt · After line 2000"]').click();
  assert.ok(get(lastLine));
  assert.equal(w.document.activeElement,editor());
  assert.equal(editor().value,'Keep this result');
  get('.rv-note-done').click();
  get('[aria-label="Copy patch"]').click();
  assert.equal(copied,diff);

  renderReview(main,{files:[file],session:{id:'another'}});
  assert.equal(get(lastLine),null);
  renderReview(main,options);
  assert.ok(get(lastLine));
  assert.equal(get('.rv-inline-note .rv-note-text').textContent,'Keep this result');
  assert.deepEqual(JSON.parse(get(lastLine).dataset.noteKey),['dense.txt','after',2000]);
  releaseReview(main);
  assert.equal(disconnects,3);
  main.replaceChildren();
  assert.equal(get('.rv-annotate'),null);
});
