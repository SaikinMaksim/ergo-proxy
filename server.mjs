import http from 'node:http';
import { execFile } from 'node:child_process';
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { currentBranch, changes } from './git-changes.mjs';
import { chatStream, validateChat } from './claude-stream.mjs';
import { sessionHistory } from './server-sessions.mjs';
import { createRunQueue, uuid } from './follow-up-queue.mjs';

import { getPullRequest } from './github-review.mjs';

const exec = promisify(execFile);
const publicDir = resolve(dirname(fileURLToPath(import.meta.url)), 'public');
const loopback = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const contentTypes = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.jpg': 'image/jpeg',
  '.webp': 'image/webp', '.woff': 'font/woff', '.woff2': 'font/woff2', '.json': 'application/json'
};

function json(res, code, payload) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
}

function originAllowed(req, token) {
  try {
    const host = new URL('http://' + req.headers.host);
    if (!req.headers.host || host.host.toLowerCase() !== req.headers.host.toLowerCase().replace(/:80$/, '')) return false;
    if (!token && !loopback.has(host.hostname)) return false;
    if (req.headers['sec-fetch-site'] === 'cross-site') return false;
    if (!req.headers.origin) return true;
    const origin = new URL(req.headers.origin);
    return ['https:', 'http:'].includes(origin.protocol) &&
      origin.host === new URL(origin.protocol + '//' + req.headers.host).host;
  } catch { return false; }
}

function authenticated(req, expectedHash) {
  if (!expectedHash) return true;
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return false;
  return timingSafeEqual(createHash('sha256').update(header.slice(7)).digest(), expectedHash);
}

async function body(req) {
  let total = 0;
  const chunks = [];
  for await (const chunk of req) {
    total += Buffer.byteLength(chunk);
    if (total > 256 * 1024) throw Object.assign(new Error('Request is too large.'), { status: 413 });
    chunks.push(Buffer.from(chunk));
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch { throw Object.assign(new Error('Expected JSON request body.'), { status: 400 }); }
}

async function serveAsset(pathname, req, res) {
  if (!['GET', 'HEAD'].includes(req.method)) return json(res, 405, { error: 'Method not allowed.' });
  if (pathname === '/') pathname = '/index.html';
  let path;
  try {
    const dir = await realpath(publicDir);
    path = await realpath(resolve(dir, '.' + decodeURIComponent(pathname)));
    if (!path.startsWith(dir + sep) || !(await stat(path)).isFile()) throw new Error();
  } catch { return json(res, 404, { error: 'File not found.' }); }
  const bytes = await readFile(path);
  res.writeHead(200, {
    'Content-Type': contentTypes[extname(path)] || 'application/octet-stream',
    'Cache-Control': 'no-cache', 'Content-Length': bytes.length
  });
  res.end(req.method === 'HEAD' ? undefined : bytes);
}

async function loadWorkspaces(settings) {
  let extra = {};
  const configured = settings.ERGO_PROXY_WORKSPACES ?? settings.RELAY_WORKSPACES;
  if (configured) {
    try { extra = JSON.parse(configured); }
    catch { throw new Error('ERGO_PROXY_WORKSPACES must be a JSON object mapping project IDs to absolute directory paths.'); }
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) {
      throw new Error('ERGO_PROXY_WORKSPACES must be a JSON object.');
    }
  }
  const paths = [['default', settings.WORKSPACE_DIR || process.cwd()]];
  for (const [id, path] of Object.entries(extra)) {
    if (id === 'default' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(id)) {
      throw new Error('Specify a unique project ID of 1–64 letters, digits, dots, underscores or hyphens; default is reserved.');
    }
    if (typeof path !== 'string' || !isAbsolute(path)) throw new Error('Additional workspace paths must be absolute.');
    paths.push([id, path]);
  }

  const workspaces = new Map(), directories = new Set();
  for (const [id, path] of paths) {
    const workspace = await realpath(path);
    const info = await stat(workspace, { bigint: true });
    if (!info.isDirectory()) throw new Error('Each configured workspace must be a directory.');
    const key = info.ino ? info.dev + ':' + info.ino : workspace;
    if (directories.has(key)) throw new Error('A workspace directory may only be configured once.');
    directories.add(key);
    workspaces.set(id, {
      id, name: basename(workspace) || 'Workspace', workspace,
      history: sessionHistory(workspace, settings), decisions: new Map(),
      binary: settings.CLAUDE_BIN || 'claude', active: false, recentRuns: new Map(), cliProbe: null, nextProbe: 0
    });
  }
  return workspaces;
}

async function gitDirectory(project) {
  try {
    const { stdout } = await exec('git',['rev-parse','--path-format=absolute','--git-common-dir'],{
      cwd:project.workspace, timeout:2500, maxBuffer:8192
    });
    return await realpath(stdout.trim());
  } catch { return null; }
}

async function configuredCheckouts(projects, current) {
  const gitDir = await gitDirectory(current);
  if (!gitDir) return [];
  const result = await Promise.all([...projects.values()].map(async project => {
    if (project !== current && await gitDirectory(project) !== gitDir) return null;
    return {id:project.id,name:project.name,branch:await currentBranch(project.workspace)};
  }));
  return result.filter(Boolean);
}

function cliAvailable(project) {
  if (!project.cliProbe || Date.now() >= project.nextProbe) {
    project.nextProbe = Date.now() + 30000;
    project.cliProbe = exec(project.binary, ['--version'], { cwd: project.workspace, timeout: 8000, maxBuffer: 65536 })
      .then(() => true, () => false);
  }
  return project.cliProbe;
}

export async function createHandler(settings = process.env) {
  const host = settings.HOST || '127.0.0.1';
  const token = settings.BRIDGE_TOKEN;
  if (!loopback.has(host) && !token) throw new Error('Set BRIDGE_TOKEN before binding to a non-loopback address.');
  const tokenHash = token ? createHash('sha256').update(token).digest() : null;
  const projects = await loadWorkspaces(settings);
  return async function handler(req, res) {
    try {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Frame-Options', 'DENY');
      const url = new URL(req.url, 'http://localhost');
      const path = url.pathname;
      if (!path.startsWith('/api/')) return await serveAsset(path, req, res);
      if (!originAllowed(req, token)) return json(res, 403, { error: 'Request origin is not allowed.' });
      if (!authenticated(req, tokenHash)) return json(res, 401, { error: 'A valid bridge token is required.' });
      const projectId = req.headers['x-ergo-proxy-workspace'] ?? req.headers['x-relay-workspace'] ?? 'default';
      const project = projects.get(projectId);
      if (!project) return json(res, 404, { error: 'Unknown workspace.' });
      if (path === '/api/workspaces') {
        if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed.' });
        const workspaces = Array.from(projects.values(), ({ id, name }) => ({ id, name }));
        return json(res, 200, { defaultId: 'default', workspaces });
      }
      const { workspace, history, decisions } = project;
      if (path === '/api/checkouts' || path === '/api/pull-request') {
        if (req.method !== 'GET') return json(res,405,{error:'Method not allowed.'});
        return json(res,200,path === '/api/checkouts' ?
          {checkouts:await configuredCheckouts(projects,project)} : await getPullRequest(workspace));
      }
      if (path === '/api/status' && req.method === 'GET') {
        const [branch, available] = await Promise.all([currentBranch(workspace), cliAvailable(project)]);
        return json(res, 200, { workspace: project.name, branch, available });
      }
      if (path === '/api/sessions' || path.startsWith('/api/sessions/')) {
        if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed.' });
        if (path === '/api/sessions') return json(res, 200, await history.list());
        const session = await history.get(path.slice('/api/sessions/'.length));
        return session ? json(res, 200, session) : json(res, 404, { error: 'Session not found in this workspace.' });
      }
      if (path === '/api/changes' && req.method === 'GET') {
        return json(res, 200, await changes(workspace));
      }
      const queueRoute = path === '/api/chat/queue';
      const chatRoute = ['/api/chat', '/api/permission'].includes(path);
      if ((queueRoute && ['GET', 'POST', 'DELETE'].includes(req.method)) || (chatRoute && req.method === 'POST')) {
        if (req.method !== 'GET' && req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
          return json(res, 415, { error: 'Send the request as application/json.' });
        }
        const input = req.method === 'GET' ? Object.fromEntries(url.searchParams) : await body(req);
        if (queueRoute) {
          if (typeof input?.runId !== 'string' || typeof input?.id !== 'string' || !uuid.test(input.runId) || !uuid.test(input.id)) {
            return json(res, 400, {error:'Provide a valid run ID and follow-up ID.'});
          }
          if (req.method === 'POST') {
            const error = validateChat({prompt: input.prompt});
            if (error) return json(res, 400, {id:input.id, state:'rejected', error});
          }
          const queue = project.recentRuns.get(input.runId);
          if (!queue) return json(res, req.method === 'GET' ? 404 : 409, {id:input.id, state:'unknown', error:'Unknown run.'});
          return json(res, ...queue.update(req.method, input.id, input.prompt));
        }
        if (path === '/api/permission') {
          if (typeof input?.id !== 'string' || typeof input?.allow !== 'boolean') {
            return json(res, 400, { error: 'Provide a permission ID and a boolean decision.' });
          }
          const decide = decisions.get(input.id);
          if (!decide || !await decide(input.allow)) return json(res, 404, { error: 'This permission request has closed.' });
          return json(res, 200, { ok: true });
        }
        const invalid = validateChat(input);
        if (invalid) return json(res, 400, { error: invalid });
        const runId = req.headers['x-ergo-proxy-run'] ?? input.runId;
        if (runId != null && (typeof runId !== 'string' || !uuid.test(runId) || (input.runId != null && input.runId !== runId))) {
          return json(res,400,{error:'Provide one valid run ID for this request.'});
        }
        if (project.active) return json(res, 409, { error: 'A turn is already running in this workspace.' });
        if (runId && project.recentRuns.has(runId)) return json(res, 409, {error:'This run ID has already been used.'});
        const queue = createRunQueue(project, runId);
        project.active = true;
        try { await chatStream(project, input, res, queue); }
        finally { project.active = false; }
        return;
      }
      const code = ['/api/status', '/api/changes', '/api/chat', '/api/chat/queue', '/api/permission'].includes(path) ? 405 : 404;
      return json(res, code, { error: code === 405 ? 'Method not allowed.' : 'Unknown API route.' });
    } catch (error) {
      if (res.destroyed || res.writableEnded) return;
      if (res.headersSent) return res.end();
      json(res, error.status || 500, { error: error.status ? error.message : 'The bridge could not complete the request.' });
    }
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const macLaunch = process.argv.includes('--open-on-mac');
  const host = macLaunch ? '127.0.0.1' : process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT ?? 4173);
  try {
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be an integer from 0 to 65535.');
    const server = http.createServer(await createHandler({...process.env, HOST:host}));
    server.on('error', error => {
      if (macLaunch && error.code === 'EADDRINUSE') {
        console.error('Port ' + port + ' is already in use. If you started Ergo Proxy earlier, use the URL in its Terminal window. To start a separate bridge, set PORT to an unused port.');
      } else console.error('Unable to start bridge:', error.message);
      process.exitCode = 1;
    });
    server.listen(port,host,() => {
      const url = 'http://' + (host.includes(':') ? '[' + host + ']' : host) + ':' + server.address().port;
      console.log('Bridge listening at ' + url);
      if (!macLaunch) return;
      console.log('Leave this Terminal window open while working. Press Control-C to stop the bridge.');
      // Closing the live response triggers the same queue and CLI cancellation
      // as disconnecting a browser. Let those child processes finish exiting.
      const stop = () => { server.close(); server.closeAllConnections(); };
      for (const signal of ['SIGINT','SIGTERM','SIGHUP']) process.once(signal,stop);
      if (process.env.ERGO_PROXY_NO_OPEN !== '1') {
        exec('/usr/bin/open',[url]).catch(() => console.error('Open ' + url + ' in your browser.'));
      }
    });
  } catch (error) {
    console.error('Unable to start bridge:',error.message);
    process.exitCode = 1;
  }
}
