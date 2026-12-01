import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHandler } from '../server.mjs';
import { exchangeWithServer } from './fixtures/http-pair.mjs';

const cli = fileURLToPath(new URL('./fixtures/mock-claude.cjs', import.meta.url));

async function pendingRun(t) {
  const workspace = await mkdtemp(join(tmpdir(), 'ergo-file-queue-'));
  const server = createServer(await createHandler({ WORKSPACE_DIR: workspace, CLAUDE_BIN: cli }));
  const runId = randomUUID();
  const stream = exchangeWithServer(server, '/api/chat', { body: { runId, prompt: 'request permission' } });
  t.after(async () => {
    stream.disconnect();
    await rm(workspace, {recursive: true, force: true});
  });
  const response = await stream.response;
  assert.equal(response.statusCode, 200);
  const lines = createInterface({input: response, crlfDelay: Infinity})[Symbol.asyncIterator]();
  let permission;
  while (!permission) {
    const {value, done} = await lines.next();
    assert.ok(!done, 'the fixture must pause for approval');
    const event = JSON.parse(value);
    if (event.type === 'error') assert.fail(event.message);
    if (event.type === 'permission') permission = event.id;
  }
  async function json(path, method, body) {
    const request = exchangeWithServer(server, path, { method, body });
    try {
      const res = await request.response;
      const chunks = [];
      for await (const chunk of res) chunks.push(chunk);
      return { status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
    } finally { request.disconnect(); }
  }
  const queuePath = '/api/chat/queue';
  return {
    workspace,
    enqueue: (id, prompt) => json(queuePath, 'POST', {runId, id, prompt}),
    recall: id => json(queuePath, 'DELETE', {runId, id}),
    lookup: id => json(queuePath + '?' + new URLSearchParams({runId, id}), 'GET'),
    async finish() {
      const ack = await json('/api/permission', 'POST', {id: permission, allow: true});
      assert.equal(ack.status, 200);
      const events = [];
      for await (const line of lines) events.push(JSON.parse(line));
      return events;
    }
  };
}

function attached(name, text) {
  return '\n\nAttached file: ' + name + '\n\n' + text;
}

test('retries of the same file submission produce one CLI turn and preserve the original text', {timeout: 10_000}, async t => {
  const run = await pendingRun(t);
  const id = randomUUID();
  const original = attached('таблица.tsv', 'café\t🙂\r\n');
  const same = {status: 200, data: {id, state: 'queued'}};
  const replies = await Promise.all([run.enqueue(id, original), run.enqueue(id, original)]);
  assert.deepEqual(replies, [same, same]);
  // This looks identical on screen but contains a decomposed é.
  const changed = await run.enqueue(id, original.normalize('NFD'));
  assert.equal(changed.status, 409);
  assert.equal(changed.data.state, 'queued');

  const events = await run.finish();
  assert.equal(events.at(-1).type, 'done');
  assert.deepEqual(events.filter(e => e.type === 'queue_consumed').map(e => e.id), [id]);
  assert.equal(JSON.parse(await readFile(join(run.workspace, '.fixture-invocation'), 'utf8')).prompt, original);
  const consumed = {status: 200, data: {id, state: 'consumed'}};
  assert.deepEqual(await run.lookup(id), consumed);
  assert.deepEqual(await run.enqueue(id, original), consumed);
  assert.equal((await run.recall(id)).status, 409);
});

test('a full file queue accepts a replacement after recall and keeps its remaining dispatch order', {timeout: 15_000}, async t => {
  const run = await pendingRun(t);
  const ids = Array.from({length: 9}, () => randomUUID());
  const prompts = ids.map((_, i) => attached('report-' + i + '.md', 'Revision ' + i));
  for (let i = 0; i < 8; i++) assert.equal((await run.enqueue(ids[i], prompts[i])).status, 200);
  assert.equal((await run.enqueue(ids[8], prompts[8])).status, 429);
  assert.equal((await run.lookup(ids[8])).status, 404);
  assert.equal((await run.recall(ids[3])).data.state, 'recalled');
  assert.equal((await run.enqueue(ids[8], prompts[8])).data.state, 'queued');
  // A retried POST of the recalled entry must not reinsert it.
  assert.equal((await run.enqueue(ids[3], prompts[3])).data.state, 'recalled');
  const events = await run.finish();
  assert.equal(events.at(-1).type, 'done');
  assert.deepEqual(events.filter(e => e.type === 'queue_consumed').map(e => e.id), ids.filter(id => id !== ids[3]));
  assert.equal(JSON.parse(await readFile(join(run.workspace, '.fixture-invocation'), 'utf8')).prompt, prompts[8]);
});

test('a failed queued turn closes the later file submission without passing it to the CLI', {timeout: 10_000}, async t => {
  const run = await pendingRun(t);
  const first = randomUUID(), fileId = randomUUID();
  const prompt = attached('pending.json', '{"state":"waiting"}');
  assert.equal((await run.enqueue(first, 'fail this turn')).status, 200);
  assert.equal((await run.enqueue(fileId, prompt)).status, 200);
  const events = await run.finish();
  assert.equal(events.at(-1).type, 'error');
  assert.deepEqual(events.filter(e => e.type === 'queue_consumed').map(e => e.id), [first]);
  assert.deepEqual(events.filter(e => e.type === 'queue_closed').map(e => e.id), [fileId]);
  assert.deepEqual(await run.lookup(fileId), {status: 200, data: {id: fileId, state: 'closed'}});
  await assert.rejects(readFile(join(run.workspace, '.fixture-invocation')), {code: 'ENOENT'});
});
