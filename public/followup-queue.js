// The HTTP acknowledgement and the conversation stream can arrive in either
// order. Only the stream boundary starts a new assistant message.
const serverStates = ['queued','recalled','dispatching','consumed','closed','unknown'];
const pendingStates = ['submitting','queued','recalling','dispatching','checking','unknown','consumed'];
const endpoint = '/api/chat/queue';

export function queueId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2,'0')).join('');
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}

export class FollowupQueue {
  constructor(sessionId, {request, changed, delivered, running}) {
    this.request = request;
    this.changed = changed;
    this.delivered = delivered;
    this.running = running;
    this.key = 'ergo-proxy:followups:' + sessionId;
    this.items = [];
    this.revision = 0;
    try {
      const saved = JSON.parse(sessionStorage.getItem(this.key) || '[]');
      this.items = saved.filter(item => item && typeof item.id === 'string' && typeof item.runId === 'string' &&
        typeof item.text === 'string' && Array.isArray(item.files));
      for (const item of this.items) {
        if (item.state !== 'consumed' && pendingStates.includes(item.state)) item.state = 'checking';
      }
    } catch { /* The current tab can still queue messages without storage. */ }
  }

  update() {
    this.revision++;
    try {
      if (this.items.length) sessionStorage.setItem(this.key, JSON.stringify(this.items));
      else sessionStorage.removeItem(this.key);
    } catch {}
    this.changed();
  }

  remove(item) {
    if (!this.items.includes(item)) return;
    this.items.splice(this.items.indexOf(item), 1);
    this.update();
  }

  boundary(runId, id) {
    const item = this.items.find(row => row.runId === runId && row.id === id);
    if (item) this.remove(item);
    return item;
  }

  apply(item, state) {
    if (!this.items.includes(item) || !serverStates.includes(state)) return;
    if (['recalled','closed'].includes(item.state)) return;
    if (item.state === 'consumed' && state !== 'consumed') return;
    if (item.state === 'dispatching' && ['queued','unknown'].includes(state)) return;
    item.state = state;
    if (state === 'consumed' && !this.running(item.runId)) {
      this.delivered(item);
      this.remove(item);
    } else this.update();
  }

  async check(item) {
    if (!this.items.includes(item)) return;
    const stateAtStart = item.state;
    try {
      const params = new URLSearchParams({runId:item.runId,id:item.id});
      const response = await this.request(endpoint + '?' + params, {signal:AbortSignal.timeout(6000)});
      const data = await response.json();
      if (data.id !== item.id || !serverStates.includes(data.state)) throw Error('Unexpected follow-up status.');
      if (item.state === stateAtStart) this.apply(item, data.state);
    } catch {
      if (item.state === stateAtStart) this.apply(item, 'unknown');
    }
  }

  async submit(item, prompt) {
    this.items.push(item);
    this.update();
    try {
      const response = await this.request(endpoint, {
        method:'POST', headers:{'Content-Type':'application/json'}, signal:AbortSignal.timeout(10000),
        body:JSON.stringify({runId:item.runId,id:item.id,prompt})
      });
      const data = await response.json();
      if (data.id !== item.id || !serverStates.includes(data.state)) throw Error('Unexpected queue acknowledgement.');
      if (['submitting','checking','unknown'].includes(item.state) || data.state !== 'queued') this.apply(item, data.state);
      if (item.state === 'queued' && !this.running(item.runId)) await this.check(item);
    } catch (error) {
      if (!this.items.includes(item) || item.state !== 'submitting') return;
      if ([400,401,403,413,429].includes(error.status)) this.apply(item,'closed');
      else await this.check(item);
    }
  }

  async recall(item) {
    if (item.state !== 'queued') return;
    item.state = 'recalling';
    this.update();
    try {
      const response = await this.request(endpoint, {
        method:'DELETE', headers:{'Content-Type':'application/json'}, signal:AbortSignal.timeout(10000),
        body:JSON.stringify({runId:item.runId,id:item.id})
      });
      const data = await response.json();
      if (data.id !== item.id || !serverStates.includes(data.state)) throw Error('Unexpected recall acknowledgement.');
      this.apply(item, data.state);
    } catch {
      if (this.items.includes(item) && item.state === 'recalling') await this.check(item);
    }
  }

  async ended(runId) {
    // Check the final server state even when the stream was lost during recall.
    for (const item of [...this.items]) {
      if (item.runId !== runId || !pendingStates.includes(item.state)) continue;
      if (item.state === 'consumed') { this.apply(item,'consumed'); continue; }
      await this.check(item);
      if (this.items.includes(item) && ['queued','dispatching'].includes(item.state)) {
        // A disconnect can reach the status endpoint just ahead of stream cleanup.
        await new Promise(resolve => setTimeout(resolve,300));
        if (this.items.includes(item) && ['queued','dispatching'].includes(item.state)) await this.check(item);
      }
    }
  }
}
