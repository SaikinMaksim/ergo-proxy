import { randomUUID } from 'node:crypto';

// Each instance belongs to one CLI process. Only opaque, short-lived decision IDs
// are shared with the HTTP handler. The browser never supplies executable inputs.
export function toolPermissions(stdin, decisions, send) {
  const requests = new Map();
  function write(message) {
    return new Promise((resolve, reject) => {
      if (!stdin.writable || stdin.destroyed || stdin.writableEnded) return reject(new Error('Claude has stopped accepting input.'));
      stdin.write(JSON.stringify(message) + '\n', error => error ? reject(error) : resolve());
    });
  }
  function verdict(requestId, response) {
    return write({ type: 'control_response', response: {
      subtype: 'success', request_id: requestId, response
    }});
  }
  function remove(requestId) {
    const item = requests.get(requestId);
    if (!item) return;
    clearTimeout(item.timer);
    requests.delete(requestId);
    decisions.delete(item.id);
    return item;
  }
  async function withdrawn(requestId) {
    const item = remove(requestId);
    if (item) await send({ type: 'permission_closed', id: item.id, reason: 'Request withdrawn' });
  }
  async function handle(row) {
    const requestId = row.request_id;
    const request = row.request;
    if (typeof requestId !== 'string' || !requestId) throw new Error('Invalid control request from Claude.');
    if (requests.has(requestId)) throw new Error('Duplicate control request from Claude.');
    if (request?.subtype !== 'can_use_tool') {
      return write({ type: 'control_response', response: { subtype: 'error', request_id: requestId, error: 'Unsupported control request.' }});
    }
    const input = request.input;
    const detail = JSON.stringify(input, null, 2);
    if (!request.tool_name || !input || typeof input !== 'object' || Array.isArray(input) || detail.length > 256 * 1024) {
      return verdict(requestId, { behavior: 'deny', message: 'Tool arguments could not be displayed in full for approval.' });
    }
    const id = randomUUID();
    async function decide(allow, reason) {
      if (!remove(requestId)) return false;
      await verdict(requestId, allow ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: reason });
      await send({ type: 'permission_closed', id, reason });
      return true;
    }
    const timer = setTimeout(() => {
      decide(false, 'Permission request expired.').catch(() => {});
    }, 5 * 60 * 1000);
    timer.unref();
    requests.set(requestId, { id, timer });
    decisions.set(id, allow => decide(allow, allow ? 'Allowed once' : 'The user denied this tool call.'));
    await send({ type: 'permission', id, name: request.tool_name, detail });
  }
  function clear() {
    for (const id of requests.keys()) remove(id);
  }
  return { write, handle, withdrawn, clear };
}
