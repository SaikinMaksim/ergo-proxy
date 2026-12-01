import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {createRunQueue} from '../follow-up-queue.mjs';

test('a follow-up cannot be recalled after dispatch starts, even before the CLI write completes', () => {
  const queue = createRunQueue({recentRuns:new Map()}, randomUUID());
  const id = randomUUID();
  queue.update('POST', id, 'edit a file');
  const item = queue.claim();
  assert.equal(item.prompt, 'edit a file');
  assert.equal(queue.update('DELETE', id)[0], 409);
  assert.equal(queue.update('GET', id)[1].state, 'dispatching');
  // Simulate failure before the CLI accepts the input.
  assert.deepEqual(queue.close(), [id]);
  assert.equal(queue.update('GET', id)[1].state, 'closed');
  assert.equal(item.prompt, undefined);
});

test('queue capacity counts waiting messages and bounds receipts retained per run and project', () => {
  const project = {recentRuns:new Map()};
  const original = randomUUID(), queue = createRunQueue(project, original);
  const added = [];
  for (let i=0; i<8; i++) {
    const id = randomUUID();
    assert.equal(queue.update('POST', id, 'x')[1].state, 'queued');
    added.push(id);
  }
  assert.equal(queue.update('POST', randomUUID(), 'x')[0], 429);
  for (const id of added) queue.update('DELETE', id);
  for (let i=8; i<128; i++) {
    const id = randomUUID();
    assert.equal(queue.update('POST', id, 'x')[1].state,'queued');
    queue.update('DELETE', id);
  }
  assert.equal(queue.update('POST', randomUUID(), 'x')[0], 429);
  assert.equal(queue.update('POST', added[0], 'x')[1].state,'recalled');
  queue.close();
  for (let i=0; i<32; i++) createRunQueue(project, randomUUID()).close();
  assert.equal(project.recentRuns.has(original), false);
  assert.equal(project.recentRuns.size, 32);
});
