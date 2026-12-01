import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

const origin = 'https://ergo-proxy.test';
const resources = new URL('../../public/', import.meta.url);
const mime = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml' };

function json(value) {
  return {status: 200, contentType: 'application/json', body: JSON.stringify(value)};
}

// Both engines load the real page and modules. Only the server responses are fixtures.
async function route(url, method) {
  const { pathname, origin: target } = new URL(url);
  if (target !== origin) throw new Error('Unexpected origin ' + target);
  if (method === 'POST' && pathname === '/api/chat') {
    const events = [
      {type: 'session', id: 'ad56d248-31d1-4234-905f-537c74a19dba'},
      {type: 'text', text: 'Fixture response.'},
      {type: 'done'}
    ];
    return {status: 200, contentType: 'application/x-ndjson', body: events.map(row => JSON.stringify(row)).join('\n') + '\n'};
  }
  if (method === 'GET') {
    if (pathname === '/api/status') return json({workspace: 'test-repo', branch: 'main', available: true});
    if (pathname === '/api/changes') return json({repository: true, files: [], total: 0, truncated: false});
    if (pathname === '/api/workspaces') return json({workspaces: [{id: 'default', name: 'test-repo'}]});
    const name = pathname === '/' ? 'index.html' : pathname.slice(1);
    if (/^[\w.-]+$/.test(name) && mime[extname(name)]) {
      return {status: 200, contentType: mime[extname(name)], body: await readFile(new URL(name, resources))};
    }
  }
  return {status: 404, contentType: 'text/plain', body: 'No fixture for ' + method + ' ' + pathname};
}

export function browserTest(title, run) {
  test(title, {timeout: 30_000}, async t => {
    const {openPage} = process.env.ERGO_PROXY_TEST_ENGINE === 'chromium'
      ? await import('./chromium-engine.mjs')
      : await import('./dom-engine.mjs');
    const page = await openPage(route);
    t.after(() => page.close());
    const deadline = Date.now() + 5000;
    while (!await page.evaluate(() => document.querySelector('#connect-top')?.textContent.includes('CLI connected') && !!document.querySelector('.rch-file-input'))) {
      if (Date.now() > deadline) throw new Error('Ergo Proxy did not initialize');
      await delay(20);
    }
    await run(page);
  });
}
