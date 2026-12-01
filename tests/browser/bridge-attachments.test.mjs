import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exchange } from '../helpers/http-file-io.mjs';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Browser } from 'happy-dom';
import { createHandler } from '../../server.mjs';

const origin = 'http://localhost:4173';
const cli = fileURLToPath(new URL('../fixtures/mock-claude.cjs', import.meta.url));

// Run the page's actual GETs and POSTs through the Node HTTP parser and bridge
// on paired streams, so this test works offline without opening a listening port.
async function forward(server, browserRequest, window) {
  const url = new URL(browserRequest.url);
  assert.equal(url.origin, origin);
  const bytes = browserRequest.method === 'POST' ? Buffer.from(await browserRequest.arrayBuffer()) : undefined;
  const response = await exchange(server, browserRequest.method, url.pathname + url.search, {
    headers: {...Object.fromEntries(browserRequest.headers), host: url.host}, body: bytes
  });
  return new window.Response(response.body, {
    status: response.status, headers: { 'Content-Type': response.headers['content-type'] }
  });
}

async function until(predicate, description) {
  const deadline = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() >= deadline) assert.fail('Timed out waiting for ' + description);
    await delay(10);
  }
}

test('attachment-only turns preserve decoded text through the CLI and show its output file in Changes', { timeout: 20_000 }, async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'ergo-bridge-files-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  execFileSync('git', ['init', '--quiet'], {cwd: workspace});
  const server = createServer(await createHandler({ WORKSPACE_DIR: workspace, CLAUDE_BIN: cli }));
  const browser = new Browser({ settings: {
    enableJavaScriptEvaluation: true, suppressInsecureJavaScriptEnvironmentWarning: true,
    fetch: { interceptor: { beforeAsyncRequest: ({request, window}) => forward(server, request, window) } }
  }});
  const page = browser.newPage();
  t.after(() => browser.close());
  await page.goto(origin + '/');
  const w = page.mainFrame.window;
  const doc = w.document;
  await until(() => doc.querySelector('#connect-top')?.textContent.includes('CLI connected'), 'bridge status');

  // The byte-order mark belongs to the input encoding. The CLI should get the
  // decoded text with its original CRLF, quotes, backslash, tab and Unicode.
  const text = 'name\tvalue\r\n"café"\t"путь\\🙂"\r\n';
  const turns = [
    { name: 'итог [1].tsv', bytes: Buffer.from('\uFEFF' + text), expected: text },
    { name: 'empty.md', bytes: Buffer.alloc(0), expected: '' }
  ];
  for (const [index, {name, bytes, expected}] of turns.entries()) {
    const transfer = new w.DataTransfer();
    transfer.items.add(new w.File([bytes], name, {type: 'text/plain'}));
    const picker = doc.querySelector('input[type=file]');
    picker.files = transfer.files;
    picker.dispatchEvent(new w.Event('change', {bubbles: true}));
    await until(() => doc.querySelector('.rch-attachment')?.textContent.includes(name), 'file selection');
    doc.querySelector('[data-action=send]').click();
    await until(() => {
      const replies = doc.querySelectorAll('.rch-assistant-body');
      return replies.length === index + 1 && replies[index].textContent.includes('Hello world.') &&
        !!doc.querySelector('button[aria-label="Send message"]');
    }, 'completed CLI reply ' + (index + 1));
    const call = JSON.parse(await readFile(join(workspace, '.fixture-invocation'), 'utf8'));
    assert.equal(call.prompt, '\n\nAttached file: ' + name + '\n\n' + expected);
    if (index === 0) assert.ok(!call.argv.includes('--resume'));
    else {
      const resume = call.argv.indexOf('--resume');
      assert.ok(resume >= 0);
      assert.equal(call.argv[resume + 1], 'c897243c-68db-42da-a015-5cb7dc46de6b');
    }
  }

  doc.querySelector('[data-view="review"]').click();
  const outputName = '.fixture-invocation';
  await until(() => Array.from(doc.querySelectorAll('.rv-file-select option')).some(o => o.value === outputName), 'CLI output file');
  const select = doc.querySelector('.rv-file-select');
  select.value = outputName;
  select.dispatchEvent(new w.Event('change', {bubbles: true}));
  const outputPatch = () => doc.querySelector('[aria-label="Patch for .fixture-invocation"]')?.textContent;
  await until(() => outputPatch()?.includes('empty.md'), 'updated patch for the second turn');
  await until(() => doc.querySelector('.rv-review-page .rv-refresh')?.disabled === false, 'completed review refresh');
  assert.ok(outputPatch().includes('--resume'));
});
