import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

async function buildPreview(t) {
  const root = await mkdtemp(join(tmpdir(), 'gui-offline-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  for (const dir of ['public', 'scripts']) {
    await cp(new URL('../../' + dir, import.meta.url), join(root, dir), { recursive: true });
  }
  await promisify(execFile)(process.execPath, [join(root, 'scripts', 'build-preview.mjs')], { cwd: root });
  return readFile(join(root, 'outputs', 'ergo-proxy-preview.html'));
}

test('the offline preview opens a sample and exports its conversation and working-tree patches', { timeout: 20_000 }, async t => {
  const html = await buildPreview(t);
  const { openPage } = process.env.ERGO_PROXY_TEST_ENGINE === 'chromium'
    ? await import('./chromium-engine.mjs') : await import('./dom-engine.mjs');
  const unexpected = [];
  const page = await openPage(async url => {
    if (url === 'https://ergo-proxy.test/') return { status: 200, contentType: 'text/html', body: html };
    if (url.startsWith('data:')) {
      const local = await fetch(url);
      return { status: 200, contentType: local.headers.get('content-type'), body: await local.arrayBuffer() };
    }
    unexpected.push(url);
    throw new Error('Standalone preview requested ' + url);
  });
  t.after(() => page.close());
  const signal = AbortSignal.timeout(5000);
  while (!await page.evaluate(() => !!document.querySelector('.rch-user-bubble'))) {
    await delay(10, undefined, { signal });
  }
  const displayed = await page.evaluate(() => {
    const user = document.querySelector('.rch-user-bubble').textContent.trim();
    const connection = document.querySelector('#connect-top').textContent;
    document.querySelector('[data-view="review"]').click();
    const files = Array.from(document.querySelectorAll('.rv-file-select option'), option => option.value);
    return { user, connection, files };
  });
  assert.match(displayed.connection, /offline preview/i);
  assert.ok(displayed.user.length > 0);
  assert.ok(displayed.files.length > 0);

  const { filename, bytes } = await page.download(() => page.evaluate(() => {
    document.querySelector('#session-menu').click();
    document.querySelector('#export').click();
  }));
  const exported = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  assert.equal(filename, 'Polish-the-command-menu.json');
  assert.equal(exported.id, 'sample-menu');
  assert.equal(exported.example, true);
  assert.equal(exported.messages[0].text, displayed.user);
  assert.ok(exported.messages.some(message => message.role === 'assistant' && message.text));
  assert.deepEqual(exported.exampleChanges.map(file => file.path), displayed.files);
  for (const { path, diff, added, removed } of exported.exampleChanges) {
    const [header, before, after, ...hunks] = diff.split('\n');
    assert.equal(header, 'diff --git a/' + path + ' b/' + path);
    assert.equal(before, '--- a/' + path);
    assert.equal(after, '+++ b/' + path);
    assert.match(hunks[0], /^@@ /);
    assert.equal(hunks.filter(line => line.startsWith('+')).length, added);
    assert.equal(hunks.filter(line => line.startsWith('-')).length, removed);
  }
  assert.deepEqual(unexpected, []);
});
