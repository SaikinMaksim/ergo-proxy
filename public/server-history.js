import { icon } from './icons.js';

export function browseServerSessions({dialog, close, request, onOpen, onManual, onConnect, workspace}) {
  dialog('Resume a session', '<div class="dlg-info">' + icon('folder-git-2', 16) +
    '<span id="history-workspace"></span></div><div class="searchbox">' + icon('search', 16) +
    '<input class="input" type="search" id="history-filter" aria-label="Filter server sessions" placeholder="Filter by title or session ID…"></div>' +
    '<p role="status" id="history-status">Reading server history…</p><div class="action-list" id="server-history-list"></div>' +
    '<div class="dlg-actions"><button class="secondary" id="history-manual">Enter session ID</button></div>');
  const list = document.getElementById('server-history-list');
  const status = document.getElementById('history-status');
  const search = document.getElementById('history-filter');
  const modal = list.closest('dialog');
  const isCurrent = () => list.isConnected && modal.open;
  document.getElementById('history-manual').onclick = onManual;
  document.getElementById('history-workspace').textContent = workspace || 'Server workspace';
  let items = [];
  let pending = false;
  let truncated = false;
  let error = false;

  function setStatus(message) {status.textContent = message;status.hidden = !message;}
  function showError(err, retry) {
    error = true;
    setStatus(err.message || 'Server history is unavailable.');
    list.replaceChildren();
    const action = document.createElement('button');
    action.className = 'secondary';
    action.textContent = err.status === 401 ? 'Connection settings' : 'Try again';
    action.onclick = err.status === 401 ? onConnect : retry;
    list.append(action);
  }
  async function importSession(id) {
    if (pending) return;
    pending = true;
    error = false;
    list.setAttribute('aria-busy','true');
    setStatus('Opening conversation…');
    try {
      const data = await (await request('/api/sessions/' + encodeURIComponent(id))).json();
      if (!isCurrent()) return;
      if (data.id !== id || !Array.isArray(data.messages)) throw new Error('The transcript could not be read.');
      close(); onOpen(data);
    } catch (e) {if(isCurrent()) showError(e, () => importSession(id));}
    finally {pending = false; list.removeAttribute('aria-busy');}
  }
  function draw() {
    if (pending || error) return;
    const q = search.value.toLowerCase().trim();
    const matches = items.filter(s => (s.title + ' ' + s.id).toLowerCase().includes(q));
    list.replaceChildren();
    const fmt = new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric'});
    for (const s of matches) {
      const row = document.createElement('button');
      row.type = 'button'; row.className = 'cmd-hit'; row.dataset.sessionId = s.id;
      row.innerHTML = '<span class="cmd-icon">' + icon('history',16) + '</span><span class="cmd-copy"><span class="cmd-title"></span><span class="cmd-snippet"></span></span>';
      row.querySelector('.cmd-title').textContent = s.title || 'Untitled session';
      const date = new Date(s.updatedAt);
      row.querySelector('.cmd-snippet').textContent = (Number.isNaN(date.getTime()) ? '' : fmt.format(date) + ' · ') + s.id.slice(0,8);
      row.onclick = () => importSession(s.id);
      list.append(row);
    }
    setStatus(!items.length ? 'No saved Claude Code sessions found in this workspace.' : !matches.length ? 'No matching sessions.' : truncated ? 'Showing a selection of recent sessions.' : '');
  }
  async function load() {
    pending = true; error = false;
    setStatus('Reading server history…');
    try {
      const data = await (await request('/api/sessions')).json();
      if (!isCurrent()) return;
      items = Array.isArray(data.sessions) ? data.sessions : [];
      truncated = !!data.truncated; pending = false; draw();
    } catch (e) {if(isCurrent()) showError(e, load);}
    finally {pending = false;}
  }
  search.oninput = draw;
  search.onkeydown = e => {
    if (e.key === 'Enter' && !e.repeat && !e.isComposing && e.keyCode !== 229 && !pending && !error)
      list.querySelector('button')?.click();
  };
  load();
}
