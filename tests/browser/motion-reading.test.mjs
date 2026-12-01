import assert from 'node:assert/strict';
import test from 'node:test';
import {openTab, sharedStorage, until} from './review-workflow-window.mjs';

const composer = '.rch-composer textarea';
const send = '[data-action="send"]';

async function runningPage(t) {
  const storage = sharedStorage();
  storage.setItem('relay-workspace-v1', JSON.stringify({
    activeId:'worker',
    sessions:[
      {id:'worker',title:'Worker',messages:[{role:'assistant',text:'Previous command',tools:[
        {id:'shell',name:'Bash',input:{command:'npm test'},output:'Output to keep selected.',initiallyCollapsed:true}
      ]}]},
      {id:'other',title:'Reader',messages:[{role:'user',text:'An independent conversation.'}]}
    ]
  }));
  let controller, signal, chatCalls = 0;
  const page = await openTab(t,{storage,api:async(path,req,w)=>{
    if (path === '/api/chat') {
      chatCalls++;
      signal = req.signal;
      return new w.Response(new ReadableStream({start(c) {
        controller = c;
        signal.addEventListener('abort',()=>c.error(new Error('Stream stopped.')),{once:true});
      }}));
    }
  }});
  page.type(composer,'Continue the work');
  page.click(send);
  await until(()=>controller && page.q(send).getAttribute('aria-label')==='Stop response','start of turn');
  return {...page,
    emit:event=>controller.enqueue(new TextEncoder().encode(JSON.stringify(event)+'\n')),
    finish(){controller.enqueue(new TextEncoder().encode('{"type":"done"}\n'));controller.close();},
    disconnect(){controller.error(new Error('Lost connection to bridge.'));},
    get stopped(){return signal.aborted;},
    get chatCalls(){return chatCalls;}
  };
}

// Happy DOM does not perform layout. Use a deterministic text-dependent transcript
// height and browser-style scroll clamping on each newly mounted scroller.
function scrollGeometry(w) {
  const div = w.HTMLDivElement.prototype;
  const parent = Object.getPrototypeOf(div);
  const offsets = new WeakMap();
  const isTranscript = element=>element.classList.contains('rch-scroll');
  Object.defineProperties(div,{
    clientHeight:{configurable:true,get() {
      return isTranscript(this) ? 320 : Reflect.get(parent,'clientHeight',this);
    }},
    scrollHeight:{configurable:true,get() {
      return isTranscript(this) ? 800 + (this.querySelector('.rch-messages')?.textContent.length || 0) :
        Reflect.get(parent,'scrollHeight',this);
    }},
    scrollTop:{configurable:true,get() {
      return isTranscript(this) ? offsets.get(this) || 0 : Reflect.get(parent,'scrollTop',this);
    },set(value) {
      if (isTranscript(this)) offsets.set(this,Math.max(0,Math.min(value,this.scrollHeight-this.clientHeight)));
      else Reflect.set(parent,'scrollTop',value,this);
    }}
  });
}

test('small scrolls pause following through stream completion and switching sessions',async t=>{
  const page = await runningPage(t);
  const {q,w,d,click,emit} = page;
  scrollGeometry(w);
  const scroll = ()=>q('.rch-scroll');
  const end = ()=>scroll().scrollHeight-scroll().clientHeight;
  const olderTool = q('.rch-operation');
  olderTool.open=true;
  await until(()=>olderTool.querySelector('[aria-label="Tool output"] code')?.firstChild,'opened historical command output');
  const output = olderTool.querySelector('[aria-label="Tool output"] code').firstChild;
  const selection = w.getSelection();
  const range = d.createRange();
  range.setStart(output,0); range.setEnd(output,6); selection.addRange(range);

  click('[data-action="latest"]');
  assert.equal(scroll().scrollTop,end());
  emit({type:'text',text:'A first stream chunk. '});
  await until(()=>q('.rch-messages').textContent.includes('A first stream chunk.'),'automatic following');
  assert.equal(scroll().scrollTop,end());

  const offset = end()-24;
  scroll().scrollTop = offset;
  scroll().dispatchEvent(new w.Event('scroll'));
  assert.equal(q('[data-action="latest"]').hidden,false);
  emit({type:'text',text:'Further text after scrolling.'});
  await until(()=>q('.rch-messages').textContent.includes('Further text after scrolling.'),'paused streaming view');
  assert.equal(scroll().scrollTop,offset);
  assert.equal(selection.toString(),'Output');
  assert.equal(selection.getRangeAt(0).startContainer,output);

  click('#rail [data-open="other"]');
  assert.match(q('.rch-messages').textContent,/An independent conversation/);
  emit({type:'text',text:' Background update.'});
  click('#rail [data-open="worker"]');
  await until(()=>q('.rch-messages').textContent.includes('Background update.'),'restored live session');
  assert.equal(scroll().scrollTop,offset);
  assert.equal(q('.rch-operation').open,true);
  const restored = q('.rch-operation [aria-label="Tool output"] code').firstChild;
  const restoredRange = d.createRange();
  restoredRange.setStart(restored,0); restoredRange.setEnd(restored,6);
  selection.removeAllRanges(); selection.addRange(restoredRange);
  page.finish();
  await until(()=>q(send).getAttribute('aria-label')==='Send message','turn completion');
  assert.equal(scroll().scrollTop,offset);
  assert.equal(selection.toString(),'Output');
  assert.equal(selection.getRangeAt(0).startContainer,restored);
  click('#rail [data-open="other"]');
  click('#rail [data-open="worker"]');
  assert.equal(scroll().scrollTop,offset);
  click('[data-action="latest"]');
  assert.equal(scroll().scrollTop,end());
  assert.equal(q('[data-action="latest"]').hidden,true);
});

test('each background approval is announced once inside the open modal without moving its typing focus',async t=>{
  const page = await runningPage(t);
  const {q,w,d,click,emit,type} = page;
  click('#rail [data-open="other"]');
  click('#settings');
  const input = q('#bridge-token');
  assert.equal(d.activeElement,input);
  const visibleStatus = q('#dialog [role="status"][aria-live="polite"]');
  assert.ok(visibleStatus,'live region belongs to the active modal');
  let spokenChanges = 0;
  const observer = new w.MutationObserver(()=>{ if (visibleStatus.textContent) spokenChanges++; });
  observer.observe(visibleStatus,{childList:true,subtree:true,characterData:true});
  t.after(()=>observer.disconnect());
  const request = id=>emit({type:'permission',id,name:'Bash',detail:'{"command":"npm test"}'});
  const closeRequest = id=>emit({type:'permission_closed',id,reason:'Expired'});

  request('first');
  await until(()=>spokenChanges===1,'first announcement');
  assert.match(visibleStatus.textContent,/Bash needs approval · Worker/);
  assert.equal(q('#approval-announcement').textContent,'');
  assert.equal(d.activeElement,input);
  type('#bridge-token','unsent token');
  emit({type:'text',text:'Updating the background transcript.'});
  closeRequest('first');
  await until(()=>q('#approval-notice').hidden,'previous approval closed');
  request('second');
  await until(()=>q('#review-request').dataset.requestId==='second' && spokenChanges===2,'second identical-looking request');
  assert.equal(d.activeElement,input);
  assert.equal(input.value,'unsent token');
  type('#bridge-token','still typing');
  page.finish();
  await until(()=>q('#approval-notice').hidden,'completed background turn');
  assert.equal(spokenChanges,2);
  assert.equal(input.value,'still typing');
  assert.equal(d.activeElement,input);
  click('#close-dialog');
  assert.equal(q('#dialog').open,false);
});

test('Stop works before any output and rechecking the bridge leaves the transcript intact',async t=>{
  const page = await runningPage(t);
  const {q,click,d,w} = page;
  const history=()=>[...d.querySelectorAll('.rch-msg')].map(message=>message.textContent);
  const before=history();
  assert.equal(q(send).disabled,false);
  // Re-evaluate the controls after six minutes on the browser wall clock.
  const now=w.Date.now.bind(w.Date);
  t.mock.method(w.Date,'now',()=>now()+6*60*1000);
  click('#rail [data-open="other"]');
  click('#rail [data-open="worker"]');
  assert.equal(q(send).getAttribute('aria-label'),'Stop response');
  assert.equal(q(send).disabled,false);
  click('#settings');
  q('#connect-form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
  await until(()=>!q('#dialog').open,'successful status recheck');
  assert.deepEqual(history(),before);
  assert.equal(page.chatCalls,1);
  click(send);
  await until(()=>page.stopped && q(send).getAttribute('aria-label')==='Send message','silent run stopped');
  assert.match(q('.rch-messages').textContent,/Stopped/i);
  assert.equal(history().length,before.length);
});

test('checking the connection after an interrupted stream preserves its partial reply and draft',async t=>{
  const page=await runningPage(t);
  const {q,click,type,w,d}=page;
  page.emit({type:'text',text:'Partial output from the CLI.'});
  await until(()=>q('.rch-messages').textContent.includes('Partial output from the CLI.'),'partial reply');
  type(composer,'My next question');
  page.disconnect();
  await until(()=>q(send).getAttribute('aria-label')==='Send message','disconnected stream');
  const before=[...d.querySelectorAll('.rch-msg')].map(message=>message.textContent);
  assert.match(before.at(-1),/Partial output from the CLI/);
  click('#settings');
  q('#connect-form').dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
  await until(()=>!q('#dialog').open,'bridge status check');
  assert.deepEqual([...d.querySelectorAll('.rch-msg')].map(message=>message.textContent),before);
  assert.equal(q(composer).value,'My next question');
  assert.equal(page.chatCalls,1);
});
