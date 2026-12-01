import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getPullRequest } from '../github-review.mjs';

const exec = promisify(execFile);

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'relay-pr-'));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  const git = (...args) => exec('git', args, { cwd, encoding: 'utf8' }).then(r => r.stdout);
  await git('init', '-q', '-b', 'topic/menu');
  const runner = handler => (binary, args) => binary === 'git' ? git(...args) : handler(args);
  return { cwd, git, runner };
}

function ghError(stderr) {
  return Object.assign(new Error('private command error'), { stderr });
}

test('reads Git branch, canonicalizes credential-bearing links and normalizes check results', async t => {
  const { cwd, git, runner } = await fixture(t);
  await git('remote', 'add', 'origin', 'https://secret-user:secret-password@github.com/octo/work.git');
  const output = await getPullRequest(cwd, runner(async args => {
    assert(args.includes('github.com/octo/work'));
    assert.equal(args.at(-1), 'topic/menu');
    return JSON.stringify({
      number: 12, title: 'Update menu', state: 'OPEN', headRefName: 'topic/menu', isDraft: true,
      url: 'https://bad.example/pull/12', statusCheckRollup: [
        { name: 'Build', conclusion: 'SUCCESS', status: 'COMPLETED', detailsUrl: 'https://github.com/octo/work/actions/runs/50/job/80?token=hidden' },
        { context: 'CI', state: 'PENDING', targetUrl: 'https://outside.example/secrets' },
        { name: 'Lint', conclusion: 'FAILURE', detailsUrl: 'https://untrusted@github.com/octo/work/actions/runs/3' }
      ]
    });
  }));
  assert.equal(output.branch, 'topic/menu');
  assert.equal(output.repositoryUrl, 'https://github.com/octo/work');
  assert.equal(output.pullRequest.url, 'https://github.com/octo/work/pull/12');
  assert.equal(output.pullRequest.state, 'DRAFT');
  assert.deepEqual(output.pullRequest.checks, [
    { name: 'Build', status: 'passed', url: 'https://github.com/octo/work/actions/runs/50/job/80' },
    { name: 'CI', status: 'pending' }, { name: 'Lint', status: 'failed' }
  ]);
  assert.doesNotMatch(JSON.stringify(output), /secret-|outside\.example|hidden|untrusted|bad\.example/);
});

test('maps upstream branch and SSH remote to a compare link when there is no pull request', async t => {
  const { cwd, git, runner } = await fixture(t);
  await git('remote', 'add', 'work', 'git@github.com:org/repository.git');
  await git('config', 'branch.topic/menu.remote', 'work');
  await git('config', 'branch.topic/menu.merge', 'refs/heads/published/menu');
  const result = await getPullRequest(cwd, runner(async args => {
    assert.equal(args.at(-1), 'published/menu');
    throw ghError('no pull requests found for branch "published/menu"');
  }));
  assert.equal(result.status, 'no-pr');
  assert.equal(result.branchUrl, 'https://github.com/org/repository/tree/published%2Fmenu');
  assert.equal(result.compareUrl, 'https://github.com/org/repository/compare/published%2Fmenu?expand=1');
});

test('returns a PR link when the account cannot read check runs', async t => {
  const { cwd, git, runner } = await fixture(t);
  await git('remote', 'add', 'origin', 'ssh://git@github.com/org/repo');
  const result = await getPullRequest(cwd, runner(async args => {
    if (args.some(arg => arg.includes('statusCheckRollup'))) throw ghError('Resource not accessible by integration');
    return JSON.stringify({ number: 3, title: 'PR', headRefName: 'topic/menu', state: 'OPEN' });
  }));
  assert.equal(result.status, 'ready');
  assert.equal(result.checksAvailable, false);
  assert.equal(result.pullRequest.url, 'https://github.com/org/repo/pull/3');
});

test('non-GitHub remotes skip gh, and login failures preserve safe branch actions', async t => {
  const { cwd, git, runner } = await fixture(t);
  await git('remote', 'add', 'origin', 'https://github.com.invalid/owner/repo');
  const invalid = await getPullRequest(cwd, runner(async () => assert.fail('Unexpected gh invocation')));
  assert.equal(invalid.status, 'no-remote');
  assert.equal(invalid.repositoryUrl, undefined);
  await git('remote', 'set-url', 'origin', 'git@github.com:org/repo.git');
  const auth = await getPullRequest(cwd, runner(async () => { throw ghError('Please run gh auth login. Sensitive contents.'); }));
  assert.equal(auth.status, 'unavailable');
  assert.match(auth.note, /gh auth login/);
  assert.doesNotMatch(JSON.stringify(auth), /Sensitive/);
});

test('detached HEAD returns a repository link and missing gh returns a local setup message', async t => {
  const { cwd, git, runner } = await fixture(t);
  await git('remote', 'add', 'origin', 'git@github.com:org/repo.git');
  const missing = await getPullRequest(cwd, runner(async () => { throw Object.assign(new Error(), {code:'ENOENT'}); }));
  assert.equal(missing.status, 'unavailable');
  assert.match(missing.note, /Install GitHub CLI/);
  await git('-c', 'user.name=Relay', '-c', 'user.email=relay@example.invalid', 'commit', '--allow-empty', '-qm', 'Initial');
  await git('checkout', '--detach', '-q');
  const detached = await getPullRequest(cwd, runner(async () => assert.fail('Unexpected gh invocation')));
  assert.equal(detached.branch, null);
  assert.equal(detached.status, 'detached');
  assert.equal(detached.repositoryUrl, 'https://github.com/org/repo');
});
