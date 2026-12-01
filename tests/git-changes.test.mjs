import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { mkdtemp, writeFile, rm, realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { changes } from '../git-changes.mjs';

test('unborn repository compares the working tree against an empty tree and marks large patches', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'relay-git-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root });
  git('init', '--quiet');
  await writeFile(join(root, 'staged.txt'), 'index version\n');
  git('add', 'staged.txt');
  await writeFile(join(root, 'staged.txt'), 'current version\nsecond line\n');
  const large = 'line with enough content to exercise the text patch bound\n'.repeat(3500);
  await writeFile(join(root, 'large-tracked'), large);
  git('add', 'large-tracked');
  await writeFile(join(root, 'large-new'), large);

  const actual = await changes(root);
  const staged = actual.files.find(file => file.path === 'staged.txt');
  assert.equal(staged.added, 2);
  assert.match(staged.diff, /\+current version\n\+second line/);
  assert.doesNotMatch(staged.diff, /index version/);
  const tracked = actual.files.find(file => file.path === 'large-tracked');
  assert.equal(tracked.added, 3500);
  const untracked = actual.files.find(file => file.path === 'large-new');
  assert.equal(untracked.added, null);
  for (const file of [tracked, untracked]) {
    assert.equal(file.truncated, true);
    assert.ok(file.diff.length <= 32768);
    assert.match(file.diff, /\+line with enough content/);
  }
  assert.equal(actual.truncated, false);
});

test('copying a patch for an empty untracked file recreates that file', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ergo-empty-')));
  t.after(() => rm(root,{recursive:true,force:true}));
  execFileSync('git',['init','--quiet'],{cwd:root});
  const name = 'empty пример.txt', path = join(root,name);
  await writeFile(path,'',{mode:0o755});
  const {files} = await changes(root);
  assert.deepEqual(files.map(item=>item.path),[name]);
  await rm(path);
  execFileSync('git',['apply','-'],{cwd:root,input:files[0].diff});
  const result = await stat(path);
  assert.equal(result.size,0);
  if (process.platform !== 'win32') assert.ok(result.mode & 0o100);
});
