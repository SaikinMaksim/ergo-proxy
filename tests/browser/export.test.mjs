import assert from 'node:assert/strict';
import { browserTest } from './ergo-proxy-browser.mjs';

async function exportSession({ evaluate, download }) {
  const { filename, bytes } = await download(() => evaluate(() => {
    document.querySelector('#session-menu').click();
    document.querySelector('#export').click();
  }));
  const json = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  return { filename, session: JSON.parse(json) };
}

async function renameSession(evaluate, title) {
  await evaluate(value => {
    document.querySelector('#session-menu').click();
    document.querySelector('#rename').click();
    document.querySelector('#session-title').value = value;
    document.querySelector('#rename-form').requestSubmit();
  }, title);
}

browserTest('JSON export round-trips the submitted transcript and original attachment text', async browser => {
  const { evaluate } = browser;
  const name = 'данные & notes.json';
  const content = '{\r\n  "текст": "<em>🍋</em> & \\"чай\\""\r\n}\r\n';
  const prompt = 'Проверь JSON 🍋\nKeep "quotes", tabs\tand <tags>.';

  await evaluate(async (name, content, prompt) => {
    const picker = document.querySelector('input[type=file]');
    const transfer = new DataTransfer();
    transfer.items.add(new File([content], name, { type: 'application/json' }));
    picker.files = transfer.files;
    picker.dispatchEvent(new Event('change', { bubbles: true }));

    // Choosing a file schedules an asynchronous read before the composer can send it.
    const deadline = Date.now() + 5000;
    while (!document.querySelector('.rch-attachment')) {
      if (Date.now() >= deadline) throw new Error('Attachment did not appear in composer');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const composer = document.querySelector('.rch-composer textarea');
    composer.value = prompt;
    composer.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector('button[aria-label="Send message"]').click();
  }, name, content, prompt);

  await evaluate(async () => {
    const deadline = Date.now() + 5000;
    while (!document.querySelector('.rch-assistant-body') || !document.querySelector('button[aria-label="Send message"]')) {
      if (Date.now() >= deadline) throw new Error('Assistant turn did not finish');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  });

  const title = 'Проверка / QA: 第2次';
  await renameSession(evaluate, title);
  const { filename, session } = await exportSession(browser);
  assert.equal(filename.normalize('NFC'), 'Проверка-QA-第2次.json');
  assert.equal(session.title, title);
  assert.deepEqual(session.messages.map(message => message.role), ['user', 'assistant']);
  const [user, assistant] = session.messages;
  assert.equal(user.text, prompt);
  assert.deepEqual(user.attachments, [{ name, text: content, size: Buffer.byteLength(content) }]);
  assert.equal(assistant.inProgress, false);
  assert.ok(!assistant.error, assistant.error);
  assert.equal(assistant.text, 'Fixture response.');
});

browserTest('exporting a new session excludes another session and the unsent draft', async browser => {
  const { evaluate } = browser;
  await renameSession(evaluate, 'Other session with private notes');
  const ids = await evaluate(() => {
    const currentId = () => document.querySelector('.sess[aria-current="page"]').dataset.open;
    const previous = currentId();
    document.querySelector('#new').click();
    const composer = document.querySelector('.rch-composer textarea');
    composer.value = 'Unsent draft, belonging only to this browser';
    composer.dispatchEvent(new Event('input', { bubbles: true }));
    return { previous, active: currentId() };
  });
  assert.notEqual(ids.active, ids.previous);
  const title = 'A'.repeat(100);
  await renameSession(evaluate, title);
  const { filename, session } = await exportSession(browser);
  assert.equal(filename, 'A'.repeat(80) + '.json');
  assert.equal(session.title, title);
  assert.equal(session.id, ids.active);
  assert.deepEqual(session.messages, []);
  const contents = JSON.stringify(session);
  assert.ok(!contents.includes(ids.previous));
  assert.ok(!contents.includes('Other session with private notes'));
  assert.ok(!contents.includes('Unsent draft, belonging only to this browser'));
});
