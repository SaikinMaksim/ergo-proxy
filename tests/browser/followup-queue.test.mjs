import assert from 'node:assert/strict';
import {test} from 'node:test';
import {openTab, until} from './review-workflow-window.mjs';

const box = '.rch-composer textarea';
const action = name => '[data-queue-action="' + name + '"]';
const row = state => '.rch-queue-item[data-state="' + state + '"]';

async function setup(t) {
  let stream, runId;
  const requests = [];
  const page = await openTab(t,{width:390,api:async(path,req,win) => {
    if (path === '/api/chat') {
      runId = req.headers.get('X-Ergo-Proxy-Run');
      assert.match(runId,/^[0-9a-f-]{36}$/i);
      assert.ok(!Object.hasOwn(await req.json(),'runId'));
      return new win.Response(new ReadableStream({start(controller) {stream = controller;}}));
    }
    if (path === '/api/chat/queue') {
      const body = req.method === 'GET' ? Object.fromEntries(new URL(req.url).searchParams) : await req.json();
      return new Promise(resolve => requests.push({method:req.method, body, answer(state, status = 200) {
        resolve(win.Response.json({id:body.id,state}, {status}));
      }}));
    }
  }});
  const {type,click,q,w} = page;
  type(box,'Initial turn');
  click('[data-action="send"]');
  await until(() => !!stream,'initial stream');
  async function enqueue(text) {
    type(box,text);
    await until(() => q('[data-action="queue"]')?.disabled === false,'queue action');
    const previous = requests.length;
    click('[data-action="queue"]');
    await until(() => requests.length > previous,'queue submission');
    const post = requests.at(-1);
    assert.equal(post.method,'POST');
    assert.equal(post.body.runId,runId);
    return post;
  }
  async function attach(name,text) {
    const picker = q('.rch-file-input');
    const transfer = new w.DataTransfer();
    transfer.items.add(new w.File([text],name,{type:'text/plain'}));
    picker.files = transfer.files;
    picker.dispatchEvent(new w.Event('change',{bubbles:true}));
    await until(() => q('.rch-attachments').textContent.includes(name), 'attached ' + name);
  }
  const emit = event => stream.enqueue(new TextEncoder().encode(JSON.stringify(event)+'\n'));
  const end = () => {emit({type:'done'});stream.close();};
  return {...page,requests,enqueue,attach,emit,end,disconnect:() => stream.error(new Error('Stream disconnected'))};
}

test('queues on acknowledgement and appends a recalled follow-up to the latest draft with both files',async t => {
  const {q,click,type,enqueue,attach,requests,end} = await setup(t);
  await attach('queued.txt','one');
  const post = await enqueue('Earlier follow-up');
  assert.ok(post.body.prompt.includes('Attached file: queued.txt\n\none'));
  assert.equal(q(row('queued')), null);
  assert.ok(q(row('submitting')));
  type(box,'New draft');
  await attach('current.txt','two');
  post.answer('queued');
  await until(() => q(row('queued')),'pending acknowledgement');
  assert.equal(q(box).value,'New draft');
  click(action('recall'));
  click(action('keep'));
  assert.equal(requests.length,1);
  click(action('recall'));
  click(action('append'));
  await until(() => requests.length === 2,'recall request');
  assert.equal(requests[1].method,'DELETE');
  assert.equal(q(box).value,'New draft');
  type(box,'Typed during recall');
  click('[data-view="review"]');
  requests[1].answer('recalled');
  await until(() => !q('.rch-composer'),'Changes');
  click('[data-view="chat"]');
  await until(() => q(box)?.value === 'Typed during recall\n\nEarlier follow-up','restored draft');
  assert.match(q('.rch-attachments').textContent,/current.txt.*queued.txt/);
  assert.equal(q('.rch-queue-item'),null);
  end();
});

test('consumption wins a recall race and begins a distinct user and assistant turn',async t => {
  const {q,click,type,enqueue,attach,requests,emit,end} = await setup(t);
  emit({type:'text',text:'First answer'});
  await attach('remember.txt','contents');
  const post = await enqueue('Queued question');
  post.answer('queued');
  await until(() => q(row('queued')),'queued');
  click(action('recall'));
  await until(() => requests.length === 2,'recall request');
  type(box,'Independent draft');
  emit({type:'queue_consumed',id:post.body.id});
  emit({type:'text',text:'Second answer'});
  requests[1].answer('consumed',409);
  end();
  await until(() => q('.rch-messages')?.textContent.includes('Second answer'),'follow-up transcript');
  assert.equal(q(box).value,'Independent draft');
  assert.equal(q('.rch-queue-item'),null);
  assert.equal(q('.rch-messages').querySelectorAll('article').length,4);
  assert.match(q('.rch-messages').textContent,/First answer.*Queued question.*remember.txt.*Second answer/s);
});

test('text typed after taking back into an empty composer is kept alongside the recalled copy',async t => {
  const {q,click,type,enqueue,requests,end} = await setup(t);
  const post = await enqueue('Earlier instructions');
  post.answer('queued');
  await until(() => q(row('queued')),'pending follow-up');
  click(action('recall'));
  await until(() => requests.length === 2,'recall request');
  type(box,'Newer instructions');
  requests[1].answer('recalled');
  await until(() => q(row('recalled')),'server confirmation');
  assert.equal(q(box).value,'Newer instructions');
  assert.equal(q(action('restore')).textContent,'Append to draft');
  click(action('restore'));
  assert.equal(q(box).value,'Newer instructions\n\nEarlier instructions');
  end();
});

test('a closed run leaves a recoverable unsent follow-up beside newer text',async t => {
  const {q,click,type,enqueue,emit,end} = await setup(t);
  const post = await enqueue('Recover locally');
  emit({type:'queue_closed',id:post.body.id});
  end();
  await until(() => q(row('closed')),'server closing the queue');
  // An older HTTP acknowledgement cannot revive the closed row.
  post.answer('queued');
  type(box,'Newer text');
  click(action('restore'));
  assert.equal(q(box).value,'Newer text\n\nRecover locally');
  assert.equal(q('.rch-queue-item'),null);
});

test('ambiguous delivery never offers recall and preserves the follow-up until the bridge confirms consumption',async t => {
  const {q,click,type,enqueue,requests,disconnect} = await setup(t);
  const post = await enqueue('Receipt lost');
  type(box,'Notes from later');
  post.answer('unknown',503);
  await until(() => requests.length === 2,'status lookup after lost receipt');
  requests[1].answer('unknown',404);
  await until(() => q(row('unknown')),'unknown state');
  assert.equal(q(action('recall')),null);
  click(action('copy'));
  assert.equal(q(box).value,'Notes from later\n\nReceipt lost');
  assert.ok(q(row('unknown')));
  type(box,'Fresh notes');
  disconnect();
  await until(() => requests.length === 3,'reconcile disconnected run');
  requests[2].answer('consumed');
  await until(() => q('.rch-messages')?.textContent.includes('Receipt lost'),'confirmed delivery in transcript');
  assert.equal(q('.rch-queue-item'),null);
  assert.equal(q(box).value,'Fresh notes');
});
