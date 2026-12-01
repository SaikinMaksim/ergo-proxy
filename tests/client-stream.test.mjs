import assert from 'node:assert/strict';
import test from 'node:test';
import { readEvents } from '../public/chat.js';

test('browser stream decoding preserves split UTF-8 characters, JSON records and a final line without a newline', async () => {
  const events = [
    {type:'text',text:'Привет 🌱'},
    {type:'tool',name:'Read',detail:'file\nname'},
    {type:'done'}
  ];
  const encoded = new TextEncoder().encode(events.map(event => JSON.stringify(event)).join('\r\n'));
  let offset = 0;
  const response = new Response(new ReadableStream({
    pull(controller) {
      if (offset === encoded.byteLength) return controller.close();
      controller.enqueue(encoded.slice(offset, ++offset));
    }
  }));
  const seen = [];
  await readEvents(response, event => seen.push(event));
  assert.deepEqual(seen, events);
});

test('browser stream decoding surfaces invalid JSON and failed HTTP responses', async () => {
  const seen = [];
  await assert.rejects(readEvents(new Response('{"type":"session"}\n{broken}'), e => seen.push(e)), /invalid/i);
  assert.deepEqual(seen, [{type:'session'}]);
  await assert.rejects(readEvents(new Response(null, {status:401}), () => {}), /401/);
});
