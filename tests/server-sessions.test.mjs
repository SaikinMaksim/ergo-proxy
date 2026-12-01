import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm, symlink, realpath, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { sessionHistory } from '../server-sessions.mjs';
import { createHandler } from '../server.mjs';

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'relay-history-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const workspace = join(root, 'code', 'one');
  await mkdir(workspace, { recursive: true });
  const settings = { CLAUDE_CONFIG_DIR: join(root, 'config'), WORKSPACE_DIR: workspace, HOST:'127.0.0.1' };
  const dir = join(settings.CLAUDE_CONFIG_DIR, 'projects', workspace.replace(/[^a-zA-Z0-9]/g, '-'));
  await mkdir(dir, { recursive: true });
  const put = async (rows, id = randomUUID(), target = dir) => {
    await writeFile(join(target, id + '.jsonl'), rows.map(row => JSON.stringify({sessionId:id, cwd:workspace, ...row})).join('\n') + '\n');
    return id;
  };
  return { root, workspace, settings, dir, put, history:sessionHistory(workspace, settings) };
}

const msg = (role, content, other = {}) => ({ type:role, message:{ role, content }, ...other });

test('imports visible conversation along its current branch with tool names and paths', async t => {
  const { put, history, dir } = await fixture(t);
  const old = await put([msg('user', 'Old session')]);
  await utimes(join(dir, old + '.jsonl'), new Date(1000), new Date(1000));
  const id = await put([
    msg('user', 'Question', {uuid:'a', parentUuid:null}),
    msg('assistant', 'Old discarded answer', {uuid:'x', parentUuid:'a'}),
    msg('assistant', [{type:'thinking',thinking:'private reasoning'}, {type:'text',text:'I will look.'},
      {type:'tool_use', name:'Read',input:{file_path:'example.ts',credentials:'never expose'}}], {uuid:'b',parentUuid:'a'}),
    msg('user', [{type:'tool_result',content:'private internal result'}], {uuid:'c',parentUuid:'b'}),
    msg('assistant', 'The answer', {uuid:'d',parentUuid:'c'}),
    msg('assistant','subagent content',{isSidechain:true}),
    {type:'summary',summary:'hidden'},
    {type:'custom-title',customTitle:'My session'}
  ]);
  assert.deepEqual((await history.list()).sessions.map(s => s.id), [id, old]);
  const result = await history.get(id);
  assert.equal(result.title,'My session');
  assert.equal(result.truncated,false);
  assert.deepEqual(result.messages, [
    {role:'user',text:'Question'},
    {role:'assistant',text:'I will look.',tools:[{name:'Read',detail:'example.ts'}],parts:[{type:'text',start:0,end:12},{type:'tool',index:0}]},
    {role:'assistant',text:'The answer'}
  ]);
});

test('scopes history to the canonical project and ignores linked files, directories and incomplete records', async t => {
  const { put, history, workspace, dir, root, settings } = await fixture(t);
  const valid = await put([msg('user','Visible')]);
  await writeFile(join(dir,valid+'.jsonl'),'{"partial":', {flag:'a'});
  const foreign = await put([msg('user','Other workspace',{cwd:workspace.replace(/\/one$/, '-one')})]);
  const link = randomUUID();
  await symlink(join(dir,valid+'.jsonl'),join(dir,link+'.jsonl'));
  const child = join(dir,'subagents');
  await mkdir(child);
  await put([msg('user','Nested')],randomUUID(),child);
  assert.deepEqual((await history.list()).sessions.map(s=>s.id),[valid]);
  assert.equal((await history.get(valid)).messages.length,1);
  assert.equal(await history.get(foreign),null);
  assert.equal(await history.get(link),null);
  assert.equal(await history.get('../outside'),null);
  const alt = join(root,'alt');
  await mkdir(alt);
  await symlink(join(settings.CLAUDE_CONFIG_DIR,'projects'),join(alt,'projects'));
  assert.deepEqual((await sessionHistory(workspace,{CLAUDE_CONFIG_DIR:alt}).list()).sessions,[]);
});

test('returns a bounded recent transcript and handles a missing or explicitly named project', async t => {
  const { history, put, settings, dir, workspace } = await fixture(t);
  const id=await put(Array.from({length:260},(_,i)=>msg('user','message '+i)));
  const result=await history.get(id);
  assert.equal(result.truncated,true);
  assert.equal(result.messages.length,200);
  assert.equal(result.messages[0].text,'message 60');
  assert.equal(result.messages.at(-1).text,'message 259');
  const custom = sessionHistory(workspace,{...settings,CLAUDE_CODE_PROJECT_DIR_NAME:'server_project'});
  assert.deepEqual(await custom.list(),{sessions:[],truncated:false});
  const project = join(dir,'..','server_project');
  await mkdir(project);
  const customId=await put([msg('user','Named workspace')],randomUUID(),project);
  assert.equal((await custom.get(customId)).title,'Named workspace');
  assert.equal(await history.get(customId),null);
});

test('HTTP session endpoints share the bridge token and origin requirements', async t => {
  const { settings, put }=await fixture(t);
  const id=await put([msg('user','Hello')]);
  const handler=await createHandler({...settings,BRIDGE_TOKEN:'test-token'});
  async function get(url, headers={}, method='GET') {
    const response = {
      setHeader(){}, writeHead(status){this.status=status;}, end(body){this.body=JSON.parse(body);}
    };
    await handler({url,method,headers:{host:'localhost',...headers}},response);
    return response;
  }
  assert.equal((await get('/api/sessions')).status,401);
  assert.equal((await get('/api/sessions/'+id)).status,401);
  const headers={authorization:'Bearer test-token'};
  assert.equal((await get('/api/sessions',{...headers,origin:'https://remote.invalid'})).status,403);
  assert.equal((await get('/api/sessions',headers)).body.sessions[0].id,id);
  assert.equal((await get('/api/sessions/'+id,headers)).body.messages[0].text,'Hello');
  assert.equal((await get('/api/sessions/'+randomUUID(),headers)).status,404);
  assert.equal((await get('/api/sessions/'+id,headers,'POST')).status,405);
});

test('keeps sibling tool calls from the same model response after parallel results', async t => {
  const { put, history } = await fixture(t);
  const tool = (uuid, parentUuid, name) => ({
    type:'assistant', uuid, parentUuid, message:{id:'response-one',role:'assistant',content:[{type:'tool_use',name,input:{}}]}
  });
  const result = (uuid, parentUuid) => msg('user',[{type:'tool_result',content:'output'}], {uuid,parentUuid});
  const id = await put([
    msg('user','Run checks',{uuid:'prompt',parentUuid:null}),
    tool('first','prompt','Read'),tool('second','first','Grep'),
    result('result-two','second'),result('result-one','first'),
    msg('assistant','Done',{uuid:'finished',parentUuid:'result-one'})
  ]);
  assert.deepEqual((await history.get(id)).messages.flatMap(m => m.tools || []).map(x => x.name),['Read','Grep']);
});

test('imports ordered Edit and Bash input and bounded, paired text output without internal blocks', async t => {
  const {put,history}=await fixture(t);
  const command='npm run check';
  const id=await put([
    msg('user','Check the patch'),
    msg('assistant', [{type:'text',text:'Checking.'},
      {type:'tool_use',id:'cmd',name:'Bash',input:{command,description:'Typecheck',unexpected:'hide me'}},
      {type:'text',text:'Applying.'},
      {type:'tool_use',id:'edit',name:'Edit',input:{file_path:'x.ts',old_string:'a',new_string:'b',replace_all:false}}]),
    msg('user',[{type:'tool_result',tool_use_id:'cmd',content:'hidden meta'}],{isMeta:true}),
    msg('user',[{type:'tool_result',tool_use_id:'cmd',content:[
      {type:'text',text:'✓ passed'}, {type:'image',source:{data:'hidden payload'}}]}]),
    msg('user',[{type:'tool_result',tool_use_id:'edit',content:'é'.repeat(30_000),is_error:true}]),
    msg('user',[{type:'tool_result',tool_use_id:'unrelated',content:'hidden orphan'}])
  ]);
  const result=await history.get(id);
  const m=result.messages[1];
  assert.equal(result.messages.length,2);
  assert.deepEqual(m.parts.map(p=>p.type==='text'?m.text.slice(p.start,p.end):m.tools[p.index].name),['Checking.','Bash','\nApplying.','Edit']);
  assert.deepEqual(m.tools[0],{id:'cmd',name:'Bash',detail:command,input:{command,description:'Typecheck'},output:'✓ passed',isError:false,truncated:true});
  assert.deepEqual(m.tools[1].input,{file_path:'x.ts',old_string:'a',new_string:'b',replace_all:false});
  assert.equal(m.tools[1].output.length,24_576);
  assert.equal(m.tools[1].isError,true);
  assert.equal(m.tools[1].truncated,true);
  assert.ok(!JSON.stringify(result).includes('hidden') && !JSON.stringify(result).includes('hide me'));
});

test('limits large file writes, preserves Unicode and omits binary input fields', async t => {
  const {put,history}=await fixture(t);
  const uses=[
    {type:'tool_use',id:'write',name:'Write',input:{file_path:'log.txt',content:'🙂'.repeat(10_000)}},
    {type:'tool_use',id:'binary',name:'Write',input:{file_path:'image.txt',content:'data:image/png;base64,private'}},
  ];
  const id=await put([msg('user','Write files'),msg('assistant',uses)]);
  const {messages,truncated}=await history.get(id);
  const [write,binary]=messages[1].tools;
  assert.ok(truncated);
  assert.equal(write.inputTruncated,true);
  assert.ok(write.input.content.length <20_000 && write.input.content.endsWith('🙂'));
  assert.ok(binary.inputTruncated && !('content' in binary.input));
});
