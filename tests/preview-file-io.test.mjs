import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { appendFile, cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const exec = promisify(execFile);

async function buildFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'ergo proxy preview '));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const dir of ['public', 'scripts']) {
    await cp(new URL('../' + dir, import.meta.url), join(root, dir), { recursive: true });
  }
  return {
    root,
    output: join(root, 'outputs', 'ergo-proxy-preview.html'),
    build: () => exec(process.execPath, [join(root, 'scripts', 'build-preview.mjs')], { cwd: root })
  };
}

// Link the actual entry point with Node's JS parser. An omitted dependency,
// an unresolved relative import or a missing named export must fail the test.
const linkEmbeddedModules = `
  import assert from 'node:assert/strict';
  import { readFile } from 'node:fs/promises';
  import { SourceTextModule } from 'node:vm';
  const html = await readFile(process.argv[1], 'utf8');
  const scripts = [...html.matchAll(/<script\\b([^>]*)>([\\s\\S]*?)<\\/script>/gi)];
  const bodyFor = type => scripts.find(([, attrs]) => attrs.includes('type="' + type + '"'))?.[2];
  const { imports } = JSON.parse(bodyFor('importmap'));
  const modules = new Map();
  for (const [name, url] of Object.entries(imports)) {
    assert.ok(url.startsWith('data:'), 'External module: ' + name);
    const source = await (await fetch(url)).text();
    modules.set(name, new SourceTextModule(source, { identifier: name }));
  }
  const entry = new SourceTextModule(bodyFor('module'));
  assert.ok(entry.dependencySpecifiers.length > 0, 'Missing module entry point');
  await entry.link((name, parent) => {
    assert.ok(modules.has(name), parent.identifier + ' cannot resolve ' + name);
    return modules.get(name);
  });
`;

test('the generated preview carries its frontend module graph and styles in one offline HTML file', async t => {
  const fixture = await buildFixture(t);
  await fixture.build();
  const html = await readFile(fixture.output, 'utf8');
  assert.match(html, /<style\b[^>]*>\s*[^<\s]/i);
  assert.doesNotMatch(html, /<link\b[^>]*\brel=["']stylesheet["']|<script\b[^>]*\bsrc\s*=/i);
  // Neither the compiler nor the frontend source files are available to the verifier.
  await rm(join(fixture.root, 'public'), { recursive: true });
  await rm(join(fixture.root, 'scripts'), { recursive: true });
  await exec(process.execPath, [
    '--experimental-vm-modules', '--input-type=module', '-e', linkEmbeddedModules, fixture.output
  ], { cwd: fixture.root });
});

test('stylesheet text and local SVG icon bytes survive embedding', async t => {
  const fixture = await buildFixture(t);
  const publicDir = join(fixture.root, 'public');
  const index = join(publicDir, 'index.html');
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><title>Файл 🎨</title></svg>');
  const rule = '.preview-io-marker::after { content: "Учёт $&"; }';
  await writeFile(join(publicDir, 'preview-icon.svg'), svg);
  await appendFile(join(publicDir, 'app.css'), '\n' + rule);
  const page = await readFile(index, 'utf8');
  await writeFile(index, page.replace('</head>', '<link rel="icon" href="./preview-icon.svg"></head>'));
  await fixture.build();

  const html = await readFile(fixture.output, 'utf8');
  assert.ok([...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].some(([, css]) => css.includes(rule)));
  const encoded = html.match(/<link\b[^>]*href="data:image\/svg\+xml;base64,([^"]+)"/i);
  assert.ok(encoded, 'Local SVG must be available offline');
  assert.deepEqual(Buffer.from(encoded[1], 'base64'), svg);
});

test('a missing stylesheet stops the build before it publishes a partial preview', async t => {
  const fixture = await buildFixture(t);
  await rm(join(fixture.root, 'public', 'app.css'));
  await assert.rejects(fixture.build(), error => error.code !== 0 && /app\.css/.test(error.stderr));
  await assert.rejects(readFile(fixture.output), { code: 'ENOENT' });
});
