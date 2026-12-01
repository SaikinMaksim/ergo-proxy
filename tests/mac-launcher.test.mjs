import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp, mkdir, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import test from 'node:test';

const exec = promisify(execFile);
const launcher = fileURLToPath(new URL('../Start Ergo Proxy.command',import.meta.url));
const host = new URL('./fixtures/mac-launch-host.mjs',import.meta.url).href;
const mac = {skip:process.platform !== 'darwin'};

async function fixture(t) {
  const temp = await mkdtemp(join(tmpdir(),'ergo-mac-test-'));
  t.after(() => rm(temp,{recursive:true,force:true}));
  const project = join(temp,"Client's project & files");
  await mkdir(project);
  const env = {...process.env, HOST:'0.0.0.0',PORT:'0',WORKSPACE_DIR:project,
    BRIDGE_TOKEN:'', ERGO_PROXY_WORKSPACES:'', ERGO_PROXY_NO_OPEN:'0',CLAUDE_BIN:process.execPath,
    NODE_OPTIONS:'--import='+host};
  return {project, launch:(args=[],overrides={}) => exec(launcher,args,{cwd:temp,env:{...env,...overrides},timeout:6000})};
}

test('Mac launcher opens its bound loopback URL and stops the server on interrupt',mac,async t => {
  const {launch} = await fixture(t);
  const {stdout} = await launch();
  assert.match(stdout,/BIND \[0,"127\.0\.0\.1"\]/);
  assert.match(stdout,/WORKSPACES 200 .*Client's project & files/);
  assert.match(stdout,/OPEN \["http:\/\/127\.0\.0\.1:51234"\]/);
  assert.match(stdout,/CLOSED LISTENER/);
  assert.match(stdout,/CLOSED CONNECTIONS/);
});

test('Mac launcher accepts a project argument and can leave the browser closed',mac,async t => {
  const {project,launch} = await fixture(t);
  const {stdout} = await launch([project],{WORKSPACE_DIR:'/missing-project',ERGO_PROXY_NO_OPEN:'1'});
  assert.match(stdout,/WORKSPACES 200 .*Client's project & files/);
  assert.doesNotMatch(stdout,/OPEN \[/);
});

test('Mac launcher reports an occupied port and leaves its existing service alone',mac,async t => {
  const {launch} = await fixture(t);
  await assert.rejects(launch([],{PORT:'4173', MAC_LAUNCH_FIXTURE:'busy'}),error => {
    assert.equal(error.code,1);
    assert.match(error.stderr,/Port 4173 is already in use/);
    assert.doesNotMatch(error.stdout,/OPEN \[|CLOSED/);
    return true;
  });
});

test('Mac launcher explains an invalid folder or port before opening the browser',mac,async t => {
  const {project,launch} = await fixture(t);
  for (const [args,env,message] of [[[join(project,'missing')],{},/folder does not exist/],
    [[],{PORT:'bad-port'},/PORT must be an integer/]]) {
    await assert.rejects(launch(args,env),error => {
      assert.equal(error.code,1);
      assert.match(error.stderr,message);
      assert.doesNotMatch(error.stdout,/BIND|OPEN \[/);
      return true;
    });
  }
});
