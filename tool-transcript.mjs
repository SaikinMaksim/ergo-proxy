import { relative, resolve, isAbsolute, sep } from 'node:path';

// Pick the displayable fields of built-in coding tools. A raw tool payload can
// include binary blocks, full document snapshots and other internal metadata.
const inputFields = {
  Bash: ['command', 'description', 'timeout', 'run_in_background'],
  Edit: ['file_path', 'old_string', 'new_string', 'replace_all'],
  Write: ['file_path', 'content']
};
const maxInput = 16_384;
const maxOutput = 24_576;

function isBinaryText(text) {
  return text.includes('\u0000') || /data:[^\s,]{0,160};base64,/i.test(text);
}

export function clipText(text, length) {
  if (text.length <= length) return text;
  // Avoid returning one half of a UTF-16 surrogate pair.
  const end = length > 0 && /[\uD800-\uDBFF]/.test(text[length - 1]) ? length - 1 : length;
  return text.slice(0, end);
}

export function toolSummary(block, history = false, workspace) {
  const name = typeof block.name === 'string' ? block.name.slice(0, 100) : 'Tool';
  const raw = block.input || {};
  const legacy = raw.file_path ?? raw.path ?? raw.command ?? raw.pattern ?? raw.query ?? raw.description;
  const detail = typeof legacy === 'string' && !isBinaryText(legacy) ? clipText(legacy, history ? 240 : 1800) : '';
  const summary = { name, detail };
  if (typeof block.id === 'string' && block.id.length <= 256 && block.id) summary.id = block.id;
  const fields = Object.hasOwn(inputFields, name) ? inputFields[name] : null;
  if (!fields) return summary;
  const input = {};
  let truncated = false;
  const strings = fields.filter(key => typeof raw[key] === 'string' && raw[key].length);
  // Reserve room for both versions of a long Edit, even when old_string is huge.
  const perField = Math.floor(maxInput / Math.max(strings.length, 1));
  for (const key of fields) {
    const value = raw[key];
    if (typeof value === 'string') {
      if (isBinaryText(value)) { truncated = true; continue; }
      input[key] = clipText(value, perField);
      if (input[key].length < value.length) truncated = true;
    } else if (typeof value === 'boolean' || Number.isFinite(value)) input[key] = value;
  }
  if (workspace && typeof input.file_path === 'string' && !truncated) {
    const localPath = relative(workspace, resolve(workspace, input.file_path));
    if (localPath && localPath !== '..' && !localPath.startsWith('..' + sep) && !isAbsolute(localPath)) {
      summary.workspacePath = localPath.split(sep).join('/');
    }
  }
  summary.input = input;
  if (truncated) summary.inputTruncated = true;
  return summary;
}

export function toolResult(block) {
  if (block?.type !== 'tool_result' || typeof block.tool_use_id !== 'string' ||
      !block.tool_use_id || block.tool_use_id.length > 256) return null;
  const content = block.content;
  const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
  let output = '', truncated = false;
  for (const part of Array.isArray(blocks) ? blocks : []) {
    if (part?.type !== 'text' || typeof part.text !== 'string' || isBinaryText(part.text)) {
      truncated = true;
      continue;
    }
    const separator = output ? '\n' : '';
    const left = maxOutput - output.length;
    const clipped = clipText(separator + part.text, Math.max(left, 0));
    output += clipped;
    if (clipped.length !== separator.length + part.text.length) { truncated = true; break; }
  }
  return { id: block.tool_use_id, output, isError: block.is_error === true, truncated };
}
