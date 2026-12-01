import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changes } from '../git-changes.mjs';

async function repositories(t, baseline) {
  const tmp = await realpath(await mkdtemp(join(tmpdir(), 'relay-file-metadata-')));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const source = join(tmp, 'author');
  const target = join(tmp, 'recipient');
  for (const dir of [source, target]) {
    execFileSync('git', ['init', '-q', dir]);
    if (baseline) {
      await writeFile(join(dir, baseline.name), baseline.contents);
      execFileSync('git', ['add', '--', baseline.name], { cwd: dir });
      execFileSync('git', ['-c', 'user.name=Relay', '-c', 'user.email=relay@example.invalid',
        '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture'], { cwd: dir });
    }
  }
  return { source, target };
}

async function copyChanges(source, target) {
  const { files, truncated } = await changes(source);
  assert.equal(truncated, false);
  assert.ok(files.length, 'expected a changed file');
  for (const file of files) {
    assert.equal(file.truncated, false, file.path);
    execFileSync('git', ['apply', '-'], { cwd: target, input: file.diff, stdio: 'pipe' });
  }
}

test('a copied move restores the edited contents at their new location', async t => {
  const { source, target } = await repositories(t, { name: 'draft.md', contents: '# Draft\n' });
  const newPath = 'published/final notes.md';
  await mkdir(join(source, 'published'));
  execFileSync('git', ['mv', '--', 'draft.md', newPath], { cwd: source });
  await writeFile(join(source, newPath), '# Final notes\n');

  await copyChanges(source, target);
  await assert.rejects(readFile(join(target, 'draft.md')), { code: 'ENOENT' });
  assert.equal(await readFile(join(target, newPath), 'utf8'), '# Final notes\n');
});

const posixOnly = { skip: process.platform === 'win32' };
const scriptContents = '#!/bin/sh\nexit 0\n';

test('a copied mode-only update makes a tracked script executable', posixOnly, async t => {
  const name = 'check.sh';
  const { source, target } = await repositories(t, { name, contents: scriptContents });
  await chmod(join(source, name), 0o755);
  assert.equal((await stat(join(target, name))).mode & 0o100, 0);

  await copyChanges(source, target);
  assert.equal((await stat(join(target, name))).mode & 0o100, 0o100);
  assert.equal(await readFile(join(target, name), 'utf8'), scriptContents);
});

test('a copied new script preserves its executable bit', posixOnly, async t => {
  const { source, target } = await repositories(t);
  const name = 'build.sh';
  await writeFile(join(source, name), scriptContents);
  await chmod(join(source, name), 0o755);

  await copyChanges(source, target);
  assert.equal(await readFile(join(target, name), 'utf8'), scriptContents);
  assert.equal((await stat(join(target, name))).mode & 0o100, 0o100);
});

test('a copied untracked TSV preserves a literal tab in its filename', posixOnly, async t => {
  const { source, target } = await repositories(t);
  const name = 'Sales\tQ4.tsv';
  const contents = 'item\tcount\napples\t4\n';
  await writeFile(join(source, name), contents);

  await copyChanges(source, target);
  assert.deepEqual((await readdir(target)).filter(path => path !== '.git'), [name]);
  assert.equal(await readFile(join(target, name), 'utf8'), contents);
});
