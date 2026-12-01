import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { browserTest } from './ergo-proxy-browser.mjs';

// Exercise the real input, change handler and Send button. Only observe the wire
// payload here; the browser harness supplies the response without running Claude.
async function openComposer(evaluate) {
  await evaluate(() => {
    const requests = [];
    const fetch = window.fetch.bind(window);
    window.fetch = (url, options) => {
      if (new URL(url, location.href).pathname === '/api/chat') {
        requests.push(JSON.parse(options.body));
      }
      return fetch(url, options);
    };
    async function until(predicate, description) {
      const deadline = performance.now() + 5000;
      while (!predicate()) {
        if (performance.now() > deadline) throw new Error('Timed out waiting for ' + description);
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    }
    const query = selector => document.querySelector(selector);
    window.composer = {
      requests,
      async finishedTurns(count) {
        await until(() => {
          const replies = document.querySelectorAll('.rch-assistant-body');
          return requests.length === count && replies.length === count &&
            replies[count - 1].textContent.includes('Fixture response.') && query('.rch-send').disabled;
        }, `turn ${count} to finish`);
      },
      async select(entries) {
        const transfer = new DataTransfer();
        for (const { name, text, bytes, type } of entries) {
          const part = bytes === undefined ? text : new Uint8Array(bytes);
          transfer.items.add(new File([part], name, { type }));
        }
        const picker = query('.rch-file-input');
        picker.files = transfer.files;
        picker.dispatchEvent(new Event('change', { bubbles: true }));
        // Ergo Proxy clears the native value after it finishes reading every file.
        await until(() => !picker.value, 'file selection to finish');
      },
      names() {
        return Array.from(document.querySelectorAll('.rch-attachment'), item => item.textContent.trim());
      },
      message(text) {
        const field = query('textarea[aria-label="Message Claude Code"]');
        field.value = text;
        field.dispatchEvent(new Event('input', { bubbles: true }));
      },
      status() { return query('.rch-composer-status').textContent; },
      send() { query('[data-action="send"]').click(); }
    };
  });
}

browserTest('UTF-8 files reach the chat request intact, in selection order', async ({ evaluate }) => {
  const files = [
    { name: 'plain.txt', text: '\ufeffCafé\r\nПривет 🙂\r\n', type: 'text/plain' },
    { name: 'レビュー <draft> & notes.md', text: '# Résumé\n\n`code`\n' },
    { name: 'app.tsx', text: 'export const Note = () => <b>Hello</b>;\n' },
    { name: 'tools.py', text: 'def run():\n    return "λ"\n' },
    { name: 'Makefile', text: 'test:\n\tnode --test\n' },
    { name: '.env.example', text: 'COLOR=green\n' },
    { name: 'table.csv', text: 'name,value\r\n"A,B",1\r\n', type: 'text/csv' },
    { name: 'data.json', text: '{"name":"世界","enabled":true}\n', type: 'application/json' },
    { name: 'build.yaml', text: 'steps:\n  - test\n' },
    { name: 'query.sql', text: 'SELECT 1;\n' },
    { name: 'page.html', text: '<p>Hello &amp; welcome</p>\n', type: 'text/html' },
    { name: 'icon.svg', text: '<svg xmlns="http://www.w3.org/2000/svg"/>\n', type: 'image/svg+xml' },
    { name: 'empty.txt', text: '' },
    { name: 'custom.unknown', text: 'UTF-8 with generic MIME', type: 'application/octet-stream' }
  ];
  await openComposer(evaluate);
  const result = await evaluate(async entries => {
    const c = window.composer;
    await c.select(entries);
    const names = c.names();
    c.message('Review these files.');
    c.send();
    await c.finishedTurns(1);
    return {
      names, prompt: c.requests[0].prompt, count: c.requests.length, draft: c.names(),
      sentTags: Array.from(document.querySelectorAll('.rch-file-tags span'), tag => tag.textContent.trim())
    };
  }, files);
  const names = files.map(file => file.name);
  assert.deepEqual(result.names, names);
  assert.deepEqual(result.sentTags, names);
  assert.deepEqual(result.draft, []);
  assert.equal(result.count, 1);
  const parts = files.map(file => `\n\nAttached file: ${file.name}\n\n${file.text.replace(/^\ufeff/, '')}`);
  assert.equal(result.prompt, 'Review these files.' + parts.join(''));
});

browserTest('binary files, malformed UTF-8 and NUL text are individually rejected; valid siblings still send', async ({ evaluate }) => {
  const binaryFiles = [
    { name: 'pixel.png', base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQUDAAAACkAGE0Zn1yAAAAAElFTkSuQmCC' },
    { name: 'pixel.gif', base64: 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==' },
    { name: 'empty.zip', base64: 'UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==' },
    { name: 'module.wasm', bytes: [0, 97, 115, 109, 1, 0, 0, 0] },
    { name: 'utf16.txt', bytes: [255, 254, 65, 0] },
    { name: 'latin1.csv', bytes: [99, 97, 102, 233] },
    { name: 'truncated.txt', bytes: [0xe2, 0x82] },
    { name: 'nul.txt', bytes: [97, 0, 98] }
  ].map(({ name, base64, bytes }) => ({ name, bytes: bytes || [...Buffer.from(base64, 'base64')] }));
  for (const ext of ['docx', 'xlsx', 'pptx', 'pdf', 'wav', 'mp4']) {
    const name = `sample.${ext}`;
    const bytes = await readFile(new URL(`./fixtures/${name}`, import.meta.url));
    binaryFiles.push({ name, bytes: [...bytes] });
  }
  await openComposer(evaluate);
  const result = await evaluate(async entries => {
    const c = window.composer;
    const rejected = [];
    for (const entry of entries) {
      await c.select([entry]);
      rejected.push({ name: entry.name, names: c.names(), status: c.status(), disabled: document.querySelector('.rch-send').disabled });
    }
    await c.select([{ name: 'before', text: 'first' }, entries[0], { name: 'after', text: 'last' }]);
    c.send();
    await c.finishedTurns(1);
    return { rejected, prompt: c.requests[0].prompt };
  }, binaryFiles);
  for (const row of result.rejected) {
    assert.deepEqual(row.names, [], row.name);
    assert.match(row.status, /UTF-8/i, row.name);
    assert.equal(row.disabled, true, row.name);
  }
  assert.equal(result.prompt, '\n\nAttached file: before\n\nfirst\n\nAttached file: after\n\nlast');
});

browserTest('attachment budget counts UTF-8 bytes across picks and releases space after removal', async ({ evaluate }) => {
  await openComposer(evaluate);
  const result = await evaluate(async () => {
    const c = window.composer;
    await c.select([{ name: 'too-big.txt', text: 'x'.repeat(48001) }]);
    const oversized = { names: c.names(), status: c.status() };
    // Two bytes per character: both files together occupy exactly 48,000 bytes.
    await c.select([{ name: 'body.txt', text: 'é'.repeat(23999) }]);
    await c.select([{ name: 'edge.txt', text: 'é' }]);
    const atLimit = { names: c.names(), status: c.status() };
    await c.select([{ name: 'extra.txt', text: 'x' }]);
    const overflow = { names: c.names(), status: c.status() };
    document.querySelector('[aria-label="Remove edge.txt"]').click();
    await c.select([{ name: 'extra.txt', text: 'x' }]);
    return { oversized, atLimit, overflow, recovered: { names: c.names(), status: c.status() } };
  });
  assert.deepEqual(result.oversized.names, []);
  assert.match(result.oversized.status, /48 KB/i);
  assert.deepEqual(result.atLimit, { names: ['body.txt', 'edge.txt'], status: '' });
  assert.deepEqual(result.overflow.names, result.atLimit.names);
  assert.match(result.overflow.status, /48 KB/i);
  assert.deepEqual(result.recovered, { names: ['body.txt', 'extra.txt'], status: '' });
});

browserTest('the composed 55,000-character limit includes attachment labels and preserves rejected drafts', async ({ evaluate }) => {
  await openComposer(evaluate);
  const file = { name: 'large.md', text: 'A'.repeat(48000) };
  const suffix = `\n\nAttached file: ${file.name}\n\n${file.text}`;
  const exactText = 'x'.repeat(55000 - suffix.length);
  const result = await evaluate(async (entry, exact) => {
    const c = window.composer;
    await c.select([entry]);
    c.message(exact + 'y');
    c.send();
    const rejected = {
      requests: c.requests.length, status: c.status(), names: c.names(),
      message: document.querySelector('.rch textarea').value
    };
    c.message(exact);
    c.send();
    await c.finishedTurns(1);
    return { rejected, prompt: c.requests[0].prompt };
  }, file, exactText);
  assert.equal(result.rejected.requests, 0);
  assert.match(result.rejected.status, /55,000/);
  assert.deepEqual(result.rejected.names, [file.name]);
  assert.equal(result.rejected.message, exactText + 'y');
  assert.equal(result.prompt, exactText + suffix);
});

browserTest('duplicate names keep the first file; removing and reselecting sends the new contents', async ({ evaluate }) => {
  await openComposer(evaluate);
  const result = await evaluate(async () => {
    const c = window.composer;
    await c.select([{ name: 'copy.txt', text: 'first version' }, { name: 'keep.md', text: 'unmodified' }]);
    await c.select([{ name: 'copy.txt', text: 'duplicate version' }]);
    const names = c.names();
    const firstId = document.querySelector('.sess.current').dataset.open;
    document.querySelector('#new').click();
    const otherNames = c.names();
    const persistedContents = JSON.stringify(localStorage).includes('first version');
    document.querySelector(`.sess[data-open="${CSS.escape(firstId)}"]`).click();
    const restored = c.names();
    c.send();
    await c.finishedTurns(1);
    await c.select([{ name: 'copy.txt', text: 'removed version' }]);
    document.querySelector('[aria-label="Remove copy.txt"]').click();
    const removed = c.names();
    await c.select([{ name: 'copy.txt', text: 'replacement' }]);
    c.send();
    await c.finishedTurns(2);
    return { names, otherNames, persistedContents, restored, removed, prompts: c.requests.map(r => r.prompt) };
  });
  assert.deepEqual(result.names, ['copy.txt', 'keep.md']);
  assert.deepEqual(result.otherNames, []);
  assert.equal(result.persistedContents, false);
  assert.deepEqual(result.restored, result.names);
  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.prompts, [
    '\n\nAttached file: copy.txt\n\nfirst version\n\nAttached file: keep.md\n\nunmodified',
    '\n\nAttached file: copy.txt\n\nreplacement'
  ]);
});
