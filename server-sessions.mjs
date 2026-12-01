import { constants } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { clipText, toolSummary, toolResult } from './tool-transcript.mjs';

const sessionIdPattern = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const maxSessions = 100;
const maxEntries = 4096;
const headBytes = 32 * 1024;
const historyBytes = 2 * 1024 * 1024;
const maxMessages = 200;
const maxCharacters = 240_000;

function unavailable(error) {
  return ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code);
}

async function childDirectory(parent, name) {
  const full = join(parent, name);
  try {
    return await realpath(full) === full && (await lstat(full)).isDirectory() ? full : null;
  } catch (error) {
    if (unavailable(error)) return null;
    throw error;
  }
}

async function projectDirectories(workspace, settings) {
  let config;
  try {
    config = await realpath(settings.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'));
  } catch (error) {
    if (unavailable(error)) return [];
    throw error;
  }
  const projects = await childDirectory(config, 'projects');
  if (!projects) return [];
  let key = workspace.replace(/[^a-zA-Z0-9]/g, '-');
  const custom = settings.CLAUDE_CODE_PROJECT_DIR_NAME || '';
  if (settings.CLAUDE_CONFIG_DIR && /^[a-z\d_-]{1,64}$/i.test(custom) &&
      !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(custom)) key = custom;
  if (key.length <= 200) {
    const dir = await childDirectory(projects, key);
    return dir ? [dir] : [];
  }
  // CLI releases use a hashed suffix for long paths. Recheck cwd inside each log.
  const dirs = [];
  let seen = 0;
  for await (const entry of await opendir(projects)) {
    if (++seen > maxEntries) break;
    if (entry.isDirectory() && entry.name.startsWith(key.slice(0, 200) + '-')) {
      const dir = await childDirectory(projects, entry.name);
      if (dir) dirs.push(dir);
    }
  }
  return dirs;
}

async function readRange(file, start, length, size) {
  const buffer = Buffer.alloc(length);
  let used = 0;
  while (used < length) {
    const { bytesRead } = await file.read(buffer, used, length - used, start + used);
    if (!bytesRead) break;
    used += bytesRead;
  }
  const text = buffer.toString('utf8', 0, used);
  const lines = text.split('\n');
  if (start > 0) lines.shift();
  if (start + used < size) lines.pop();
  return lines;
}

function parseRows(lines) {
  const rows = [];
  for (const line of lines) {
    if (!line) continue;
    try {
      const row = JSON.parse(line);
      if (row && typeof row === 'object') rows.push(row);
    } catch { /* The CLI may still be appending its last record. */ }
  }
  return rows;
}

function mainRecord(row, id) {
  return !row.isSidechain && !row.agentId && (!row.sessionId || row.sessionId === id);
}

function conversationRecord(row) {
  return (row.type === 'user' || row.type === 'assistant') && row.type === row.message?.role;
}

function visibleRow(row) {
  return conversationRecord(row) && !row.isMeta && !row.isVisibleInTranscriptOnly && !row.isCompactSummary;
}

function transcriptMessage(row, results, workspace) {
  if (!visibleRow(row)) return null;
  const role = row.type;
  const content = row.message.content;
  const blocks = Array.isArray(content) ? content : [];
  const tools = [], parts = [];
  let text = typeof content === 'string' ? content : '';
  for (const block of blocks) {
    if (block?.type === 'text' && typeof block.text === 'string' && block.text) {
      const start = text.length;
      text += (start ? '\n' : '') + block.text;
      parts.push({type:'text', start, end:text.length});
    }
    if (role === 'assistant' && block?.type === 'tool_use' && typeof block.name === 'string' && tools.length < 12) {
      const tool = toolSummary(block, true, workspace);
      const result = results?.get(tool.id);
      if (result) Object.assign(tool, result);
      parts.push({type:'tool', index:tools.length});
      tools.push(tool);
    }
  }
  if (role === 'user' && /^\s*<(?:local-command-|command-(?:name|message)|system-reminder>|task-notification>)/.test(text)) return null;
  if (!text.trim() && !tools.length) return null;
  const message = { role, text };
  if (typeof row.timestamp === 'string' && Number.isFinite(Date.parse(row.timestamp))) message.time = row.timestamp;
  if (tools.length) message.tools = tools;
  if (tools.length && parts.length > 1) message.parts = parts;
  return message;
}

function resultsForBranch(rows, branch) {
  const assistantRows = new Set(branch.filter(row => row.type === 'assistant' && visibleRow(row)));
  const visibleIds = new Set(), results = new Map();
  for (const row of rows) {
    if (!Array.isArray(row.message?.content)) continue;
    if (assistantRows.has(row)) {
      for (const block of row.message.content) if (block?.type === 'tool_use' && block.id) visibleIds.add(block.id);
    } else if (row.type === 'user' && visibleRow(row)) {
      for (const block of row.message.content) {
        if (!visibleIds.has(block?.tool_use_id) || results.has(block.tool_use_id)) continue;
        const result = toolResult(block);
        if (result) results.set(result.id, result);
      }
    }
  }
  return results;
}

// A transcript can retain rows from before a rewind. Follow the newest main
// conversation leaf; progress and tool-result rows can link visible messages.
function currentBranch(rows) {
  const entries = rows.filter(row => typeof row.uuid === 'string');
  const leaf = entries.findLast(conversationRecord);
  if (!leaf || !entries.some(row => row.parentUuid)) return rows;
  const byId = new Map(entries.map(row => [row.uuid, row]));
  const assistantTurns = new Set();
  const seen = new Set();
  for (let row = leaf; row && !seen.has(row.uuid); row = byId.get(row.parentUuid)) {
    seen.add(row.uuid);
    if (row.type === 'assistant' && row.message?.id) assistantTurns.add(row.message.id);
  }
  // Parallel tool-result rows point to their own tool calls. Other content
  // blocks from the same model response still belong to this conversation.
  return entries.filter(row => seen.has(row.uuid) ||
    row.type === 'assistant' && assistantTurns.has(row.message?.id));
}

async function readSession(dir, id, workspace, includeMessages) {
  const path = join(dir, id + '.jsonl');
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = await file.stat();
    if (!st.isFile() || st.nlink !== 1 || !st.size || await realpath(path) !== path) return null;
    const tailBytes = includeMessages ? historyBytes : headBytes;
    const split = st.size > headBytes + tailBytes;
    let head, tail;
    if (split) {
      head = parseRows(await readRange(file, 0, headBytes, st.size));
      tail = parseRows(await readRange(file, st.size - tailBytes, tailBytes, st.size));
    } else {
      head = parseRows(await readRange(file, 0, st.size, st.size));
      tail = head;
    }
    const rows = (split ? head.concat(tail) : head).filter(row => mainRecord(row, id));
    // The path encoding is lossy (e.g. /a/b and /a-b). The directory name alone
    // must never grant access to another workspace's conversation.
    const scoped = rows.filter(row => conversationRecord(row) && typeof row.cwd === 'string');
    if (!scoped.length || scoped.some(row => !isAbsolute(row.cwd) || resolve(row.cwd) !== workspace)) return null;
    const first = rows.find(row => row.type === 'user' && transcriptMessage(row)?.text.trim());
    const named = rows.findLast(row => row.type === 'custom-title' && typeof row.customTitle === 'string');
    const label = named?.customTitle?.trim() || (first && transcriptMessage(first).text) || 'Claude Code session';
    const title = clipText(label.replace(/\s+/gu, ' ').trim(), 120);
    const session = { id, title, updatedAt: st.mtime.toISOString() };
    if (!includeMessages) return session;

    const mainRows = tail.filter(row => mainRecord(row, id));
    const branch = currentBranch(mainRows);
    const results = resultsForBranch(mainRows, branch);
    const messages = [];
    let remaining = maxCharacters;
    let truncated = split;
    for (let i = branch.length - 1; i >= 0; i--) {
      const message = transcriptMessage(branch[i], results, workspace);
      if (!message) continue;
      if (messages.length >= maxMessages || remaining === 0) { truncated = true; break; }
      const limit = Math.min(remaining, 32_000);
      if (message.text.length > limit) {
        message.text = clipText(message.text, Math.max(0, limit - 1)) + '…';
        truncated = true;
      }
      remaining -= message.text.length;
      if (message.parts) {
        message.parts = message.parts.filter(part => part.type !== 'text' || part.start < message.text.length);
        for (const part of message.parts) if (part.type === 'text') part.end = Math.min(part.end, message.text.length);
      }
      for (const tool of message.tools || []) {
        for (const key of Object.keys(tool.input || {})) {
          if (typeof tool.input[key] !== 'string') continue;
          if (tool.input[key].length > remaining) {
            tool.input[key] = clipText(tool.input[key], remaining);
            tool.inputTruncated = true;
          }
          remaining -= tool.input[key].length;
        }
        if (typeof tool.output === 'string') {
          if (tool.output.length > remaining) {
            tool.output = clipText(tool.output, remaining);
            tool.truncated = true;
          }
          remaining -= tool.output.length;
        }
        if (tool.inputTruncated || tool.truncated) truncated = true;
      }
      messages.push(message);
    }
    return { ...session, messages: messages.reverse(), truncated };
  } catch (error) {
    if (unavailable(error)) return null;
    throw error;
  } finally { await file?.close(); }
}

export function sessionHistory(workspace, settings = process.env) {
  return {
    async list() {
      const candidates = [];
      let seen = 0, truncated = false;
      for (const dir of await projectDirectories(workspace, settings)) {
        for await (const entry of await opendir(dir)) {
          if (++seen > maxEntries) { truncated = true; break; }
          if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
          const id = entry.name.slice(0, -6);
          if (!sessionIdPattern.test(id)) continue;
          try {
            const st = await lstat(join(dir, entry.name));
            if (st.isFile() && st.nlink === 1) candidates.push({ dir, id, time: st.mtimeMs });
          } catch (error) { if (!unavailable(error)) throw error; }
        }
      }
      candidates.sort((a, b) => b.time - a.time);
      const sessions = [];
      // File metadata is cheap. Bound transcript reads even in a very large or
      // colliding project directory and expose the limit in the response.
      if (candidates.length > maxSessions) truncated = true;
      for (let i = 0; i < Math.min(maxSessions, candidates.length); i += 8) {
        const batch = await Promise.all(candidates.slice(i, Math.min(i + 8, maxSessions)).map(
          c => readSession(c.dir, c.id, workspace, false)));
        sessions.push(...batch.filter(Boolean));
      }
      return { sessions, truncated };
    },
    async get(id) {
      if (!sessionIdPattern.test(id)) return null;
      for (const dir of await projectDirectories(workspace, settings)) {
        const session = await readSession(dir, id, workspace, true);
        if (session) return session;
      }
      return null;
    }
  };
}
