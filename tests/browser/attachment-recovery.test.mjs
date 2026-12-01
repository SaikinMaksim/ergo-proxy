import assert from 'node:assert/strict';
import { browserTest } from './ergo-proxy-browser.mjs';

// The picker, composer and transcript are the application UI. Only the first
// chat response or an individual File read is replaced to induce the failure.
async function setup(evaluate, firstResponse = 'success') {
  await evaluate(firstResponse => {
    const requests = [];
    const fetch = window.fetch.bind(window);
    window.fetch = (url, options) => {
      if (new URL(url, location.href).pathname !== '/api/chat') return fetch(url, options);
      const payload = JSON.parse(options.body);
      const runId = new Headers(options.headers).get('X-Ergo-Proxy-Run') ?? payload.runId;
      requests.push({ ...payload, runId });
      if (requests.length === 1 && firstResponse === 'error') {
        return Promise.resolve(new Response(JSON.stringify({ error: 'Test bridge unavailable' }), {
          status: 503, headers: { 'Content-Type': 'application/json' }
        }));
      }
      if (requests.length === 1 && firstResponse === 'pending') {
        return new Promise((_, reject) => {
          options.signal.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')), { once: true });
        });
      }
      return fetch(url, options);
    };
    const q = selector => document.querySelector(selector);
    const all = selector => [...document.querySelectorAll(selector)];
    async function until(predicate, description) {
      const limit = performance.now() + 5000;
      while (!predicate()) {
        if (performance.now() > limit) throw new Error('Timed out waiting for ' + description);
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    }
    window.recoveryUI = {
      q, all, requests, until,
      pick(files) {
        const picker = q('.rch-file-input');
        const transfer = new DataTransfer();
        for (const file of files) transfer.items.add(file);
        picker.files = transfer.files;
        picker.dispatchEvent(new Event('change', { bubbles: true }));
        return until(() => !picker.value, 'the picker to finish reading');
      },
      file(name, text) { return new File([text], name, { type: 'text/plain' }); },
      interceptOneRead(name, read) {
        const nativeRead = File.prototype.arrayBuffer;
        File.prototype.arrayBuffer = function () {
          if (this.name !== name) return nativeRead.call(this);
          File.prototype.arrayBuffer = nativeRead;
          return read();
        };
      },
      names() { return all('.rch-attachment').map(tag => tag.textContent.trim()); },
      draft(value) {
        const input = q('.rch-composer textarea');
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      },
      click(action) { q(`[data-action="${action}"]`).click(); },
      async failed() {
        await until(() => q('[data-action="retry"]') && !q('.rch-streaming'), 'the failure and retry action');
      },
      async completed(count) {
        await until(() => all('.rch-assistant-body').length === count &&
          all('.rch-assistant-body').at(-1).textContent.includes('Fixture response.') && !q('.rch-streaming'), 'the response to finish');
      }
    };
  }, firstResponse);
}

browserTest('a file read error preserves both readable siblings and permits reselecting the failed filename', async ({ evaluate }) => {
  await setup(evaluate);
  const result = await evaluate(async () => {
    const ui = window.recoveryUI;
    const lost = ui.file('unavailable.txt', 'inaccessible');
    let failedReads = 0;
    ui.interceptOneRead(lost.name, async () => {
      failedReads++;
      throw new DOMException('Volume disappeared', 'NotReadableError');
    });
    await ui.pick([ui.file('first.csv', 'x,y\n'), lost, ui.file('last.md', 'end')]);
    const initial = { names: ui.names(), status: ui.q('.rch-composer-status').textContent, failedReads };
    await ui.pick([ui.file('unavailable.txt', 'recovered')]);
    const recovered = { names: ui.names(), status: ui.q('.rch-composer-status').textContent };
    ui.click('send');
    await ui.completed(1);
    return { initial, recovered, prompts: ui.requests.map(row => row.prompt) };
  });
  assert.equal(result.initial.failedReads, 1);
  assert.deepEqual(result.initial.names, ['first.csv', 'last.md']);
  assert.ok(result.initial.status.trim(), 'the composer reports a read error');
  assert.deepEqual(result.recovered, { names: ['first.csv', 'last.md', 'unavailable.txt'], status: '' });
  assert.deepEqual(result.prompts, ['\n\nAttached file: first.csv\n\nx,y\n\n\nAttached file: last.md\n\nend\n\nAttached file: unavailable.txt\n\nrecovered']);
});

browserTest('Retry replays the failed request with its original files and keeps the unsent next draft', async ({ evaluate }) => {
  await setup(evaluate, 'error');
  const result = await evaluate(async () => {
    const ui = window.recoveryUI;
    await ui.pick([ui.file('résumé.md', 'До встречи 🪶\r\n'), ui.file('empty.txt', '')]);
    ui.draft('Inspect both');
    ui.click('send');
    await ui.failed();
    const error = ui.q('.rch-issue').textContent;
    ui.draft('Independent next turn');
    await ui.pick([ui.file('next.txt', 'only for later')]);
    ui.click('retry');
    await ui.completed(1);
    return {
      error, requests: ui.requests, draft: ui.q('.rch-composer textarea').value, names: ui.names(),
      sentTags: ui.all('.rch-file-tags span').map(tag => tag.textContent.trim()),
      userCount: ui.all('.rch-user-bubble').length, hasError: !!ui.q('.rch-issue')
    };
  });
  assert.match(result.error, /Test bridge unavailable/);
  assert.equal(result.requests.length, 2);
  assert.equal(result.requests[0].prompt, 'Inspect both\n\nAttached file: résumé.md\n\nДо встречи 🪶\r\n\n\nAttached file: empty.txt\n\n');
  const [{runId: firstRun, ...firstPayload}, {runId: retryRun, ...retryPayload}] = result.requests;
  assert.deepEqual(retryPayload, firstPayload);
  // A retry preserves the user's request but starts a distinct follow-up queue.
  const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
  assert.match(firstRun, uuid);
  assert.match(retryRun, uuid);
  assert.notEqual(retryRun, firstRun);
  assert.deepEqual(result.sentTags, ['résumé.md', 'empty.txt']);
  assert.equal(result.userCount, 1);
  assert.equal(result.hasError, false);
  assert.equal(result.draft, 'Independent next turn');
  assert.deepEqual(result.names, ['next.txt']);
});

browserTest('a file read finishing after Cancel edit never joins the restored draft or a reopened edit', async ({ evaluate }) => {
  await setup(evaluate, 'error');
  const result = await evaluate(async () => {
    const ui = window.recoveryUI;
    await ui.pick([ui.file('original.txt', 'sent once')]);
    ui.click('send');
    await ui.failed();
    ui.draft('Intervening turn');
    ui.click('send');
    await ui.completed(2);
    ui.draft('Keep this draft');
    await ui.pick([ui.file('parked.txt', 'still parked')]);
    ui.click('edit-resend');
    const slow = ui.file('slow.txt', 'late bytes');
    let finishRead;
    ui.interceptOneRead(slow.name, () => new Promise(resolve => {
      finishRead = () => resolve(new TextEncoder().encode('late bytes').buffer);
    }));
    const finishedSelection = ui.pick([slow]);
    await ui.until(() => !!finishRead, 'the asynchronous file read to begin');
    ui.click('cancel-resend');
    finishRead();
    await finishedSelection;
    const regular = { names: ui.names(), text: ui.q('.rch-composer textarea').value };
    ui.click('edit-resend');
    const reopened = ui.names();
    ui.draft('Revised');
    ui.click('send');
    await ui.completed(3);
    return { regular, reopened, sent: ui.requests[2].prompt, restored: ui.names() };
  });
  assert.deepEqual(result.regular, { names: ['parked.txt'], text: 'Keep this draft' });
  assert.deepEqual(result.reopened, ['original.txt']);
  assert.equal(result.sent, 'Revised\n\nAttached file: original.txt\n\nsent once');
  assert.deepEqual(result.restored, ['parked.txt']);
});

browserTest('stopping an attachment-only turn retains its transcript and starts the next turn without those files', async ({ evaluate }) => {
  await setup(evaluate, 'pending');
  const result = await evaluate(async () => {
    const ui = window.recoveryUI;
    await ui.pick([ui.file('stopped.md', 'cancel this request')]);
    ui.click('send');
    await ui.until(() => ui.q('button[aria-label="Stop response"]'), 'Stop response');
    ui.click('send');
    await ui.until(() => ui.q('.rch-stopped') && !ui.q('.rch-streaming'), 'the stopped transcript');
    const afterStop = { sentCount: ui.requests.length, names: ui.names(), tags: ui.q('.rch-file-tags').textContent.trim() };
    await ui.pick([ui.file('follow-up.txt', 'next request only')]);
    ui.click('send');
    await ui.completed(2);
    return { afterStop, prompts: ui.requests.map(request => request.prompt) };
  });
  assert.deepEqual(result.afterStop, { sentCount: 1, names: [], tags: 'stopped.md' });
  assert.deepEqual(result.prompts, [
    '\n\nAttached file: stopped.md\n\ncancel this request',
    '\n\nAttached file: follow-up.txt\n\nnext request only'
  ]);
});
