import test from 'node:test';
import assert from 'node:assert/strict';
import {openTab,sharedStorage,until} from './review-workflow-window.mjs';

test('upgrading two old tabs restores the selected session and keeps both notes without opening Changes',async t=>{
  const storage=sharedStorage();
  const a={id:'a',title:'Another session',workspace:'repo',messages:[]};
  const b={id:'b',title:'Selected session',workspace:'repo',messages:[]};
  const legacyNotes=body=>({
    'relay-review-notes:b':JSON.stringify({notes:[{path:'app.ts',side:'after',line:1,source:'new',body}]})
  });
  storage.setItem('relay-workspace-v1',JSON.stringify({activeId:'b',sessions:[a,b]}));
  const first=await openTab(t,{storage,sessionSeed:legacyNotes('First tab note')});
  assert.equal(first.q('#rail .sess.current')?.dataset.open,'b');
  assert.equal(first.w.sessionStorage.getItem('relay-review-notes:b'),null);
  assert.equal(storage.getItem('relay-workspace-v1'),null);
  await first.close();

  const next=await openTab(t,{storage,sessionSeed:legacyNotes('Second tab note')});
  assert.equal(next.q('#rail .sess.current')?.dataset.open,'b');
  assert.equal(next.w.sessionStorage.getItem('relay-review-notes:b'),null);
  await next.close();

  const reopened=await openTab(t,{storage});
  assert.equal(reopened.q('#rail .sess.current')?.dataset.open,'b');
  reopened.click('[data-view="review"]');
  await until(()=>reopened.d.querySelectorAll('.rv-note-text').length===2,'both migrated notes');
  assert.deepEqual([...reopened.d.querySelectorAll('.rv-note-text')].map(el=>el.textContent).sort(),['First tab note','Second tab note']);
});
