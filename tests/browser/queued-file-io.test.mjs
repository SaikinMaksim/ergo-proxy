import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createHandler } from '../../server.mjs';
import { exchangeWithServer } from '../fixtures/http-pair.mjs';
import { openTab, until } from './review-workflow-window.mjs';

// Keep the first CLI turn open at an approval. Queue/revoke acknowledgements and
// the eventual turn boundary travel through the real HTTP bridge.
async function openRunningTurn(t) {
  const workspace = await mkdtemp(join(tmpdir(), 'ergo-queued-files-'));
  const server = createServer(await createHandler({
    HOST: '127.0.0.1', WORKSPACE_DIR: workspace, CLAUDE_CONFIG_DIR: join(workspace, 'config'),
    CLAUDE_BIN: fileURLToPath(new URL('../fixtures/mock-claude.cjs', import.meta.url))
  }));
  const exchanges = new Set();
  const submitted = [];
  t.after(async () => {
    for (const exchange of exchanges) exchange.disconnect();
    await rm(workspace, { recursive: true, force: true });
  });
  const page = await openTab(t, { async api(path, request, window) {
    const body = ['POST', 'DELETE'].includes(request.method) ? await request.json() : undefined;
    if (path === '/api/chat/queue' && request.method === 'POST') submitted.push(body);
    const exchange = exchangeWithServer(server, path + new URL(request.url).search, {
      method: request.method, body, project: request.headers.get('x-ergo-proxy-workspace'),
      runHeader: request.headers.get('x-ergo-proxy-run')
    });
    exchanges.add(exchange);
    const response = await exchange.response;
    response.once('end', () => exchanges.delete(exchange));
    return new window.Response(Readable.toWeb(response), { status: response.statusCode, headers: response.headers });
  } });
  page.type('.rch-composer textarea', 'request permission');
  page.click('[data-action="send"]');
  await until(() => page.q('[data-permission="allow"]'), 'CLI to wait for approval');
  return { ...page, workspace, submitted };
}

async function chooseFiles(page, entries) {
  const picker = page.q('.rch-file-input');
  const button = page.q('[data-action="attach"]');
  assert.equal(button.disabled, false, 'the attachment button should be usable during the running turn');
  let pickerOpened = false;
  picker.addEventListener('click', event => { event.preventDefault(); pickerOpened = true; }, { once: true });
  button.click();
  assert.ok(pickerOpened, 'attach opens the file picker');
  const transfer = new page.w.DataTransfer();
  for (const { name, bytes } of entries) transfer.items.add(new page.w.File([bytes], name, { type: 'text/plain' }));
  picker.files = transfer.files;
  picker.dispatchEvent(new page.w.Event('change', { bubbles: true }));
  await until(() => !picker.value, 'reading the selected files');
}

function names(page) {
  return [...page.d.querySelectorAll('.rch-attachment')].map(tag => tag.textContent.trim());
}

function action(page, label) {
  return [...page.d.querySelectorAll('button')].find(button => !button.disabled && !button.closest('[hidden]') &&
    (button.getAttribute('aria-label') === label || button.textContent.trim() === label));
}

async function press(page, label) {
  await until(() => action(page, label), label);
  action(page, label).click();
}

async function downloadTranscript(page) {
  let url;
  const proto = page.w.HTMLAnchorElement.prototype;
  const click = proto.click;
  proto.click = function () {
    if (this.hasAttribute('download')) url = this.href;
    else click.call(this);
  };
  try {
    page.click('#session-menu');
    page.click('#export');
    const blob = resolveObjectURL(url);
    assert.ok(blob, 'Export conversation produces a downloadable blob');
    return JSON.parse(await blob.text());
  } finally {
    proto.click = click;
    if (url) page.w.URL.revokeObjectURL(url);
  }
}

test('attachment-only follow-up returns from recall with its files and reaches the resumed CLI and JSON export intact', { timeout: 20_000 }, async t => {
  const page = await openRunningTurn(t);
  const name = 'план [1] & notes.tsv';
  const text = 'key\tзначение\r\nA\t"🪶"\r\n';
  const files = [{ name, bytes: Buffer.from('\uFEFF' + text) }, { name: 'empty.md', bytes: Buffer.alloc(0) }];
  const suffix = `\n\nAttached file: ${name}\n\n${text}\n\nAttached file: empty.md\n\n`;
  await chooseFiles(page, files);
  assert.deepEqual(names(page), [name, 'empty.md']);
  await press(page, 'Queue follow-up');
  await press(page, 'Take back');
  await until(() => names(page).length === 2, 'both recalled file chips');
  assert.equal(page.q('.rch-composer textarea').value, '');
  assert.deepEqual(names(page), [name, 'empty.md']);
  assert.equal(page.submitted.length, 1);
  assert.equal(page.submitted[0].prompt, suffix);

  page.type('.rch-composer textarea', 'Use the recalled files');
  await press(page, 'Queue follow-up');
  await until(() => action(page, 'Take back'), 'edited follow-up acknowledgement');
  assert.deepEqual(names(page), []);
  page.type('.rch-composer textarea', 'Independent draft');
  // Reusing a basename proves the queued turn owns its snapshot after recall.
  await chooseFiles(page, [{ name, bytes: Buffer.from('newer unsent bytes') }]);
  page.click('[data-permission="allow"]');
  await until(() => page.q('.rch-messages')?.textContent.includes('Hello world.') && !page.q('.rch-streaming'), 'queued turn completion');

  const invocation = JSON.parse(await readFile(join(page.workspace, '.fixture-invocation'), 'utf8'));
  assert.ok(invocation.argv.includes('--resume'));
  assert.equal(invocation.prompt, 'Use the recalled files' + suffix);
  assert.deepEqual(page.submitted.map(record => record.prompt), [suffix, invocation.prompt]);
  assert.notEqual(page.submitted[0].id, page.submitted[1].id);
  assert.equal(page.q('.rch-composer textarea').value, 'Independent draft');
  assert.deepEqual(names(page), [name]);

  const transcript = await downloadTranscript(page);
  const users = transcript.messages.filter(message => message.role === 'user');
  assert.deepEqual(users.map(message => message.text), ['request permission', 'Use the recalled files']);
  assert.deepEqual(users[1].attachments, [
    { name, text, size: files[0].bytes.length }, { name: 'empty.md', text: '', size: 0 }
  ]);
  assert.doesNotMatch(JSON.stringify(transcript), /Independent draft|newer unsent bytes/);
});

test('recall exceeding the 48,000-byte budget preserves both drafts until a file is removed', { timeout: 20_000 }, async t => {
  const page = await openRunningTurn(t);
  const queued = { name: 'queued.txt', bytes: Buffer.from('λ'.repeat(12_000) + '!') };
  const parked = { name: 'parked.txt', bytes: Buffer.from('界'.repeat(8_000)) };
  assert.equal(queued.bytes.length + parked.bytes.length, 48_001);
  await chooseFiles(page, [queued]);
  await press(page, 'Queue follow-up');
  await until(() => action(page, 'Take back'), 'server queue acknowledgement');
  page.type('.rch-composer textarea', 'Keep the independent draft');
  await chooseFiles(page, [parked]);
  await press(page, 'Take back');
  await press(page, 'Append to draft');
  await until(() => /make room/i.test(page.q('.rch-composer-status').textContent), 'attachment budget feedback');
  assert.deepEqual(names(page), [parked.name]);
  assert.match(page.q('.rch-followups').textContent, /queued\.txt/);
  assert.equal(page.q('.rch-composer textarea').value, 'Keep the independent draft');

  page.click('[aria-label="Remove parked.txt"]');
  await press(page, 'Append to draft');
  await until(() => !page.q('.rch-queue-item'), 'recalled file to leave the queue');
  assert.deepEqual(names(page), [queued.name]);
  assert.equal(page.q('.rch-composer textarea').value, 'Keep the independent draft');
  page.click('[data-permission="allow"]');
  await until(() => page.q('.rch-messages').textContent.includes('Decision received') && !page.q('.rch-streaming'), 'first turn completion');
  const transcript = await downloadTranscript(page);
  assert.deepEqual(transcript.messages.filter(message => message.role === 'user').map(message => message.text), ['request permission']);
  assert.doesNotMatch(JSON.stringify(transcript), /queued\.txt|parked\.txt/);
  assert.equal(page.submitted.length, 1);
  // The permission fixture creates this file only if a subsequent ordinary turn runs.
  await assert.rejects(readFile(join(page.workspace, '.fixture-invocation')), { code: 'ENOENT' });
});
