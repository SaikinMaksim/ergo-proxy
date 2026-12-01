import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changes } from '../git-changes.mjs';

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

async function worktrees(t) {
  const tmp = await realpath(await mkdtemp(join(tmpdir(), 'relay-patch-roundtrip-')));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const source = join(tmp, 'source');
  const destination = join(tmp, 'destination');
  for (const dir of [source, destination]) {
    await mkdir(dir);
    git(dir, 'init', '--quiet');
    git(dir, 'config', 'core.autocrlf', 'false');
  }
  return { source, destination };
}

function applyCopiedPatch(destination, file) {
  assert.equal(file.truncated, false, file.path);
  // Pass the exact string used by the Copy patch action, without fixing
  // line endings, paths or delimiters on behalf of the production code.
  const apply = spawnSync('git', ['apply', '--whitespace=nowarn', '-'], {
    cwd: destination, input: file.diff, encoding: 'utf8'
  });
  if (apply.error) throw apply.error;
  assert.equal(apply.status, 0, `Could not apply patch for ${file.path}: ${apply.stderr}`);
}

test('copied patches from a nested workspace apply relative to that workspace and replay deletions', async t => {
  const { source, destination } = await worktrees(t);
  const nested = join(source, 'client');
  await mkdir(nested);
  const name = 'notes [итог].md';
  const before = Buffer.from('старая строка\r\nkeep\r\n');
  const after = Buffer.from('обновление ✅\r\nkeep');
  for (const dir of [nested, destination]) {
    await writeFile(join(dir, name), before);
    await writeFile(join(dir, 'obsolete.txt'), 'gone\n');
  }
  await writeFile(join(source, 'outside.txt'), 'outside before\n');
  git(source, 'add', '.');
  git(source, '-c', 'user.email=relay@example.invalid', '-c', 'user.name=Relay',
    '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'baseline');
  await writeFile(join(nested, name), after);
  await rm(join(nested, 'obsolete.txt'));
  await writeFile(join(source, 'outside.txt'), 'outside after\n');

  const { files, total } = await changes(nested);
  assert.equal(total, 2);
  assert.deepEqual(files.map(file => file.path).sort(), [name, 'obsolete.txt'].sort());
  for (const file of files) applyCopiedPatch(destination, file);
  assert.deepEqual(await readFile(join(destination, name)), after);
  await assert.rejects(readFile(join(destination, 'obsolete.txt')), { code: 'ENOENT' });
});

for (const [description, name, contents] of [
  ['retains the UTF-8 BOM, non-ASCII text and CRLF bytes', 'данные [final].csv', '\uFEFFcity,name\r\nМосква,Иван\r\n'],
  ['retains an unterminated last line', 'source (draft).js', 'const count = 2;\nexport { count };'],
  ['creates a zero-byte file', 'empty.txt', '']
]) {
  test('copied patch for an untracked file ' + description, async t => {
    const { source, destination } = await worktrees(t);
    const bytes = Buffer.from(contents, 'utf8');
    await writeFile(join(source, name), bytes);
    const { files } = await changes(source);
    assert.deepEqual(files.map(file => file.path), [name]);
    applyCopiedPatch(destination, files[0]);
    assert.deepEqual(await readFile(join(destination, name)), bytes);
  });
}

const latin1Fixture = new URL('./fixtures/git-latin1.txt', import.meta.url);
for (const state of ['untracked', 'staged addition', 'tracked modification']) {
  test('Latin-1 ' + state + ' is byte-exact after git apply or explicitly unsupported', async t => {
    const { source, destination } = await worktrees(t);
    const name = 'prices.txt';
    const before = Buffer.from('old price\n', 'ascii');
    const expected = await readFile(latin1Fixture);
    // A replacement-character rewrite of this fixture would still be accepted by git apply.
    assert.throws(() => new TextDecoder('utf-8', { fatal: true }).decode(expected), TypeError);
    if (state === 'tracked modification') {
      for (const dir of [source, destination]) {
        await writeFile(join(dir, name), before);
        git(dir, 'add', '--', name);
        git(dir, '-c', 'user.email=relay@example.invalid', '-c', 'user.name=Relay',
          '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'baseline');
      }
    }
    await writeFile(join(source, name), expected);
    if (state === 'staged addition') git(source, 'add', '--', name);

    const { files, truncated } = await changes(source);
    assert.equal(truncated, false);
    assert.deepEqual(files.map(file => file.path), [name]);
    const [file] = files;
    if (file.patchUnavailable) {
      assert.match(file.patchUnavailable, /encoding|utf[ -]?8|binary/i,
        'The API must explain why a byte-safe patch cannot be copied.');
      return;
    }
    applyCopiedPatch(destination, file);
    const actual = await readFile(join(destination, name));
    assert.deepEqual(actual, expected,
      'git apply succeeded but changed bytes: ' + expected.toString('hex') + ' -> ' + actual.toString('hex'));
  });
}
