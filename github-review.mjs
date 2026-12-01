import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const prFields = 'number,title,state,isDraft,headRefName,url';
const noPr = /no pull requests? found|could not resolve to a pullrequest|no pull request associated/i;
const githubPath = /^\/?([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9_.-]+)\/?$/;

async function run(binary, args, workspace) {
  const { stdout } = await exec(binary, args, {
    cwd: workspace,
    timeout: binary === 'gh' ? 8000 : 3000,
    maxBuffer: 512 * 1024,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_HOST: 'github.com' }
  });
  return stdout;
}

// Construct fresh links from owner/repository. Remote URLs may include credentials.
function githubSlug(raw) {
  const scpPath = /^git@github\.com:([^?#\s]+)$/i.exec(raw)?.[1];
  let path = scpPath;
  if (!path) {
    try {
      const url = new URL(raw);
      if (!['https:', 'ssh:'].includes(url.protocol) || url.hostname.toLowerCase() !== 'github.com') return null;
      if (url.port && !(url.protocol === 'ssh:' && url.port === '22')) return null;
      path = url.pathname;
    } catch { return null; }
  }
  const match = githubPath.exec(path);
  const repo = match?.[2].replace(/\.git$/i, '');
  if (!repo || repo === '.' || repo === '..') return null;
  return match[1] + '/' + repo;
}

function checkLink(raw, slug) {
  if (typeof raw !== 'string') return undefined;
  try {
    const url = new URL(raw);
    if (url.origin !== 'https://github.com' || url.username || url.password) return undefined;
    const prefix = '/' + slug + '/';
    if (!url.pathname.toLowerCase().startsWith(prefix.toLowerCase())) return undefined;
    const suffix = url.pathname.slice(prefix.length);
    if (!/^(?:actions\/runs\/\d+(?:\/job\/\d+)?|runs\/\d+|pull\/\d+\/checks)\/?$/.test(suffix)) return undefined;
    return 'https://github.com' + url.pathname;
  } catch { return undefined; }
}

const checkStatuses = {
  SUCCESS: 'passed', FAILURE: 'failed', ERROR: 'failed', TIMED_OUT: 'failed',
  ACTION_REQUIRED: 'failed', STARTUP_FAILURE: 'failed', CANCELLED: 'cancelled',
  SKIPPED: 'skipped', NEUTRAL: 'skipped', STALE: 'skipped',
  PENDING: 'pending', IN_PROGRESS: 'pending', QUEUED: 'pending', WAITING: 'pending',
  REQUESTED: 'pending', EXPECTED: 'pending'
};

function parseChecks(rows, slug) {
  if (!Array.isArray(rows)) return [];
  return rows.filter(row => row && typeof row === 'object').slice(0, 100).map(row => {
    const name = String(row.name || row.context || 'Check').slice(0, 180);
    const value = row.conclusion || row.state || row.status;
    const status = Object.hasOwn(checkStatuses, value) ? checkStatuses[value] : 'unknown';
    const url = checkLink(row.detailsUrl || row.targetUrl, slug);
    return url ? { name, status, url } : { name, status };
  });
}

function cleanError(err) {
  if (err?.code === 'ENOENT') return 'Install GitHub CLI on the server to load pull requests.';
  if (/gh auth login|GH_TOKEN|authenticate|not logged in|HTTP 401/i.test(err?.stderr || '')) {
    return 'Sign in with gh auth login on the server to load pull requests.';
  }
  return 'GitHub could not return pull request details. Check access and try again.';
}

/** Inspect the current branch; the caller invokes this on explicit user request. */
export async function getPullRequest(workspace, runner = run) {
  const git = (...args) => runner('git', args, workspace).then(output => output.trim());
  let branch;
  try { branch = await git('branch', '--show-current'); }
  catch { return { branch: null, status: 'not-git', checksAvailable: false, note: 'Open a Git working tree to inspect its branch.' }; }

  const result = { branch: branch || null, checksAvailable: false };
  const gitRead = (...args) => git(...args).catch(() => '');
  const [trackedRemote, mergeRef, remotes] = await Promise.all([
    branch ? gitRead('config', '--get', 'branch.' + branch + '.remote') : '',
    branch ? gitRead('config', '--get', 'branch.' + branch + '.merge') : '',
    gitRead('remote')
  ]);
  const names = remotes.split('\n').filter(Boolean);
  const remoteName = trackedRemote && names.includes(trackedRemote) ? trackedRemote
    : names.includes('origin') ? 'origin' : names[0];
  const raw = remoteName ? await gitRead('remote', 'get-url', '--', remoteName) : '';
  const slug = githubSlug(raw);
  if (!slug) return { ...result, status: 'no-remote', note: 'Configure a GitHub.com remote for this repository to open pull requests.' };
  const repositoryUrl = 'https://github.com/' + slug;
  result.repositoryUrl = repositoryUrl;
  if (!branch) return { ...result, status: 'detached', note: 'The working tree has a detached HEAD. Check out a branch to inspect pull requests.' };

  const remoteBranch = trackedRemote === remoteName && mergeRef.startsWith('refs/heads/') ? mergeRef.slice(11) : branch;
  const encoded = encodeURIComponent(remoteBranch);
  result.branchUrl = repositoryUrl + '/tree/' + encoded;
  result.compareUrl = repositoryUrl + '/compare/' + encoded + '?expand=1';
  const inspect = fields => runner('gh', [
    'pr', 'view', '--repo', 'github.com/' + slug, '--json', fields, '--', remoteBranch
  ], workspace).then(rawJson => JSON.parse(rawJson));

  let pr;
  try {
    pr = await inspect(prFields + ',statusCheckRollup');
  } catch (error) {
    if (noPr.test(error?.stderr || '')) return { ...result, status: 'no-pr', note: 'No pull request was found for this branch.' };
    // Some repository tokens can read the PR but lack permission to read checks.
    if (/resource not accessible|statusCheckRollup/i.test(error?.stderr || '')) {
      try { pr = await inspect(prFields); } catch { /* Report a sanitized error below. */ }
    }
    if (!pr) return { ...result, status: 'unavailable', note: cleanError(error) };
  }

  if (!Number.isSafeInteger(pr?.number) || pr.number <= 0 || !['OPEN', 'MERGED', 'CLOSED'].includes(pr.state)) {
    return { ...result, status: 'unavailable', note: 'GitHub returned incomplete pull request details.' };
  }
  if (pr.headRefName !== remoteBranch) return { ...result, status: 'no-pr', note: 'No pull request was found for this branch.' };
  const checksAvailable = Array.isArray(pr.statusCheckRollup);
  return {
    ...result,
    status: 'ready',
    checksAvailable,
    ...(!checksAvailable ? { note: 'Checks are unavailable for this pull request.' } : {}),
    pullRequest: {
      number: pr.number,
      title: String(pr.title || 'Pull request').slice(0, 300),
      url: repositoryUrl + '/pull/' + pr.number,
      state: pr.state === 'OPEN' && pr.isDraft ? 'DRAFT' : pr.state,
      checks: parseChecks(pr.statusCheckRollup, slug)
    }
  };
}
