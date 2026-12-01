import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { sessionHistory } from '../../server-sessions.mjs';
import { browserTest } from './ergo-proxy-browser.mjs';

const id = '660cc19f-a987-4665-981b-d34ba9296536';
const title = 'Résumé – отчёт';
const file = 'docs/注文.txt';
const question = 'Проверь этот файл.';
const written = 'Order №3\r\n<ready> 🍋\t"да"\n';
const resultText = 'Saved ✓\n2 lines';

async function historyFromDisk() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'history-export-')));
  try {
    const workspace = join(root, 'test-repo');
    const config = join(root, 'claude');
    const project = join(config, 'projects', workspace.replace(/[^a-zA-Z0-9]/g, '-'));
    await Promise.all([mkdir(workspace), mkdir(project, { recursive: true })]);
    const record = (role, content) => ({ cwd: workspace, sessionId: id, type: role, message: { role, content } });
    const rows = [
      { type: 'custom-title', customTitle: title, sessionId: id },
      record('user', question),
      record('assistant', [
        { type: 'text', text: 'Writing the file.' },
        { type: 'tool_use', name: 'Write', id: 'write-3', input: { file_path: file, content: written } }
      ]),
      record('user', [{ type: 'tool_result', tool_use_id: 'write-3', content: resultText }])
    ];
    await writeFile(join(project, id + '.jsonl'), rows.map(row => JSON.stringify(row)).join('\r\n'));
    const reader = sessionHistory(workspace, { CLAUDE_CONFIG_DIR: config });
    const [list, detail] = await Promise.all([reader.list(), reader.get(id)]);
    assert.deepEqual(list.sessions.map(s => s.id), [id]);
    assert.ok(detail);
    return { list, detail };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function waitFor(page, predicate, label) {
  const deadline = Date.now() + 5000;
  while (!await page.evaluate(predicate)) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for ' + label);
    await delay(15);
  }
}

async function openHistory(page) {
  await page.evaluate(() => {
    document.querySelector('[data-nav="sessions"]').click();
    document.querySelector('#resume-session').click();
  });
  await waitFor(page, () => !!document.querySelector('[data-session-id]'), 'server history list');
  await page.evaluate(() => document.querySelector('[data-session-id]').click());
}

async function downloadSession(page) {
  const { filename, bytes } = await page.download(() => page.evaluate(() => {
    document.querySelector('#session-menu').click();
    document.querySelector('#export').click();
  }));
  assert.equal(filename.normalize('NFC'), 'Résumé-отчёт.json');
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

browserTest('disk transcript survives GUI history import, archive, restore and JSON export', async page => {
  const { list, detail } = await historyFromDisk();
  await page.evaluate((list, detail) => {
    const original = window.fetch.bind(window);
    window.fetch = (url, init) => {
      const path = new URL(url, location.href).pathname;
      if (path === '/api/sessions') return Promise.resolve(Response.json(list));
      if (path === '/api/sessions/' + detail.id) return Promise.resolve(Response.json(detail));
      return original(url, init);
    };
  }, list, detail);
  await openHistory(page);
  await waitFor(page, () => !!document.querySelector('.rch-file-operation'), 'imported Write tool');

  const localId = await page.evaluate(() => {
    const sessionId = document.querySelector('.sess[aria-current="page"]').dataset.open;
    document.querySelector('#session-menu').click();
    document.querySelector('#archive').click();
    document.querySelector('#results [data-open="' + sessionId + '"]').click();
    return sessionId;
  });
  const archived = await downloadSession(page);
  assert.equal(archived.archived, true);
  assert.equal(archived.id, localId);
  assert.equal(archived.remoteId, id);
  assert.equal(archived.title, title);
  assert.equal(archived.projectId, 'default');
  assert.equal(archived.workspace, 'test-repo');
  assert.deepEqual(archived.messages.map(m => [m.role, m.text]), [
    ['user', question], ['assistant', 'Writing the file.']
  ]);
  const [tool] = archived.messages[1].tools;
  assert.equal(tool.name, 'Write');
  assert.equal(tool.workspacePath, file);
  assert.deepEqual(tool.input, { file_path: file, content: written });
  assert.equal(tool.output, resultText);
  assert.deepEqual(archived.messages[1].parts.map(p => p.type), ['text', 'tool']);

  await page.evaluate(localId => {
    document.querySelector('#session-menu').click();
    document.querySelector('#archive').click();
    document.querySelector('#results [data-open="' + localId + '"]').click();
  }, localId);
  const restored = await downloadSession(page);
  assert.equal(restored.archived, false);
  assert.equal(restored.id, archived.id);
  assert.equal(restored.remoteId, archived.remoteId);
  assert.deepEqual(restored.messages, archived.messages);
});

browserTest('a mismatched history response can be retried without exporting the wrong transcript', async page => {
  await page.evaluate((id, title) => {
    const original = window.fetch.bind(window);
    let attempts = 0;
    window.fetch = (url, init) => {
      const path = new URL(url, location.href).pathname;
      if (path === '/api/sessions') return Promise.resolve(Response.json({ sessions: [{ id, title }] }));
      if (path !== '/api/sessions/' + id) return original(url, init);
      if (++attempts === 1) return Promise.resolve(Response.json({
        id: '1f3eb582-5ea1-4871-9e39-6c2ac1a69242', title: 'Unrelated', messages: [{ role: 'user', text: 'Wrong conversation' }]
      }));
      return Promise.resolve(Response.json({ id, title, messages: [{ role: 'user', text: 'Correct conversation' }] }));
    };
  }, id, title);
  await openHistory(page);
  await waitFor(page, () => document.querySelector('#server-history-list button')?.textContent === 'Try again', 'history retry action');
  assert.match(await page.evaluate(() => document.querySelector('#history-status').textContent), /transcript could not be read/i);
  await page.evaluate(() => document.querySelector('#server-history-list button').click());
  await waitFor(page, () => !!document.querySelector('.rch-user-bubble'), 'retried transcript');
  const session = await downloadSession(page);
  assert.equal(session.remoteId, id);
  assert.deepEqual(session.messages, [{ role: 'user', text: 'Correct conversation' }]);
});
