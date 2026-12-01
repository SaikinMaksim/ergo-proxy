import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changes } from '../git-changes.mjs';
import { patchRows } from '../public/review.js';

async function repository(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ergo-proxy-file-io-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  git('init', '--quiet');
  git('config', 'user.email', 'ergo-proxy@example.invalid');
  git('config', 'user.name', 'Ergo Proxy Tests');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.autocrlf', 'false');
  return { root, git, write: (path, data) => writeFile(join(root, path), data) };
}

test('Changes reports committed-to-worktree additions, edits and deletions at their real paths', async t => {
  const { root, git, write } = await repository(t);
  const csv = 'отчёт [1].csv';
  await write(csv, 'name,total\nAlice,7\n');
  await write('obsolete.txt', 'remove this line\n');
  await write('.gitignore', 'build.log\n');
  git('add', '.');
  git('commit', '--quiet', '-m', 'baseline');

  await write(csv, 'name,total\nAlice,8\n');
  await write('config.json', '{"debug":true}\n');
  git('add', '--', csv, 'config.json');
  await write(csv, 'name,total\nAlice,9\nБорис,4\n');
  await rm(join(root, 'obsolete.txt'));
  await write('build.log', 'ignored\n');
  const result = await changes(root);
  assert.equal(result.repository, true);
  assert.equal(result.total, 3);
  const files = Object.fromEntries(result.files.map(file => [file.path, file]));
  assert.deepEqual(Object.keys(files).sort(), [csv, 'config.json', 'obsolete.txt'].sort());
  for (const [path, status, added, removed] of [
    [csv, 'modified', 2, 1],
    ['config.json', 'added', 1, 0],
    ['obsolete.txt', 'deleted', 0, 1]
  ]) {
    assert.deepEqual([files[path].status, files[path].added, files[path].removed], [status, added, removed], path);
  }
  assert.match(files[csv].diff, /-Alice,7\n\+Alice,9\n\+Борис,4/);
  assert.doesNotMatch(files[csv].diff, /Alice,8/);
  assert.match(files['config.json'].diff, /^\+\{"debug":true\}$/m);
  assert.match(files['obsolete.txt'].diff, /^-remove this line$/m);
});

test('review opens untracked UTF-8 output, empty files, extensionless files and CRLF text', async t => {
  const { root, write } = await repository(t);
  await mkdir(join(root, 'docs'));
  const cases = [
    ['docs/заметки.md', ['# Итог', '', 'Готово ✅'], '\n'],
    ['LICENSE', ['Example licence'], '\n'],
    ['vector.svg', ['<svg xmlns="http://www.w3.org/2000/svg">', '</svg>'], '\n'],
    ['table.tsv', ['name\tvalue', 'delta\t42'], '\r\n'],
    ['empty.txt', [], '\n']
  ];
  for (const [path, lines, ending] of cases) {
    await write(path, lines.length ? lines.join(ending) + ending : '');
  }
  const { files, total } = await changes(root);
  assert.equal(total, cases.length);
  for (const [path, lines] of cases) {
    const file = files.find(item => item.path === path);
    assert.ok(file, path);
    assert.deepEqual([file.status, file.added, file.removed, file.truncated], ['added', lines.length, 0, false], path);
    const rows = patchRows(file.diff).filter(row => row.style === 'add');
    assert.deepEqual(rows.map(row => row.text.slice(1)), lines, path);
    assert.deepEqual(rows.map(row => row.right), lines.map((_, i) => i + 1), path);
  }
});

test('PNG, ZIP and NUL-containing files produce binary previews and unknown line counts', async t => {
  const { root, git, write } = await repository(t);
  // An actual one-pixel PNG and an empty ZIP central directory.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQUDAAAACkAGE0Zn1yAAAAAElFTkSuQmCC', 'base64');
  const zip = Buffer.concat([Buffer.from('PK\x05\x06'), Buffer.alloc(18)]);
  await write('icon.png', png);
  await write('bundle.zip', zip);
  await write('looks-like-text.txt', Buffer.from('first\0second'));
  git('add', 'icon.png');
  const { files, total } = await changes(root);
  assert.equal(total, 3);
  for (const path of ['icon.png', 'bundle.zip', 'looks-like-text.txt']) {
    const file = files.find(item => item.path === path);
    assert.ok(file, path);
    assert.deepEqual([file.status, file.added, file.removed], ['added', null, null], path);
    assert.match(file.diff, /binary file/i, path);
    assert.equal(patchRows(file.diff).some(row => ['add', 'remove'].includes(row.style)), false, path);
  }
});

test('Changes lists all 60 files at the limit and reports the total above it', async t => {
  const { root, write } = await repository(t);
  const names = Array.from({ length: 60 }, (_, i) => `file-${String(i).padStart(2, '0')}.txt`);
  await Promise.all(names.map(name => write(name, name + '\n')));
  const atLimit = await changes(root);
  assert.equal(atLimit.total, 60);
  assert.equal(atLimit.truncated, false);
  assert.deepEqual(atLimit.files.map(file => file.path).sort(), names);

  await write('file-60.txt', 'one more\n');
  const overLimit = await changes(root);
  assert.equal(overLimit.total, 61);
  assert.equal(overLimit.truncated, true);
  assert.equal(overLimit.files.length, 60);
  const returned = overLimit.files.map(file => file.path);
  assert.equal(new Set(returned).size, 60);
  const valid = new Set([...names, 'file-60.txt']);
  assert.ok(returned.every(path => valid.has(path)));
});

test('new text file previews preserve whether the last line had a newline', async t => {
  const { root, write } = await repository(t);
  await write('terminated.txt', 'one\ntwo\n');
  await write('unterminated.txt', 'one\ntwo');
  const { files } = await changes(root);
  const marker = '\\ No newline at end of file';
  for (const [path, expectedMarker] of [['terminated.txt', false], ['unterminated.txt', true]]) {
    const file = files.find(item => item.path === path);
    assert.ok(file, path);
    assert.equal(file.added, 2, path);
    const lines = file.diff.trimEnd().split('\n');
    assert.equal(lines.includes(marker), expectedMarker, path);
    if (expectedMarker) assert.deepEqual(lines.slice(-2), ['+two', marker]);
  }
});
