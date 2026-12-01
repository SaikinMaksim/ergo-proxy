import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sessionHistory } from '../server-sessions.mjs';

async function setup(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'ergo-proxy-history-io-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, 'sample repo');
  const config = join(root, 'config');
  const project = join(config, 'projects', workspace.replace(/[^a-zA-Z0-9]/g, '-'));
  await Promise.all([mkdir(workspace), mkdir(project, { recursive: true })]);
  const id = randomUUID();
  const history = sessionHistory(workspace, { CLAUDE_CONFIG_DIR: config });
  const row = (role, content) => JSON.stringify({
    cwd: workspace, sessionId: id, type: role, message: { role, content }
  });
  const put = (bytes, filename = id + '.jsonl') => writeFile(join(project, filename), bytes);
  return { id, history, row, put };
}

test('reads CRLF JSONL without a final newline and preserves UTF-8 message contents', async t => {
  const { id, history, row, put } = await setup(t);
  const question = 'Сравни café и cafe\u0301 📝';
  const answer = 'first\r\nsecond\t“quoted” 🌍';
  await put([
    row('user', question),
    '',
    'damaged row',
    row('assistant', [{ type: 'text', text: answer }, { type: 'text', text: '尾' }])
  ].join('\r\n'));

  const listed = await history.list();
  assert.deepEqual(listed.sessions.map(({ id, title }) => [id, title]), [[id, question]]);
  const imported = await history.get(id);
  assert.deepEqual(imported.messages, [
    { role: 'user', text: question },
    { role: 'assistant', text: answer + '\n尾' }
  ]);
  assert.equal(imported.truncated, false);
});

for (const [label, makeBytes] of [
  ['empty file', () => Buffer.alloc(0)],
  ['blank lines', () => '\r\n \t\r\n'],
  ['JSON scalars and arrays', () => 'null\n42\n"text"\n[]\n'],
  ['non-JSON bytes', () => Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0x00])],
  ['UTF-16LE transcript', row => Buffer.from('\uFEFF' + row('user', 'Hello'), 'utf16le')],
  ['session export JSON', () => JSON.stringify({ title: 'Export', messages: [{ role: 'user', text: 'Hi' }] })]
]) {
  test('ignores a UUID-named history file containing ' + label, async t => {
    const { id, history, row, put } = await setup(t);
    await put(makeBytes(row));
    assert.deepEqual(await history.list(), { sessions: [], truncated: false });
    assert.equal(await history.get(id), null);
  });
}

test('discovers only UUID-named .jsonl files even if other files contain valid CLI records', async t => {
  const { id, history, row, put } = await setup(t);
  for (const filename of [id + '.json', id + '.jsonl.bak', 'notes.jsonl']) {
    await put(row('user', 'Only a fixture'), filename);
  }
  assert.deepEqual((await history.list()).sessions, []);
  assert.equal(await history.get(id), null);
  await put(row('user', 'Import me'));
  assert.deepEqual((await history.list()).sessions.map(s => s.id), [id]);
});

test('imports visible text from multimodal rows without exporting binary attachment data', async t => {
  const { id, history, row, put } = await setup(t);
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } };
  const pdf = { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERi0xLg==' } };
  await put([
    row('user', [image, { type: 'text', text: 'See the diagram' }, pdf]),
    row('user', [image, pdf]),
    row('assistant', [{ type: 'text', text: 'A diagram' }])
  ].join('\n'));
  assert.deepEqual((await history.get(id)).messages, [
    { role: 'user', text: 'See the diagram' },
    { role: 'assistant', text: 'A diagram' }
  ]);
});

test('reads the original title and recent complete records from a multi-megabyte JSONL file', async t => {
  const { id, history, row, put } = await setup(t);
  // The head and tail reads both end inside this large progress record.
  const progress = JSON.stringify({ type: 'progress', data: '中'.repeat(800_000) });
  await put([row('user', 'Original title'), progress, row('assistant', '末尾 ✓')].join('\n'));
  const result = await history.get(id);
  assert.equal(result.title, 'Original title');
  assert.deepEqual(result.messages, [{ role: 'assistant', text: '末尾 ✓' }]);
  assert.equal(result.truncated, true);
  assert.equal((await history.list()).sessions[0].title, result.title);
});

test('enforces the 240,000-character history budget across individually valid messages', async t => {
  const { id, history, row, put } = await setup(t);
  const rows = Array.from({ length: 8 }, (_, i) => row('user', String(i).repeat(32_000)));
  await put(rows.join('\n'));
  const { messages, truncated } = await history.get(id);
  assert.equal(truncated, true);
  assert.equal(messages.length, 8);
  assert.equal(messages[0].text, '0'.repeat(15_999) + '…');
  for (let i = 1; i < messages.length; i++) {
    assert.equal(messages[i].text, String(i).repeat(32_000));
  }
});

test('clipping a visible history message at 32,000 characters preserves complete Unicode code points', async t => {
  const { id, history, row, put } = await setup(t);
  await put(row('assistant', 'a'.repeat(31_998) + '🙂 more'));
  const { messages, truncated } = await history.get(id);
  assert.equal(truncated, true);
  assert.ok(messages[0].text.length <= 32_000);
  assert.equal(messages[0].text.endsWith('…'), true);
  assert.equal(messages[0].text.isWellFormed(), true, 'excerpt ends with an unpaired UTF-16 surrogate');
});
