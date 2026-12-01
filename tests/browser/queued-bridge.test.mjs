import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {createHandler} from '../../server.mjs';
import {exchangeWithServer} from '../fixtures/http-pair.mjs';
import {openTab, until} from './review-workflow-window.mjs';

// The browser talks to Node's HTTP parser over a pair of memory streams. A real
// child process reads Claude's stream-json input from the configured directory.
test('a queued instruction can be recalled, edited, and delivered once to the resumed CLI', {timeout:20_000}, async t=>{
  const workspace=await mkdtemp(join(tmpdir(),'ergo-proxy-queued-'));
  const server=createServer(await createHandler({
    HOST:'127.0.0.1', WORKSPACE_DIR:workspace,
    CLAUDE_CONFIG_DIR:join(workspace,'claude-config'),
    CLAUDE_BIN:fileURLToPath(new URL('../fixtures/mock-claude.cjs',import.meta.url))
  }));
  const clients=new Set();
  t.after(async()=>{
    for (const exchange of clients) exchange.disconnect();
    await rm(workspace,{force:true,recursive:true});
  });
  const {q,click,type,d}=await openTab(t,{api:async(path,req,win)=>{
    const url=new URL(req.url);
    const exchange=exchangeWithServer(server, path + url.search,{
      method:req.method,
      body:['POST','DELETE'].includes(req.method) ? await req.json() : undefined,
      project:req.headers.get('x-ergo-proxy-workspace'), runHeader:req.headers.get('x-ergo-proxy-run')
    });
    clients.add(exchange);
    const response=await exchange.response;
    response.once('end',()=>clients.delete(exchange));
    return new win.Response(Readable.toWeb(response),{status:response.statusCode,headers:response.headers});
  }});
  const textarea='.rch-composer textarea';
  const visibleButton=label=>[...d.querySelectorAll('button')].find(button=>
    !button.hidden && !button.closest('[hidden]') && !button.disabled &&
    (button.getAttribute('aria-label')===label || button.textContent.trim()===label)
  );
  async function press(label){
    await until(()=>visibleButton(label),label);
    visibleButton(label).click();
  }
  type(textarea,'request permission');
  click('[data-action="send"]');
  await until(()=>q('.rch-permission [data-permission=allow]'),'active CLI waiting for a decision');
  type(textarea,'Check the integration fixture');
  await press('Queue follow-up');
  await press('Take back');
  await until(()=>q(textarea).value==='Check the integration fixture','recalled instruction');
  type(textarea,'Check the edited integration fixture');
  await press('Queue follow-up');
  await until(()=>visibleButton('Take back'),'second queue acknowledgement');
  type(textarea,'Keep this newer draft');
  click('.rch-permission [data-permission=allow]');
  await until(()=>q('.rch-messages')?.textContent.includes('Hello world.') && !q('.rch-streaming'),'resumed CLI result');
  const invocation=JSON.parse(await readFile(join(workspace,'.fixture-invocation'),'utf8'));
  assert.ok(invocation.argv.includes('--resume'));
  assert.equal(invocation.prompt,'Check the edited integration fixture');
  assert.equal(q(textarea).value,'Keep this newer draft');
  const transcript=q('.rch-messages').textContent;
  assert.ok(transcript.includes('Decision received'));
  assert.equal(transcript.split(invocation.prompt).length-1,1);
  assert.ok(!transcript.includes('Check the integration fixture'));
});
