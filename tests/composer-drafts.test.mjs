import test from 'node:test';
import assert from 'node:assert/strict';
import { SessionDrafts } from '../public/composer-drafts.js';

test('editing a failed message isolates the edited text and files from its transcript and regular draft', () => {
  const drafts = new SessionDrafts('next independent task');
  drafts.current.files.push({name:'next.txt',text:'next contents',size:13});
  const message = {role:'user',text:'previous task',attachments:[{name:'old.txt',text:'original',size:8}]};
  const original = JSON.stringify(message);
  const regular = structuredClone(drafts.current);

  assert.equal(drafts.editPrevious(message, 1),true);
  assert.notStrictEqual(drafts.current.files[0],message.attachments[0]);
  drafts.current.text = 'revised task';
  drafts.current.files[0].text = 'edited';
  drafts.current.files.splice(0,1);
  assert.deepEqual(drafts.regular,regular);
  assert.equal(JSON.stringify(message),original);

  const outgoing = {role:'user',text:drafts.current.text,attachments:[...drafts.current.files]};
  drafts.finishResend();
  assert.equal(outgoing.text,'revised task');
  assert.deepEqual(outgoing.attachments,[]);
  assert.deepEqual(drafts.current,regular);
  assert.equal(JSON.stringify(message),original);
});

test('returning to the same edit preserves changes and clicking another previous failure keeps the open edit', () => {
  const drafts = new SessionDrafts('saved primary');
  drafts.editPrevious({text:'first'},1);
  drafts.current.text = 'unsent edit';
  assert.equal(drafts.editPrevious({text:'first'},1),true);
  assert.equal(drafts.editPrevious({text:'second'},3),false);
  assert.equal(drafts.current.text,'unsent edit');
  drafts.finishResend();
  assert.equal(drafts.current.text,'saved primary');
  assert.equal(drafts.editPrevious({text:'second'},3),true);
  assert.equal(drafts.current.text,'second');
});
