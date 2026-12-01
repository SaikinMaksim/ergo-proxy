import { icon } from './icons.js';
import { sampleFiles } from './review.js';
import { SessionDrafts } from './composer-drafts.js';
import { reportedLimit, reportedTokens, tokenLabels } from './usage.js';
import { FollowupQueue, queueId } from './followup-queue.js';

// Runs belong to a session so the user can navigate away and return to the same stream.
const runs = new Map();
const drafts = new Map();
const scrollPositions = new Map();
const listeners = new Map();
const models = [['sonnet', 'Sonnet'], ['opus', 'Opus'], ['haiku', 'Haiku']];
const modes = [['default', 'Ask before edits'], ['plan', 'Plan mode'], ['acceptEdits', 'Accept edits']];
const times = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const MAX_ATTACHMENT_BYTES = 48_000;
const MAX_PROMPT_CHARS = 55_000;

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[ch]);
}

function codeMarkup(text) {
  const pattern = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`|\/\/.*$|\b(?:const|let|var|function|return|new|import|from|interface|export|type|async|await|if|else|throw|for|while|class|static|true|false|null|undefined|def|print)\b|\b\d+(?:\.\d+)?\b)/gm;
  let output = '';
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    output += esc(text.slice(last, match.index));
    const token = match[0];
    const kind = token.startsWith('//') ? 'comment' : /^['"`]/.test(token) ? 'string' : /^\d/.test(token) ? 'number' : 'keyword';
    output += `<span class="rch-tok-${kind}">${esc(token)}</span>`;
    last = match.index + token.length;
  }
  return output + esc(text.slice(last));
}

function inline(text) {
  const pattern = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/g;
  let html = '', last = 0;
  for (const match of text.matchAll(pattern)) {
    html += esc(text.slice(last, match.index));
    const token = match[0];
    if (token.startsWith('`')) html += `<code>${esc(token.slice(1, -1))}</code>`;
    else if (token.startsWith('**')) html += `<strong>${esc(token.slice(2, -2))}</strong>`;
    else if (token.startsWith('*')) html += `<em>${esc(token.slice(1, -1))}</em>`;
    else {
      const i = token.indexOf('](');
      html += `<a href="${esc(token.slice(i + 2, -1))}" target="_blank" rel="noopener noreferrer">${esc(token.slice(1, i))}</a>`;
    }
    last = match.index + token.length;
  }
  return html + esc(text.slice(last));
}

function codeBlock(lang, code) {
  return `<div class="rch-code-block"><div class="rch-code-head"><span>${esc(lang || 'Code')}</span><button type="button" class="rch-copy" title="Copy code" aria-label="Copy code">${icon('copy',14)}</button></div><pre><code>${codeMarkup(code)}</code></pre></div>`;
}

function markdown(value) {
  const lines = String(value || '').split(/\r?\n/);
  const blocks = [];
  let i = 0;
  const block = s => /^\s*(```|#{1,6}\s|[-*]\s|\d+\.\s|>\s?)/.test(s);
  while (i < lines.length) {
    const line = lines[i++];
    if (!line.trim()) continue;
    if (/^\s*```/.test(line)) {
      const code = [], lang = line.trim().slice(3).trim();
      while (i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i++]);
      if (i < lines.length) i++;
      blocks.push(codeBlock(lang,code.join('\n')));
    } else if (/^#{1,6}\s/.test(line.trimStart())) {
      blocks.push(`<h3>${inline(line.trimStart().replace(/^#{1,6}\s+/, ''))}</h3>`);
    } else if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const item = ordered ? /^\s*\d+\.\s+/ : /^\s*[-*]\s+/;
      const items = [line];
      while (i < lines.length && item.test(lines[i])) items.push(lines[i++]);
      const tag = ordered ? 'ol' : 'ul';
      blocks.push(`<${tag}>${items.map(s => `<li>${inline(s.replace(item, ''))}</li>`).join('')}</${tag}>`);
    } else if (/^>\s?/.test(line)) {
      blocks.push(`<blockquote>${inline(line.replace(/^>\s?/, ''))}</blockquote>`);
    } else {
      const paragraph = [line];
      while (i < lines.length && lines[i].trim() && !block(lines[i])) paragraph.push(lines[i++]);
      blocks.push(`<p>${paragraph.map(inline).join('<br>')}</p>`);
    }
  }
  return blocks.join('');
}

function timeLabel(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : times.format(date);
}

function messageHeader(role, time, index) {
  const assistant = role === 'assistant';
  return `<div class="rch-identity">
    <span class="rch-avatar ${assistant ? 'rch-ai' : 'rch-user'}" aria-hidden="true">${assistant ? icon('terminal', 13) : 'Y'}</span>
    <strong>${assistant ? 'Claude Code' : 'You'}</strong>
    ${time ? `<span class="rch-time">${esc(time)}</span>` : ''}
    <button class="rch-copy-message" type="button" data-copy-message="${index}" title="Copy message" aria-label="Copy ${assistant ? 'Claude Code' : 'your'} message">${icon('copy',14)}</button>
  </div>`;
}

function toolBox(tools, key) {
  if (!tools?.length) return '';
  const labels = [...new Set(tools.map(t => t.name || 'Tool'))];
  return `<details class="rch-tools" data-tool-key="${esc(key)}"><summary>
    <span class="rch-tool-icon">${icon('terminal', 15)}</span>
    <b>${tools.length} tool ${tools.length === 1 ? 'call' : 'calls'}</b><span class="rch-tool-names">${esc(labels.slice(0, 3).join(' · '))}</span>
    <span class="rch-disclose">${icon('chevron-right', 14)}</span></summary>
    <div class="rch-tool-list">${tools.map(t => `<div><strong>${esc(t.name || 'Tool')}</strong>${t.detail ? `<pre>${esc(typeof t.detail === 'string' ? t.detail : JSON.stringify(t.detail, null, 2))}</pre>` : ''}</div>`).join('')}</div>
  </details>`;
}

function codeRows(text) {
  return text ? text.replace(/\n$/, '').split('\n') : [];
}

function editExcerpt(before, after) {
  const original = codeRows(before), edited = codeRows(after);
  let prefix = 0, suffix = 0;
  while (prefix < original.length && prefix < edited.length && original[prefix] === edited[prefix]) prefix++;
  while (suffix < original.length-prefix && suffix < edited.length-prefix &&
      original.at(-1-suffix) === edited.at(-1-suffix)) suffix++;
  const removed = original.length - prefix - suffix, added = edited.length - prefix - suffix;
  const contextBefore = Math.min(2,prefix), contextAfter = Math.min(2,suffix);
  const totalRows = contextBefore + removed + added + contextAfter;
  const ranges = [
    {kind:'context',lines:original,start:prefix-contextBefore,count:contextBefore},
    {kind:'del',lines:original,start:prefix,count:removed},
    {kind:'add',lines:edited,start:prefix,count:added},
    {kind:'context',lines:edited,start:edited.length-suffix,count:contextAfter}
  ];
  return {ranges,totalRows,added,removed};
}

const editPreviews = new WeakMap();

function describeOperation(tool, key, live) {
  const input = tool.input && typeof tool.input === 'object' ? tool.input : {};
  const name = tool.name || 'Tool';
  const shell = name === 'Bash';
  const edit = name === 'Edit' && typeof input.old_string === 'string' && typeof input.new_string === 'string';
  const write = name === 'Write' && typeof input.content === 'string';
  const hasOutput = typeof tool.output === 'string';
  const label = edit || write ? input.file_path || tool.detail || name : shell ? input.description || 'Shell command' : name;
  const state = hasOutput ? (tool.isError ? 'Failed' : 'Completed') : live && typeof tool.id === 'string' ? 'Running' : '';
  let excerpt, counts = '', expanded = shell && !tool.initiallyCollapsed;
  if (edit) {
    excerpt = editPreviews.get(input);
    if (!excerpt) {
      excerpt = editExcerpt(input.old_string,input.new_string);
      editPreviews.set(input,excerpt);
    }
    expanded = !tool.inputTruncated && excerpt.totalRows <= 12 && input.old_string.length+input.new_string.length <= 2600;
    if (!tool.inputTruncated) counts = `<span class="rch-counts"><b>+${excerpt.added}</b><b>−${excerpt.removed}</b></span>`;
  }
  return {tool,key,input,name,shell,edit,write,hasOutput,label,state,counts,expanded,excerpt};
}

function operationBody({tool,key,input,shell,edit,write,hasOutput,excerpt}) {
  let body = '';
  const out = hasOutput
    ? `<div class="rch-call-section"><div class="rch-call-label">Output</div><pre tabindex="0" aria-label="Tool output"><code>${esc(tool.output || (tool.truncated ? 'Text output unavailable.' : 'No output.'))}</code></pre></div>`
    : '';
  if (shell) {
    const command = typeof input.command === 'string' ? input.command : tool.detail;
    body = `<div class="rch-call-section"><div class="rch-call-label">Input</div><pre tabindex="0" aria-label="Shell command"><code>${esc(command || 'Command unavailable.')}</code></pre></div>${out}` +
      `<button type="button" class="rch-review" data-open-terminal="${esc(tool.id || 'position:'+key)}">${icon('terminal',14)} Open in terminal</button>`;
  } else if (edit || write) {
    // Write supplies only the resulting file. Present it as contents, not a patch
    // against an invented previous version.
    if (edit) {
      const rows = [];
      for (const {kind,lines,start,count} of excerpt.ranges) {
        for (const text of lines.slice(start,start+Math.min(count,60-rows.length))) rows.push({kind,text});
      }
      let shortened = rows.length < excerpt.totalRows;
      const lines = rows.map(row=>{
        const text = row.text.slice(0,1200);
        if (row.text.length > text.length) shortened = true;
        const sign = row.kind === 'del' ? '−' : row.kind === 'add' ? '+' : ' ';
        return `<div class="rch-file-row rch-${row.kind}"><span aria-hidden="true">${sign}</span><code>${codeMarkup(text)}</code></div>`;
      });
      body = `<div class="rch-edit-scroll" tabindex="0" aria-label="Edited lines">${lines.join('')}</div>`;
      if (shortened) body += '<p class="rch-call-note">Showing part of this edit.</p>';
      if (input.replace_all === true) body += '<p class="rch-call-note">Replace all matching occurrences.</p>';
    } else {
      body = `<div class="rch-call-section"><div class="rch-call-label">Written contents</div><pre tabindex="0"><code>${esc(input.content || '(empty file)')}</code></pre></div>`;
    }
    if (input.file_path) body += `<button type="button" class="rch-review" data-action="changes" data-path="${esc(tool.workspacePath || input.file_path)}">${icon('file-diff',14)} Review working tree</button>`;
    if (hasOutput && tool.isError) body += out;
  } else {
    if (tool.detail) body = `<div class="rch-call-section"><div class="rch-call-label">Input</div><pre tabindex="0"><code>${esc(tool.detail)}</code></pre></div>`;
    body += out;
  }
  if (tool.inputTruncated) body += '<p class="rch-call-note">Tool input was truncated by the server.</p>';
  if (tool.truncated) body += '<p class="rch-call-note">Tool output was truncated by the server.</p>';
  return body;
}

function operationCard(tool, key, live) {
  const {name,shell,edit,write,hasOutput,label,state,counts,expanded} = describeOperation(tool,key,live);
  if (!shell && !edit && !write && !hasOutput && !tool.detail && !tool.inputTruncated && !tool.truncated) return toolBox([tool],key);
  return `<details class="rch-tools rch-operation ${edit || write ? 'rch-file-operation' : ''}" data-tool-key="${esc(key)}" ${expanded ? 'open' : ''}>
    <summary><span class="rch-tool-icon">${icon(shell ? 'terminal' : edit || write ? 'file-code-2' : 'activity',15)}</span>
    <strong>${esc(name)}</strong>${label !== name ? `<span class="rch-operation-title" title="${esc(label)}">${esc(label)}</span>` : ''}
    ${counts}${state ? `<small class="rch-operation-status ${tool.isError ? 'rch-failed' : ''}">${esc(state)}</small>` : ''}<span class="rch-disclose">${icon('chevron-right',14)}</span></summary>
    <div class="rch-operation-body"></div></details>`;
}

function assistantContent(message,index,live,reviewRequestId) {
  const tools = message.tools || [], permissions = message.permissions || [];
  const parts = Array.isArray(message.parts) ? message.parts : [];
  const textBlock = index => `<div class="rch-markdown" data-text-part="${index}"></div>`;
  if (!parts.length) {
    const activities = tools.some(t=>t.id || t.input || typeof t.output === 'string')
      ? tools.map((t,i)=>operationCard(t,index+'-'+i,live)).join('') : toolBox(tools,index);
    return (message.text ? textBlock(-1) : '') + activities + permissionsMarkup(permissions,index,live,reviewRequestId);
  }
  return parts.map((part,partIndex)=>{
    if (part.type === 'text') return textBlock(partIndex);
    if (part.type === 'tool' && tools[part.index]) return operationCard(tools[part.index],index+'-'+part.index,live);
    if (part.type === 'permission' && permissions[part.index])
      return permissionsMarkup([permissions[part.index]],index,live,reviewRequestId,part.index);
    return '';
  }).join('');
}

// Text frames only extend the final part. An existing tool result or approval
// can change in place without adding a new part.
const activityRevisions = new WeakMap();
function activityChanged(message) {
  activityRevisions.set(message,(activityRevisions.get(message) || 0)+1);
}

function appendText(message, text) {
  if (!text) return;
  const previous = message.parts.at(-1);
  if (previous?.type !== 'text') {
    // Keep distinct prose blocks readable in plain-text export, search and copy.
    if (message.text && !/\s$/.test(message.text) && !/^\s/.test(text)) message.text += '\n\n';
    message.parts.push({type:'text',start:message.text.length,end:message.text.length});
  }
  message.text += text;
  message.parts.at(-1).end = message.text.length;
}

function exampleAssistant() {
  const file = sampleFiles[0];
  const body = file.diff.split('\n').slice(4);
  const hunk = body.slice(0,body.findIndex((line,i)=>i>0 && line.startsWith('@@')));
  const before = hunk.filter(line=>line[0]==='-').map(line=>line.slice(1)).join('\n');
  const after = hunk.filter(line=>line[0]==='+').map(line=>line.slice(1)).join('\n');
  const assistant = {role:'assistant',time:'2026-12-01T10:42:00',text:'',parts:[],tools:[
    {id:'sample-command',name:'Bash',initiallyCollapsed:true,input:{command:"rg -n 'const results|const active =' src/components/CommandMenu.tsx",description:'Find the command list and selection'},output:"29:  const results = commands;\n30:  const active = results[activeIndex];"},
    {id:'sample-edit',name:'Edit',detail:file.path,input:{file_path:file.path,old_string:before,new_string:after},output:'Edited CommandMenu.tsx.'}
  ]};
  appendText(assistant,'I’ll trace how the menu selects a command as the search query changes.');
  assistant.parts.push({type:'tool',index:0});
  appendText(assistant,'The selection uses the full command list. I updated the results to filter against the current query.');
  assistant.parts.push({type:'tool',index:1});
  appendText(assistant,'Arrow keys now move through the filtered results, and Enter runs the highlighted command.');
  return assistant;
}

export const commandMenuMessages = [
  {role:'user',time:'2026-12-01T10:41:00',text:'Polish the command menu. Filter commands as I type and keep keyboard navigation working with the filtered results.'},
  exampleAssistant()
];

function sampleConversation() {
  return commandMenuMessages.map((message,index)=>renderMessage(message,index,false)).join('');
}

function workingTree(files) {
  if (!files.length) return '';
  const count = files.length;
  return `<section class="rch-working-tree" aria-label="Current working tree">
    <div><strong>Current working tree</strong><button type="button" data-action="changes">Review ${count} ${count === 1 ? 'file' : 'files'} ${icon('chevron-right',12)}</button></div>
    ${files.slice(0,3).map(file=>`<button type="button" data-action="changes" data-path="${esc(file.path)}">${icon('file-code-2',14)}<code>${esc(file.path)}</code>
      ${Number.isFinite(file.added) && Number.isFinite(file.removed) ? `<span>+${file.added} / −${file.removed}</span>` : ''}</button>`).join('')}
  </section>`;
}

function permissionPreview(name, detail) {
  let input;
  try { input = JSON.parse(detail); } catch { return ''; }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return '';
  if (name === 'ExitPlanMode' && typeof input.plan === 'string' && input.plan.trim()) {
    return `<section class="rch-proposal rch-plan" aria-label="Proposed plan"><h4>Proposed plan</h4>
      <div class="rch-markdown">${markdown(input.plan)}</div></section>`;
  }
  if (name === 'Bash' && typeof input.command === 'string') {
    // The full command stays visible in a scrollable field, including multiline input.
    const description = typeof input.description === 'string' && input.description.trim()
      ? `<p class="rch-proposal-description" aria-label="Command description">${esc(input.description)}</p>` : '';
    return `<div class="rch-proposal"><div class="rch-proposal-path">${icon('terminal',14)}<span>Command</span></div>
      <pre class="rch-proposal-code" tabindex="0" aria-label="Proposed command"><code>${esc(input.command)}</code></pre>${description}</div>`;
  }
  if (typeof input.file_path !== 'string') return '';
  const path = `<div class="rch-proposal-path">${icon('file-code-2',14)}<code>${esc(input.file_path)}</code></div>`;
  const isEdit = name === 'Edit' && typeof input.old_string === 'string' && typeof input.new_string === 'string';
  const isWrite = name === 'Write' && typeof input.content === 'string';
  if (!isEdit && !isWrite) return '';
  let shortened = false;
  function excerpt(source) {
    const prefix = source.slice(0,2400);
    const lines = prefix.split('\n').slice(0,12);
    const text = lines.join('\n');
    if (text.length < source.length) shortened = true;
    return text;
  }
  function changeLines(source, added) {
    if (!source) return '';
    const kind = added ? 'added' : 'removed';
    const rows = excerpt(source).replace(/\n$/, '').split('\n');
    return `<div class="rch-proposal-lines rch-lines-${kind}" role="group" aria-label="${added ? 'Added' : 'Removed'} lines">
      ${rows.map(line=>`<div><span aria-hidden="true">${added ? '+' : '−'}</span><code>${esc(line)}</code></div>`).join('')}</div>`;
  }
  let body;
  if (isEdit) {
    body = changeLines(input.old_string,false) + changeLines(input.new_string,true);
    if (input.replace_all === true) body += '<p class="rch-proposal-note">Replace all matching occurrences.</p>';
  } else {
    body = input.content.length
      ? `<pre class="rch-proposal-code" tabindex="0" aria-label="Proposed file contents"><code>${esc(excerpt(input.content))}</code></pre>`
      : '<p class="rch-proposal-note">Write an empty file.</p>';
  }
  if (shortened) body += '<p class="rch-proposal-note">Preview shortened. Expand the full input below to read the rest.</p>';
  return `<div class="rch-proposal">${path}${body}</div>`;
}

function permissionsMarkup(items, messageIndex, live, reviewRequestId, offset=0) {
  return (items || []).map((p, index) => {
    const actionable = live && p.state === 'pending';
    const states = {pending:'Request closed',sending:'Sending decision…',allow:'Allowed once',deny:'Denied',closed:'Request closed'};
    const raw = typeof p.detail === 'string' ? p.detail : JSON.stringify(p.detail ?? {},null,2);
    const preview = permissionPreview(p.name,raw);
    return `<section class="rch-permission" data-request-id="${esc(p.id)}" tabindex="-1" aria-label="${esc(p.name || 'Tool')} permission request"><header>${icon('shield-check',15)}<strong>${esc(p.name || 'Tool')} ${actionable ? 'requests permission' : 'permission request'}</strong></header>
      ${preview}
      <details class="rch-raw-input" data-tool-key="permission-${esc(p.id || messageIndex+'-'+(index+offset))}" ${preview ? '' : 'open'}><summary>Full tool input</summary>
      <pre tabindex="0" aria-label="Requested tool input"><code>${esc(raw)}</code></pre></details>
      ${actionable ? `<div class="rch-permission-actions"><button type="button" data-permission="allow" data-message="${messageIndex}" data-item="${index+offset}">Allow once</button><button type="button" data-permission="deny" data-message="${messageIndex}" data-item="${index+offset}">Deny</button></div>` : `<span class="rch-decision">${esc(p.reason || states[p.state] || 'Request closed')}</span>`}
      ${p.id && reviewRequestId === p.id ? '<button type="button" class="rch-back-to-changes" data-action="back-to-changes">' + icon('chevron-left',14) + 'Back to changes</button>' : ''}
      ${p.error ? `<span class="rch-decision" role="status">${esc(p.error)}</span>` : ''}</section>`;
  }).join('');
}

function renderMessage(message, index, live, isLast = true, reviewRequestId) {
  const user = message.role === 'user';
  let content = user ? esc(message.text) : assistantContent(message,index,live,reviewRequestId);
  if (user && message.attachments?.length) {
    content += `<div class="rch-file-tags">${message.attachments.map(f => `<span>${icon('paperclip',12)} ${esc(f.name)}</span>`).join('')}</div>`;
  }
  let end = '';
  if (message.error) {
    end = `<div class="rch-issue" role="status">${esc(message.error)} <button type="button" data-action="${isLast ? 'retry' : 'edit-resend'}" data-index="${index}">${isLast ? 'Retry' : 'Edit and resend'}</button> <button type="button" data-action="connect">Connection settings</button></div>`;
  } else if (message.stopped) {
    end = '<p class="rch-stopped">Response stopped.</p>';
  }
  return `<article class="rch-msg">${messageHeader(message.role,timeLabel(message.time),index)}
    <div class="${user ? 'rch-user-bubble' : 'rch-assistant-body'}">${content || (!user && live && !end ? '<span class="rch-wait">Working…</span>' : '')}${end}</div></article>`;
}

const starters = ['Explain this repository', 'Review my changes', 'Plan a feature'];
function emptyConversation() {
  return `<div class="rch-empty"><span class="rch-empty-mark">${icon('terminal',26)}</span><h2>Start a conversation</h2><p>Ask Claude Code to explore, edit, or review your workspace.</p><div class="rch-starters">${starters.map((p,i) => `<button type="button" data-starter="${i}">${icon(['code-2','git-pull-request','list'][i],15)}${p}</button>`).join('')}</div></div>`;
}

export function isSessionRunning(id) { return runs.has(id); }

function notify(id) { listeners.get(id)?.(); }
function displayError(e) { return e instanceof Error ? e.message : String(e || 'Request failed.'); }

export async function readEvents(response, consume) {
  if (!response.ok) throw new Error(`The server returned HTTP ${response.status}.`);
  if (!response.body) throw new Error('The server returned an empty response.');
  const reader = response.body.getReader(), decoder = new TextDecoder();
  let buffer = '';
  function parse(line) {
    if (!line.trim()) return;
    let event;
    try { event = JSON.parse(line); } catch { throw new Error('The server returned an invalid stream event.'); }
    consume(event);
  }
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, {stream:true});
      const lines = buffer.split('\n');
      buffer = lines.pop();
      lines.forEach(parse);
    }
    parse(buffer + decoder.decode());
  } finally { reader.releaseLock(); }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // Older browsers and HTTP previews can still support a user-initiated copy.
    const focused = document.activeElement;
    const selection = document.getSelection();
    const ranges = selection ? Array.from({length:selection.rangeCount}, (_, i)=>selection.getRangeAt(i).cloneRange()) : [];
    const field = document.createElement('textarea');
    field.className = 'rch-clipboard';
    field.value = text;
    field.setAttribute('readonly','');
    document.body.append(field);
    try {
      field.select();
      if (!document.execCommand?.('copy')) throw new Error('Clipboard unavailable');
    } finally {
      field.remove();
      focused?.focus?.({preventScroll:true});
      if (selection && ranges.length) {
        selection.removeAllRanges();
        for (const range of ranges) selection.addRange(range);
      }
    }
  }
}

function picker(options, value, label, glyph, key) {
  return `<label class="rch-picker rch-picker-${key}" title="${esc(label)}">${icon(glyph,14)}
    <select aria-label="${esc(label)}" data-picker="${key}">${options.map(([id,text])=>`<option value="${id}" ${id === value ? 'selected' : ''}>${text}</option>`).join('')}</select><span class="rch-picker-caret">${icon('chevron-down',11)}</span></label>`;
}

// A streaming answer can extend a paragraph or a fenced block. Keep existing nodes
// wherever the rendered structure matches, so appending text leaves ranges intact.
function patchChatNode(current, next) {
  if (!current || current.nodeType !== next.nodeType || current.nodeName !== next.nodeName) {
    current?.replaceWith(next.cloneNode(true));
    return;
  }
  if (current.nodeName === '#text') {
    const value = next.data;
    if (value !== current.data) {
      if (value.startsWith(current.data)) current.appendData(value.slice(current.length));
      else current.replaceData(0, current.length, value);
    }
    return;
  }
  // These two regions reconcile directly against the message data below.
  if ((next.hasAttribute('data-text-part') && next.dataset.textPart === current.dataset.textPart) ||
      (next.classList.contains('rch-operation-body') && current.classList.contains('rch-operation-body'))) return;
  if (current.isEqualNode(next)) return;
  for (const attr of Array.from(current.attributes)) {
    if (attr.name === 'open' && current.tagName === 'DETAILS') continue;
    if (!next.hasAttribute(attr.name)) current.removeAttribute(attr.name);
  }
  for (const attr of next.attributes) {
    if (attr.name === 'open' && current.tagName === 'DETAILS') continue;
    if (current.getAttribute(attr.name) !== attr.value) current.setAttribute(attr.name, attr.value);
  }
  for (let i = 0; i < next.childNodes.length; i++) {
    const child = next.childNodes[i];
    if (i < current.childNodes.length) patchChatNode(current.childNodes[i], child);
    else current.append(child.cloneNode(true));
  }
  while (current.childNodes.length > next.childNodes.length) current.lastChild.remove();
}

// Confirm a line's Markdown once its newline arrives. The unfinished line is a
// text node, so even a long line or open code fence only appends the new bytes.
function appendMarkdown(node, state, source, end, finished) {
  function pendingText(text) {
    if (!text) return;
    if (!state.pending) {
      state.pending = document.createElement('p');
      node.append(state.pending);
      state.pending.append(document.createTextNode(''));
    }
    state.pending.firstChild.appendData(text);
  }
  function finishCode(code) {
    const html = codeMarkup(code.replace(/\r\n/g,'\n'));
    const next = document.createElement('code');
    next.innerHTML = html;
    patchChatNode(state.code,next);
    state.code = null;
  }
  function finishLine(line, start, nextStart, newline) {
    if (state.code) {
      if (/^\s*```/.test(line)) {
        const value = source.slice(state.codeStart,start).replace(/\r?\n$/,'');
        finishCode(value);
      } else if (newline) state.code.firstChild.appendData('\n');
      return;
    }
    const pending = state.pending;
    state.pending = null;
    if (!line.trim()) { pending?.remove(); state.group = null; return; }
    if (/^\s*```/.test(line)) {
      pending?.remove();
      node.insertAdjacentHTML('beforeend',codeBlock(line.trim().slice(3).trim(),''));
      state.code = node.lastElementChild.querySelector('pre code');
      state.code.append(document.createTextNode(''));
      state.codeStart = nextStart;
      state.group = null;
      return;
    }
    const heading = /^\s*#{1,6}\s+/.exec(line);
    const list = /^\s*([-*]|\d+\.)\s+/.exec(line);
    const quote = /^>\s?/.exec(line);
    const groupTag = list ? (/\d/.test(list[1]) ? 'OL' : 'UL') : heading || quote ? null : 'P';
    const prefix = heading || list || quote;
    // The full renderer starts an indented quote on its own paragraph.
    const indentedQuote = /^\s+>/.test(line);
    const joins = groupTag && groupTag === state.group?.tagName && !indentedQuote;
    if (!prefix && !joins && pending) {
      if (line.includes('`') || line.includes('*') || line.includes('[')) pending.innerHTML = inline(line);
      else if (pending.textContent !== line) pending.textContent = line;
      state.group = pending;
      return;
    }
    pending?.remove();
    const text = prefix ? line.slice(prefix[0].length) : line;
    if (list) {
      if (!joins) { state.group = document.createElement(groupTag); node.append(state.group); }
      state.group.insertAdjacentHTML('beforeend',`<li>${inline(text)}</li>`);
    } else if (joins) {
      state.group.insertAdjacentHTML('beforeend','<br>'+inline(text));
    } else {
      const row = document.createElement(heading ? 'h3' : quote ? 'blockquote' : 'p');
      row.innerHTML = inline(text);
      node.append(row);
      state.group = groupTag ? row : null;
    }
  }
  let pos = state.end;
  // Bound the search to this part. A later interleaved tool can follow it.
  const delta = source.slice(pos,end);
  let offset = 0;
  while (offset < delta.length) {
    const newline = delta.indexOf('\n',offset);
    const next = newline < 0 ? delta.length : newline;
    const text = delta.slice(offset,next);
    if (state.code) state.code.firstChild.appendData(text);
    else pendingText(text);
    if (newline < 0) break;
    const at = pos + newline;
    finishLine(source.slice(state.lineStart,at).replace(/\r$/,''),state.lineStart,at+1,true);
    state.lineStart = at+1;
    offset = next+1;
  }
  state.end = end;
  if (finished) {
    if (state.lineStart < end) finishLine(source.slice(state.lineStart,end),state.lineStart,end,false);
    if (state.code) finishCode(source.slice(state.codeStart,end));
    state.finished = true;
  }
}

const markdownViews = new WeakMap();
function updateTextPart(node, message, live) {
  const partIndex = Number(node.dataset.textPart);
  const part = message.parts?.[partIndex];
  const source = message.text || '';
  const start = part?.start ?? 0, end = part?.end ?? source.length;
  const finished = !live || (part && partIndex < message.parts.length-1);
  let state = markdownViews.get(node);
  if (!state || state.message !== message || state.start !== start || end < state.end) {
    node.replaceChildren();
    state = {message,start,end:start,lineStart:start};
    markdownViews.set(node,state);
    if (finished) {
      node.innerHTML = markdown(source.slice(start,end));
      state.end = end;
      state.finished = true;
      return;
    }
  }
  if (state.end !== end || (finished && !state.finished)) appendMarkdown(node,state,source,end,finished);
}

const operationViews = new WeakMap();
function updateOperation(card, tool, live) {
  if (!tool || !card.open) return;
  const old = operationViews.get(card);
  if (old?.tool === tool && old.output === tool.output && old.error === tool.isError && old.truncated === tool.truncated) return;
  const body = card.querySelector('.rch-operation-body');
  const next = document.createElement('div');
  next.className = 'rch-operation-body';
  next.innerHTML = operationBody(describeOperation(tool,card.dataset.toolKey,live));
  // Patch the children of an open disclosure so focusing/copying output still
  // works when a result arrives.
  for (let i=0; i<next.childNodes.length; i++) {
    if (body.childNodes[i]) patchChatNode(body.childNodes[i],next.childNodes[i]);
    else body.append(next.childNodes[i].cloneNode(true));
  }
  while (body.childNodes.length > next.childNodes.length) body.lastChild.remove();
  operationViews.set(card,{tool,output:tool.output,error:tool.isError,truncated:tool.truncated});
}

function sessionComposer(id) {
  if (!drafts.has(id)) {
    let text = '';
    try { text = localStorage.getItem('relay-draft-v1:' + id) || ''; } catch {}
    drafts.set(id, new SessionDrafts(text));
  }
  return drafts.get(id);
}

function assemblePrompt(text, files) {
  return text + files.map(f => `\n\nAttached file: ${f.name}\n\n${f.text}`).join('');
}

function queuedUser(item) {
  const user = {role:'user',text:item.text.trim(),time:item.time,queueId:item.id,runId:item.runId};
  if (item.files.length) user.attachments = item.files.map(file => ({...file}));
  return user;
}

// Preflight while Changes still owns focus. Count file headers/text using
// exactly the same serialization and character limit as a submitted turn.
export function prepareReviewDraft(sessionId, addition) {
  const draft = sessionComposer(sessionId).current;
  const separator = draft.text && addition ? (draft.text.endsWith('\n') ? '\n' : '\n\n') : '';
  const text = draft.text + separator + addition;
  const overflow = assemblePrompt(text,draft.files).length - MAX_PROMPT_CHARS;
  return {text, overflow:Math.max(0,overflow)};
}

export function mountChat(container, options) {
  const { session, onUpdate, request, showChanges, onConnect, onStartLive } = options;
  session.messages ||= [];
  const previous = session.messages.at(-1);
  if (!runs.has(session.id) && previous?.inProgress) {
    previous.inProgress = false; previous.stopped = true;
    for (const p of previous.permissions || []) {
      if (p.state === 'pending' || p.state === 'sending') p.state = 'closed';
    }
    onUpdate?.(session);
  }
  const draftKey = 'relay-draft-v1:' + session.id;
  const composer = sessionComposer(session.id);
  if (!composer.queue) {
    composer.queue = new FollowupQueue(session.id, {
      request, changed:() => notify(session.id), running:id => runs.get(session.id)?.id === id,
      delivered(item) {
        if (session.messages.some(message => message.queueId === item.id)) return;
        const last = session.messages.findLastIndex(message => message.runId === item.runId);
        session.messages.splice(last < 0 ? session.messages.length : last + 1, 0, queuedUser(item));
        onUpdate?.(session);
      }
    });
    for (const item of [...composer.queue.items]) {
      if (item.state === 'checking') void composer.queue.check(item);
      if (item.state === 'consumed') composer.queue.apply(item,'consumed');
    }
  }
  const queue = composer.queue;
  let confirmId = '', queueRenderKey = '';
  const host = document.createElement('section');
  host.className = 'rch';
  host.setAttribute('aria-label','Conversation');
  host.innerHTML = `<div class="rch-scroll" role="region" aria-label="Conversation transcript" tabindex="0"><div class="rch-thread">
    <div class="rch-messages"></div><div class="rch-tree-host"></div></div></div>
  <div class="rch-dock">
    <div class="rch-jump-wrap"><button class="rch-jump" type="button" data-action="latest" hidden>${icon('chevron-down',15)} Jump to latest</button></div>
    <nav class="rch-repo-context" aria-label="Session repository" hidden></nav>
    <div class="rch-followups" aria-label="Follow-ups" role="region" aria-live="polite"></div>
    <div class="rch-composer">
    <div class="rch-menu" role="listbox" aria-label="Composer commands" hidden></div>
    <div class="rch-editing" hidden><span>Editing an earlier message</span><button type="button" data-action="cancel-resend">Cancel edit</button></div>
    <div class="rch-attachments"></div>
    <textarea aria-label="Message Claude Code" placeholder="Message Claude Code…" rows="1" maxlength="${MAX_PROMPT_CHARS}"></textarea>
    <div class="rch-actions"><button class="rch-attach" data-action="attach" type="button" title="Attach text files" aria-label="Attach text files">${icon('paperclip',16)}</button><input type="file" class="rch-file-input" multiple hidden>
      <span class="rch-vrule"></span>${picker(models,session.model || 'sonnet','Model','layers','model')}
      ${picker(modes,session.mode || 'default','Permission mode','shield-check','mode')}
      <button class="rch-queue-button" type="button" data-action="queue" aria-label="Queue follow-up" hidden>Queue<span> follow-up</span></button>
      <button class="rch-send" type="button" data-action="send" title="Send message" aria-label="Send message">${icon('arrow-up',17)}</button>
    </div></div>
    <div class="rch-composer-footer"><button type="button" class="rch-command-trigger" data-action="commands" title="Show composer commands">/ Commands</button>
      <details class="rch-token-report" hidden><summary></summary><div><strong>Latest CLI result</strong><dl></dl></div></details>
      <span class="rch-run-state" role="status"></span>
      <span class="rch-key-hint"><kbd>Enter</kbd> send <span aria-hidden="true">·</span> <kbd>Shift Enter</kbd> new line</span></div>
    <div class="rch-limit-notice" role="status" aria-atomic="true"></div>
    <div class="rch-composer-status" role="status"></div>
  </div>`;
  container.replaceChildren(host);
  const q = s => host.querySelector(s);
  let repoContext = {};
  function setRepoContext(value = {}) {
    repoContext = value || {};
    const bar = q('.rch-repo-context');
    const chips = [];
    function chip(label, action, glyph, kind) {
      if (!label) return;
      const text = icon(glyph,14) + '<span>' + esc(label) + '</span>';
      const title = esc(kind + ' · ' + label);
      chips.push(typeof repoContext[action] === 'function'
        ? `<button type="button" data-repo-action="${action}" title="${title}" aria-label="${title}">${text}</button>`
        : `<span class="rch-repo-static" title="${title}">${text}</span>`);
    }
    chip(repoContext.project,'openProject','folder-git-2','Project');
    chip(repoContext.branch,'openBranch','git-branch','Branch');
    if (repoContext.openPullRequest) chip(repoContext.prLabel,'openPullRequest','git-pull-request','Pull request');
    const markup = chips.join('');
    if (bar.dataset.markup !== markup) {
      bar.innerHTML = markup;
      bar.dataset.markup = markup;
    }
    bar.hidden = !chips.length;
  }
  setRepoContext(options.repoContext || {branch:options.branchName,openBranch:options.onBranch,
    prLabel:options.onPullRequest ? 'Pull request' : '',openPullRequest:options.onPullRequest});
  const thread = q('.rch-messages'), scroller = q('.rch-scroll'), input = q('textarea');
  function updateCard(card) {
    const [row,index] = card.dataset.toolKey.split('-').map(Number);
    const message = (layout === 'demo' ? commandMenuMessages : session.messages)[row];
    updateOperation(card,message?.tools?.[index],isRunning() && message === session.messages.at(-1));
  }
  thread.addEventListener('toggle',event=>{
    if (event.target.matches?.('details.rch-operation[open]')) updateCard(event.target);
  },true);
  const treeHost = q('.rch-tree-host'), jump = q('.rch-jump'), runState = q('.rch-run-state');
  const sendButton = q('.rch-send'), status = q('.rch-composer-status');
  const filesInput = q('.rch-file-input');
  const tokenReport = q('.rch-token-report'), limitNotice = q('.rch-limit-notice');
  let shownTokens, shownLimit, resetTimer;
  tokenReport.addEventListener('keydown', e => {
    if (e.key === 'Escape' && tokenReport.open) {
      e.stopPropagation();
      tokenReport.open = false;
      tokenReport.querySelector('summary').focus();
    }
  });
  function showLimit(info) {
    clearTimeout(resetTimer);
    const limit = reportedLimit(info);
    let label = '';
    if (limit && limit.status !== 'allowed') {
      const reset = limit.resetsAt && limit.resetsAt * 1000;
      if (!reset || reset > Date.now()) {
        label = limit.status === 'rejected' ? 'Claude reported a usage limit.' : 'Claude is approaching a usage limit.';
        if (reset) {
          const local = new Date(reset).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});
          label += ' Resets ' + local + '.';
          resetTimer = setTimeout(() => showLimit(session.messages.at(-1)?.rateLimit), Math.min(reset - Date.now(), 2_147_483_647));
        }
      }
    }
    if (limitNotice.textContent !== label) limitNotice.textContent = label;
  }
  function renderUsage() {
    const last = session.messages.at(-1);
    if (shownLimit !== last?.rateLimit) {
      shownLimit = last?.rateLimit;
      showLimit(shownLimit);
    }
    if (shownTokens === last?.usage) return;
    shownTokens = last?.usage;
    const counts = reportedTokens(shownTokens);
    tokenReport.hidden = !counts;
    if (!counts) { tokenReport.open = false; return; }
    tokenReport.querySelector('summary').textContent = counts.output_tokens === undefined
      ? 'Reported tokens' : counts.output_tokens.toLocaleString() + (counts.output_tokens === 1 ? ' output token' : ' output tokens');
    tokenReport.querySelector('dl').innerHTML = Object.entries(counts).map(([key,count]) =>
      '<dt>' + tokenLabels[key] + '</dt><dd>' + count.toLocaleString() + '</dd>').join('');
  }
  let alive = true, frame = 0, saveTimer, dirtyDraft = false, draftUnavailable = false;
  let layout = '', treeMarkup = '', attachmentsMarkup = '';
  const menu = q('.rch-menu');
  menu.id = 'rch-menu-' + session.id;
  input.setAttribute('aria-controls',menu.id);
  input.setAttribute('aria-autocomplete','list');
  const commandButton = q('.rch-command-trigger');
  commandButton.setAttribute('aria-controls',menu.id);
  commandButton.setAttribute('aria-haspopup','listbox');
  commandButton.setAttribute('aria-expanded','false');
  const keyHint = q('.rch-key-hint');
  const defaultHint = keyHint.innerHTML;
  let previousHint = defaultHint;
  function updateKeyHint() {
    const hint = !menu.hidden ? '<kbd>↑ ↓</kbd> navigate · <kbd>Enter</kbd> select · <kbd>Esc</kbd> close'
      : isRunning() ? '<kbd>Enter</kbd> queue · <kbd>Shift Enter</kbd> new line' : defaultHint;
    if (hint !== previousHint) keyHint.innerHTML = hint;
    previousHint = hint;
  }
  let menuType = '', menuItems = [], menuIndex = 0, dismissedFor = '', explicitMenu = false;
  const commandList = [
    {key:'plan', label:'/plan', detail:'Switch to plan mode'},
    {key:'model', label:'/model', detail:'Choose a model'},
    {key:'diff', label:'/diff', detail:'Review changed files'},
    options.onNew && {key:'new', label:'/new', detail:'Start a session'},
    options.onResume && {key:'resume', label:'/resume', detail:'Resume a server session'}
  ].filter(Boolean);
  const rendered = [];
  function writeDraft() {
    clearTimeout(saveTimer);
    if (!dirtyDraft) return;
    try {
      if (composer.regular.text) localStorage.setItem(draftKey, composer.regular.text);
      else localStorage.removeItem(draftKey);
      dirtyDraft = false;
      draftUnavailable = false;
    } catch { draftUnavailable = true; }
    if (alive) renderRunState();
  }
  function setDraftText(value, immediate = false) {
    composer.current.text = value;
    if (composer.resend) return;
    dirtyDraft = true;
    clearTimeout(saveTimer);
    if (immediate) writeDraft();
    else saveTimer = setTimeout(writeDraft, 250);
  }
  function onVisibilityChange() {
    if (document.visibilityState === 'hidden') writeDraft();
  }
  window.addEventListener('pagehide', writeDraft);
  document.addEventListener('visibilitychange', onVisibilityChange);
  input.value = composer.current.text;
  const isRunning = () => runs.has(session.id);
  function persist() { onUpdate?.(session); }
  function resize() {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight,140) + 'px';
  }
  function renderRunState() {
    const label = isRunning() ? 'Response in progress' : draftUnavailable ? 'Draft available in this tab only' : '';
    if (runState.textContent !== label) runState.textContent = label;
    runState.classList.toggle('rch-active-run', isRunning());
  }
  function renderControls() {
    const busy = isRunning();
    const queueButton = q('[data-action="queue"]');
    if (input.value !== composer.current.text) { input.value = composer.current.text; resize(); }
    queueButton.hidden = !busy;
    const run = runs.get(session.id);
    queueButton.disabled = !run?.ready || run.controller.signal.aborted || (!input.value.trim() && !composer.current.files.length);
    renderQueue();
    const label = busy ? 'Stop response' : composer.resend ? 'Send edited message' : 'Send message';
    q('.rch-editing').hidden = !composer.resend;
    renderRunState();
    sendButton.title = label;
    sendButton.setAttribute('aria-label',label);
    sendButton.classList.toggle('rch-streaming',busy);
    sendButton.classList.toggle('rch-idle', !input.value.trim() && !composer.current.files.length && !busy);
    sendButton.disabled = !input.value.trim() && !composer.current.files.length && !busy;
    if (sendButton.dataset.busy !== String(busy)) {
      sendButton.innerHTML = icon(busy ? 'square' : 'arrow-up',16);
      sendButton.dataset.busy = String(busy);
    }
    host.querySelectorAll('select').forEach(e => e.disabled = busy);
    const attachments = composer.current.files.map((file, i) => `<span class="rch-attachment">${icon('paperclip',12)} ${esc(file.name)}<button type="button" data-remove="${i}" aria-label="Remove ${esc(file.name)}">${icon('x',12)}</button></span>`).join('');
    const tags = q('.rch-attachments');
    if (attachmentsMarkup !== attachments) {
      tags.innerHTML = attachments;
      attachmentsMarkup = attachments;
    }
    commandButton.disabled = busy || !!composer.resend;
    updateKeyHint();
  }
  function renderThread(initial=false) {
    if (!alive) return;
    const atBottom = nearBottom();
    const focusedDecision = document.activeElement?.closest('[data-permission]');
    const activeCard = focusedDecision?.closest('.rch-permission');
    const isDemo = session.example && (session.id === 'sample-menu' || !session.messages.length);
    const nextLayout = isDemo ? 'demo' : session.messages.length ? 'messages' : 'empty';
    if (layout !== nextLayout) {
      thread.innerHTML = isDemo ? sampleConversation() : nextLayout === 'empty' ? emptyConversation() : '';
      rendered.length = 0;
      layout = nextLayout;
      if (isDemo) {
        commandMenuMessages.forEach((message,index)=>{
          thread.children[index].querySelectorAll('[data-text-part]').forEach(node=>updateTextPart(node,message,false));
        });
        thread.querySelectorAll('details.rch-operation[open]').forEach(updateCard);
      }
    }
    if (layout === 'messages') {
      // Only a new or unfinished turn can change. Earlier nodes keep their selection,
      // code scrolling, disclosure state and keyboard focus throughout the stream.
      let first = Math.max(0, rendered.length - 1);
      if (rendered.length !== session.messages.length) {
        // A delivery confirmed after reconnection can belong to an earlier run.
        const inserted = rendered.findIndex((entry,index) => entry.message !== session.messages[index]);
        if (inserted >= 0) first = Math.min(first,inserted);
      }
      for (let i = first; i < session.messages.length; i++) {
        const message = session.messages[i];
        const live = isRunning() && i === session.messages.length - 1;
        const old = rendered[i];
        const isLast = i === session.messages.length - 1;
        if (old?.message === message && !old.live && !live && old.isLast === isLast) continue;
        const partCount = message.parts?.length || 0;
        const revision = activityRevisions.get(message);
        if (old?.message === message && live && old.live && old.partCount === partCount && old.revision === revision) {
          const lastText = old.textSlots?.[old.textSlots.length-1];
          if (lastText) updateTextPart(lastText,message,true);
          continue;
        }
        const html = renderMessage(message, i, live, isLast, options.reviewRequestId);
        if (!old) thread.insertAdjacentHTML('beforeend', html);
        else if (old.html !== html) {
          const template = document.createElement('template');
          template.innerHTML = html;
          patchChatNode(thread.children[i], template.content.firstElementChild);
        }
        let textSlots = old?.textSlots, cards = old?.cards;
        if (message.role !== 'user') {
          if (!old || old.html !== html) {
            const article = thread.children[i];
            textSlots = article.querySelectorAll('[data-text-part]');
            cards = article.querySelectorAll('details.rch-operation');
          }
          textSlots.forEach(node => updateTextPart(node,message,live));
          cards.forEach(card => { if (card.open) updateCard(card); });
        }
        rendered[i] = {message,live,html,isLast,partCount,revision,textSlots,cards};
      }
    }
    const nextTree = layout === 'messages' && !session.example && !isRunning() ? workingTree(options.getChanges?.() || []) : '';
    if (nextTree !== treeMarkup) {
      treeHost.innerHTML = nextTree;
      treeMarkup = nextTree;
    }
    const saved = initial && scrollPositions.get(session.id);
    if (saved) {
      thread.querySelectorAll('details[data-tool-key]').forEach(node=>{
        if (saved.expanded.has(node.dataset.toolKey)) node.open = saved.expanded.get(node.dataset.toolKey);
        if (node.open && node.matches('.rch-operation')) updateCard(node);
      });
      scroller.scrollTop = saved.follow ? scroller.scrollHeight : saved.offset;
    } else if ((initial && !session.example) || (!initial && atBottom)) scroller.scrollTop = scroller.scrollHeight;
    if (activeCard?.isConnected && !focusedDecision.isConnected)
      (activeCard.querySelector('.rch-back-to-changes') || activeCard).focus({preventScroll:true});
    updateJump();
    renderUsage();
    renderControls();
  }
  function focusPermission(id) {
    if (!isRunning()) return false;
    renderThread();
    const card = [...thread.querySelectorAll('.rch-permission')].find(node => node.dataset.requestId === id);
    if (!card || !card.querySelector('button[data-permission]')) return false;
    const original = card.querySelector('details');
    if (original) original.open = true;
    card.focus({preventScroll:true});
    card.scrollIntoView?.({block:'start',inline:'nearest'});
    return true;
  }
  function nearBottom() {
    // scrollTop is fractional, while the two height properties are rounded.
    // A deliberate small scroll up must still pause automatic following.
    return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 1;
  }
  function updateJump() { jump.hidden = nearBottom(); }
  scroller.addEventListener('scroll', updateJump, {passive:true});
  // Details can expand and the composer can wrap independently of an incoming token.
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(updateJump) : null;
  observer?.observe(scroller);
  observer?.observe(thread);
  function updateView() {
    if (!alive || frame) return;
    frame = requestAnimationFrame(()=> {frame = 0; renderThread();});
  }
  listeners.set(session.id, updateView);
  function setInput(value, immediate = false) {
    input.value = value;
    setDraftText(value, immediate);
    resize();
    renderControls();
  }
  function hideMenu() {
    menu.hidden = true;
    menuType = '';
    explicitMenu = false;
    menuItems = [];
    input.removeAttribute('aria-activedescendant');
    commandButton.setAttribute('aria-expanded','false');
    updateKeyHint();
  }
  function drawMenu() {
    if (!menuItems.length) { hideMenu(); return; }
    menu.hidden = false;
    commandButton.setAttribute('aria-expanded','true');
    updateKeyHint();
    menu.setAttribute('aria-label',menuType === 'model' ? 'Choose a model' : 'Composer commands');
    menu.innerHTML = menuItems.map((item, index) => {
      const current = index === menuIndex;
      return `<button role="option" type="button" tabindex="-1" aria-selected="${current}" data-menu-index="${index}" id="${esc(menu.id)}-${index}"><strong>${esc(item.label)}</strong><span>${esc(item.detail || '')}</span></button>`;
    }).join('');
    input.setAttribute('aria-activedescendant',menu.id + '-' + menuIndex);
  }
  function showCommands(force = false) {
    if (isRunning() || composer.resend) { hideMenu(); return; }
    const match = input.value.match(/^\/([a-z]*)$/i);
    if (!force && (!match || dismissedFor === input.value)) { hideMenu(); return; }
    const term = force ? '' : match[1].toLowerCase();
    explicitMenu = force;
    menuType = 'commands';
    menuItems = commandList.filter(command=>command.key.startsWith(term));
    menuIndex = 0;
    drawMenu();
  }
  function pickCommand(index) {
    const item = menuItems[index];
    if (!item || isRunning()) return;
    if (menuType === 'model') {
      session.model = item.key;
      q('[data-picker="model"]').value = item.key;
      persist(); status.textContent = item.label + ' selected.';
      hideMenu(); input.focus(); return;
    }
    // A manually opened command list also works alongside an existing draft.
    // Only the typed slash expression belongs to this command.
    if (!explicitMenu || /^\/[a-z]*$/i.test(input.value)) setInput('',true);
    hideMenu();
    if (item.key === 'model') {
      menuType = 'model';
      menuItems = models.map(([key,label])=>({key,label,detail: key === session.model ? 'Selected' : ''}));
      menuIndex = Math.max(0,menuItems.findIndex(m=>m.key===session.model));
      drawMenu(); input.focus();
    } else if (item.key === 'plan') {
      session.mode = 'plan';
      q('[data-picker="mode"]').value = 'plan';
      persist(); status.textContent = 'Plan mode selected.'; input.focus();
    } else if (item.key === 'diff') showChanges?.();
    else if (item.key === 'new') options.onNew?.();
    else if (item.key === 'resume') options.onResume?.();
  }
  function applyReviewDraft({text,overflow}) {
    if (overflow) return false;
    setInput(text,true); hideMenu();
    input.focus(); input.setSelectionRange(text.length,text.length);
    return composer.resend || draftUnavailable ? 'memory' : 'saved';
  }

  function showCurrentDraft() {
    if (!alive) return;
    hideMenu();
    input.value = composer.current.text;
    status.textContent = '';
    resize();
    renderControls();
    input.focus();
  }
  function finishSentDraft() {
    if (composer.resend) composer.finishResend();
    else {
      setDraftText('', true);
      composer.regular.files = [];
    }
    showCurrentDraft();
  }

  function renderQueue() {
    const key = [queue.revision,confirmId,runs.get(session.id)?.id,!!(composer.current.text || composer.current.files.length)].join('/');
    if (key === queueRenderKey) return;
    queueRenderKey = key;
    const labels = {submitting:'Sending…',queued:'Queued',recalling:'Taking back…',recalled:'Taken back',
      closed:'Not sent',unknown:'Delivery unconfirmed',checking:'Checking delivery…',dispatching:'Sending to Claude…',consumed:'Sent to Claude'};
    const button = (action, label) => '<button type="button" data-queue-action="' + action + '">' + label + '</button>';
    const html = queue.items.map(item => {
      let actions = '';
      if (item.state === 'queued') actions = confirmId === item.id
        ? button('append','Append to draft') + button('keep','Keep queued') : button('recall','Take back');
      if (item.state === 'recalled' || item.state === 'closed') actions = button('restore',composer.current.text || composer.current.files.length ? 'Append to draft' : 'Restore draft');
      if (item.state === 'unknown') actions = button('copy','Copy to draft');
      if (item.state === 'unknown' || (runs.get(session.id)?.id !== item.runId && ['queued','dispatching'].includes(item.state))) actions += button('check','Check status');
      const body = item.text || item.files.map(file => file.name).join(', ');
      const files = item.text && item.files.length ? ' · ' + item.files.map(file => file.name).join(', ') : '';
      return '<div class="rch-queue-item" data-id="' + esc(item.id) + '" data-state="' + esc(item.state) + '"><span><strong>' +
        labels[item.state] + '</strong> <span class="rch-queue-preview" title="' + esc(body + files) + '">' + esc(body + files) + '</span></span><div>' + actions + '</div></div>';
    }).join('');
    const list = q('.rch-followups');
    const next = list.cloneNode(false);
    next.innerHTML = html;
    patchChatNode(list,next);
  }

  function queueDraft() {
    const run = runs.get(session.id);
    if (!run?.ready || run.controller.signal.aborted) return;
    const {text, files} = composer.current;
    if (!text.trim() && !files.length) return;
    const prompt = assemblePrompt(text.trim(),files);
    if (prompt.length > MAX_PROMPT_CHARS) { status.textContent = 'The message and attachments exceed 55,000 characters.'; return; }
    const item = {id:queueId(),runId:run.id,text,files:files.map(file => ({...file})),time:new Date().toISOString(),state:'submitting'};
    void queue.submit(item,prompt);
    finishSentDraft();
  }

  function restoreItem(item, copy = false) {
    if (!queue.items.includes(item)) return;
    if (composer.resend) {
      if (alive) status.textContent = 'Finish editing the earlier message to restore this follow-up.';
      return;
    }
    if (copy ? item.state !== 'unknown' : !['recalled','closed'].includes(item.state)) return;
    const draft = composer.regular;
    const text = draft.text + (draft.text && item.text ? '\n\n' : '') + item.text;
    const files = [...draft.files, ...item.files.map(file => ({...file}))];
    if (assemblePrompt(text,files).length > MAX_PROMPT_CHARS || files.reduce((total,file) => total + (file.size ?? new Blob([file.text]).size),0) > MAX_ATTACHMENT_BYTES) {
      if (alive) status.textContent = 'Make room in your draft to restore this follow-up and its files.';
      return;
    }
    draft.files = files;
    setDraftText(text,true);
    if (!copy) queue.remove(item);
    if (alive) showCurrentDraft();
    if (copy && alive) status.textContent = 'Copied to draft. Delivery of the original follow-up is still unconfirmed.';
  }

  async function queueAction(item, action) {
    if (!item) return;
    if (action === 'keep') { confirmId = ''; renderQueue(); return; }
    if (action === 'restore' || action === 'copy') { restoreItem(item, action === 'copy'); return; }
    if (action === 'check') { await queue.check(item); return; }
    if (item.state !== 'queued') return;
    const hasDraft = () => !!composer.current.text || !!composer.current.files.length;
    if (action === 'recall' && hasDraft()) {
      confirmId = item.id; renderQueue();
      q('[data-queue-action="append"]')?.focus(); return;
    }
    confirmId = '';
    await queue.recall(item);
    // Text may have been entered while waiting for the server. An explicit
    // append uses the latest draft. Otherwise leave the returned copy beside it.
    if (item.state === 'recalled' && (action === 'append' || !hasDraft())) restoreItem(item);
  }

  async function send(raw, suppliedFiles) {
    if (isRunning()) return;
    const text = String(raw ?? input.value).trim();
    if (raw === undefined && !menu.hidden) { pickCommand(menuIndex); return; }
    const commandInput = !composer.resend && raw === undefined && text.match(/^(\/[a-z]+)(?:\s+([\s\S]*))?$/i);
    const commandIndex = commandInput ? commandList.findIndex(command=>command.label === commandInput[1].toLowerCase()) : -1;
    if (commandIndex >= 0) {
      setInput(commandInput[2] || '',true);
      showCommands(true);
      pickCommand(commandIndex);
      return;
    }
    const files = suppliedFiles ?? composer.current.files;
    if (!text && !files.length) { input.focus(); return; }
    if (options.onOfflineSend) { options.onOfflineSend(); return; }
    const prompt = assemblePrompt(text, files);
    if (prompt.length > MAX_PROMPT_CHARS) { status.textContent = 'The message and attachments exceed 55,000 characters.'; return; }
    if (session.example && onStartLive) {
      const started = onStartLive({prompt:text,files,model:session.model || 'sonnet',mode:session.mode || 'default'});
      if (started !== false) finishSentDraft();
      return;
    }
    if (session.example) { session.example = false; session.messages = []; delete session.remoteId; }
    if (!session.messages.length && (!session.title || /^(new|untitled)( session| conversation| task)?$/i.test(session.title))) {
      session.title = (text || files[0]?.name || 'New session').split('\n')[0].slice(0,72);
    }
    const user = {role:'user',text,time:new Date().toISOString()};
    if (files.length) user.attachments = files.map(f=>({name:f.name,text:f.text,size:f.size}));
    session.messages.push(user);
    finishSentDraft();
    await runTurn(prompt);
  }

  async function runTurn(prompt, replaceIndex) {
    if (isRunning()) return;
    const controller = new AbortController();
    const run = {id:queueId(),controller,ready:false};
    const nextAssistant = () => ({role:'assistant',runId:run.id,text:'',parts:[],tools:[],time:new Date().toISOString(),inProgress:true});
    let assistant = nextAssistant();
    if (replaceIndex === undefined) session.messages.push(assistant);
    else session.messages[replaceIndex] = assistant;
    runs.set(session.id, run);
    persist(); notify(session.id);
    let complete = false, lastSave = 0;
    try {
      const response = await request('/api/chat', {
        method:'POST', headers:{'Content-Type':'application/json','X-Ergo-Proxy-Run':run.id}, signal:controller.signal,
        body: JSON.stringify({prompt,sessionId:session.remoteId || undefined,model:session.model || 'sonnet',mode:session.mode || 'default'})
      });
      run.ready = response.ok;
      notify(session.id);
      await readEvents(response, event => {
        if (event.type === 'session' && event.id) session.remoteId = event.id;
        else if (event.type === 'queue_consumed') {
          const item = queue.boundary(run.id,event.id);
          if (!item) return;
          assistant.inProgress = false;
          if (!assistant.text.trim() && !assistant.tools.length) appendText(assistant,'Turn completed without a text response.');
          for (const p of assistant.permissions || []) if (p.state === 'pending' || p.state === 'sending') p.state = 'closed';
          assistant = nextAssistant();
          session.messages.push(queuedUser(item),assistant);
          persist();
        } else if (event.type === 'queue_closed') {
          const item = queue.items.find(row => row.runId === run.id && row.id === event.id);
          if (item) queue.apply(item,'closed');
        }
        else if (event.type === 'text' && typeof event.text === 'string') appendText(assistant,event.text);
        else if (event.type === 'usage') {
          const counts = reportedTokens(event.counts);
          if (counts) assistant.usage = counts;
        } else if (event.type === 'rate_limit') {
          const limit = reportedLimit(event);
          if (limit?.status === 'allowed') delete assistant.rateLimit;
          else if (limit) assistant.rateLimit = limit;
        }
        else if (event.type === 'tool') {
          if (!event.id || !assistant.tools.some(tool=>tool.id===event.id)) {
            assistant.parts.push({type:'tool',index:assistant.tools.length});
            assistant.tools.push({id:event.id,name:event.name || 'Tool',detail:event.detail || '',input:event.input,workspacePath:event.workspacePath,inputTruncated:!!event.inputTruncated});
          }
        } else if (event.type === 'tool_result' && event.id) {
          const tool = assistant.tools.find(tool=>tool.id === event.id);
          if (tool) Object.assign(tool,{output:typeof event.output === 'string' ? event.output : '',isError:!!event.isError,truncated:!!event.truncated});
        }
        else if (event.type === 'permission' && event.id) {
          assistant.permissions ||= [];
          if (!assistant.permissions.some(p=>p.id === event.id)) {
            assistant.parts.push({type:'permission',index:assistant.permissions.length});
            assistant.permissions.push({id:event.id,name:event.name,detail:typeof event.detail === 'string' ? event.detail : JSON.stringify(event.detail,null,2),state:'pending'});
          }
        } else if (event.type === 'permission_closed') {
          const p = assistant.permissions?.find(p=>p.id === event.id);
          if (p && (p.state === 'pending' || p.state === 'sending')) { p.state = 'closed'; p.reason = event.reason || 'Request closed'; }
        } else if (event.type === 'error') throw new Error(event.message || 'The server reported an error.');
        else if (event.type === 'done') complete = true;
        if (event.type === 'tool_result' || event.type === 'permission_closed') activityChanged(assistant);
        notify(session.id);
        if (['tool','tool_result','permission','permission_closed'].includes(event.type) || Date.now() - lastSave >= 600) {
          lastSave = Date.now(); persist();
        }
      });
      if (!complete) throw new Error('Connection closed before the response finished.');
    } catch (e) {
      if (controller.signal.aborted) assistant.stopped = true;
      else { assistant.error = displayError(e); controller.abort(); }
    } finally {
      runs.delete(session.id);
      assistant.inProgress = false;
      for (const p of assistant.permissions || []) {
        if (p.state === 'pending' || p.state === 'sending') p.state = 'closed';
      }
      if (complete && !assistant.text.trim() && !assistant.tools.length && !assistant.error) appendText(assistant,'Turn completed without a text response.');
      persist(); notify(session.id);
      void queue.ended(run.id);
    }
  }

  host.addEventListener('click', async e => {
    const b = e.target.closest('button');
    if (!b || !host.contains(b)) return;
    if (b.dataset.queueAction) {
      const id = b.closest('.rch-queue-item')?.dataset.id;
      await queueAction(queue.items.find(item => item.id === id),b.dataset.queueAction);
    } else if (b.dataset.action === 'queue') queueDraft();
    else if (b.dataset.repoAction) {
      repoContext[b.dataset.repoAction]?.();
    } else if (b.dataset.menuIndex !== undefined) {
      pickCommand(Number(b.dataset.menuIndex));
    } else if (b.dataset.action === 'commands') {
      if (!menu.hidden) hideMenu();
      else showCommands(true);
      input.focus();
    } else if (b.dataset.action === 'latest') {
      scroller.scrollTop = scroller.scrollHeight;
      scroller.focus({preventScroll:true});
      updateJump();
    } else if (b.dataset.copyMessage !== undefined || b.classList.contains('rch-copy')) {
      const isCode = b.classList.contains('rch-copy');
      const messages = layout === 'demo' ? commandMenuMessages : session.messages;
      const text = isCode ? b.closest('.rch-code-block')?.querySelector('pre')?.textContent : messages[Number(b.dataset.copyMessage)]?.text;
      if (typeof text !== 'string' || !text.length) return;
      try {
        await copyText(text);
        status.textContent = isCode ? 'Code copied.' : 'Message copied.';
      } catch {
        status.textContent = 'Clipboard unavailable. Select the text to copy it.';
      }
    } else if (b.dataset.action === 'back-to-changes') {
      options.backToChanges?.(b.closest('.rch-permission')?.dataset.requestId);
    } else if (b.dataset.permission) {
      const current = session.messages[Number(b.dataset.message)];
      const p = current?.permissions?.[Number(b.dataset.item)];
      const ctrl = runs.get(session.id)?.controller;
      if (!ctrl || p?.state !== 'pending' || current !== session.messages.at(-1)) return;
      const decision = b.dataset.permission;
      const card = b.closest('.rch-permission');
      if (card.contains(document.activeElement))
        (card.querySelector('.rch-back-to-changes') || card).focus({preventScroll:true});
      card.querySelectorAll('[data-permission]').forEach(button => {button.disabled = true;});
      p.state = 'sending'; p.error = ''; activityChanged(current); persist(); notify(session.id);
      try {
        const response = await request('/api/permission',{method:'POST',headers:{'Content-Type':'application/json'},signal:ctrl.signal,body:JSON.stringify({id:p.id,allow:decision === 'allow'})});
        if (!response.ok) throw new Error(`The server returned HTTP ${response.status}.`);
        if (p.state === 'sending') { p.state = decision; delete p.reason; }
      } catch (err) {
        if (p.state !== 'sending') return;
        if (err.status === 404) {
          p.state = 'closed'; p.reason = 'This request is no longer active.';
        } else {
          if (p.state === 'sending') p.state = runs.has(session.id) ? 'pending' : 'closed';
          p.error = displayError(err);
        }
      }
      activityChanged(current); persist(); notify(session.id);
    } else if (b.dataset.action === 'send') {
      if (isRunning()) {
        const run = runs.get(session.id);
        run.ready = false;
        run.controller.abort();
        notify(session.id);
      } else await send();
    } else if (b.dataset.action === 'attach') filesInput.click();
    else if (b.dataset.action === 'changes') {
      const path = b.dataset.path;
      const files = options.getChanges?.() || [];
      const normal = path?.replaceAll('\\','/');
      const matching = path && (files.find(file=>file.path === path) ||
        files.filter(file=>normal.endsWith('/' + file.path)).sort((a,b)=>b.path.length-a.path.length)[0]);
      showChanges?.(matching?.path || path);
    }
    else if (b.dataset.action === 'connect') onConnect?.();
    else if (b.dataset.action === 'retry' || b.dataset.action === 'edit-resend') {
      const index = Number(b.dataset.index);
      const original = session.messages[index - 1];
      if (!session.messages[index]?.error || original?.role !== 'user' || isRunning()) return;
      if (index === session.messages.length - 1) {
        await runTurn(assemblePrompt(original.text, original.attachments || []), index);
      } else if (composer.editPrevious(original, index)) {
        showCurrentDraft();
      } else {
        status.textContent = 'Send or cancel the current edit before editing another message.';
        input.focus();
      }
    } else if (b.dataset.action === 'cancel-resend') {
      composer.finishResend();
      showCurrentDraft();
    } else if (b.dataset.starter !== undefined) {
      setInput(starters[Number(b.dataset.starter)]); hideMenu(); input.focus();
    } else if (b.dataset.remove !== undefined) {
      composer.current.files.splice(Number(b.dataset.remove),1); renderControls(); input.focus();

    }
  });
  menu.addEventListener('mousedown',e=>e.preventDefault());
  host.addEventListener('focusout',e=>{
    if (!host.contains(e.relatedTarget) || (e.relatedTarget !== input && !menu.contains(e.relatedTarget) && !e.relatedTarget?.closest('.rch-command-trigger'))) hideMenu();
  });
  input.addEventListener('input',()=>{
    setDraftText(input.value); dismissedFor = '';
    resize(); renderControls(); status.textContent = ''; showCommands();
  });
  input.addEventListener('keydown',e=>{
    if (e.isComposing || e.keyCode === 229) return;
    if (e.repeat && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); return; }
    if (!menu.hidden) {
      if (e.key === 'Escape') {
        e.preventDefault(); e.stopPropagation();
        dismissedFor = input.value; hideMenu(); return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        menuIndex = (menuIndex + (e.key === 'ArrowDown' ? 1 : -1) + menuItems.length) % menuItems.length;
        drawMenu();
        menu.children[menuIndex]?.scrollIntoView?.({block:'nearest'});
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); pickCommand(menuIndex); return; }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      if (isRunning()) queueDraft(); else void send();
    }
  });
  filesInput.addEventListener('change',async()=>{
    status.textContent = '';
    const targetDraft = composer.current;
    for (const file of filesInput.files) {
      if (targetDraft.files.some(f=>f.name === file.name)) continue;
      if (targetDraft.files.reduce((sum,f)=>sum+(f.size ?? new Blob([f.text]).size),0)+file.size > MAX_ATTACHMENT_BYTES) {
        status.textContent = 'Attachments must total 48 KB or less.'; break;
      }
      try {
        const bytes = await file.arrayBuffer();
        const text = new TextDecoder('utf-8',{fatal:true}).decode(bytes);
        if (text.includes('\u0000')) throw new Error();
        targetDraft.files.push({name:file.name,text,size:file.size});
      } catch { status.textContent = 'Choose a UTF-8 text or source code file.'; }
    }
    filesInput.value = '';
    if (alive && targetDraft === composer.current) { renderControls(); input.focus(); }
  });
  host.querySelectorAll('select').forEach(select=>select.addEventListener('change',()=>{
    session[select.dataset.picker] = select.value; persist();
  }));
  resize(); renderThread(true);
  return {
    destroy() {
      const expanded = new Map(Array.from(thread.querySelectorAll('details[data-tool-key]'),node=>[node.dataset.toolKey,node.open]));
      scrollPositions.set(session.id,{offset:scroller.scrollTop,follow:nearBottom(),expanded});
      alive = false; cancelAnimationFrame(frame); clearTimeout(resetTimer); writeDraft();
      observer?.disconnect();
      window.removeEventListener('pagehide', writeDraft);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (listeners.get(session.id) === updateView) listeners.delete(session.id);
      host.remove();
    },
    focus() { input.focus(); },
    isRunning, send, applyReviewDraft, focusPermission, setRepoContext, setChanges: updateView
  };
}
