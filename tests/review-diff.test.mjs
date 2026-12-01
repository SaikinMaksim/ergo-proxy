import test from 'node:test';
import assert from 'node:assert/strict';
import {patchRows, pairedRows, formatReviewNotes} from '../public/review.js';

test('split diff aligns unequal replacements and resets line numbers between hunks', () => {
  const diff = ['--- a/file','+++ b/file','@@ -4,3 +4,4 @@',' a','-old','+one','+two',' c',
    '@@ -30,2 +31,1 @@','-gone',' x'].join('\n');
  const pairs = pairedRows(patchRows(diff));
  assert.deepEqual(pairs.filter(p => !p.full).map(p=>[p.before?.left,p.after?.right]), [
    [4,4],[5,5],[undefined,6],[6,7],[30,undefined],[31,31]
  ]);
  assert.equal(pairs.filter(p=>p.full?.style==='hunk').length,2);
  assert.equal(pairs.filter(p=>p.full?.style==='meta').length,2);
});

test('missing newline markers stay on the correct side of the change', () => {
  const diff=['@@ -1 +1 @@','-old','\\ No newline at end of file','+new','\\ No newline at end of file'].join('\r\n');
  const [, pair]=pairedRows(patchRows(diff));
  assert.deepEqual(pair.before,{style:'remove',left:1,text:'-old',note:'\\ No newline at end of file'});
  assert.deepEqual(pair.after,{style:'add',right:1,text:'+new',note:'\\ No newline at end of file'});
});

test('a new or fully deleted file keeps the absent side blank', () => {
  const [, added]=pairedRows(patchRows('@@ -0,0 +1 @@\n+++nested\n'));
  const [, deleted]=pairedRows(patchRows('@@ -1 +0,0 @@\n-old\n'));
  assert.equal(added.before,undefined);
  assert.equal(added.after.text,'+++nested');
  assert.equal(added.after.right,1);
  assert.equal(deleted.before.left,1);
  assert.equal(deleted.after,undefined);
});

test('review handoff preserves file, hunk side, line number, source and feedback', () => {
  assert.equal(formatReviewNotes([
    {path:'src/a.ts',side:'before',line:9,source:'let a = 1;',body:' Check this. '},
    {path:'src/b.ts',side:'after',line:2,source:'const b = 2;',body:'Looks good.'}
  ]), 'Review notes\n\nsrc/a.ts · Before line 9\n    let a = 1;\nCheck this.\n\nsrc/b.ts · After line 2\n    const b = 2;\nLooks good.');
});

test('review handoff quotes the selected source span and ignores stale offsets', () => {
  const note={path:'src/ui.ts',side:'after',line:15,source:'return example;',body:'Rename this symbol.'};
  assert.match(formatReviewNotes([{...note,range:{start:7,end:14}}]), /Selected text: example\nRename this symbol\./);
  assert.doesNotMatch(formatReviewNotes([{...note,range:{start:7,end:1000}}]), /Selected text:/);
});
