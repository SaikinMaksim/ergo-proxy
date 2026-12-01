import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHandler } from '../../server.mjs';
import { launchChromium } from './chromium-engine.mjs';

// Exercise the shipped HTML, CSS, modules, HTTP bridge and CLI protocol over
// loopback. Only Claude itself is replaced, using the existing offline fixture.
const fakeCli = fileURLToPath(new URL('../fixtures/mock-claude.cjs', import.meta.url));
const reviewFile = 'review.txt';
const input = '.rch-composer textarea';
const changesTab = '[data-view="review"]';
const line = n => `[aria-label="Review new line ${n} of ${reviewFile}"]`;

async function openWorkspace(t, browser, options = {}) {
  const workspace = await mkdtemp(join(tmpdir(), 'ergo-chromium-'));
  let context, server;
  t.after(async () => {
    try { await context?.close(); }
    finally {
      try {
        if (server?.listening) {
          const closed = once(server, 'close');
          server.close();
          server.closeAllConnections();
          await closed;
        }
      } finally { await rm(workspace, { recursive: true, force: true }); }
    }
  });
  execFileSync('git', ['init', '--quiet'], { cwd: workspace });
  await writeFile(join(workspace, '.git/info/exclude'), '.fixture-*\n');
  await writeFile(join(workspace, reviewFile), Array.from({ length: 90 }, (_, i) => `Entry ${i + 1}\n`).join(''));
  const handler = await createHandler({HOST: '127.0.0.1', WORKSPACE_DIR: workspace,
    CLAUDE_CONFIG_DIR: join(workspace, '.git/claude-config'), CLAUDE_BIN: fakeCli});
  server = createServer(handler);
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  context = await browser.newContext({acceptDownloads: true, ...options});
  context.setDefaultTimeout(7500);
  async function newTab() {
    const page = await context.newPage();
    await page.goto(url);
    await page.locator('#connect-top').filter({ hasText: 'CLI connected' }).waitFor({state: 'attached'});
    return page;
  }
  return {newTab, workspace};
}

async function closeTab(page) {
  await Promise.all([page.waitForEvent('close'), page.close({runBeforeUnload: true})]);
}

describe('Chromium with the live bridge and fixture CLI', () => {
  let browser;
  before(async () => { browser = await launchChromium(); });
  after(async () => { await browser?.close(); });

  it('closing the idle tab last preserves a newer session and line note across actual browser pages', async t => {
    const {newTab} = await openWorkspace(t, browser);
    const idle = await newTab();
    const author = await newTab();
    await author.locator('#new').click();
    await author.locator('#session-menu').click();
    await author.locator('#rename').click();
    await author.locator('#session-title').fill('Review from another tab');
    await author.getByRole('button', {name: 'Save title'}).click();
    await author.locator(changesTab).click();
    await author.locator(line(42)).click();
    await author.locator('.rv-note-input').fill('Preserve the review note.');
    await author.locator('.rv-note-done').click();
    await closeTab(author);
    await closeTab(idle);

    const reopened = await newTab();
    await reopened.locator('#rail .sess').filter({hasText: 'Review from another tab'}).click();
    await reopened.locator(changesTab).click();
    await reopened.locator('.rv-note-text').filter({hasText: 'Preserve the review note.'}).waitFor();
    assert.equal(await reopened.locator('.rv-file-select').inputValue(), reviewFile);
    assert.match(await reopened.locator(line(42)).getAttribute('class'), /has-note/);
  });

  it('a 390px approval preserves reading focus, sends one decision and returns to the same diff line and offset', async t => {
    const {newTab} = await openWorkspace(t, browser, {viewport: {width: 390, height: 844}, isMobile: true, hasTouch: true});
    const page = await newTab();
    assert.equal(await page.evaluate(() => innerWidth), 390);
    assert.equal(await page.locator('#rail').isVisible(), false);
    // Hold only the outbound HTTP request so the approval arrives while reading.
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route('**/api/chat', async route => { await gate; await route.continue(); }, {times: 1});
    const anchor = page.locator(line(43));
    try {
      await page.locator(input).fill('request permission');
      await page.locator('[aria-label="Send message"]').tap();
      await page.locator(changesTab).tap();
      // Changes briefly shows cached lines with a disabled Refresh button.
      // Its completed fetch replaces every gutter, including the cached target.
      await page.waitForFunction(selector => {
        const review = document.querySelector('.rv-review-page');
        const target = review?.querySelector(selector);
        if (!target || !review.querySelector('.rv-refresh:enabled')) return false;
        target.scrollIntoView({block: 'center', behavior: 'instant'});
        target.focus({preventScroll: true});
        return document.activeElement === target && review.scrollTop > 0;
      }, line(43));
    } finally { release(); }
    const request = page.getByRole('button', {name: 'Review request'});
    await request.waitFor();
    assert.equal(await anchor.evaluate(el => el === document.activeElement), true);
    const offset = await page.locator('.rv-review-page').evaluate(el => el.scrollTop);
    assert.ok(offset > 0, 'the reader scrolled to reach line 43');
    const id = await request.getAttribute('data-request-id');
    assert.ok(id);
    await request.tap();
    const card = page.locator(`.rch-permission[data-request-id="${id}"]`);
    assert.equal(await card.evaluate(el => el === document.activeElement), true);
    const posts = [];
    page.on('request', req => {
      if (new URL(req.url()).pathname === '/api/permission' && req.method() === 'POST') posts.push(req.postDataJSON());
    });
    const allow = card.locator('[data-permission="allow"]');
    await allow.tap();
    await card.locator('.rch-decision').filter({hasText: 'Allowed once'}).waitFor();
    assert.deepEqual(posts, [{id, allow: true}]);
    assert.equal(await request.isVisible(), false);
    await card.locator('[data-action="back-to-changes"]').press('Enter');
    await page.waitForFunction(selector => document.activeElement.matches(selector) &&
      !!document.querySelector('.rv-review-page .rv-refresh:enabled'), line(43));
    assert.equal(await page.locator('.rv-file-select').inputValue(), reviewFile);
    assert.equal(await page.locator('.rv-review-page').evaluate(el => el.scrollTop), offset);
  });

  it('recalls a queued follow-up before consumption and sends the edited instruction once to the resumed process', async t => {
    const {newTab, workspace} = await openWorkspace(t, browser);
    const page = await newTab();
    const draft = page.locator(input);
    await draft.fill('request permission');
    await page.getByRole('button', {name: 'Send message', exact: true}).click();
    const allow = page.locator('.rch-permission [data-permission="allow"]');
    await allow.waitFor();
    await draft.fill('Check the original instruction');
    await page.getByRole('button', {name: 'Queue follow-up', exact: true}).click();
    const recall = page.getByRole('button', {name: 'Take back', exact: true});
    await recall.click();
    await page.waitForFunction(selector => document.querySelector(selector).value === 'Check the original instruction', input);
    const updated = 'Check only the edited instruction';
    await draft.fill(updated);
    await page.getByRole('button', {name: 'Queue follow-up', exact: true}).click();
    await recall.waitFor();
    await draft.fill('Keep this later draft');
    await allow.click();
    await page.locator('.rch-assistant-body').filter({hasText: 'Hello world.'}).waitFor();
    await page.getByRole('button', {name: 'Send message', exact: true}).waitFor();
    const invocation = JSON.parse(await readFile(join(workspace, '.fixture-invocation'), 'utf8'));
    assert.ok(invocation.argv.includes('--resume'));
    assert.equal(invocation.prompt, updated);
    assert.equal(await draft.inputValue(), 'Keep this later draft');
    assert.equal(await page.locator('.rch-user-bubble').filter({hasText: updated}).count(), 1);
    assert.doesNotMatch(await page.locator('.rch-messages').innerText(), /Check the original instruction/);
  });
});
