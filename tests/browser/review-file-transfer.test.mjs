import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { changes } from '../../git-changes.mjs';
import { browserTest } from './ergo-proxy-browser.mjs';

const added = { path: 'docs/новый.txt', side: 'new', line: 2, source: '<ready> 🍋', note: 'Keep this example.' };
const deleted = { path: 'docs/старый.txt', side: 'old', line: 1, source: 'old & removed', note: 'Why remove the fallback?' };

async function collectChanges() {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'gui-file-review-')));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'core.hooksPath=' + join(dir, 'unused-hooks'), '-c', 'commit.gpgsign=false', ...args], { cwd: dir });
  try {
    git('init', '--quiet');
    await mkdir(join(dir, 'docs'));
    await writeFile(join(dir, deleted.path), deleted.source);
    git('add', '--', deleted.path);
    git('commit', '--quiet', '-m', 'Baseline');
    await rm(join(dir, deleted.path));
    await writeFile(join(dir, added.path), 'first\n' + added.source);
    return await changes(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function waitFor(page, condition, label, ...args) {
  const deadline = Date.now() + 5000;
  while (!await page.evaluate(condition, ...args)) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for ' + label);
    await delay(15);
  }
}

async function setChanges(page, files) {
  await page.evaluate(files => {
    const original = window.fetch.bind(window);
    window.fetch = (url, init) => {
      if (new URL(url, location.href).pathname === '/api/changes') return Promise.resolve(Response.json(files));
      return original(url, init);
    };
  }, files);
}

async function openReview(page) {
  await page.evaluate(() => document.querySelector('[data-view=review]').click());
  await waitFor(page, () => !!document.querySelector('.rv-file-select') && !document.querySelector('.rv-refresh').disabled, 'working tree');
}

async function annotate(page, note) {
  await page.evaluate(path => {
    const select = document.querySelector('.rv-file-select');
    select.value = path;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }, note.path);
  const label = `Review ${note.side} line ${note.line} of ${note.path}`;
  await waitFor(page, label => [...document.querySelectorAll('.rv-annotate')].some(b => b.getAttribute('aria-label') === label)
    && !document.querySelector('.rv-refresh').disabled, 'line in ' + note.path, label);
  return page.evaluate((label, note) => {
    const button = [...document.querySelectorAll('.rv-annotate')].find(b => b.getAttribute('aria-label') === label);
    const eof = button.parentElement.querySelector('.rv-eof-note')?.textContent;
    button.click();
    const field = document.querySelector('.rv-note-input');
    field.value = note;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('.rv-note-done').click();
    return eof;
  }, label, note.note);
}

async function transfer(page) {
  await page.evaluate(() => document.querySelector('.rv-notes-send').click());
  await waitFor(page, () => !!document.querySelector('.rch-composer textarea'), 'review transfer to composer');
  return page.evaluate(() => document.querySelector('.rch-composer textarea').value);
}

browserTest('review on added and deleted EOF lines reaches the submitted message and JSON export with its attachment', async page => {
  await setChanges(page, await collectChanges());
  const draft = 'Follow up on both files.';
  const reference = { name: 'контекст.md', text: 'case №3\r\n& final\n' };
  await page.evaluate((draft, file) => {
    const field = document.querySelector('.rch-composer textarea');
    field.value = draft;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    const picker = document.querySelector('.rch-file-input');
    const selection = new DataTransfer();
    selection.items.add(new File([file.text], file.name, { type: 'text/markdown' }));
    picker.files = selection.files;
    picker.dispatchEvent(new Event('change', { bubbles: true }));
  }, draft, reference);
  await waitFor(page, name => document.querySelector('.rch-attachment')?.textContent.includes(name), 'draft attachment', reference.name);
  await openReview(page);
  for (const note of [added, deleted]) assert.equal(await annotate(page, note), '\\ No newline at end of file');

  const expected = [draft, 'Review notes', `${added.path} · After line 2\n    ${added.source}\n${added.note}`,
    `${deleted.path} · Before line 1\n    ${deleted.source}\n${deleted.note}`].join('\n\n');
  assert.equal(await transfer(page), expected);
  await page.evaluate(() => document.querySelector('[aria-label="Send message"]').click());
  await waitFor(page, () => document.querySelector('.rch-assistant-body')?.textContent.includes('Fixture response.') &&
    !!document.querySelector('[aria-label="Send message"]'), 'completed reviewed turn');
  const { bytes } = await page.download(() => page.evaluate(() => {
    document.querySelector('#session-menu').click();
    document.querySelector('#export').click();
  }));
  const session = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  assert.deepEqual(session.messages.map(m => [m.role, m.text]), [['user', expected], ['assistant', 'Fixture response.']]);
  assert.deepEqual(session.messages[0].attachments, [{ ...reference, size: Buffer.byteLength(reference.text) }]);
});

browserTest('two sessions can annotate the same working-tree line and transfer only their own notes', async page => {
  await setChanges(page, await collectChanges());
  const sessionId = await page.evaluate(() => document.querySelector('.sess[aria-current=page]').dataset.open);
  await openReview(page);
  await annotate(page, added);
  await page.evaluate(() => document.querySelector('#new').click());
  await openReview(page);
  assert.equal(await page.evaluate(() => document.querySelector('.rv-notes').hidden), true);
  const secondNote = { ...added, note: 'Use the second session’s wording.' };
  await annotate(page, secondNote);
  const heading = `Review notes\n\n${added.path} · After line 2\n    ${added.source}\n`;
  assert.equal(await transfer(page), heading + secondNote.note);

  await page.evaluate(id => document.querySelector('.sess[data-open="' + id + '"]').click(), sessionId);
  assert.equal(await page.evaluate(() => document.querySelector('.rch-composer textarea').value), '');
  await openReview(page);
  assert.equal(await transfer(page), heading + added.note);
});

async function checkCopiedPatch(page, bytes, allowUnavailable) {
  const name = 'notes.txt';
  const root = await realpath(await mkdtemp(join(tmpdir(), 'gui-patch-replay-')));
  const source = join(root, 'source');
  const target = join(root, 'target');
  try {
    for (const dir of [source, target]) {
      await mkdir(dir);
      execFileSync('git', ['init', '--quiet'], { cwd: dir });
    }
    await writeFile(join(source, name), bytes);
    await setChanges(page, await changes(source));
    await openReview(page);
    const state = await page.evaluate(async () => {
      const card = document.querySelector('.rv-diff');
      const copy = [...card.querySelectorAll('button')].find(button => {
        const label = button.getAttribute('aria-label') || button.textContent.trim();
        return /copy (?:patch|excerpt)/i.test(label) && !button.disabled && button.getAttribute('aria-disabled') !== 'true' && !button.closest('[hidden]');
      });
      if (!copy) return { enabled: false, display: card.innerText };
      // Capture the text at the Clipboard API boundary without touching the OS clipboard.
      let captured;
      const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        async writeText(text) { captured = text; }
      } });
      try {
        copy.click();
        const deadline = Date.now() + 5000;
        while (card.querySelector('.rv-copy-status')?.textContent !== 'Copied') {
          if (Date.now() > deadline) throw new Error('Review did not confirm the copy');
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        return { enabled: true, copied: captured };
      } finally {
        if (previous) Object.defineProperty(navigator, 'clipboard', previous);
        else delete navigator.clipboard;
      }
    });
    if (!state.enabled) {
      assert.ok(allowUnavailable, 'valid UTF-8 must offer a Copy patch action');
      assert.match(state.display, /encoding|binary|utf[- ]?8/i, 'explain why this patch cannot be copied');
      return;
    }
    assert.equal(typeof state.copied, 'string', 'Copy patch must write clipboard text');
    execFileSync('git', ['apply', '--binary', '--whitespace=nowarn', '-'], { cwd: target, input: Buffer.from(state.copied, 'utf8') });
    assert.deepEqual(await readFile(join(target, name)), bytes, 'applying the actual clipboard patch must recreate the original bytes');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

browserTest('a Latin-1 untracked file offers a byte-exact clipboard patch or a visible encoding reason', async page => {
  const bytes = await readFile(new URL('../fixtures/git-latin1.txt', import.meta.url));
  assert.throws(() => new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  await checkCopiedPatch(page, bytes, true);
});

browserTest('a literal UTF-8 U+FFFD remains copyable and git apply replays its exact bytes', async page => {
  const bytes = Buffer.from('one intentional replacement character: \uFFFD\n');
  await checkCopiedPatch(page, bytes, false);
});
