import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sessionHistory } from '../server-sessions.mjs';

async function importRecords(t, rows) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'history-branch-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = join(root, 'config');
  const workspace = join(root, 'repo');
  const project = join(config, 'projects', workspace.replace(/[^a-zA-Z0-9]/g, '-'));
  await Promise.all([mkdir(workspace), mkdir(project, { recursive: true })]);
  const id = randomUUID();
  const lines = rows.map(row => JSON.stringify({ cwd: workspace, sessionId: id, ...row }));
  await writeFile(join(project, id + '.jsonl'), lines.join('\n') + '\n');
  return sessionHistory(workspace, { CLAUDE_CONFIG_DIR: config }).get(id);
}

function message(role, uuid, parentUuid, content, metadata = {}) {
  return { type: role, uuid, parentUuid, message: { role, content }, ...metadata };
}

test('follows ancestry through compaction and progress without displaying their internal text', async t => {
  const result = await importRecords(t, [
    message('user', 'start', null, 'Question'),
    message('assistant', 'obsolete', 'start', 'Discarded draft'),
    { type: 'system', subtype: 'compact_boundary', uuid: 'boundary', parentUuid: 'start' },
    message('user', 'summary', 'boundary', 'Compaction context', { isCompactSummary: true }),
    { type: 'progress', uuid: 'progress', parentUuid: 'summary', data: { text: 'Internal progress' } },
    message('assistant', 'answer', 'progress', 'Final answer'),
    { type: 'progress', uuid: 'late-progress', parentUuid: 'obsolete', data: { text: 'Late event' } }
  ]);
  assert.deepEqual(result.messages, [
    { role: 'user', text: 'Question' }, { role: 'assistant', text: 'Final answer' }
  ]);
  assert.equal(result.truncated, false);
});

test('sibling tool calls retain their own out-of-order results when only one result is on the leaf path', async t => {
  const use = (id, name) => ({ type: 'tool_use', id, name, input: {} });
  const output = (tool_use_id, content) => [{ type: 'tool_result', tool_use_id, content }];
  const result = await importRecords(t, [
    message('user', 'root', null, 'Inspect two files'),
    { type: 'assistant', uuid: 'one', parentUuid: 'root',
      message: { role: 'assistant', id: 'model-response', content: [use('read-one', 'Read')] } },
    { type: 'assistant', uuid: 'two', parentUuid: 'one',
      message: { role: 'assistant', id: 'model-response', content: [use('read-two', 'Read')] } },
    message('user', 'result-two', 'two', output('read-two', 'Second file')),
    message('user', 'result-one', 'one', output('read-one', 'First file')),
    message('assistant', 'done', 'result-one', 'Both read')
  ]);
  const tools = result.messages.flatMap(m => m.tools || []);
  assert.deepEqual(tools.map(({ id, output }) => [id, output]), [
    ['read-one', 'First file'], ['read-two', 'Second file']
  ]);
  assert.deepEqual(result.messages.map(m => m.role), ['user', 'assistant', 'assistant', 'assistant']);
});

test('reconstructs the surviving branch when the history read window excludes its parent', async t => {
  const result = await importRecords(t, [
    message('user', 'original', null, 'First prompt'),
    message('assistant', 'old', 'original', 'Old answer'),
    // This single row spans the unread middle of the file. The tail has no
    // record for "old", but it still contains a complete fork and its leaf.
    { type: 'progress', data: { text: 'x'.repeat(2_200_000) } },
    message('user', 'follow-up', 'old', 'Continue here'),
    message('assistant', 'branch-a', 'follow-up', 'Discard this reply'),
    message('assistant', 'branch-b', 'follow-up', 'Keep this reply'),
    message('user', 'leaf', 'branch-b', 'Acknowledged')
  ]);
  assert.equal(result.truncated, true);
  assert.equal(result.title, 'First prompt');
  assert.deepEqual(result.messages.map(m => m.text), ['Continue here', 'Keep this reply', 'Acknowledged']);
});

test('discarded conversation branches do not consume the 200-message import budget', async t => {
  const discarded = Array.from({ length: 205 }, (_, i) =>
    message('assistant', 'old-' + i, i ? 'old-' + (i - 1) : 'shared', 'Discarded message ' + i)
  );
  const result = await importRecords(t, [
    message('user', 'shared', null, 'Original prompt'),
    ...discarded,
    message('assistant', 'replacement', 'shared', 'Accepted answer')
  ]);
  assert.deepEqual(result.messages, [
    { role: 'user', text: 'Original prompt' }, { role: 'assistant', text: 'Accepted answer' }
  ]);
  assert.equal(result.truncated, false);
});
