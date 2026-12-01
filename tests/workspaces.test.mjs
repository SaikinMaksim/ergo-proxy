import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm, symlink, realpath, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { PassThrough, Readable } from 'node:stream';
import { createHandler } from '../server.mjs';

const exec = promisify(execFile);

async function fixture(t) {
  const temp=await realpath(await mkdtemp(join(tmpdir(),'relay-multiple-')));
  t.after(()=>rm(temp,{recursive:true,force:true}));
  const main=join(temp,'app'), second=join(temp,'service');
  await Promise.all([mkdir(main),mkdir(second)]);
  const settings={HOST:'127.0.0.1', WORKSPACE_DIR:main, RELAY_WORKSPACES:JSON.stringify({api:second}),
    CLAUDE_CONFIG_DIR:join(temp,'claude-config'), BRIDGE_TOKEN:'test-token',
    CLAUDE_BIN:fileURLToPath(new URL('./fixtures/mock-claude.cjs',import.meta.url))};
  return {settings,main,second,temp,handler:await createHandler(settings)};
}

function request(handler, url, {id, header='x-ergo-proxy-workspace', token='test-token', origin, body, onEvent}={}) {
  const req=Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
  req.url=url;
  req.method=body ? 'POST':'GET';
  req.headers={host:'localhost',authorization:'Bearer '+token,'content-type':'application/json'};
  if(id !== undefined) req.headers[header]=id;
  if(origin) req.headers.origin=origin;
  const res=new PassThrough();
  res.setHeader=()=>{};
  res.writeHead=(status,headers)=>{res.status=status;res.ndjson=headers?.['Content-Type']?.startsWith('application/x-ndjson');};
  const chunks=[];
  res.on('data',chunk=>{
    const text=chunk.toString('utf8');
    chunks.push(text);
    if(res.ndjson) for(const line of text.trim().split('\n')) if(line) onEvent?.(JSON.parse(line));
  });
  return handler(req,res).then(()=>({
    status:res.status, body:res.ndjson?chunks.join(''):JSON.parse(chunks.join(''))
  }));
}

test('lists configured projects after authentication and resolves each Git view by explicit ID',async t=>{
  const {handler,main,second}=await fixture(t);
  await Promise.all([exec('git',['init','-b','primary'],{cwd:main}),exec('git',['init','-b','backend'],{cwd:second})]);
  await Promise.all([writeFile(join(main,'client.ts'),'client'),writeFile(join(second,'api.ts'),'api')]);
  assert.equal((await request(handler,'/api/workspaces',{token:''})).status,401);
  assert.equal((await request(handler,'/api/workspaces',{origin:'https://remote.invalid'})).status,403);
  const registry=await request(handler,'/api/workspaces');
  assert.equal(registry.status,200);
  assert.deepEqual(registry.body,{defaultId:'default',workspaces:[{id:'default',name:'app'},{id:'api',name:'service'}]});
  assert.equal((await request(handler,'/api/status')).body.branch,'primary');
  assert.equal((await request(handler,'/api/status',{id:'api'})).body.branch,'backend');
  assert.equal((await request(handler,'/api/changes')).body.files[0].path,'client.ts');
  assert.equal((await request(handler,'/api/changes',{id:'api'})).body.files[0].path,'api.ts');
  for(const id of ['unlisted','',second]) assert.equal((await request(handler,'/api/status',{id})).status,404);
});

test('uses the renamed workspace setting and routes existing clients with the former header',async t=>{
  const {settings,second}=await fixture(t);
  const handler=await createHandler({...settings, ERGO_PROXY_WORKSPACES:JSON.stringify({current:second})});
  for (const header of ['x-ergo-proxy-workspace','x-relay-workspace']) {
    const response=await request(handler,'/api/status',{id:'current',header});
    assert.equal(response.status,200);
    assert.equal(response.body.workspace,'service');
  }
  assert.equal((await request(handler,'/api/status',{id:'api'})).status,404);
});

test('rejects duplicate and invalid project config',async t=>{
  const {settings,main,temp}=await fixture(t);
  const link=join(temp,'same');
  await symlink(main,link);
  for(const extra of ['[]','null','oops','{"default":"/"}',JSON.stringify({same:link}),JSON.stringify({dir:'relative'})]){
    await assert.rejects(createHandler({...settings,RELAY_WORKSPACES:extra}));
  }
});

test('separates active runs, CLI directories, and pending approvals by project', {timeout:8000}, async t=>{
  const {handler,main,second}=await fixture(t);
  const runId = randomUUID(), id = randomUUID();
  let ask;
  const pending=new Promise(resolve=>ask=resolve);
  const running=request(handler,'/api/chat',{id:'api',body:{prompt:'request permission', runId},onEvent:e=>{
    if(e.type==='permission')ask(e.id);
  }});
  const approval=await pending;
  try {
    const queued = {runId, id, prompt:'follow up in api project'};
    const unknown = await request(handler, '/api/chat/queue', {body:queued});
    assert.equal(unknown.status, 409);
    assert.equal(unknown.body.state, 'unknown');
    assert.equal((await request(handler, '/api/chat/queue', {id:'api', token:'', body:queued})).status,401);
    assert.equal((await request(handler, '/api/chat/queue', {id:'api', body:queued})).body.state,'queued');
    const check = '/api/chat/queue?' + new URLSearchParams({runId,id});
    assert.equal((await request(handler, check)).body.state, 'unknown');
    assert.equal((await request(handler,'/api/chat',{id:'api',body:{prompt:'blocked'}})).status,409);
    assert.equal((await request(handler,'/api/permission',{body:{id:approval,allow:true}})).status,404);
    assert.equal((await request(handler,'/api/chat',{body:{prompt:'other project'}})).status,200);
  } finally {
    await request(handler,'/api/permission',{id:'api',body:{id:approval,allow:false}});
    await running;
  }
  assert.equal(JSON.parse(await readFile(join(main,'.fixture-invocation'),'utf8')).prompt,'other project');
  assert.equal(JSON.parse(await readFile(join(second,'.fixture-invocation'),'utf8')).prompt,'follow up in api project');
  assert.equal(JSON.parse(await readFile(join(second,'.fixture-decision'),'utf8')).response.response.behavior,'deny');
});

test('branch selector includes only configured checkouts of the current repository',async t=>{
  const {main,second,temp,settings}=await fixture(t);
  await exec('git',['init','-b','main'],{cwd:main});
  await exec('git',['-c','user.name=Relay tests','-c','user.email=tests@localhost','commit','--allow-empty','-m','Initial'],{cwd:main});
  const sibling=join(temp,'branch-one');
  await exec('git',['worktree','add','-b','feature',sibling],{cwd:main});
  await exec('git',['init','-b','unrelated'],{cwd:second});
  const handler=await createHandler({...settings,RELAY_WORKSPACES:JSON.stringify({feature:sibling,other:second})});
  const result=await request(handler,'/api/checkouts',{id:'feature'});
  assert.equal(result.status,200);
  assert.deepEqual(result.body.checkouts.map(checkout=>[checkout.id,checkout.branch]),[['default','main'],['feature','feature']]);
  assert.equal((await request(handler,'/api/pull-request',{token:''})).status,401);
  assert.equal((await request(handler,'/api/pull-request')).body.status,'no-remote');
});
