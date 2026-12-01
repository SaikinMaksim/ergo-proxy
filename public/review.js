import { reviewRecords } from './record-store.js';
import { captureReviewLocation, restoreReviewLocation, trackReviewLocation } from './review-location.js';
import {icon} from './icons.js';

function exampleFile(path, hunks) {
  const diff = ['diff --git a/' + path + ' b/' + path, '--- a/' + path, '+++ b/' + path, ...hunks].join('\n');
  return {
    path,
    status: 'M',
    added: hunks.filter(line => line.startsWith('+')).length,
    removed: hunks.filter(line => line.startsWith('-')).length,
    diff
  };
}

export const sampleFiles = [
  exampleFile('src/components/CommandMenu.tsx', [
    '@@ -28,3 +28,6 @@',
    "   const [query, setQuery] = useState('');",
    '-  const results = commands;',
    '+  const results = useMemo(() => {',
    '+    const term = query.trim().toLowerCase();',
    '+    return commands.filter(cmd => cmd.label.toLowerCase().includes(term));',
    '+  }, [commands, query]);',
    '   const active = results[activeIndex];',
    '@@ -49,8 +52,17 @@',
    '   function navigate(event: KeyboardEvent) {',
    '-    if (event.key === "ArrowDown") setActiveIndex(activeIndex + 1);',
    '-    if (event.key === "ArrowUp") setActiveIndex(activeIndex - 1);',
    '-    if (event.key === "Enter") {',
    '-      run(commands[activeIndex]);',
    '+    const count = results.length;',
    '+    if (!count) return;',
    '+    if (event.key === "ArrowDown" || event.key === "ArrowUp") {',
    '+      event.preventDefault();',
    '+      const step = event.key === "ArrowDown" ? 1 : -1;',
    '+      setActiveIndex(index => {',
    '+        const next = Math.min(index, count - 1) + step;',
    '+        return (next + count) % count;',
    '+      });',
    '+      return;',
    '+    }',
    '+    if (event.key === "Enter" && active) {',
    '+      event.preventDefault();',
    '+      run(active);',
    '     }',
    '-    event.stopPropagation();',
    '   }'
  ]),
  exampleFile('src/hooks/useCommandMenu.ts', [
    '@@ -11,4 +11,14 @@',
    '   useEffect(() => {',
    '-    window.addEventListener("keydown", handleKey);',
    '-    return () => window.removeEventListener("keydown", handleKey);',
    '+    const onKey = (event: KeyboardEvent) => {',
    '+      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {',
    '+        event.preventDefault();',
    '+        setOpen(value => !value);',
    '+      }',
    '+      if (event.key === "Escape") {',
    '+        setOpen(false);',
    '+      }',
    '+    };',
    '+',
    '+    window.addEventListener("keydown", onKey);',
    '+    return () => window.removeEventListener("keydown", onKey);',
    '   }, []);'
  ]),
  exampleFile('src/styles/command-menu.css', [
    '@@ -1,5 +1,10 @@',
    '-.menu {',
    '-  border: 0;',
    '+.command-menu {',
    '+  border: 1px solid var(--border-subtle);',
    '+  border-radius: 12px;',
    ' }',
    '-.menu input { outline: none;',
    '+.command-menu input:focus-visible {',
    '+  outline: 2px solid var(--accent);',
    '+}',
    '+.command-empty {',
    '+  color: var(--text-muted);',
    ' }'
  ])
];

const collapsedSections = new WeakMap();

function element(tag, className = '', text) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (text !== undefined) item.textContent = text;
  return item;
}

function glyph(name, size = 16) {
  const span = element('span', 'rv-icon');
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = icon(name, size);
  return span;
}

function button(label, className, handler) {
  const item = element('button', className);
  item.type = 'button';
  item.setAttribute('aria-label', label);
  item.addEventListener('click', handler);
  return item;
}

function filesFor(opts) {
  return opts.files ?? (opts.session?.example && opts.session?.sampleKind !== 'read-only' ? sampleFiles : []);
}

function fileKind(path) {
  const ext = path.split('.').pop().toLowerCase();
  const known = ['tsx','ts','js','jsx','json','css','scss','html','md','py','rs','go','vue','yml','yaml','sh'];
  return known.includes(ext) ? ext : 'file';
}

function fileBadge(path) {
  const kind = fileKind(path);
  const badge = element('span', 'rv-type rv-type-' + kind, kind === 'file' ? '·' : kind.toUpperCase());
  badge.setAttribute('aria-hidden', 'true');
  return badge;
}

function statusText(status) {
  const value = String(status || '').trim();
  if (value === 'added') return 'Added';
  if (value === 'deleted') return 'Deleted';
  if (value === '??' || value === 'untracked') return 'Untracked';
  if (value.includes('U')) return 'Conflicted';
  if (value.includes('R')) return 'Renamed';
  if (value.includes('D')) return 'Deleted';
  if (value.includes('A')) return 'Added';
  return 'Modified';
}

function counts(file) {
  const stats = element('span', 'rv-counts');
  if (Number.isFinite(file.added) && Number.isFinite(file.removed)) {
    stats.append(element('span', 'rv-add-count', '+' + file.added), element('span', 'rv-del-count', '−' + file.removed));
    stats.setAttribute('aria-label', file.added + ' additions, ' + file.removed + ' deletions');
  }
  return stats;
}

function workspaceName(opts) {
  if (opts.session?.example && !opts.workspace) return 'ergo-proxy-web';
  return String(opts.workspace || '').split(/[\\/]/).filter(Boolean).pop() || '—';
}

function displayModel(model, isExample) {
  const labels = {sonnet: 'Sonnet', opus: 'Opus', haiku: 'Haiku', default: 'Server default'};
  return labels[model] || model || (isExample ? 'Sonnet' : 'Server default');
}
function displayMode(mode) {
  return ({plan:'Plan',acceptEdits:'Accept edits',default:'Default'})[mode] || 'Default';
}

function detail(label, value, iconName, mono = false) {
  const row = element('div', 'rv-detail-row');
  const term = element('dt', 'rv-detail-key');
  term.append(glyph(iconName, 15), label);
  const display = element('dd', mono ? 'rv-detail-value rv-mono' : 'rv-detail-value', value);
  display.dataset.detail = label;
  display.title = value;
  row.append(term, display);
  return row;
}

function section(container, state, title, child, counter) {
  const item = element('section', 'rv-section');
  const heading = element('h3', 'rv-heading');
  const toggle = button(title, 'rv-section-toggle', () => {
    if (state.has(title)) state.delete(title);
    else state.add(title);
    update();
  });
  const titleEl = element('span', 'rv-section-name', title);
  const arrow = glyph('chevron-down', 14);
  arrow.classList.add('rv-fold');
  toggle.append(titleEl);
  if (counter !== undefined) toggle.append(element('span', 'rv-badge-count', String(counter)));
  toggle.append(arrow);
  function update() {
    child.hidden = state.has(title);
    toggle.setAttribute('aria-expanded', String(!child.hidden));
  }
  update();
  heading.append(toggle);
  item.append(heading, child);
  container.append(item);
}

function fileList(opts, files) {
  const list = element('div', 'rv-files');
  files.forEach(file => {
    const row = button('Review ' + file.path, 'rv-file', () => opts.openReview?.(file.path));
    row.title = file.path;
    if (opts.selectedPath === file.path) row.classList.add('rv-file-selected');
    row.append(fileBadge(file.path), element('span', 'rv-filename', file.path.split('/').pop()), counts(file));
    list.append(row);
  });
  return list;
}

function fileState(opts, compact) {
  let title = 'No changed files';
  let note = 'Working tree changes will appear here.';
  let symbol = 'file-diff';
  if (opts.loading) {
    title = 'Checking changes…';
    note = '';
    symbol = 'refresh-cw';
  } else if (opts.error) {
    title = 'Couldn’t load changes';
    note = String(opts.error.message || opts.error);
  }
  const state = element('div', compact ? 'rv-state-compact' : 'rv-state');
  if (!compact) state.append(glyph(symbol, 25));
  state.append(element('strong', '', title));
  if (note && (!compact || opts.error)) state.append(element('span', 'rv-state-note', note));
  if (opts.error && opts.onRefresh && !opts.loading) {
    const retry = button('Retry loading changes', 'rv-retry', opts.onRefresh);
    retry.textContent = 'Try again';
    state.append(retry);
  }
  if (opts.loading) state.setAttribute('role', 'status');
  return state;
}

function activityItems(session) {
  if (session?.example && session.sampleKind !== 'read-only') {
    return [
      {symbol: 'message-square', label: 'Session started'},
      {symbol: 'search', label: 'Read command menu files'},
      {symbol: 'file-diff', label: 'Updated 3 files'},
      {symbol: 'check', label: 'Response completed'}
    ];
  }
  const entries = [];
  const messages = session?.messages || [];
  for (let i=messages.length-1; i>=0 && entries.length<5; i--) {
    const msg = messages[i];
    if (msg.role === 'user') entries.push({symbol: 'message-square', label: 'Message sent'});
    if (msg.role === 'assistant') {
      if (msg.error) entries.push({symbol: 'activity', label: 'Run error'});
      else if (msg.text || msg.content) entries.push({symbol: 'message-square', label: 'Assistant response'});
      const tools = msg.tools || [];
      for (let j=tools.length-1; j>=0 && entries.length<5; j--)
        entries.push({symbol:'activity', label:String(tools[j].name || 'Tool call')});
    }
  }
  if (entries.length < 5) entries.push({symbol:'message-square', label:'Session created'});
  return entries.reverse();
}

export function updateInspectorSession(container, session) {
  const list = container.querySelector('.rv-timeline');
  if (!list) return;
  for (const [label,value] of [['Model',displayModel(session?.model,session?.example)],['Mode',displayMode(session?.mode)]]) {
    const field = container.querySelector('[data-detail="'+label+'"]');
    if (field && field.title !== value) { field.textContent = value; field.title = value; }
  }
  const events = activityItems(session);
  const signature = JSON.stringify(events);
  if (list.dataset.events === signature) return;
  list.dataset.events = signature;
  const fragment = document.createDocumentFragment();
  for (const [i, event] of events.entries()) {
    const row = element('li', 'rv-event');
    const marker = glyph(event.symbol, 11);
    marker.classList.add('rv-marker');
    if (i === 0) marker.classList.add('rv-marker-start');
    row.append(marker, element('span', '', event.label));
    fragment.append(row);
  }
  list.replaceChildren(fragment);
}

function aggregate(files) {
  const known = files.filter(file => Number.isFinite(file.added) && Number.isFinite(file.removed));
  if (known.length !== files.length) return {};
  return known.reduce((total, file) => ({
    added: total.added + file.added,
    removed: total.removed + file.removed
  }), {added: 0, removed: 0});
}

export function renderInspector(container, opts = {}) {
  const tab = opts.tab === 'changes' || opts.tab === 'Changes' ? 'changes' : 'overview';
  const panel = element('div', 'rv-inspector');
  const controls = element('div', 'rv-tabs');
  controls.setAttribute('aria-label', 'Inspector views');
  controls.setAttribute('role', 'group');
  for (const [key,label] of [['overview','Overview'],['changes','Changes']]) {
    const control = button(label, 'rv-tab', () => {
      if (opts.onTab) opts.onTab(key);
      else renderInspector(container, {...opts, tab:key});
    });
    control.textContent = label;
    control.setAttribute('aria-pressed', String(tab === key));
    controls.append(control);
  }
  panel.append(controls);
  const storedState = collapsedSections.get(container) || new Set();
  collapsedSections.set(container, storedState);
  const content = element('div', 'rv-inspector-content');
  const files = filesFor(opts);
  const isExample = !!opts.session?.example;
  if (tab === 'overview') {
    const meta = element('dl', 'rv-metadata');
    const mode = opts.session?.mode;
    meta.append(
      detail('Project', workspaceName(opts), 'folder', true),
      detail('Branch', opts.branch || (isExample ? 'feat/command-menu' : '—'), 'git-branch', true),
      detail('Model', displayModel(opts.session?.model, isExample), 'cpu'),
      detail('Mode', displayMode(mode), 'shield-check')
    );
    section(content, storedState, 'Session details', meta);
  }
  const body = element('div', 'rv-changes-body');
  if (files.length && !opts.error) {
    if (tab === 'changes') {
      const summary = element('div', 'rv-change-summary', 'Working tree');
      summary.append(counts(aggregate(files)));
      body.append(summary);
    }
    body.append(fileList(opts, files));
    const review = button('Review changes', 'rv-review-btn', () => opts.openReview?.(files[0].path));
    review.append(glyph('file-diff', 14), 'Review changes');
    body.append(review);
  } else body.append(fileState(opts, true));
  section(content, storedState, 'Changed files', body, files.length);
  if (tab === 'overview') section(content, storedState, 'Activity', element('ol','rv-timeline'));
  else if (!isExample && opts.onRefresh && !opts.error) {
    const refresh = button('Refresh changes', 'rv-refresh rv-side-refresh', opts.onRefresh);
    refresh.disabled = !!opts.loading;
    refresh.append(glyph('refresh-cw',14), 'Refresh');
    content.append(refresh);
  }
  panel.append(content);
  const focused = container.contains(document.activeElement) ? document.activeElement.getAttribute('aria-label') : null;
  const offset = container.querySelector('.rv-inspector-content')?.scrollTop || 0;
  updateInspectorSession(panel,opts.session);
  container.replaceChildren(panel);
  content.scrollTop = offset;
  if (focused) [...panel.querySelectorAll('button')].find(item => item.getAttribute('aria-label') === focused)?.focus({preventScroll:true});
}

// Keep the EOF marker attached to its source line when pairing replacement blocks.
export function patchRows(diff) {
  const lines = String(diff || '').split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  let before = 0, after = 0, inHunk = false;
  const rows = [];
  for (const text of lines) {
    const hunk = text.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      before = Number(hunk[1]);
      after = Number(hunk[2]);
      inHunk = true;
      rows.push({style:'hunk', text});
    } else if (inHunk && text.startsWith('+')) {
      rows.push({style:'add',right:after++,text});
    } else if (inHunk && text.startsWith('-')) {
      rows.push({style:'remove',left:before++,text});
    } else if (inHunk && text.startsWith(' ')) {
      rows.push({style:'context',left:before++,right:after++,text});
    } else if (text.startsWith('\\ ') && rows.length && inHunk) {
      rows.at(-1).note = text;
    } else {
      rows.push({style:'meta', text});
      inHunk = false;
    }
  }
  return rows;
}

export function pairedRows(rows) {
  const pairs = [];
  let i = 0;
  while (i < rows.length) {
    const row = rows[i];
    if (row.style === 'remove' || row.style === 'add') {
      const removed = [], added = [];
      while (i < rows.length && (rows[i].style === 'remove' || rows[i].style === 'add')) {
        const change = rows[i++];
        (change.style === 'add' ? added : removed).push(change);
      }
      for (let j = 0; j < Math.max(removed.length, added.length); j++) {
        pairs.push({before:removed[j], after:added[j]});
      }
    } else {
      pairs.push(row.style === 'context' ? {before:row, after:row} : {full:row});
      i++;
    }
  }
  return pairs;
}

const notesBySession = new Map();

function noteKey(path, side, line) { return JSON.stringify([path, side, line]); }

const legacyNotesPrefix='relay-review-notes:';

export function migrateReviewNotes(sessionIds) {
  // sessionStorage disappears with the tab. Import every legacy note on boot,
  // including those in sessions whose Changes view the user never reopens.
  const keys=[];
  for (let i=0;i<sessionStorage.length;i++) {
    const key=sessionStorage.key(i);
    if (key?.startsWith(legacyNotesPrefix)) keys.push(key);
  }
  for (const key of keys) {
    const legacyId=key.slice(legacyNotesPrefix.length);
    sessionNotes(sessionIds.get(legacyId) || legacyId,legacyId);
  }
}

function sessionNotes(id,legacyId=id) {
  if (notesBySession.has(id)) return notesBySession.get(id);
  const state = {notes:new Map(),editing:null,stored:new Set(),store:null,warning:'',pageAnchors:new Map()};
  let legacy=[], migrated=0;
  try {
    const key=legacyNotesPrefix + legacyId;
    const saved=JSON.parse(sessionStorage.getItem(key) || 'null');
    legacy=(saved?.notes || []).filter(note=>note && typeof note.path==='string' && typeof note.body==='string' &&
      typeof note.source==='string' && ['before','after'].includes(note.side) && Number.isInteger(note.line));
    state.store=reviewRecords(localStorage,id);
    state.notes=new Map(state.store.list());
    state.stored=new Set(state.notes.keys());
    for (const note of legacy) {
      const noteId=noteKey(note.path,note.side,note.line);
      const migratedId=state.store.importLegacy(noteId,note);
      if (saved?.editing===noteId) state.editing=migratedId;
      migrated++;
    }
    if (saved) {
      state.notes=new Map(state.store.list());
      state.stored=new Set(state.notes.keys());
      if (!state.notes.has(state.editing)) state.editing=null;
      sessionStorage.removeItem(key);
    }
  } catch {
    state.warning='Review notes are available in this tab only.';
    if (state.store) {
      try {
        state.notes=new Map(state.store.list());
        state.stored=new Set(state.notes.keys());
      } catch {}
    }
    for (const note of legacy.slice(migrated)) {
      const key=noteKey(note.path,note.side,note.line);
      state.notes.set(state.notes.has(key) ? key+'~unmigrated' : key,note);
    }
  }
  notesBySession.set(id,state);
  return state;
}

function persistNotes(state) {
  try {
    if (!state.store) throw new Error('Storage unavailable');
    for (const key of new Set([...state.stored,...state.notes.keys()])) {
      const note=state.notes.get(key);
      const result=state.store.save(key,note || null);
      if (note && result.fields) Object.assign(note,result.fields);
      if (result.recovered) {
        state.notes.set(...result.recovered);
        state.warning='A concurrent edit was retained as a separate review note.';
      }
    }
    state.stored=new Set(state.notes.keys());
  } catch { state.warning='Review notes are available in this tab only.'; }
}

function selectedExcerpt(note) {
  const {start,end}=note.range || {};
  if (!Number.isInteger(start) || !Number.isInteger(end) || start<0 || start>=end || end>note.source.length) return '';
  return note.source.slice(start,end);
}

export function formatReviewNotes(notes) {
  return ['Review notes', ...notes.map(note=>{
    const excerpt=selectedExcerpt(note);
    return note.path + ' · ' + (note.side === 'before' ? 'Before' : 'After') + ' line ' + note.line +
      '\n    ' + note.source + (excerpt ? '\nSelected text: ' + excerpt : '') + '\n' + note.body.trim();
  })].join('\n\n');
}

function selectionOnLine(code) {
  const selection=globalThis.getSelection?.() || globalThis.window?.getSelection?.();
  if (!selection || !selection.rangeCount || selection.isCollapsed || !code) return null;
  const range=selection.getRangeAt(0);
  if (!code.contains(range.startContainer) || !code.contains(range.endContainer)) return null;
  const prefix=range.cloneRange();
  prefix.selectNodeContents(code);
  prefix.setEnd(range.startContainer,range.startOffset);
  // The leading unified diff marker is outside the actual source.
  const start=Math.max(0,prefix.toString().length-1);
  prefix.setEnd(range.endContainer,range.endOffset);
  const end=prefix.toString().length-1;
  return end>start ? {start,end} : null;
}

function highlightRange(code, note) {
  if (!selectedExcerpt(note)) return;
  const {start,end}=note.range;
  const text=code.textContent;
  if (text.slice(1)!==note.source) return;
  code.replaceChildren(text.slice(0,start+1),element('mark','rv-selected-text',text.slice(start+1,end+1)),text.slice(end+1));
}

function annotationPanel(opts, path) {
  const panel = element('section','rv-notes');
  panel.setAttribute('aria-label','Review notes');
  const id = opts.session?.id;
  const state = sessionNotes(id);
  const save = () => {
    persistNotes(state);
    const indicator=panel.querySelector('.rv-notes-status');
    if (indicator && state.warning) indicator.textContent=state.warning;
  };
  const location = n => n.path + ' · ' + (n.side === 'before' ? 'Before' : 'After') + ' line ' + n.line;
  const sourceLabel = n => (n.side === 'before' ? 'Before' : 'After') + ' · Line ' + n.line;
  let patch;
  let anchors=new Map();
  let locatePage;
  let activeInput;
  let submit;
  let feedback='';
  const updateSubmit=()=>{ if (submit) submit.disabled = !opts.onReviewFeedback || ![...state.notes.values()].some(n => n.body.trim()); };

  function select(key, focus = true) {
    if (state.editing!==key && !state.notes.get(state.editing)?.body.trim()) state.notes.delete(state.editing);
    state.editing=key;
    save(); refresh();
    if (focus) activeInput?.focus();
  }
  function finish(key, remove = false) {
    const target=anchors.get(key)?.gutter;
    if (remove || !state.notes.get(key)?.body.trim()) state.notes.delete(key);
    if (state.editing===key) state.editing=null;
    save(); refresh();
    (target || panel.querySelector('button'))?.focus({preventScroll:true});
  }
  function noteCard(key,note,inline) {
    const item=element('section',inline ? 'rv-inline-note' : 'rv-note-item');
    item.dataset.noteId=key;
    item.setAttribute('aria-label','Note on ' + location(note));
    const head=element('div','rv-note-head');
    if (inline) head.append(glyph('message-square',13));
    const title = element('span','rv-note-loc',inline ? sourceLabel(note) : location(note));
    title.title=location(note); head.append(title);
    if (!inline) {
      const showLine=locatePage?.(note);
      if (showLine) {
        const jump=button('Go to note on ' + location(note),'rv-review-btn',()=>{
          showLine();
          select(key);
        });
        jump.textContent='Show line';
        head.append(jump);
      }
    }
    if (state.editing!==key) {
      const edit=button('Edit note on ' + location(note),'rv-note-action',()=>select(key));
      edit.append(glyph('pencil',13)); head.append(edit);
    }
    const remove=button('Remove note on ' + location(note),'rv-note-action',()=>finish(key,true));
    remove.append(glyph('x',14)); head.append(remove);
    item.append(head);
    if (state.editing===key) {
      if (!inline) item.append(element('code','rv-note-source',note.source));
      const input=element('textarea','rv-note-input');
      input.value=note.body;
      input.rows=2;
      input.setAttribute('aria-label','Review note on ' + location(note));
      input.placeholder='Write a note about this line…';
      input.addEventListener('input',()=>{
        note.body=input.value; save(); updateSubmit();
        const preview=panel.querySelector('[data-summary-preview]');
        if (preview) preview.textContent=note.body.trim() || 'Draft note';
      });
      input.addEventListener('keydown',event=>{
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key==='Escape' || event.key==='Enter' && (event.ctrlKey || event.metaKey)) {
          event.stopPropagation(); event.preventDefault(); finish(key);
        }
      });
      const done=button('Finish editing review note','rv-note-done',()=>finish(key));
      done.textContent='Done'; item.append(input,done); activeInput=input;
    } else {
      item.append(element('p','rv-note-text',note.body));
    }
    return item;
  }
  async function send() {
    const included = [...state.notes].filter(([,n]) => n.body.trim()).map(([key,n]) => [key,{...n}]);
    if (!included.length || !opts.onReviewFeedback) return;
    submit.disabled = true;
    let transferred;
    try { transferred = await opts.onReviewFeedback(formatReviewNotes(included.map(([,n])=>n))); }
    catch { transferred = false; }
    if (transferred === true) {
      for (const [key, submitted] of included) {
        if (state.notes.get(key)?.body === submitted.body) state.notes.delete(key);
      }
      if (!state.notes.has(state.editing)) state.editing=null;
      save();
      feedback='';
    } else {
      feedback=transferred?.error || 'Notes retained. The composer could not accept them.';
      if (panel.isConnected) {
        panel.querySelector('.rv-notes-status').textContent=feedback;
        updateSubmit();
        submit.focus({preventScroll:true});
        return;
      }
    }
    refresh();
  }
  function refresh() {
    activeInput=null;
    patch?.querySelectorAll('.rv-thread-row').forEach(el=>el.remove());
    patch?.querySelectorAll('.rv-note-anchor').forEach(el=>el.classList.remove('rv-note-anchor'));
    patch?.querySelectorAll('mark.rv-selected-text').forEach(mark=>mark.replaceWith(mark.textContent));
    for (const {gutter} of anchors.values()) gutter.classList.remove('has-note');
    panel.replaceChildren();
    panel.hidden = !state.notes.size;
    if (panel.hidden) return;
    const heading = element('div','rv-notes-head');
    heading.append(element('h3','','Review notes'),element('span','rv-badge-count',state.notes.size));
    submit=button('Add review notes to conversation','rv-notes-send',send);
    submit.textContent='Add to conversation';
    heading.append(submit); panel.append(heading);
    const status=element('div','rv-notes-status',feedback || state.warning);
    status.setAttribute('role','status');
    status.setAttribute('aria-live','polite');
    panel.append(status);
    const threads=new Map();
    for (const [key,note] of state.notes) {
      const anchor=anchors.get(key);
      // A refreshed patch can reuse a line number for different source text.
      if (!anchor || anchor.code.textContent.slice(1)!==note.source) {
        panel.append(noteCard(key,note,false)); continue;
      }
      const {line,cell,gutter,code}=anchor;
      gutter.classList.add('has-note');
      if (state.editing===key) {
        cell.classList.add('rv-note-anchor');
        highlightRange(code,note);
      }
      let thread=threads.get(line);
      if (!thread) {
        thread=element('div',line.classList.contains('rv-split-row') ? 'rv-thread-row rv-split-thread' : 'rv-thread-row');
        line.after(thread); threads.set(line,thread);
      }
      const card=noteCard(key,note,true);
      card.dataset.side=note.side;
      thread.append(card);
      const summary=button('Go to note on ' + location(note),'rv-note-summary',()=>select(key));
      summary.append(element('span','rv-summary-loc',location(note)));
      const preview=element('span','rv-summary-preview',note.body.trim() || 'Draft note');
      if (state.editing===key) preview.dataset.summaryPreview='';
      summary.append(preview,glyph('chevron-right',13));
      panel.append(summary);
    }
    updateSubmit();
  }
  refresh();
  return {panel,state,
    attach(region, locate) {
      patch=region;
      locatePage=locate;
      anchors=new Map();
      for (const gutter of region.querySelectorAll('[data-note-key]')) {
        const cell=gutter.parentElement;
        const line=cell.closest('.rv-split-row') || cell;
        anchors.set(gutter.dataset.noteKey,{gutter,cell,line,code:cell.querySelector('code')});
      }
      refresh();
    },
    start(row, side, range) {
      const line=side==='before' ? row.left : row.right;
      const key=noteKey(path,side,line);
      if (!state.notes.has(key)) state.notes.set(key,{path,side,line,source:row.text.slice(1),body:''});
      const note=state.notes.get(key);
      if (range && note.source===row.text.slice(1)) note.range=range;
      select(key);
    }
  };
}

function gutter(row, side, path, notes) {
  const number = side === 'before' ? row.left : row.right;
  if (number === undefined) return element('span','rv-line-number');
  const key=noteKey(path,side,number);
  let range;
  const item=button('Review ' + (side==='before' ? 'old' : 'new') + ' line ' + number + ' of ' + path,
    'rv-line-number rv-annotate', () => {
      notes.start(row,side,range || selectionOnLine(item.parentElement.querySelector('code')));
      range=null;
    });
  item.addEventListener('pointerdown',()=>{range=selectionOnLine(item.parentElement.querySelector('code'));});
  item.title='Add or edit a note on this line';
  item.textContent=String(number);
  item.dataset.noteKey=key;
  item.classList.toggle('has-note',notes.state.notes.has(key));
  return item;
}

function patchLine(row, path, notes) {
  const line = element('div','rv-code-row rv-line-' + row.style);
  line.append(gutter(row,'before',path,notes), gutter(row,'after',path,notes), element('code', '',row.text));
  if (row.note) line.append(element('span','rv-eof-note',row.note));
  return line;
}

function splitCell(row, side, path, notes) {
  const cell = element('div', 'rv-split-cell rv-line-' + (row?.style || 'blank'));
  if (!row) {
    cell.setAttribute('aria-hidden','true');
    return cell;
  }
  cell.append(gutter(row,side,path,notes), element('code','',row.text));
  if (row.note) cell.append(element('span','rv-eof-note',row.note));
  return cell;
}

function patchBody(displayedRows, split, path, notes) {
  const body = element('div', split ? 'rv-split' : 'rv-patch-lines');
  if (split) {
    const headings = element('div','rv-split-row rv-split-head');
    headings.append(element('span','','Before'),element('span','','After'));
    body.append(headings);
    for (const pair of displayedRows) {
      if (pair.full) body.append(element('div', 'rv-full-row rv-line-' + pair.full.style, pair.full.text));
      else {
        const line = element('div','rv-split-row');
        line.append(splitCell(pair.before,'before',path,notes),splitCell(pair.after,'after',path,notes));
        body.append(line);
      }
    }
  } else {
    for (const row of displayedRows) body.append(patchLine(row,path,notes));
  }
  return body;
}

const layoutObservers = new WeakMap();
export function releaseReview(container) {
  layoutObservers.get(container)?.disconnect();
  layoutObservers.delete(container);
}

// Each detailed line has one or two keyboard-accessible review gutters.
// Bound their initial DOM cost while keeping the complete patch available.
const largePatchThreshold = 600;
const patchPageSize = 120;
let preferredLayout = 'unified';
try {
  if (localStorage.getItem('relay-review-layout') === 'split') preferredLayout = 'split';
} catch { /* Storage is optional in private windows and offline previews. */ }

function diffCard(file, container, notes) {
  const card = element('article', 'rv-diff');
  const header = element('div', 'rv-diff-header');
  const name = element('div', 'rv-diff-name');
  name.append(fileBadge(file.path), element('span', '',file.path));
  header.append(name, counts(file));
  card.append(header);
  const copyUnavailable = file.patchUnavailable ||
    (file.truncated ? 'Only part of this patch is shown. Export the complete patch with Git.' : '');
  if (!file.diff) {
    const reason = element('p','rv-patch-unavailable',copyUnavailable || 'No text patch available.');
    reason.setAttribute('role','status');
    card.append(reason);
    return card;
  }
  const parsed = patchRows(file.diff);
  const hasHunks = parsed.some(row => row.style === 'hunk');
  const rows = hasHunks
    ? parsed.filter(row => row.style !== 'meta' || !/^(?:diff --git |index |--- |\+\+\+ )/.test(row.text))
    : parsed;
  const paged=rows.length>largePatchThreshold;
  const toolbar = element('div','rv-patch-bar');
  const code = element('div','rv-patch');
  code.tabIndex = 0;
  code.setAttribute('role','region');
  code.setAttribute('aria-label','Patch for ' + file.path);
  const controls = element('div','rv-layout-controls');
  controls.setAttribute('role','group');
  controls.setAttribute('aria-label','Diff layout');
  let splitCapable = true, rendered = '';
  let pairs, displayed=rows, pageIndex=0;
  const pageSelect=element('select','rv-page-select');
  pageSelect.setAttribute('aria-label','Diff row range');

  function rememberGutter(gutter) {
    if (!gutter) return;
    const [,side,number]=JSON.parse(gutter.dataset.noteKey);
    notes.state.pageAnchors.set(file.path,{side,number});
  }
  function rememberTarget(event) {
    const target=event.target.closest?.('[data-note-key],[data-note-id],.rv-code-row,.rv-split-cell');
    const note=notes.state.notes.get(target?.dataset.noteId);
    if (note) notes.state.pageAnchors.set(file.path,{side:note.side,number:note.line});
    else rememberGutter(target?.matches('[data-note-key]') ? target : target?.querySelector('[data-note-key]'));
  }
  function rowIndex(side, number, source) {
    const field=side==='before' ? 'left' : 'right';
    return displayed.findIndex(entry=>{
      const row=rendered==='split' ? entry[side] : entry;
      return row?.[field]===number && (source===undefined || row.text.slice(1)===source);
    });
  }
  function showPage(index) {
    pageIndex=index;
    pageSelect.value=String(index);
    const visible=paged ? displayed.slice(index*patchPageSize,(index+1)*patchPageSize) : displayed;
    code.replaceChildren(patchBody(visible, rendered==='split',file.path,notes));
    notes.attach(code, paged ? note=>{
      if (note.path!==file.path) return;
      const index=rowIndex(note.side,note.line,note.source);
      const page=Math.floor(index/patchPageSize);
      if (index>=0 && page!==pageIndex) return ()=>showPage(page);
    } : undefined);
  }
  if (paged) {
    code.addEventListener('focusin',rememberTarget);
    code.addEventListener('pointerdown',rememberTarget);
    pageSelect.addEventListener('change',()=>{
      showPage(Number(pageSelect.value));
      rememberGutter(code.querySelector('[data-note-key]'));
    });
  }
  function choose(layout) {
    preferredLayout = layout;
    try { localStorage.setItem('relay-review-layout', layout); } catch { }
    update();
  }
  const unified = button('Unified diff','rv-layout',() => choose('unified'));
  unified.textContent='Unified';
  const split = button('Side-by-side diff','rv-layout',() => choose('split'));
  split.textContent='Split';
  function update(width) {
    if (width > 0) splitCapable = width >= 580;
    const layout = hasHunks && splitCapable ? preferredLayout : 'unified';
    if (layout !== rendered) {
      const oldEditor=code.querySelector('.rv-note-input');
      const caret = oldEditor && document.activeElement===oldEditor
        ? [oldEditor.selectionStart,oldEditor.selectionEnd] : null;
      rendered=layout;
      displayed=layout==='split' ? (pairs ||= pairedRows(rows)) : rows;
      let nextPage=0;
      if (paged) {
        pageSelect.replaceChildren();
        for (let start=0; start<displayed.length; start+=patchPageSize) {
          const end=Math.min(start+patchPageSize,displayed.length);
          const option=element('option','','Rows '+(start+1)+'–'+end+' of '+displayed.length);
          option.value=String(start/patchPageSize);
          pageSelect.append(option);
        }
        const anchor=notes.state.pageAnchors.get(file.path);
        if (anchor) nextPage=Math.max(0,Math.floor(rowIndex(anchor.side,anchor.number)/patchPageSize));
      }
      showPage(nextPage);
      if (caret) {
        const editor=code.querySelector('.rv-note-input');
        editor?.focus({preventScroll:true}); editor?.setSelectionRange(...caret);
      }
      code.scrollLeft = 0;
    }
    split.disabled = !splitCapable;
    split.title = splitCapable ? 'Show before and after side by side' : 'Widen the review pane to use split view';
    split.setAttribute('aria-pressed',String(layout === 'split'));
    unified.setAttribute('aria-pressed',String(layout === 'unified'));
  }
  if (hasHunks) {
    controls.append(unified, split);
    toolbar.append(controls);
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(entries => {
        if (!card.isConnected) { observer.disconnect(); return; }
        update(entries[0].contentRect.width);
      });
      observer.observe(card);
      layoutObservers.set(container, observer);
    }
  }
  update(container.clientWidth);
  if (paged) toolbar.append(pageSelect);
  if (hasHunks) toolbar.append(element('span','rv-annotation-hint','Select a line number to comment'));
  if (copyUnavailable) {
    const reason = element('p','rv-patch-unavailable',copyUnavailable);
    reason.setAttribute('role','status');
    if (toolbar.childElementCount) card.append(toolbar);
    card.append(reason,code);
  } else {
    const feedback = element('span','rv-copy-status');
    feedback.setAttribute('role','status');
    const copy = button('Copy patch','rv-copy',async () => {
      try {
        await navigator.clipboard.writeText(file.diff);
        feedback.textContent = 'Copied';
      } catch { feedback.textContent = 'Clipboard unavailable. Select the patch to copy.'; }
    });
    copy.append(glyph('copy',13),'Copy patch');
    toolbar.append(feedback,copy);
    card.append(toolbar,code);
  }
  return card;
}

export function renderReview(container, opts = {}) {
  releaseReview(container);
  const previous = container.querySelector('.rv-review-page');
  const previousLocation = captureReviewLocation(container,false);
  const files = filesFor(opts);
  const row = element('div', 'rv-review-heading');
  const title = element('div','rv-review-titles');
  title.append(element('h2', '', 'Working tree'));
  const summary = element('p','rv-review-context');
  summary.append(glyph('git-branch', 14), element('span','rv-mono', opts.branch || (opts.session?.example ? 'feat/command-menu' : workspaceName(opts))));
  if (files.length) summary.append(element('span','rv-context-dot','·'), element('span','',files.length + (files.length === 1 ? ' changed file' : ' changed files')), counts(aggregate(files)));
  title.append(summary);
  row.append(title);
  if (!opts.session?.example && opts.onRefresh) {
    const refresh = button('Refresh changes','rv-refresh',opts.onRefresh);
    refresh.disabled = !!opts.loading;
    refresh.append(glyph('refresh-cw',15), 'Refresh');
    row.append(refresh);
  }
  const page = element('section', 'rv-review-page');
  page.tabIndex=-1;
  page.setAttribute('aria-label','Working tree changes');
  trackReviewLocation(page);
  page.append(row);
  const currentFile = files.find(file => file.path === opts.selectedPath) || files[0];
  page.dataset.reviewScope=JSON.stringify([opts.session?.id,currentFile?.path]);
  const notes = annotationPanel(opts,currentFile?.path);
  if (!files.length || opts.error) page.append(notes.panel,fileState(opts, false));
  else {
    const active = currentFile;
    const toolbar = element('div', 'rv-review-tools');
    const label = element('label', 'rv-file-select-label');
    label.append(element('span','', 'File'));
    const picker = element('select', 'rv-file-select');
    for (const file of files) {
      const choice = element('option', '',file.path);
      choice.value = file.path;
      picker.append(choice);
    }
    picker.value = active.path;
    picker.addEventListener('change', () => {
      if (opts.openReview) opts.openReview(picker.value);
      else renderReview(container,{...opts,selectedPath:picker.value});
    });
    label.append(picker);
    toolbar.append(label, element('span','rv-change-kind',statusText(active.status)));
    page.append(toolbar,notes.panel,diffCard(active, container, notes));
  }
  container.replaceChildren(page);
  if (previous?.dataset.reviewScope === page.dataset.reviewScope)
    restoreReviewLocation(container,previousLocation,false);
}
