import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { devNull } from 'node:os';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const maxFiles = 60;
const maxFileBytes = 40 * 1024;
const maxDiffChars = 32 * 1024;

const encodingReason = 'Cannot export a text patch. The changed bytes are not valid UTF-8. Use Git locally to preserve the original bytes.';
const binaryReason = 'Cannot export a text patch for binary data. Use Git locally to preserve the original bytes.';
const partialReason = 'Cannot export the complete text patch from this excerpt. Use Git locally for the full change.';

function git(root, args, maxBuffer = 1024 * 1024, encoding = 'utf8') {
  return exec('git', ['--no-optional-locks', '--literal-pathspecs', ...args], {
    cwd: root, timeout: 8000, maxBuffer, encoding,
    env: { ...process.env, GIT_PAGER: 'cat', GIT_TERMINAL_PROMPT: '0' }
  }).then(({ stdout }) => stdout);
}

export async function currentBranch(root) {
  try {
    return (await git(root, ['symbolic-ref', '--short', 'HEAD'])).trim();
  } catch {
    return (await git(root, ['rev-parse', '--short', 'HEAD']).catch(() => '')).trim() || null;
  }
}

// Git accepts C-style octal escapes in a quoted patch filename.
function patchPath(prefix, path) {
  const name = prefix + '/' + path;
  return '"' + name.replace(/["\\\x00-\x1f\x7f]/g, c =>
    c === '"' || c === '\\' ? '\\' + c : '\\' + c.charCodeAt(0).toString(8).padStart(3,'0')
  ) + '"';
}

async function newFile(root, path) {
  const fullPath = resolve(root, path);
  if (!fullPath.startsWith(root.endsWith(sep) ? root : root + sep) || await realpath(fullPath) !== fullPath) {
    return { added: 0, removed: 0, diff: 'Link target is not previewed.', patchUnavailable: 'Cannot export an untracked symbolic link as a text patch here.' };
  }
  const file = await open(fullPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile()) return { added: null, removed: null, diff: '', patchUnavailable: 'Cannot export a text patch for this file type.' };
    const buffer = Buffer.alloc(maxFileBytes + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const result = await file.read(buffer, offset, buffer.length - offset, offset);
      if (!result.bytesRead) break;
      offset += result.bytesRead;
    }
    const partial = offset > maxFileBytes;
    const prefix = buffer.subarray(0, Math.min(offset, maxFileBytes));
    if (prefix.includes(0)) return { added: null, removed: null, diff: 'Binary file. Preview unavailable.', patchUnavailable: binaryReason };
    const source = decodePatch(prefix,partial);
    if (source === null) return {added:null, removed:null, diff:'', patchUnavailable:encodingReason};
    const lines = source ? source.replace(/\n$/, '').split('\n') : [];
    const dest = patchPath('b',path);
    const mode = stat.mode & 0o100 ? '100755' : '100644';
    const patch = ['diff --git ' + patchPath('a',path) + ' ' + dest, 'new file mode ' + mode];
    if (lines.length) {
      patch.push('--- /dev/null','+++ ' + dest,'@@ -0,0 +1,' + lines.length + ' @@',...lines.map(line => '+' + line));
    }
    if (!partial && source && !source.endsWith('\n')) patch.push('\\ No newline at end of file');
    const diff = patch.join('\n') + '\n';
    return {added:partial ? null : lines.length, removed:0, ...previewPatch(diff,partial)};
  } finally {
    await file.close();
  }
}

// Clipboard text encodes to UTF-8. Only offer it for bytes that survive decoding.
function decodePatch(bytes, limited = false) {
  try {
    return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes,{stream:limited});
  } catch { return null; }
}

function previewPatch(text, limited) {
  const truncated = limited || text.length > maxDiffChars;
  if (!truncated) return {diff:text, truncated:false};
  const excerpt = text.slice(0,maxDiffChars).replace(/[\uD800-\uDBFF]$/, '');
  return {diff:excerpt, truncated:true, patchUnavailable:partialReason};
}

async function trackDiff(root, path, base) {
  const baseArgs = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/', '--relative'];
  const [stats, patch] = await Promise.all([
    git(root, [...baseArgs, '--numstat', base, '--', path], 8192),
    git(root, [...baseArgs, base, '--', path], 128 * 1024, 'buffer')
      .then(bytes => ({ bytes, limited: false }))
      .catch(error => {
        if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return { bytes: error.stdout || Buffer.alloc(0), limited: true };
        throw error;
      })
  ]);
  const [added, removed] = stats.split('\t');
  const counts = {added:added === '-' ? null : Number(added) || 0, removed:removed === '-' ? null : Number(removed) || 0};
  if (added === '-' || removed === '-' || patch.bytes.includes(0)) {
    return {...counts, diff:'Binary file. Preview unavailable.', patchUnavailable:binaryReason};
  }
  const text = decodePatch(patch.bytes,patch.limited);
  if (text === null) return {...counts, diff:'', patchUnavailable:encodingReason};
  return {...counts, ...previewPatch(text,patch.limited)};
}

export async function changes(root) {
  const gitPrefix = await git(root, ['rev-parse', '--show-prefix'], undefined, 'buffer').catch(() => null);
  if (gitPrefix === null) return { files: [], repository: false };
  const prefixLength = gitPrefix.length - Number(gitPrefix.at(-1) === 10);
  const raw = await git(root, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', '--', '.'], undefined, 'buffer');
  // Never look up a file by a replacement character introduced while decoding its name.
  const entries = [];
  let start = 0;
  while (start < raw.length) {
    const end = raw.indexOf(0,start);
    if (end < 0) break;
    const bytes = raw.subarray(start + 3 + prefixLength,end);
    const path = decodePatch(bytes);
    const code = raw.toString('ascii',start,start + 2);
    if (path === null) {
      const shown = [...bytes].map(byte => byte >= 32 && byte < 127 && byte !== 92 ? String.fromCharCode(byte) : '\\x' + byte.toString(16).padStart(2,'0')).join('');
      entries.push({code,path:shown,invalidName:true});
    } else entries.push({code,path});
    start = end + 1;
  }
  const files = [];
  const base = (await git(root, ['rev-parse', '--verify', 'HEAD'])
    .catch(() => git(root, ['hash-object', '-t', 'tree', devNull]))).trim();
  for (let i = 0; i < Math.min(entries.length, maxFiles); i += 4) {
    const group = await Promise.all(entries.slice(i, Math.min(i + 4, maxFiles)).map(async ({ code, path, invalidName }) => {
      const status = code === '??' || code.includes('A') ? 'added' : code.includes('D') ? 'deleted' : 'modified';
      if (invalidName) return {path,status,added:null,removed:null,diff:'',patchUnavailable:'Cannot export a text patch. The filename contains non-UTF-8 bytes.'};
      try {
        const data = code === '??' ? await newFile(root, path) : await trackDiff(root, path, base);
        return { path, status, ...data };
      } catch {
        return { path, status, added: 0, removed: 0, diff: '', patchUnavailable:'Cannot export this patch. Refresh Changes to try again.' };
      }
    }));
    files.push(...group);
  }
  return { files, total: entries.length, truncated: entries.length > files.length, repository: true };
}
