import test from 'node:test';
import assert from 'node:assert/strict';
import {openTab,until} from './review-workflow-window.mjs';

async function streamTab(t) {
  let stream;
  const tab = await openTab(t,{api:async(path,req,win)=>{
    if (path === '/api/chat') return new win.Response(new ReadableStream({start(controller){stream=controller;}}));
  }});
  tab.type('.rch-composer textarea','Render fixture');
  tab.click('[data-action="send"]');
  await until(()=>stream,'chat stream');
  const emit = event => stream.enqueue(new TextEncoder().encode(JSON.stringify(event)+'\n'));
  return {...tab,emit,done:()=>{emit({type:'done'});stream.close();}};
}

test('streamed Markdown retains completed blocks across split lines, an open fence, tools and completion', async t=>{
  const {q,emit,done}=await streamTab(t);
  const text = value=>emit({type:'text',text:value});
  text('## Earlier\r\n\r\nSafe **bold** and `literal`.\n');
  await until(()=>q('.rch-markdown strong'),'complete styled line');
  const first=q('.rch-markdown h3'), bold=q('.rch-markdown strong');
  text('\n- one\n- two\n\n``');
  text('`js\r\nconst payload = ');
  await until(()=>q('.rch-code-block pre code')?.textContent.includes('payload'),'live code');
  const pre=q('.rch-code-block pre');
  text('"<script>";\r\n');
  text('```\n\n| key | value |\n| --- | --- |\n');
  emit({type:'tool',name:'Write',id:'output',input:{file_path:'example.txt',content:'file output'}});
  text('1. result\n2. finished');
  done();
  await until(()=>!q('.rch-streaming'),'completion');
  assert.equal(q('.rch-markdown h3'),first);
  assert.equal(q('.rch-markdown strong'),bold);
  assert.equal(q('.rch-code-block pre'),pre);
  assert.equal(pre.textContent,'const payload = "<script>";');
  assert.equal(pre.querySelector('.rch-tok-keyword').textContent,'const');
  assert.equal(q('.rch-markdown script'),null);
  assert.deepEqual([...q('.rch-markdown ul').children].map(el=>el.textContent),['one','two']);
  const block=q('.rch-assistant-body');
  assert.deepEqual([...block.children].map(el=>el.classList.contains('rch-markdown')?'text':'tool'),['text','tool','text']);
  assert.equal(block.lastElementChild.querySelector('ol').lastElementChild.textContent,'finished');
});

test('collapsed operations materialize latest escaped contents on expansion and keep their nodes on text updates', async t=>{
  const {q,emit,done}=await streamTab(t);
  const content='<script>write literally</script>\n'.repeat(120);
  emit({type:'tool',id:'write',name:'Write',input:{file_path:'literal.txt',content}});
  emit({type:'tool',id:'edit',name:'Edit',input:{file_path:'long.js',old_string:'const a = 1;\n'.repeat(50),new_string:'const a = 2;\n'.repeat(50)}});
  await until(()=>q('[data-tool-key="1-1"]'),'closed edit');
  const write=q('[data-tool-key="1-0"]'), edit=q('[data-tool-key="1-1"]');
  const body=write.querySelector('.rch-operation-body');
  assert.equal(body.childElementCount,0);
  assert.equal(edit.querySelector('.rch-operation-body').childElementCount,0);
  assert.match(edit.querySelector('summary').textContent,/\+50/);
  emit({type:'tool_result',id:'write',isError:true,output:'failed <script>literally</script>'});
  await until(()=>write.querySelector('.rch-failed'),'failure summary');
  assert.equal(body.childElementCount,0);
  write.querySelector('summary').click();
  await until(()=>body.querySelector('pre'),'disclosure hydrated');
  const pre=body.querySelector('pre');
  assert.equal(pre.textContent,content);
  assert.equal(body.querySelector('[aria-label="Tool output"]').textContent,'failed <script>literally</script>');
  assert.equal(body.querySelector('script'),null);
  emit({type:'text',text:'More output.'});
  done();
  await until(()=>!q('.rch-streaming'),'completion');
  assert.equal(pre,body.querySelector('pre'));
  assert.ok(write.open);
  edit.querySelector('summary').click();
  await until(()=>edit.querySelector('.rch-file-row'),'edit preview hydrated');
  assert.equal(edit.querySelectorAll('.rch-file-row').length,60);
});
