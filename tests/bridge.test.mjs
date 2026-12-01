import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createHandler } from '../server.mjs';
import { exchangeWithServer } from './fixtures/http-pair.mjs';
import { readEvents } from '../public/chat.js';

const exec = promisify(execFile);
const sessionId = 'c897243c-68db-42da-a015-5cb7dc46de6b';
const token = 'relay-test-bridge-authentication-token';
const fixtureCLI = fileURLToPath(new URL('./fixtures/mock-claude.cjs', import.meta.url));
let workspace;
let server;

function exchange(path, options = {}) {
  return exchangeWithServer(server,path,{auth:token,...options});
}

async function receive(path, options) {
  const res = await exchange(path, options).response;
  const buffers = [];
  for await (const chunk of res) buffers.push(chunk);
  return {status:res.statusCode, data:Buffer.concat(buffers).toString('utf8')};
}

function events(data) {
  return data.trim().split('\n').map(line => JSON.parse(line));
}

before(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'relay-test-'));
  await exec('git', ['init', '-b', 'main'], {cwd:workspace});
  await writeFile(join(workspace, 'README.md'), 'Old line\n');
  await exec('git', ['add','README.md'], {cwd:workspace});
  await exec('git', ['-c', 'user.name=Relay tests', '-c', 'user.email=tests@localhost', 'commit', '-m', 'Initial'], {cwd:workspace});
  server = createServer(await createHandler({
    ...process.env, HOST:'127.0.0.1', PORT:'4173', WORKSPACE_DIR:workspace,
    BRIDGE_TOKEN:token, CLAUDE_BIN:fixtureCLI
  }));
});
after(async () => { if (workspace) await rm(workspace, {recursive:true, force:true}); });

test('requires authentication and reports the selected worktree and CLI', async () => {
  for (const auth of ['', 'invalid-token']) {
    assert.equal((await receive('/api/status', {auth})).status, 401);
  }
  const {status, data} = await receive('/api/status');
  assert.equal(status, 200);
  const result = JSON.parse(data);
  assert.equal(result.workspace, basename(workspace));
  assert.equal(result.branch, 'main');
  assert.equal(result.available, true);
});

test('rejects a foreign origin before spawning a turn', async () => {
  const {status} = await receive('/api/chat', {origin:'https://another.example', body:{prompt:'start'}});
  assert.equal(status, 403);
});

test('rejects malformed or contradictory run identifiers before launching a turn', async () => {
  const body = {prompt:'test run',runId:randomUUID()};
  for (const runHeader of ['bad-id',randomUUID()]) {
    assert.equal((await receive('/api/chat',{body,runHeader})).status,400);
  }
});

test('normalizes streaming events and passes prompt, chosen settings and resume ID to the CLI', async () => {
  const prompt = 'Check `example()`\nand print "done".';
  const response = await exchange('/api/chat', {
    body:{prompt, model:'sonnet', mode:'plan', sessionId}
  }).response;
  assert.equal(response.statusCode, 200);
  const records = [];
  await readEvents(new Response(Readable.toWeb(response)), event => records.push(event));
  assert.equal(records.find(event => event.type === 'session')?.id, sessionId);
  assert.equal(records.filter(event => event.type === 'text').map(event => event.text).join(''), 'Hello world.');
  assert.equal(records.filter(event => event.type === 'tool').length, 1);
  assert.equal(records.find(event => event.type === 'tool').name, 'Read');
  assert.ok(!records.some(event => event.type === 'usage' || event.type === 'rate_limit'));
  assert.equal(records.at(-1).type, 'done');
  const invocation = JSON.parse(await readFile(join(workspace,'.fixture-invocation'), 'utf8'));
  assert.equal(invocation.prompt, prompt);
  for (const [option, expected] of [['--resume',sessionId], ['--model','sonnet'], ['--permission-mode','plan']]) {
    const index = invocation.argv.indexOf(option);
    assert.ok(index >= 0, 'missing ' + option);
    assert.equal(invocation.argv[index + 1], expected);
  }
});

test('a failed CLI turn has an error terminal event', async () => {
  const {data} = await receive('/api/chat', {body:{prompt:'fail this turn'}});
  const records = events(data);
  assert.ok(records.some(event => event.type === 'error' && event.message));
  assert.ok(!records.some(event => event.type === 'done'));
});

test('a missing CLI is reported by name and installing it allows the next turn', async t => {
  const binary = join(workspace, 'later-installed-claude');
  t.after(() => rm(binary, {force:true}));
  const bridge = createServer(await createHandler({WORKSPACE_DIR:workspace, CLAUDE_BIN:binary, BRIDGE_TOKEN:token}));
  async function turn() {
    const request = exchangeWithServer(bridge, '/api/chat', {auth:token, body:{prompt:'start a turn'}});
    try {
      const response = await request.response;
      assert.equal(response.statusCode, 200);
      const rows = [];
      await readEvents(new Response(Readable.toWeb(response)), row => rows.push(row));
      return rows;
    } finally { request.disconnect(); }
  }
  assert.deepEqual(await turn(), [{type:'error', message:'Claude Code CLI was not found on the server.'}]);
  await symlink(fixtureCLI, binary);
  assert.equal((await turn()).at(-1).type, 'done');
});

test('streams only reported usage fields and limit signals, including before a failed result', async () => {
  const {data} = await receive('/api/chat', {body:{prompt:'report sparse usage'}});
  assert.deepEqual(events(data).slice(1), [
    {type:'rate_limit',status:'allowed_warning'},
    {type:'rate_limit',status:'allowed'},
    {type:'rate_limit',status:'rejected',resetsAt:1800000000},
    {type:'usage',counts:{input_tokens:0,output_tokens:8}},
    {type:'error',message:'Limit reached'}
  ]);
});

test('returns changed and new source files with unified diff text and counts', async () => {
  await writeFile(join(workspace,'README.md'), 'New line\n');
  await writeFile(join(workspace,'new file.txt'), 'Added\nSecond line\n');
  const {status, data} = await receive('/api/changes');
  assert.equal(status, 200);
  const {files} = JSON.parse(data);
  const tracked = files.find(file => file.path === 'README.md');
  const added = files.find(file => file.path === 'new file.txt');
  assert.equal(tracked.status, 'modified');
  assert.equal(tracked.added, 1);
  assert.equal(tracked.removed, 1);
  assert.match(tracked.diff, /-Old line\n\+New line/);
  assert.equal(added.status, 'added');
  assert.equal(added.added, 2);
  assert.match(added.diff, /\+Second line/);
});

test('disconnecting an active stream terminates the underlying CLI process', {timeout:8000}, async () => {
  const run = exchange('/api/chat', {body:{prompt:'wait for cancellation'}});
  const response = await run.response;
  let received = '';
  for await (const chunk of response) {
    received += chunk.toString('utf8');
    if (received.includes('Waiting')) break;
  }
  run.disconnect();
  await assertChildExited();
});

async function assertChildExited() {
  const pid = Number(await readFile(join(workspace, '.fixture-pid'), 'utf8'));
  for (let attempt = 0; attempt < 100; attempt++) {
    try { process.kill(pid, 0); }
    catch (error) { if (error.code === 'ESRCH') return; throw error; }
    await delay(40);
  }
  process.kill(pid, 'SIGKILL');
  assert.fail('CLI remained alive after closing the HTTP response');
}

test('permission decisions reach the pending CLI request exactly once and stale IDs cannot authorize another tool', {timeout:8000}, async () => {
  let prior = 'a100d904-f37a-4134-a2c2-bc54d3d9d2a8';
  const ask = (id, allow, auth = token) => receive('/api/permission', {auth, body:{id, allow}});
  for (const allow of [true, false]) {
    const run = exchange('/api/chat', {body:{prompt:'request permission'}});
    let current, buffer = '', terminal = false;
    try {
      const response = await run.response;
      assert.equal(response.statusCode, 200);
      for await (const chunk of response) {
        buffer += chunk.toString('utf8');
        let offset;
        while ((offset = buffer.indexOf('\n')) >= 0) {
          const event = JSON.parse(buffer.slice(0, offset));
          buffer = buffer.slice(offset + 1);
          if (event.type === 'error') assert.fail(event.message);
          if (event.type === 'done') terminal = true;
          if (event.type !== 'permission') continue;
          current = event.id;
          assert.equal(event.name, 'Edit');
          assert.match(event.detail, /README\.md/);
          assert.notEqual(current, prior);
          assert.equal((await ask(prior, true)).status, 404);
          assert.equal((await ask(current, true, '')).status, 401);
          assert.equal((await ask(current, allow)).status, 200);
          assert.equal((await ask(current, allow)).status, 404);
        }
      }
    } finally { run.disconnect(); }
    assert.ok(current && terminal);
    const decision = JSON.parse(await readFile(join(workspace,'.fixture-decision'), 'utf8'));
    assert.equal(decision.type, 'control_response');
    assert.equal(decision.response.request_id, 'fixture-permission');
    assert.equal(decision.response.subtype, 'success');
    const value = decision.response.response;
    assert.equal(value.behavior, allow ? 'allow' : 'deny');
    if (allow) assert.deepEqual(value.updatedInput, {file_path:'README.md', old_string:'Old line', new_string:'New line'});
    else assert.ok(value.message);
    prior = current;
  }
});

test('stopping a turn during tool approval terminates the child, revokes the decision and releases the workspace', {timeout:8000}, async () => {
  const run = exchange('/api/chat', {body:{prompt:'request permission'}});
  let id;
  try {
    let buffer = '';
    for await (const chunk of await run.response) {
      buffer += chunk.toString('utf8');
      const lines = buffer.split('\n');
      buffer = lines.pop();
      const request = lines.map(line => JSON.parse(line)).find(event => event.type === 'permission');
      if (request) {
        id = request.id;
        break;
      }
    }
  } finally { run.disconnect(); }
  assert.ok(id);
  await assertChildExited();
  const expired = await receive('/api/permission', {body:{id, allow:true}});
  assert.equal(expired.status, 404);
  const resumed = await receive('/api/chat', {body:{prompt:'next turn'}});
  assert.equal(resumed.status, 200);
  assert.equal(events(resumed.data).at(-1).type, 'done');
});

test('withdrawing one of two open tool requests keeps the other actionable exactly once', {timeout:8000}, async t => {
  const run = exchange('/api/chat', {body:{prompt:'withdraw one of two requests'}});
  t.after(() => run.disconnect());
  const requests = new Map();
  const closed = [];
  const decide = id => receive('/api/permission', {body:{id, allow:true}});
  const lines = createInterface({input:await run.response, crlfDelay:Infinity});
  let terminal;
  for await (const line of lines) {
    const event = JSON.parse(line);
    if (event.type === 'permission') requests.set(event.name, event.id);
    if (event.type === 'permission_closed') {
      closed.push({id:event.id, reason:event.reason});
      if (event.id === requests.get('Read')) {
        assert.equal((await decide(event.id)).status, 404);
        const edit = requests.get('Edit');
        assert.ok(edit && edit !== event.id);
        const answers = await Promise.all([decide(edit), decide(edit)]);
        assert.deepEqual(answers.map(answer => answer.status).sort(), [200, 404]);
      }
    }
    terminal = event.type;
  }
  assert.equal(terminal, 'done');
  assert.deepEqual(closed, [
    {id:requests.get('Read'), reason:'Request withdrawn'},
    {id:requests.get('Edit'), reason:'Allowed once'}
  ]);
  const {response} = JSON.parse(await readFile(join(workspace, '.fixture-decision'), 'utf8'));
  assert.equal(response.request_id, 'fixture-permission');
  assert.equal(response.response.behavior, 'allow');
});

test('an unanswered approval expires after five minutes and a late answer cannot override the denial', {timeout:8000}, async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const deadline = 5 * 60 * 1000;
  for (const elapsed of [deadline - 1, deadline]) {
    const run = exchange('/api/chat', {body:{prompt:'request permission'}});
    t.after(() => run.disconnect());
    const lines = createInterface({input:await run.response, crlfDelay:Infinity});
    const rows = [];
    for await (const line of lines) {
      const event = JSON.parse(line);
      rows.push(event);
      if (event.type !== 'permission') continue;
      t.mock.timers.tick(elapsed);
      const decision = await receive('/api/permission', {body:{id:event.id, allow:true}});
      assert.equal(decision.status, elapsed < deadline ? 200 : 404);
    }
    const id = rows.find(row => row.type === 'permission')?.id;
    assert.ok(id);
    const reason = elapsed < deadline ? 'Allowed once' : 'Permission request expired.';
    assert.deepEqual(rows.filter(row => row.type === 'permission_closed'), [{type:'permission_closed', id, reason}]);
    assert.equal(rows.at(-1).type, 'done');
    const {response} = JSON.parse(await readFile(join(workspace, '.fixture-decision'), 'utf8'));
    assert.equal(response.request_id, 'fixture-permission');
    assert.equal(response.response.behavior, elapsed < deadline ? 'allow' : 'deny');
    if (elapsed === deadline) assert.equal(response.response.message, reason);
  }
});

test('loopback TCP serves the client and streams an authenticated resumed turn', {timeout:10000}, async t => {
  try {
    const listening = once(server, 'listening');
    server.listen(0, '127.0.0.1');
    await listening;
  } catch (error) {
    if (error.syscall === 'listen' && ['EACCES', 'EPERM'].includes(error.code)) {
      return t.skip('Loopback listen denied by host (' + error.code + ')');
    }
    throw error;
  }
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const shell = await fetch(origin, {signal:t.signal});
  assert.equal(shell.status, 200);
  assert.match(await shell.text(), /<title>Ergo Proxy\b[^<]*<\/title>/);
  const locked = await fetch(origin + '/api/status', {signal:t.signal});
  assert.equal(locked.status, 401);
  assert.ok((await locked.json()).error);
  const prompt = 'Summarize the café notes.';
  const stream = await fetch(origin + '/api/chat', {
    method:'POST', headers:{authorization:'Bearer ' + token, 'content-type':'application/json', origin},
    body:JSON.stringify({sessionId, prompt}), signal:t.signal
  });
  assert.match(stream.headers.get('content-type'), /application\/x-ndjson/);
  const rows = [];
  await readEvents(stream, event => rows.push(event));
  assert.equal(rows[0].id, sessionId);
  assert.equal(rows.at(-1).type, 'done');
  assert.equal(rows.filter(row => row.type === 'text').map(row => row.text).join(''), 'Hello world.');
  const call = JSON.parse(await readFile(join(workspace, '.fixture-invocation'), 'utf8'));
  assert.equal(call.prompt, prompt);
  assert.equal(call.argv[call.argv.indexOf('--resume') + 1], sessionId);
});

test('streams structured shell calls and paired textual output once in model order', async () => {
  const {status,data}=await receive('/api/chat',{body:{prompt:'show command output'}});
  assert.equal(status,200);
  const records=events(data);
  assert.deepEqual(records.map(e=>e.type),['session','text','tool','tool_result','text','done']);
  assert.deepEqual(records[2],{type:'tool',name:'Bash',detail:'npm test',id:'shell-1',
    input:{command:'npm test',description:'Run tests'}});
  assert.deepEqual(records[3],{type:'tool_result',id:'shell-1',output:'Тест ✗\none assertion failed',isError:true,truncated:true});
  assert.ok(!data.includes('privateImagePayload') && !data.includes('do not send'));
});

async function followUp(method, runId, id, prompt) {
  const url = '/api/chat/queue';
  const response = method === 'GET'
    ? await receive(url + '?' + new URLSearchParams({runId, id}))
    : await receive(url, {method, body:{runId, id, prompt}});
  return {status:response.status, ...JSON.parse(response.data)};
}

test('queued turns resume the correct session in FIFO order with retryable acknowledgements', {timeout:8_000}, async () => {
  const runId = randomUUID(), recalled = randomUUID(), first = randomUUID(), last = randomUUID();
  const run = exchange('/api/chat', {body:{prompt:'request permission', runId, mode:'plan', model:'sonnet'}});
  const response = await run.response;
  const seen = [];
  let approvals = 0;
  try {
    let buffer = '';
    for await (const chunk of response) {
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        const event = JSON.parse(line);
        seen.push(event);
        if (event.type !== 'permission') continue;
        approvals++;
        if (approvals === 1) {
          const queued = {status:200, id:recalled, state:'queued'};
          assert.deepEqual(await followUp('POST', runId, recalled, 'never run'), queued);
          assert.deepEqual(await followUp('POST', runId, recalled, 'never run'), queued);
          assert.equal((await followUp('POST', runId, recalled, 'different content')).status, 409);
          assert.equal((await followUp('DELETE', runId, recalled)).state, 'recalled');
          assert.equal((await followUp('DELETE', runId, recalled)).state, 'recalled');
          assert.equal((await followUp('POST', runId, recalled, 'never run')).state, 'recalled');
          assert.equal((await followUp('POST', runId, first, 'request permission')).state, 'queued');
          assert.equal((await followUp('POST', runId, last, 'check resumed settings')).state, 'queued');
        } else {
          assert.deepEqual(seen.filter(e => e.type === 'queue_consumed').map(e => e.id), [first]);
          const late = await followUp('DELETE', runId, first);
          assert.equal(late.status, 409);
          assert.equal(late.state, 'consumed');
          assert.equal((await followUp('GET', runId, last)).state, 'queued');
        }
        assert.equal((await receive('/api/permission', {body:{id:event.id, allow:true}})).status, 200);
      }
    }
  } finally { run.disconnect(); }
  assert.equal(approvals, 2);
  assert.deepEqual(seen.filter(e => e.type === 'queue_consumed').map(e => e.id), [first, last]);
  assert.equal(seen.filter(e => e.type === 'done').length, 1);
  assert.equal(seen.at(-1).type, 'done');
  const actual = JSON.parse(await readFile(join(workspace,'.fixture-invocation'), 'utf8'));
  assert.equal(actual.prompt, 'check resumed settings');
  for (const [flag, expected] of [['--resume',sessionId], ['--model','sonnet'], ['--permission-mode','plan']]) {
    assert.equal(actual.argv[actual.argv.indexOf(flag) + 1], expected);
  }
  assert.equal((await followUp('GET', runId, last)).state, 'consumed');
  assert.equal((await followUp('POST', runId, randomUUID(), 'too late')).state, 'closed');
  assert.equal((await receive('/api/chat', {body:{prompt:'duplicate start',runId}})).status, 409);
});

test('failed follow-up closes remaining messages and disconnect cancels waiting ones', {timeout:8_000}, async () => {
  for (const disconnect of [false, true]) {
    const runId = randomUUID(), first = randomUUID(), last = randomUUID();
    const run = exchange('/api/chat', {body:{prompt:'request permission', runId}});
    const response = await run.response;
    const seen = [];
    let buffer = '';
    try {
      stream: for await (const chunk of response) {
        buffer += chunk.toString();
        const lines = buffer.split('\n');
        buffer = lines.pop();
        for (const line of lines) {
          const event = JSON.parse(line);
          seen.push(event);
          if (event.type !== 'permission') continue;
          await followUp('POST', runId, first, 'fail this turn');
          await followUp('POST', runId, last, 'never delivered');
          if (disconnect) break stream;
          await receive('/api/permission', {body:{id:event.id, allow:true}});
        }
      }
    } finally { run.disconnect(); }
    if (disconnect) {
      await assertChildExited();
    } else {
      assert.deepEqual(seen.filter(e => e.type.startsWith('queue_')), [
        {type:'queue_consumed', id:first}, {type:'queue_closed', id:last}
      ]);
      assert.equal(seen.at(-1).type, 'error');
    }
    assert.equal((await followUp('GET', runId, first)).state, disconnect ? 'closed' : 'consumed');
    assert.equal((await followUp('GET', runId, last)).state, 'closed');
    assert.equal((await followUp('DELETE', randomUUID(), first)).state, 'unknown');
  }
});
