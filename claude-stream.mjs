import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { toolPermissions } from './tool-permissions.mjs';
import { uuid } from './follow-up-queue.mjs';
import { toolSummary, toolResult } from './tool-transcript.mjs';
import { reportedTokens, reportedLimit } from './public/usage.js';

const maxRecord = 16 * 1024 * 1024;
const maxPrompt = 192 * 1024;
const modes = new Set(['default', 'plan', 'acceptEdits']);

export function validateChat(input) {
  if (!input || typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > maxPrompt) {
    return 'Enter a prompt under 192 KiB.';
  }
  if (input.runId != null && (typeof input.runId !== 'string' || !uuid.test(input.runId))) return 'Invalid run ID.';
  if (input.sessionId != null && !uuid.test(String(input.sessionId))) return 'Invalid session ID.';
  if (input.mode != null && !modes.has(input.mode)) return 'Unknown permission mode.';
  if (input.model != null && (typeof input.model !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/.test(input.model))) return 'Invalid model ID.';
  return null;
}

function stop(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const signal = value => {
    try {
      if (process.platform === 'win32') child.kill(value);
      else process.kill(-child.pid, value);
    } catch { /* The process already exited. */ }
  };
  signal('SIGTERM');
  const timer = setTimeout(() => signal('SIGKILL'), 2200);
  timer.unref();
  child.once('close', () => clearTimeout(timer));
}

async function* records(stream) {
  stream.setEncoding('utf8');
  let pending = '';
  for await (const chunk of stream) {
    pending += chunk;
    let offset;
    while ((offset = pending.indexOf('\n')) >= 0) {
      if (offset > maxRecord) throw new Error('Claude returned an oversized stream record.');
      const line = pending.slice(0, offset).trim();
      pending = pending.slice(offset + 1);
      if (line) yield JSON.parse(line);
    }
    if (pending.length > maxRecord) throw new Error('Claude returned an oversized stream record.');
  }
  if (pending.trim()) yield JSON.parse(pending);
}

async function runTurn(config, input, send, signal, queued) {
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json',
    '--permission-prompt-tool', 'stdio', '--verbose', '--include-partial-messages',
    '--permission-mode', input.mode || 'default'];
  if (input.sessionId) args.push('--resume', input.sessionId);
  if (input.model) args.push('--model', input.model);
  const env = { ...process.env };
  delete env.BRIDGE_TOKEN;
  const child = spawn(config.binary, args, {
    cwd: config.workspace, env, shell: false, windowsHide: true,
    detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe']
  });
  const result = new Promise(resolve => {
    child.once('error', error => resolve({ error }));
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  const permissions = toolPermissions(child.stdin, config.decisions, send);
  const cancel = () => { permissions.clear(); stop(child); };
  signal.addEventListener('abort', cancel, {once:true});
  if (signal.aborted) cancel();
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-4096); });
  child.stdin.on('error', () => { /* An early CLI exit is reported by the child. */ });
  let session = null;
  let receivedResult = false;
  let emittedText = false;
  let resultError;
  let currentId = '';
  const streamed = new Set();
  const toolIds = new Set();
  const resultIds = new Set();
  const streamedTools = new Map();
  async function sendTool(block, inputTruncated = false) {
    const tool = toolSummary(block, false, config.workspace);
    if (tool.id && toolIds.has(tool.id)) return;
    if (tool.id) toolIds.add(tool.id);
    if (inputTruncated) tool.inputTruncated = true;
    await send({ type: 'tool', ...tool });
  }
  try {
    // Wait for the executable to start. An immediate stdin write can mask a
    // missing CLI with a broken-pipe error, especially on macOS.
    try { await once(child, 'spawn'); }
    catch (error) {
      if (error.code === 'ENOENT') throw new Error('Claude Code CLI was not found on the server.');
      throw error;
    }
    if (signal.aborted) return;
    await permissions.write({
      type: 'user', session_id: input.sessionId || '', parent_tool_use_id: null,
      message: { role: 'user', content: input.prompt }
    });
    if (queued) {
      // The write callback acknowledges delivery into the resumed CLI's stdin.
      // No response events can precede this transcript boundary.
      queued.state = 'consumed';
      delete queued.prompt;
      await send({type:'queue_consumed', id:queued.id});
    }
    for await (const row of records(child.stdout)) {
      if (signal.aborted) break;
      if (!session && row.session_id && uuid.test(row.session_id)) {
        session = row.session_id;
        await send({ type: 'session', id: session });
      }
      if (row.type === 'control_request') {
        await permissions.handle(row);
        continue;
      }
      if (row.type === 'control_cancel_request') {
        await permissions.withdrawn(row.request_id);
        continue;
      }
      if (row.parent_tool_use_id || row.isSidechain || row.agentId || row.isMeta) continue;
      if (row.type === 'rate_limit_event') {
        const limit = reportedLimit(row.rate_limit_info);
        if (limit) await send({type:'rate_limit', ...limit});
        continue;
      }
      if (row.type === 'stream_event') {
        const ev = row.event;
        if (ev?.type === 'message_start') {
          currentId = ev.message?.id || '';
          streamedTools.clear();
        }
        if (ev?.type === 'content_block_start' && ev.content_block?.type === 'tool_use' && ev.content_block.id) {
          streamedTools.set(ev.index, { block: ev.content_block, json: '', limited: false });
        }
        const partial = streamedTools.get(ev?.index);
        if (partial && ev?.delta?.type === 'input_json_delta' && typeof ev.delta.partial_json === 'string') {
          if (partial.json.length + ev.delta.partial_json.length <= maxRecord && !partial.limited) {
            partial.json += ev.delta.partial_json;
          } else {
            partial.limited = true;
            partial.json = '';
          }
        }
        if (partial && ev?.type === 'content_block_stop') {
          streamedTools.delete(ev.index);
          let toolInput = partial.block.input;
          if (partial.json) {
            try { toolInput = JSON.parse(partial.json); }
            catch { partial.limited = true; }
          }
          await sendTool({ ...partial.block, input: toolInput }, partial.limited);
        }
        if (ev?.delta?.type === 'text_delta' && ev.delta.text) {
          streamed.add(currentId);
          emittedText = true;
          await send({ type: 'text', text: ev.delta.text });
        }
      }
      if (row.type === 'assistant') {
        for (const block of row.message?.content || []) {
          if (block.type === 'text' && block.text && !streamed.has(row.message?.id || '') && !streamed.has('')) {
            emittedText = true;
            await send({ type: 'text', text: block.text });
          }
          if (block.type === 'tool_use') await sendTool(block);
        }
      }
      if (row.type === 'user' && Array.isArray(row.message?.content)) {
        for (const block of row.message.content) {
          if (!toolIds.has(block?.tool_use_id) || resultIds.has(block.tool_use_id)) continue;
          const details = toolResult(block);
          if (!details) continue;
          resultIds.add(details.id);
          await send({ type: 'tool_result', ...details });
        }
      }
      if (row.type === 'result') {
        receivedResult = true;
        permissions.clear();
        child.stdin.end();
        const counts = reportedTokens(row.usage);
        if (counts) await send({type:'usage', counts});
        if (row.is_error || row.subtype && row.subtype !== 'success') {
          resultError = String(row.result || row.errors?.join('\n') || 'Claude could not complete the request.').slice(-4000);
        } else {
          if (!emittedText && typeof row.result === 'string') {
            emittedText = true;
            await send({ type: 'text', text: row.result });
          }
          for (const denied of row.permission_denials || []) {
            const tool = toolSummary({ id:denied.tool_use_id, name:denied.tool_name, input:denied.tool_input });
            if (!tool.id || !toolIds.has(tool.id)) {
              await send({ type:'tool', ...tool, detail:'Permission denied · ' + tool.detail });
              if (tool.id) toolIds.add(tool.id);
            }
            if (tool.id && !resultIds.has(tool.id)) {
              resultIds.add(tool.id);
              await send({ type:'tool_result', id:tool.id, output:'Permission denied.', isError:true, truncated:false });
            }
          }
        }
      }
    }
    const exit = await result;
    if (resultError) throw new Error(resultError);
    if (!signal.aborted && (exit.error || exit.code !== 0 || !receivedResult)) {
      throw new Error(stderr.trim() || exit.error?.message || 'Claude stopped before completing the response.');
    }
    return session || input.sessionId;
  } finally {
    permissions.clear();
    stop(child);
    await result;
    signal.removeEventListener('abort', cancel);
  }
}

export async function chatStream(config, input, res, queue) {
  const controller = new AbortController();
  const cancel = () => {
    // A write already in progress may still succeed. Leave only that receipt
    // pending until its stdin callback resolves.
    queue.close({writeInProgress:true});
    controller.abort();
  };
  res.once('close', cancel);
  async function send(event) {
    if (controller.signal.aborted || res.destroyed || res.writableEnded) return;
    if (!res.write(JSON.stringify(event) + '\n')) {
      try { await once(res, 'drain', {signal:controller.signal}); }
      catch (error) { if (!controller.signal.aborted) throw error; }
    }
  }
  let failure;
  try {
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no'
    });
    res.flushHeaders?.();
    if (res.destroyed) cancel();
    let turn = input;
    let item;
    while (!controller.signal.aborted) {
      const sessionId = await runTurn(config, turn, send, controller.signal, item);
      if (controller.signal.aborted) break;
      item = queue.claim();
      if (!item) break;
      if (!sessionId) throw new Error('Claude did not report a session ID for the queued follow-up.');
      turn = {...input, sessionId, prompt:item.prompt};
    }
  } catch (error) {
    failure = error instanceof SyntaxError ? 'Claude returned an invalid stream record.' : error.message;
  } finally {
    try {
      for (const id of queue.close()) await send({type:'queue_closed', id});
      await send(failure ? {type:'error', message:failure} : {type:'done'});
    } finally {
      res.off('close', cancel);
      if (!res.destroyed && !res.writableEnded) res.end();
    }
  }
}
