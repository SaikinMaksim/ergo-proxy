import assert from 'node:assert/strict';
import test from 'node:test';
import {openTab, until} from './review-workflow-window.mjs';

const composer = '.rch-composer textarea';
const after = 'button[aria-label="Review new line 1 of app.ts"]';
const before = 'button[aria-label="Review old line 1 of app.ts"]';
const attachmentText = '𝄞\nA';
const attachmentName = 'notes.txt';
const filePart = '\n\nAttached file: notes.txt\n\n' + attachmentText;
const review = 'Review notes\n\napp.ts · After line 1\n    new\nSelected text: ew\nPlease revise this word.';

async function openDiff(tab) {
  tab.click('[data-view="review"]');
  await until(()=>tab.q(after) && tab.q('.rv-refresh')?.disabled===false,'working tree loaded');
}

async function prepareTransfer(t, over) {
  const tab=await openTab(t);
  const {w,q,type}=tab;
  // Include a pre-existing, multiline draft and count the exact wire prompt,
  // including UTF-16 units, separators, and the text attachment wrapper.
  const length=55_000 - (2 + review.length + filePart.length) + over;
  const draft='Read this first.\n' + 'x'.repeat(length - 'Read this first.\n'.length);
  type(composer,draft);
  const picker=q('.rch-file-input');
  const files=new w.DataTransfer();
  files.items.add(new w.File([attachmentText],attachmentName,{type:'text/plain'}));
  picker.files=files.files;
  picker.dispatchEvent(new w.Event('change',{bubbles:true}));
  await until(()=>q('.rch-attachments').textContent.includes(attachmentName),'attachment');
  await openDiff(tab);

  const anchor=q(after);
  const code=anchor.parentElement.querySelector('code').firstChild;
  assert.equal(code.textContent,'+new');
  const range=w.document.createRange();
  range.setStart(code,2);
  range.setEnd(code,4);
  const selection=w.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  anchor.dispatchEvent(new w.Event('pointerdown',{bubbles:true}));
  selection.removeAllRanges();
  anchor.click();
  type('.rv-note-input','Please revise this word.');
  tab.click('.rv-note-done');
  return {tab,draft};
}

test('line-note transfer at the exact composer limit retains the draft, attachment, side, line and excerpt',async t=>{
  const {tab,draft}=await prepareTransfer(t,0);
  tab.click('.rv-notes-send');
  await until(()=>tab.q(composer),'conversation');
  assert.equal(tab.q(composer).value,draft+'\n\n'+review);
  assert.equal((tab.q(composer).value+filePart).length,55_000);
  assert.match(tab.q('.rch-attachments').textContent,/notes\.txt/);
  assert.ok(tab.d.activeElement===tab.q(composer),'transferred draft has focus');
  await openDiff(tab);
  assert.ok(!tab.q('.rv-note-text'),'transferred note cleared only after draft was saved');
});

test('one character over the composer limit stays in Changes and reports a recoverable error at the transfer control',async t=>{
  const {tab,draft}=await prepareTransfer(t,1);
  const {q,click,d}=tab;
  click('.rv-notes-send');
  await until(()=>q('.rv-notes-status')?.textContent.includes('1 character'),'inline length feedback');
  assert.equal(q('[data-view=review]').getAttribute('aria-selected'),'true');
  assert.equal(q('.rv-note-text').textContent,'Please revise this word.');
  assert.ok(q('.rv-notes-head').nextElementSibling===q('.rv-notes-status'),'error is adjacent to transfer control');
  assert.ok(d.activeElement===q('.rv-notes-send'));
  assert.equal(q('.rv-notes-send').disabled,false);
  click('[data-view="chat"]');
  assert.equal(q(composer).value,draft);
  assert.match(q('.rch-attachments').textContent,/notes\.txt/);

  tab.type(composer,draft.slice(0,-1));
  await openDiff(tab);
  tab.click('.rv-notes-send');
  await until(()=>q(composer),'retry transferred');
  assert.equal(q(composer).value,draft.slice(0,-1)+'\n\n'+review);
});

test('Done, Escape and Ctrl/Cmd+Enter return focus to the annotated before or after gutter',async t=>{
  const tab=await openTab(t);
  const {q,w,click,type,d}=tab;
  await openDiff(tab);
  const actions=[
    {selector:before,key:'Escape'},
    {selector:after,key:'Enter',ctrlKey:true},
    {selector:before,key:'Enter',metaKey:true},
    {selector:after}
  ];
  for (const {selector,key,ctrlKey,metaKey} of actions) {
    const gutter=click(selector);
    const input=q('.rv-note-input');
    assert.ok(d.activeElement===input);
    type('.rv-note-input','Document this branch');
    if (key) {
      input.dispatchEvent(new w.KeyboardEvent('keydown',{key,ctrlKey,metaKey,bubbles:true,cancelable:true}));
    } else {
      const done=q('.rv-note-done');
      done.focus();
      done.click();
    }
    assert.ok(!q('.rv-note-input'),'editing finished');
    assert.ok(d.activeElement===gutter,'focus is back on the exact side and line');
  }
});
