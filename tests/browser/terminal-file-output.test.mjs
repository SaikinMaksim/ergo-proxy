import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sessionHistory } from '../../server-sessions.mjs';
import { browserTest } from './ergo-proxy-browser.mjs';

const remoteId = 'c1695348-a14e-4e52-8d01-1950b470f27d';
const unicode = 'Заказ №2\r\n\t<mark>Cafe\u0301 — 注文 🍋</mark>\n';
const retained = 'x'.repeat(24_575);
const calls = [
  { id: 'report', command: 'cat "注文.txt"', output: unicode },
  { id: 'clipped', command: 'cat long.txt', output: retained + '🍋 omitted' },
  { id: 'empty', command: 'cat empty.txt', output: '' },
  { id: 'missing', command: 'cat pending.txt' }
];

async function savedHistory() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'terminal-file-output-')));
  try {
    const workspace = join(root, 'test-repo');
    const config = join(root, 'config');
    const project = join(config, 'projects', workspace.replace(/[^a-zA-Z0-9]/g, '-'));
    await Promise.all([mkdir(workspace), mkdir(project, { recursive: true })]);
    const record = (role, content) => ({ type: role, sessionId: remoteId, cwd: workspace, message: { role, content } });
    const blocks = calls.map(({ id, command }) => ({ type: 'tool_use', name: 'Bash', id, input: { command } }));
    blocks.splice(1, 0, { type: 'tool_use', name: 'Read', id: 'read', input: { file_path: '注文.txt' } });
    const results = calls.filter(call => Object.hasOwn(call, 'output')).map(({ id, output }) =>
      ({ type: 'tool_result', tool_use_id: id, content: output }));
    const rows = [record('user', 'Inspect the report files'), record('assistant', blocks), record('user', results)];
    await writeFile(join(project, remoteId + '.jsonl'), rows.map(row => JSON.stringify(row)).join('\r\n') + '\r\n');
    const history = sessionHistory(workspace, { CLAUDE_CONFIG_DIR: config });
    return { list: await history.list(), detail: await history.get(remoteId) };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function resume(page) {
  const history = await savedHistory();
  await page.evaluate(async ({ list, detail }) => {
    const original = window.fetch.bind(window);
    window.fetch = (url, init) => {
      const path = new URL(url, location.href).pathname;
      if (path === '/api/sessions') return Promise.resolve(Response.json(list));
      if (path === '/api/sessions/' + detail.id) return Promise.resolve(Response.json(detail));
      return original(url, init);
    };
    async function waitFor(selector) {
      const end = Date.now() + 5000;
      while (!document.querySelector(selector)) {
        if (Date.now() >= end) throw new Error('Timed out waiting for ' + selector);
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      return document.querySelector(selector);
    }
    document.querySelector('[data-nav="sessions"]').click();
    document.querySelector('#resume-session').click();
    (await waitFor('[data-session-id="' + detail.id + '"]')).click();
    await waitFor('[data-open-terminal="report"]');
  }, history);
}

browserTest('JSONL shell output reaches the terminal with exact Unicode and separate clipped, empty and missing states', async page => {
  await resume(page);
  const snapshots = await page.evaluate(() => {
    document.querySelector('[data-open-terminal="report"]').click();
    const select = document.querySelector('[aria-label="Command history"]');
    return Array.from(select.options, option => {
      select.value = option.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      const output = document.querySelector('.terminal-output');
      const status = document.querySelector('.terminal-status');
      return {
        id: option.value, command: document.querySelector('.terminal-command').textContent,
        text: output.textContent, hidden: output.hidden, hasMarkup: !!output.firstElementChild,
        status: status.textContent, statusHidden: status.hidden
      };
    });
  });
  assert.deepEqual(snapshots.map(row => row.id), calls.map(c => c.id));
  assert.deepEqual(snapshots.map(row => row.command), calls.map(c => '$ ' + c.command));
  assert.deepEqual(snapshots.map(row => row.text), [unicode, retained, '', '']);
  assert.deepEqual(snapshots.map(row => row.hidden), [false, false, true, true]);
  assert.ok(snapshots.every(row => !row.hasMarkup));
  assert.deepEqual(snapshots.map(row => row.status), [
    '', 'Output was truncated by the server.', 'Command completed without output.', 'No result was recorded.'
  ]);
  assert.deepEqual(snapshots.map(row => row.statusHidden), [true, false, false, false]);
});

browserTest('a resumed terminal keeps its selected command when another session opens its own terminal', async page => {
  await resume(page);
  const result = await page.evaluate(async () => {
    const selectedSession = () => document.querySelector('.sess[aria-current="page"]').dataset.open;
    const savedId = selectedSession();
    document.querySelector('[data-open-terminal="clipped"]').click();
    const select = document.querySelector('[aria-label="Command history"]');
    select.value = 'report';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('#new').click();
    const otherId = selectedSession();
    const closedInitially = !document.querySelector('.terminal-pane');
    document.querySelector('#terminal-btn').click();
    const empty = document.querySelector('.terminal-status').textContent;
    document.querySelector('[aria-label="Close terminal"]').click();
    document.querySelector('.sess[data-open="' + savedId + '"]').click();
    const restored = {
      selection: document.querySelector('[aria-label="Command history"]').value,
      output: document.querySelector('.terminal-output').textContent,
      mode: document.querySelector('.terminal-pane').dataset.placement
    };
    const fetch = window.fetch.bind(window);
    window.fetch = (url, init) => new URL(url, location.href).pathname === '/api/changes'
      ? Promise.resolve(Response.json({repository:true,files:[{path:'switch.txt',status:'M'}]}))
      : fetch(url,init);
    document.querySelector('.sess[data-open="' + otherId + '"]').click();
    // Wait for this checkout's file count to reach the heading.
    const deadline = Date.now() + 5000;
    while (document.querySelector('[data-view="review"] .count').textContent !== '1') {
      if (Date.now() >= deadline) throw new Error('Changes refresh did not finish');
      await new Promise(resolve => setTimeout(resolve,10));
    }
    return { closedInitially, empty, restored, otherStayedClosed: !document.querySelector('.terminal-pane') };
  });
  assert.deepEqual(result, { closedInitially: true, empty: 'No Bash commands in this session.',
    restored: { selection: 'report', output: unicode, mode: 'full' }, otherStayedClosed: true });
});
