import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exchange } from './helpers/http-file-io.mjs';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';

let root, publicDir, server;
const binaryBytes = Buffer.from([0x00, 0x7f, 0x80, 0xff, 0x0d, 0x0a]);
const fixtures = [
  ['module.mjs', 'text/javascript; charset=utf-8', 'export const value = "✓";'],
  ['config.json', 'application/json', '{"title":"Текст"}\n'],
  ['icon.svg', 'image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg"><title>é</title></svg>'],
  ...[
    ['image 🌱.png', 'image/png'], ['icon.ico', 'image/x-icon'], ['photo.jpg', 'image/jpeg'],
    ['cover.webp', 'image/webp'], ['font.woff', 'font/woff'], ['font.woff2', 'font/woff2'],
    ['custom.asset', 'application/octet-stream']
  ].map(([name, mime]) => [name, mime, binaryBytes]),
  ['empty.bin', 'application/octet-stream', Buffer.alloc(0)]
];

before(async () => {
  // The server locates public/ relative to its own module. Isolate synthetic
  // assets from simultaneous builds and leave the actual public tree untouched.
  root = await mkdtemp(join(tmpdir(), 'gui-static-'));
  publicDir = join(root, 'public');
  const project = new URL('../', import.meta.url);
  for (const name of (await readdir(project)).filter(name => name.endsWith('.mjs'))) {
    await cp(new URL(name, project), join(root, name));
  }
  await cp(new URL('public/', project), publicDir, { recursive: true });
  await mkdir(join(publicDir, 'file-io'));
  for (const [name, , bytes] of fixtures) await writeFile(join(publicDir, 'file-io', name), bytes);
  const { createHandler } = await import(pathToFileURL(join(root, 'server.mjs')).href);
  server = createServer(await createHandler({ WORKSPACE_DIR: root }));
});
after(async () => { if (root) await rm(root, { recursive: true, force: true }); });

test('GET serves the exact file bytes and HEAD returns matching type and byte length', async () => {
  const assets = [
    ['index.html', 'text/html; charset=utf-8'], ['app.css', 'text/css; charset=utf-8'],
    ['app.js', 'text/javascript; charset=utf-8'],
    ...fixtures.map(([file, mime]) => ['file-io/' + file, mime])
  ];
  for (const [file, mime] of assets) {
    const bytes = await readFile(join(publicDir, file));
    const path = '/' + file.split('/').map(encodeURIComponent).join('/');
    for (const method of ['GET', 'HEAD']) {
      const { status, headers, body } = await exchange(server, method, path);
      const label = method + ' ' + file;
      assert.equal(status, 200, label);
      assert.equal(headers['content-type'], mime, label);
      assert.equal(headers['content-length'], String(bytes.length), label);
      assert.deepEqual(body, method === 'HEAD' ? Buffer.alloc(0) : bytes, label);
    }
  }
});

test('the root URL with a query serves the shipped index.html', async () => {
  const response = await exchange(server, 'GET', '/?theme=light');
  assert.equal(response.status, 200);
  assert.equal(response.headers['content-type'], 'text/html; charset=utf-8');
  assert.deepEqual(response.body, await readFile(join(publicDir, 'index.html')));
});

test('missing assets, directories and unsupported methods receive HTTP errors', async () => {
  for (const [method, path, status] of [
    ['GET', '/file-io/missing.png', 404], ['GET', '/file-io/', 404], ['POST', '/index.html', 405]
  ]) {
    const response = await exchange(server, method, path);
    assert.equal(response.status, status);
    assert.match(response.headers['content-type'], /^application\/json\b/);
    assert.ok(JSON.parse(response.body).error);
  }
  const missingHead = await exchange(server, 'HEAD', '/missing.css');
  assert.equal(missingHead.status, 404);
  assert.equal(missingHead.body.length, 0);
});
