import { icon } from './icons.js';

function snippet(text, query) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  const match = clean.toLocaleLowerCase().indexOf(query);
  const start = Math.max(0, match - 28);
  return (start ? '…' : '') + clean.slice(start, start + 110) + (clean.length > start + 110 ? '…' : '');
}

export function openPalette({ dialog, close, sessions, messagesFor, openSession, commands }) {
  dialog('Quick switcher', '<div class="searchbox">' + icon('search', 17) +
    '<input id="find-session" class="input" type="search" role="combobox" aria-label="Search sessions and commands" aria-controls="matches" aria-expanded="true" aria-autocomplete="list" placeholder="Search sessions or run a command…" autocomplete="off"></div>' +
    '<div id="matches" role="listbox" aria-label="Results"></div><div class="dialog-foot"><span><kbd>↑</kbd> <kbd>↓</kbd> Navigate</span><span><kbd>Enter</kbd> Open</span></div>');
  const input = document.getElementById('find-session');
  const results = document.getElementById('matches');
  let hits = [];
  let selected = 0;

  function activate(index) {
    if (!hits[index]) return;
    close();
    hits[index].run();
  }

  function select(index, scroll) {
    if (!hits.length) return;
    selected = (index + hits.length) % hits.length;
    for (const [i, node] of [...results.querySelectorAll('[role=option]')].entries()) {
      node.setAttribute('aria-selected', String(i === selected));
    }
    const node = document.getElementById('command-hit-' + selected);
    input.setAttribute('aria-activedescendant', node.id);
    if (scroll) node.scrollIntoView?.({block:'nearest'});
  }

  function appendHit(hit, parent) {
    const index = hits.push(hit) - 1;
    const row = document.createElement('button');
    row.className = 'cmd-hit';
    row.id = 'command-hit-' + index;
    row.type = 'button';
    row.tabIndex = -1;
    row.setAttribute('role', 'option');
    row.innerHTML = '<span class="cmd-icon">' + icon(hit.icon, 17) + '</span><span class="cmd-copy"><span class="cmd-title"></span></span>';
    row.querySelector('.cmd-title').textContent = hit.title;
    if (hit.description) {
      const detail = document.createElement('span');
      detail.className = 'cmd-snippet';
      detail.textContent = hit.description;
      row.querySelector('.cmd-copy').append(detail);
    }
    row.onpointermove = event => { if (event.pointerType === 'mouse') select(index, false); };
    row.onmousedown = e => e.preventDefault();
    row.onclick = () => activate(index);
    parent.append(row);
  }

  function draw() {
    const q = input.value.trim().toLocaleLowerCase();
    const groups = [];
    const found = [];
    for (const s of sessions) {
      const nameHit = s.title.toLocaleLowerCase().includes(q);
      const match = q && messagesFor(s).find(m => typeof m?.text === 'string' && m.text.toLocaleLowerCase().includes(q));
      if (!nameHit && !match) continue;
      found.push({title:s.title, icon:s.archived ? 'archive' : 'message-square',
        description:match ? snippet(match.text, q) : s.archived ? 'Archived session' : s.example ? 'Example session' : s.workspace || 'Server session',
        rank:nameHit ? 0 : 1, run:() => openSession(s.id)});
    }
    groups.push(['Sessions', found.sort((a,b) => a.rank-b.rank).slice(0,24)]);
    groups.push(['Commands', commands.filter(c => !q || (c.title + ' ' + (c.keywords || '')).toLocaleLowerCase().includes(q))]);
    hits = [];
    results.replaceChildren();
    for (const [label, rows] of groups) {
      if (!rows.length) continue;
      const group = document.createElement('div');
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', label);
      const heading = document.createElement('div');
      heading.className = 'command-group-label';
      heading.textContent = label;
      group.append(heading);
      rows.forEach(row => appendHit(row, group));
      results.append(group);
    }
    if (hits.length) select(0, false);
    else {
      input.removeAttribute('aria-activedescendant');
      const empty = document.createElement('p');
      empty.className = 'empty-list';
      empty.textContent = 'No matching sessions or commands.';
      results.append(empty);
    }
  }

  input.addEventListener('input', draw);
  input.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229 || !hits.length) return;
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); select(selected + 1, true); break;
      case 'ArrowUp': e.preventDefault(); select(selected - 1, true); break;
      case 'Enter': e.preventDefault(); if (!e.repeat) activate(selected); break;
    }
  });
  draw();
  input.focus();
}
