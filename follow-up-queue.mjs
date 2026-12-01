import { createHash } from 'node:crypto';

export const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

const maxPending = 8;
const maxItems = 128;
const maxRecentRuns = 32;

// Keep prompt text only until a turn claims it. Retain bounded receipts so a
// lost acknowledgement or late recall cannot cause a second delivery.
export function createRunQueue(project, runId) {
  const entries = new Map();
  let open = true;
  const queue = {
    update(method, id, prompt) {
      const item = entries.get(id);
      const reply = (status, state, error) => [status, error ? {id, state, error} : {id, state}];
      if (method === 'GET') return item ? reply(200, item.state) : reply(404, 'unknown', 'Unknown follow-up.');
      if (method === 'DELETE') {
        if (!item) return reply(409, 'unknown', 'Unknown follow-up.');
        if (item.state === 'queued') {
          item.state = 'recalled';
          delete item.prompt;
        }
        return item.state === 'recalled' ? reply(200, item.state) :
          reply(409, item.state, 'This follow-up can no longer be recalled.');
      }
      const signature = createHash('sha256').update(prompt).digest('hex');
      if (item) return item.signature === signature ? reply(200, item.state) :
        reply(409, item.state, 'This follow-up ID already belongs to a different prompt.');
      if (!open) return reply(409, 'closed', 'This run has ended.');
      if (entries.size >= maxItems || [...entries.values()].filter(row => row.state === 'queued').length >= maxPending) {
        return reply(429, 'rejected', 'This run has reached its follow-up queue limit.');
      }
      entries.set(id, {id, state:'queued', signature, prompt});
      return reply(200, 'queued');
    },
    claim() {
      if (!open) return;
      for (const item of entries.values()) {
        if (item.state !== 'queued') continue;
        item.state = 'dispatching';
        return item;
      }
    },
    close({writeInProgress = false} = {}) {
      open = false;
      const unsent = [];
      for (const item of entries.values()) {
        if (item.state !== 'queued' && (item.state !== 'dispatching' || writeInProgress)) continue;
        item.state = 'closed';
        delete item.prompt;
        unsent.push(item.id);
      }
      return unsent;
    }
  };
  if (runId) {
    project.recentRuns.set(runId, queue);
    if (project.recentRuns.size > maxRecentRuns) project.recentRuns.delete(project.recentRuns.keys().next().value);
  }
  return queue;
}
