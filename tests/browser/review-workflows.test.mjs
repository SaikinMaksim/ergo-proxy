import assert from 'node:assert/strict';
import {resolveObjectURL} from 'node:buffer';
import test from 'node:test';
import {openTab, sharedStorage, until} from './review-workflow-window.mjs';

test('closing a stale tab last preserves a newer session and its inline review note',async t=>{
  const storage=sharedStorage();
  const stale=await openTab(t,{storage});
  const author=await openTab(t,{storage});
  author.click('#new');
  author.click('#session-menu');
  author.click('#rename');
  const title=author.q('#session-title');
  title.value='Created in second tab';
  title.form.requestSubmit();

  author.click('[data-view="review"]');
  await until(()=>author.q('.rv-annotate'),'annotatable diff');
  author.click('.rv-annotate');
  author.type('.rv-note-input','Keep this note across tabs.');
  author.click('.rv-note-done');
  await author.close();
  await stale.close();

  const reopened=await openTab(t,{storage});
  const session=[...reopened.d.querySelectorAll('#rail [data-open]')].find(el=>el.textContent.includes('Created in second tab'));
  assert.ok(session,'newly created session remains in sidebar');
  session.click();
  reopened.click('[data-view="review"]');
  await until(()=>reopened.q('.rv-note-text'),'reopened note');
  assert.equal(reopened.q('.rv-note-text').textContent,'Keep this note across tabs.');
});

test('a mobile approval arriving during review preserves focus and opens its exact Bash command',async t=>{
  let controller, posted;
  const emit=event=>controller.enqueue(new TextEncoder().encode(JSON.stringify(event)+'\n'));
  const {w,d,q,click,type}=await openTab(t,{width:390,api:async(path,req,win)=>{
    if(path==='/api/chat') return new win.Response(new ReadableStream({start(c) {
      controller=c;
      emit({type:'session',id:'60aa3767-f8d8-458a-a9db-f11336c5cf4f'});
    }}));
    if(path==='/api/permission') {posted=await req.json();return win.Response.json({ok:true});}
  }});
  type('.rch-composer textarea','Run checks');
  click('[data-action="send"]');
  await until(()=>controller,'stream');
  click('[data-view="review"]');
  await until(()=>q('.rv-annotate') && q('.rv-refresh')?.disabled===false,'loaded diff');
  const line=q('.rv-annotate');
  line.focus();
  assert.ok(d.activeElement===line,'diff line can receive focus');
  assert.equal(w.innerWidth,390);
  assert.equal(q('#rail').hidden,true);
  emit({type:'permission',id:'withdrawn',name:'Read',detail:'{"file_path":"old.ts"}'});
  emit({type:'permission_closed',id:'withdrawn',reason:'Expired'});
  const command=['git status --short','printf "%s" "<img src=x>"','\tprintf "%s" "a\\b"'].join('\n');
  const description='Show changed files & print <literal> text.';
  const input={command,description,timeout:1000,run_in_background:false};
  emit({type:'permission',id:'send-me',name:'Bash',detail:JSON.stringify(input,null,2)});
  await until(()=>q('#review-request')?.dataset.requestId==='send-me','pending approval notice');
  assert.equal(q('#approval-notice').hidden,false);
  assert.equal(q('[data-view=review]').getAttribute('aria-selected'),'true');
  assert.ok(d.activeElement===line,'request arrival keeps diff focus');
  const banner=q('#review-request');
  banner.focus();
  banner.click();
  const card=q('.rch-permission[data-request-id="send-me"]');
  assert.ok(d.activeElement===card,'navigation focuses the pending approval card');
  assert.ok(card.querySelector('details').open);
  assert.equal(card.querySelector('[aria-label="Proposed command"]').textContent,command);
  assert.equal(card.querySelector('[aria-label="Command description"]').textContent,description);
  assert.ok(!card.querySelector('img, literal'),'untrusted command is inert text');
  assert.deepEqual(JSON.parse(card.querySelector('[aria-label="Requested tool input"]').textContent),input);
  card.querySelector('[data-permission=deny]').click();
  await until(()=>posted && q('#approval-notice').hidden,'denial POST and cleared notice');
  assert.deepEqual(posted,{id:'send-me',allow:false});

  click('[data-view=review]');
  emit({type:'permission',id:'expires',name:'Write',detail:'{}'});
  await until(()=>q('#review-request')?.dataset.requestId==='expires','second request');
  emit({type:'permission_closed',id:'expires',reason:'Expired'});
  await until(()=>q('#approval-notice').hidden,'expired request to clear');
  emit({type:'done'});
  controller.close();
  click('[data-view=chat]');
  await until(()=>q('button[aria-label="Send message"]'),'turn completion');
});

test('editing and resending a historical request preserves its attachments and the parked composer draft',async t=>{
  const storage=sharedStorage();
  const original={role:'user',text:'Failed initial task',attachments:[{name:'original.txt',text:'immutable source',size:16}]};
  const session={id:'retry-review',title:'Review retry',messages:[original,{role:'assistant',text:'',error:'Failure'},{role:'user',text:'Next task'},{role:'assistant',text:'Done'}]};
  storage.setItem('relay-workspace-v1',JSON.stringify({sessions:[session],activeId:session.id}));
  const calls=[];
  const {q,click,type,w}=await openTab(t,{storage,api:async(path,request,win)=>{
    if(path==='/api/chat') {
      calls.push(await request.json());
      return new win.Response('{"type":"text","text":"Done"}\n{"type":"done"}\n');
    }
  }});
  let downloaded;
  const anchorClick=w.HTMLAnchorElement.prototype.click;
  w.HTMLAnchorElement.prototype.click=function() {
    if (this.hasAttribute('download')) downloaded=resolveObjectURL(this.href);
    else anchorClick.call(this);
  };
  async function exported() {
    downloaded=null;
    click('#session-menu');
    click('#export');
    assert.ok(downloaded,'conversation download');
    return JSON.parse(await downloaded.text());
  }
  const box='.rch-composer textarea';
  type(box,'Unsent next task');
  const picker=q('.rch-file-input');
  const transfer=new w.DataTransfer();
  transfer.items.add(new w.File(['new contents'],'fresh.txt',{type:'text/plain'}));
  picker.files=transfer.files;
  picker.dispatchEvent(new w.Event('change',{bubbles:true}));
  await until(()=>q('.rch-attachments')?.textContent.includes('fresh.txt'),'parked attachment');

  click('[data-action="edit-resend"]');
  assert.equal(q(box).value,'Failed initial task');
  assert.match(q('.rch-attachments').textContent,/original.txt/);
  click('[data-remove="0"]');
  assert.equal(q('.rch-attachments').textContent,'');
  type(box,'edited independently');
  click('[data-view="review"]');
  click('[data-view="chat"]');
  assert.equal(q(box).value,'edited independently');
  assert.equal(q('.rch-editing').hidden,false);
  assert.deepEqual((await exported()).messages[0],original);
  click('[data-action="cancel-resend"]');
  assert.equal(q(box).value,'Unsent next task');
  assert.match(q('.rch-attachments').textContent,/fresh.txt/);

  click('[data-action="edit-resend"]');
  click('[data-remove="0"]');
  type(box,'Send only this edited task');
  click('[data-action="send"]');
  await until(()=>calls.length===1 && !q('.rch-streaming'),'resend completion');
  assert.equal(calls[0].prompt,'Send only this edited task');
  assert.equal(q(box).value,'Unsent next task');
  assert.match(q('.rch-attachments').textContent,/fresh.txt/);
  const result=await exported();
  assert.deepEqual(result.messages[0],original);
  assert.equal(result.messages[4].text,'Send only this edited task');
  assert.equal(result.messages[4].attachments,undefined);
});

test('a failed composer draft write retains the original review note across a refresh',async t=>{
  const storage=sharedStorage();
  const write=storage.setItem.bind(storage);
  storage.setItem=(key,value)=>{
    if(key.startsWith('relay-draft-v1:')) throw new DOMException('Storage full','QuotaExceededError');
    write(key,value);
  };
  const page=await openTab(t,{storage});
  page.click('[data-view=review]');
  await until(()=>page.q('.rv-annotate') && page.q('.rv-refresh')?.disabled===false,'loaded diff');
  page.click('.rv-annotate');
  const body='Diagnose the edge case before merging.';
  page.type('.rv-note-input',body);
  page.click('.rv-note-done');
  page.click('.rv-notes-send');
  assert.match(page.q('.rch-composer textarea').value,/Diagnose the edge case/);
  assert.match(page.q('#toast').textContent,/saved copy/i);
  await page.close();

  const reopened=await openTab(t,{storage});
  assert.equal(reopened.q('.rch-composer textarea').value,'');
  reopened.click('[data-view=review]');
  await until(()=>reopened.q('.rv-note-text'),'retained review note');
  assert.equal(reopened.q('.rv-note-text').textContent,body);
});
