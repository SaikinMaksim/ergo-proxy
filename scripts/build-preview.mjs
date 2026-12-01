import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const publicDir = path.join(root, 'public');
const output = path.join(root, 'outputs', 'ergo-proxy-preview.html');
const page = await readFile(path.join(publicDir, 'index.html'), 'utf8');

function assetPath(reference) {
  const resolved = path.resolve(publicDir, reference.replace(/^\//, ''));
  if (!resolved.startsWith(publicDir + path.sep)) {
    throw new Error(`Preview asset outside public/: ${reference}`);
  }
  return resolved;
}

function dataUrl(type, bytes) {
  return `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;
}

// Keep ES-module scoping and singleton behavior without requiring file:// fetches.
const imports = {};
const files = (await readdir(publicDir)).sort();
for (const name of files.filter(file => file.endsWith('.js'))) {
  const source = await readFile(path.join(publicDir, name), 'utf8');
  const bundled = source.replace(
    /(\b(?:from\s+|import\s*(?:\(\s*)?))(['"])(\.\/[^'"]+\.js)\2/g,
    (_, prefix, quote, reference) => prefix + quote + 'ergo-proxy/' + reference.slice(2) + quote,
  );
  imports['ergo-proxy/' + name] = dataUrl('text/javascript', bundled);
}

let html = page;
for (const [markup] of page.matchAll(/<link\b[^>]*>/gi)) {
  const rel = /\brel=["']([^"']+)["']/i.exec(markup)?.[1];
  const href = /\bhref=["']([^"']+)["']/i.exec(markup)?.[1];
  if (!href || href.startsWith('data:')) continue;
  if (rel === 'stylesheet') {
    const css = await readFile(assetPath(href), 'utf8');
    html = html.replace(markup, () => '<style>\n' + css + '\n</style>');
  } else if (rel === 'icon' && href.endsWith('.svg')) {
    const bytes = await readFile(assetPath(href));
    html = html.replace(markup, () => markup.replace(href, dataUrl('image/svg+xml', bytes)));
  }
}

const moduleTag = /<script\b(?=[^>]*\btype=["']module["'])(?=[^>]*\bsrc=["']([^"']+)["'])[^>]*>\s*<\/script>/i;
const entry = moduleTag.exec(html)?.[1];
if (!entry) throw new Error('Cannot identify frontend entry module in public/index.html');
const key = 'ergo-proxy/' + path.relative(publicDir, assetPath(entry));
if (!imports[key]) throw new Error(`Missing module: ${key}`);
html = html.replace(moduleTag, () => [
  '<script>window.ERGO_PROXY_PREVIEW = true;</script>',
  '<script type="importmap">' + JSON.stringify({ imports }) + '</script>',
  '<script type="module">import ' + JSON.stringify(key) + ';</script>',
].join('\n'));

await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, html);
console.log(`Built ${path.relative(root, output)} (${Buffer.byteLength(html)} bytes)`);
