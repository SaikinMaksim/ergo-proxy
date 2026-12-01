import assert from 'node:assert/strict';
import test from 'node:test';
import {openTab, until} from './review-workflow-window.mjs';

test('approval and completion keep focus on the reader’s session and inspector controls', async t => {
  let stream;
  const {q, d, type, click} = await openTab(t, {api(path, request, win) {
    if (path === '/api/chat') return new win.Response(new ReadableStream({start(controller) {stream = controller;}}));
  }});
  const emit = event => stream.enqueue(new TextEncoder().encode(JSON.stringify(event)+'\n'));
  click('#inspector-btn');
  type('.rch-composer textarea','Check the pending changes');
  click('[data-action="send"]');
  await until(() => stream && q('#rail [data-open]').title.includes('Working'), 'active turn');
  const railRow = q('#rail [data-open]');
  railRow.focus();
  emit({type:'permission',name:'Bash',id:'focus-check',detail:'{"command":"git status"}'});
  await until(() => railRow.title.includes('Approval requested'), 'rail status');
  assert.equal(d.activeElement,railRow);

  const inspector = q('#inspector [aria-label="Activity"]');
  inspector.focus();
  emit({type:'permission_closed',id:'focus-check',reason:'Expired'});
  await until(() => q('#approval-notice').hidden, 'settled request');
  assert.equal(d.activeElement,inspector);
  emit({type:'tool',id:'tool-id',name:'Read',detail:'README.md'});
  await until(() => q('.rv-timeline').textContent.includes('Read'), 'inspector activity');
  assert.equal(d.activeElement,inspector);

  const menu = q('#session-menu');
  menu.focus();
  emit({type:'done'});
  stream.close();
  await until(() => !railRow.title.includes('Working') && q('[aria-label="Send message"]'), 'completed turn');
  assert.equal(d.activeElement,menu);
});

test('IME confirmation and held Enter preserve drafts and command-menu selections', async t => {
  let sent = 0;
  const {q,w,type} = await openTab(t, {api(path, request, win) {
    if (path === '/api/chat') {sent++; return new win.Response('{"type":"done"}\n');}
  }});
  const box = '.rch-composer textarea';
  const key = options => q(box).dispatchEvent(new w.KeyboardEvent('keydown', {key:'Enter',bubbles:true,cancelable:true,...options}));
  type(box,'変換中');
  key({isComposing:true});
  key({repeat:true});
  assert.equal(q(box).value,'変換中');
  assert.equal(sent,0);
  type(box,'/plan');
  key({repeat:true});
  assert.equal(q(box).value,'/plan');
  type(box,'Send once');
  key({});
  await until(() => sent === 1 && q('[aria-label="Send message"]'), 'one completed submission');
  assert.equal(q(box).value,'');
});
