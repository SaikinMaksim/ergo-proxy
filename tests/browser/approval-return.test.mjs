import test from 'node:test';
import assert from 'node:assert/strict';
import {openTab, sharedStorage, until} from './review-workflow-window.mjs';
import {sessionRecords} from '../../public/record-store.js';

const original = {path:'src/review.ts',status:'modified',added:2,removed:2,
  diff:'@@ -19,2 +24,2 @@\n-old first\n-old second\n+new first\n+new second'};
const other = {path:'a.ts',status:'modified',added:1,removed:1,diff:'@@ -1 +1 @@\n-a\n+b'};
const selection = '[aria-label="Review new line 25 of src/review.ts"]';
const back = '[data-action="back-to-changes"]';

async function fixture(t, {crossProject = false} = {}) {
  let stream, release, gateChanges;
  const posts = [];
  const files = [other,original];
  const emit = event => stream.enqueue(new TextEncoder().encode(JSON.stringify(event)+'\n'));
  const storage = sharedStorage();
  t.after(async()=>{
    release?.();
    if (!stream) return;
    emit({type:'done'}); stream.close();
    const records=sessionRecords(storage);
    await until(()=>records.list().some(([,s])=>s.messages.at(-1)?.inProgress===false),'completed turn saved before closing the page');
  });
  storage.setItem('relay-workspace-v1', JSON.stringify({activeId:'worker',sessions:[
    {id:'worker',title:'Worker',messages:[],projectId:'default'},
    {id:'reader',title:'Review session',messages:[],projectId:'reading'}
  ]}));
  const page = await openTab(t,{width:390,storage,getChanges:async () => {if (gateChanges) await gateChanges;return files;},
    api:async(path,req,w)=>{
      if (path === '/api/workspaces') return w.Response.json({workspaces:[{id:'default',name:'Worker'},{id:'reading',name:'Reading project'}]});
      if (path === '/api/chat') return new w.Response(new ReadableStream({start(c){stream=c;}}));
      if (path === '/api/permission') {
        posts.push(await req.json());
        await new Promise(resolve=>{release=resolve;});
        return w.Response.json({ok:true});
      }
    }});
  const {q,click,type,w,d} = page;
  type('.rch-composer textarea','Check work');
  click('[data-action="send"]');
  await until(()=>stream,'chat stream');
  if (crossProject) {
    click('#show-rail');
    click('#workspace-pick');
    await until(()=>q('#project-choices button:nth-child(2)'),'second project');
    click('#project-choices button:nth-child(2)');
    await until(()=>q('#heading h1')?.textContent==='Review session' && q('#connect-top').textContent.includes('connected'),'reading project');
  }
  click('[data-view=review]');
  await until(()=>q('.rv-file-select') && !q('.rv-refresh')?.disabled,'loaded files');
  q('.rv-file-select').value=original.path;
  q('.rv-file-select').dispatchEvent(new w.Event('change',{bubbles:true}));
  await until(()=>q(selection) && !q('.rv-refresh')?.disabled,'second file');
  q(selection).focus();
  q('.rv-review-page').scrollTop=267;
  q('.rv-patch').scrollLeft=39;
  async function visit(id) {
    emit({type:'permission',id,name:'Bash',detail:'{"command":"git status"}'});
    await until(()=>q('#review-request').dataset.requestId===id,'pending request');
    q('#review-request').focus();
    click('#review-request');
    assert.equal(d.activeElement.dataset.requestId,id);
    assert.ok(q(back)?.closest('.rch-permission')?.dataset.requestId===id);
  }
  return {...page,posts,files,emit,visit,release:()=>release(),holdChanges:()=>{
    let resume;
    gateChanges=new Promise(resolve=>{resume=resolve;});
    return resume;
  }};
}

for (const outcome of ['allow','deny','expired']) {
  test('390px approval returns to the original file, side, line and scroll after '+outcome,async t=>{
    const crossProject=outcome==='allow';
    const p=await fixture(t,{crossProject});
    await p.visit('request');
    if (outcome==='expired') {
      p.q('[data-permission=allow]').focus();
      p.emit({type:'permission_closed',id:'request',reason:'Permission request expired.'});
      await until(()=>p.q('.rch-decision')?.textContent.includes('expired'),'expiry');
      assert.equal(p.d.activeElement,p.q(back));
    } else {
      const first=p.q('[data-permission='+outcome+']');
      const second=p.q('[data-permission='+(outcome==='allow'?'deny':'allow')+']');
      first.focus();
      first.click();
      assert.equal(first.disabled,true);
      assert.equal(second.disabled,true);
      first.click();
      second.dispatchEvent(new p.w.MouseEvent('click',{bubbles:true}));
      await until(()=>p.posts.length && p.q('.rch-decision')?.textContent.includes('Sending'),'locked decision');
      p.release();
      await until(()=>p.q('.rch-decision')?.textContent===(outcome==='allow'?'Allowed once':'Denied'),'decision');
      assert.deepEqual(p.posts,[{id:'request',allow:outcome==='allow'}]);
      assert.equal(p.d.activeElement,p.q(back));
    }
    assert.equal(p.q('#approval-notice').hidden,true);
    p.click(back);
    await until(()=>p.d.activeElement===p.q(selection) && p.q(selection),'original line focus');
    assert.equal(p.q('.rv-file-select').value,original.path);
    assert.equal(p.q('.rv-review-page').scrollTop,267);
    assert.equal(p.q('.rv-patch').scrollLeft,39);
    if (crossProject) assert.equal(p.q('#heading h1').textContent,'Review session');
  });
}

test('return handles a changed line and a missing file without selecting unrelated code',async t=>{
  const p=await fixture(t);
  await p.visit('line-changed');
  p.files[1]={...original,diff:original.diff.replace('new second','different code')};
  p.click(back);
  await until(()=>p.d.activeElement===p.q('.rv-patch') && p.q('.rv-patch'),'file fallback');
  assert.match(p.q('#toast').textContent,/line changed/);
  assert.equal(p.q('.rv-file-select').value,original.path);
  p.emit({type:'permission_closed',id:'line-changed',reason:'Expired'});
  await until(()=>p.q('#approval-notice').hidden,'first request closed');
  p.q(selection).focus();
  await p.visit('file-gone');
  p.files.pop();
  p.click(back);
  await until(()=>p.d.activeElement===p.q('.rv-file-select') && p.q('.rv-file-select'),'file picker fallback');
  assert.equal(p.q('.rv-file-select').value,other.path);
  assert.match(p.q('#toast').textContent,/file is no longer/);
});

test('Back to changes restores an inline note editor and its text selection',async t=>{
  const p=await fixture(t);
  p.click(selection);
  p.type('.rv-note-input','Keep this selection');
  p.q('.rv-note-input').setSelectionRange(5,9);
  await p.visit('editing');
  p.click(back);
  await until(()=>p.q('.rv-note-input') && p.d.activeElement===p.q('.rv-note-input'),'restored note editor');
  assert.equal(p.q('.rv-note-input').value,'Keep this selection');
  assert.equal(p.d.activeElement.selectionStart,5);
  assert.equal(p.d.activeElement.selectionEnd,9);
});

test('manual navigation during or after an approval visit cancels its return target',async t=>{
  const p=await fixture(t);
  await p.visit('leave');
  p.click('[data-view=review]');
  p.click('[data-view=chat]');
  assert.equal(p.q(back),null);
  p.click('[data-view=review]');
  await until(()=>p.q('.rv-file-select') && !p.q('.rv-refresh')?.disabled,'reopened changes');
  p.q('.rv-file-select').focus();
  p.click('#review-request');
  const resume=p.holdChanges();
  p.click(back);
  p.click('[data-view=chat]');
  const composer=p.q('.rch-composer textarea');
  composer.focus();
  resume();
  await new Promise(resolve=>setTimeout(resolve,70));
  assert.equal(p.d.activeElement,composer);
  assert.equal(p.q(back),null);
});
