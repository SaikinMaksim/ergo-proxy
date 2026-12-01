import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, realpath, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sessionHistory } from '../server-sessions.mjs';

async function setup(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'history-lifecycle-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = join(root, 'config');
  const workspace = join(root, 'repo');
  await mkdir(workspace);
  const directory = join(config, 'projects', workspace.replace(/[^a-zA-Z0-9]/g, '-'));
  await mkdir(directory, { recursive: true });
  const history = sessionHistory(workspace, { CLAUDE_CONFIG_DIR: config });
  const file = id => join(directory, id + '.jsonl');
  const row = (id, role, content, metadata = {}) => JSON.stringify({
    cwd: workspace, sessionId: id, type: role, message: { role, content }, ...metadata
  }) + '\n';
  return { history, file, row };
}

test('a later read imports a completed append once, including a split UTF-8 character', async t => {
  const { history, file, row } = await setup(t);
  const id = randomUUID();
  await writeFile(file(id), row(id, 'user', 'Start'));
  const next = Buffer.from(row(id, 'assistant', 'Done 🙂'), 'utf8');
  const split = next.indexOf(Buffer.from('🙂')) + 1;
  await appendFile(file(id), next.subarray(0, split));
  assert.deepEqual((await history.get(id)).messages, [{ role: 'user', text: 'Start' }]);

  await appendFile(file(id), next.subarray(split));
  const expected = [{ role: 'user', text: 'Start' }, { role: 'assistant', text: 'Done 🙂' }];
  assert.deepEqual((await history.get(id)).messages, expected);
  assert.deepEqual((await history.get(id)).messages, expected);
  assert.deepEqual((await history.list()).sessions.map(s => s.id), [id]);
});

test('atomic replacement and removal of a history file are visible on the next read', async t => {
  const { history, file, row } = await setup(t);
  const id = randomUUID();
  assert.equal(await history.get(id), null);
  await writeFile(file(id), row(id, 'user', 'Before compaction'));
  assert.equal((await history.get(id)).title, 'Before compaction');

  const replacement = file(id) + '.tmp';
  await writeFile(replacement, row(id, 'user', 'After compaction'));
  await rename(replacement, file(id));
  const current = await history.get(id);
  assert.deepEqual(current.messages, [{ role: 'user', text: 'After compaction' }]);
  assert.deepEqual((await history.list()).sessions, [
    { id, title: 'After compaction', updatedAt: current.updatedAt }
  ]);
  await rm(file(id));
  assert.equal(await history.get(id), null);
  assert.deepEqual(await history.list(), { sessions: [], truncated: false });
});

test('the most recent matching custom title wins across reads without changing session identity', async t => {
  const { history, file, row } = await setup(t);
  const id = randomUUID();
  const foreign = randomUUID();
  const titleRow = (sessionId, customTitle) => JSON.stringify({ type: 'custom-title', sessionId, customTitle }) + '\n';
  await writeFile(file(id), row(id, 'user', 'One\n two') + titleRow(id, 'First title'));
  assert.equal((await history.get(id)).title, 'First title');
  await appendFile(file(id), titleRow(id, '  Updated\n title ✓  ') + titleRow(foreign, 'Other session'));
  const session = await history.get(id);
  assert.equal(session.title, 'Updated title ✓');
  assert.equal(session.id, id);
  assert.deepEqual(session.messages, [{ role: 'user', text: 'One\n two' }]);
  assert.deepEqual((await history.list()).sessions.map(s => [s.id, s.title]), [[id, session.title]]);
  assert.equal(await history.get(foreign), null);
});

test('a legacy transcript can omit sessionId while explicitly foreign messages stay excluded', async t => {
  const { history, file, row } = await setup(t);
  const id = randomUUID();
  const foreign = randomUUID();
  await writeFile(file(id), row(foreign, 'user', 'Other conversation'));
  assert.equal(await history.get(id), null);
  await appendFile(file(id), row(undefined, 'user', 'Legacy prompt') + row(id, 'assistant', 'Current reply'));
  const session = await history.get(id);
  assert.equal(session.title, 'Legacy prompt');
  assert.deepEqual(session.messages, [
    { role: 'user', text: 'Legacy prompt' },
    { role: 'assistant', text: 'Current reply' }
  ]);
});

test('lists exactly the newest 100 sessions by modification time and still opens an older id', async t => {
  const { history, file, row } = await setup(t);
  const entries = Array.from({ length: 101 }, (_, index) => ({
    id: randomUUID(), title: 'Session ' + index, time: new Date(Date.UTC(2020, 0, 1, 0, index))
  }));
  // Create files out of chronological order. Distinct whole minutes are stable
  // even on filesystems with coarse timestamps.
  for (let i = 0; i < entries.length; i++) {
    const { id, title, time } = entries[(i * 3) % entries.length];
    await writeFile(file(id), row(id, 'user', title));
    await utimes(file(id), time, time);
  }
  const list = await history.list();
  assert.equal(list.truncated, true);
  const newestFirst = entries.slice(1).reverse();
  assert.deepEqual(list.sessions, newestFirst.map(({ id, title, time }) => ({
    id, title, updatedAt: time.toISOString()
  })));
  assert.equal((await history.get(entries[0].id)).title, entries[0].title);

  await rm(file(entries[0].id));
  assert.deepEqual(await history.list(), { sessions: list.sessions, truncated: false });
});
