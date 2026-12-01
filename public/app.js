import { sessionRecords } from './record-store.js';
import { createTerminalPane } from './terminal-pane.js';
import { icon } from './icons.js';
import { prepareReviewDraft, mountChat, commandMenuMessages, isSessionRunning } from './chat.js';
import { pendingApprovals } from './approval-navigation.js';
import { captureReviewLocation, restoreReviewLocation } from './review-location.js';
import { migrateReviewNotes, releaseReview, renderInspector, updateInspectorSession, renderReview, sampleFiles } from './review.js';
import { showPullRequest, showWorkingBranch } from './repository-actions.js';
import { openPalette } from './palette.js';
import { browseServerSessions } from './server-history.js';
import { showClaudeHandoff } from './handoff.js';

const $ = id => document.getElementById(id);
const terminal = createTerminalPane({full:$('terminal-full'),dock:$('terminal-dock'),floating:$('terminal-floating'),
    content:$('content'),invoker:()=>$('terminal-btn'),onShowFull:()=>{
        if (small.matches && showInspector) { showInspector=false; drawTop(); drawRight(false); }
    }});
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const btn = (id, name, label, active = false) => '<button class="iconbtn' + (active ? ' active' : '') + '" id="' + id + '" aria-label="' + esc(label) + '" title="' + esc(label) + '">' + icon(name, 17) + '</button>';
const logo = '<span class="brand-glyph"><svg width="25" height="25" viewBox="0 0 32 32" aria-hidden="true"><path fill="currentColor" d="m3.7 23.3 10.1-15h7.7l-10.1 15zm12.4 0 7.6-11.2H29l-7.6 11.2z"/></svg></span>';
const standalone = window.ERGO_PROXY_PREVIEW === true || location.protocol === 'file:';
const storageKey = 'relay-workspace-v1';
const narrow = matchMedia('(max-width:760px)');
const small = matchMedia('(max-width:1000px)');
const prefersDark = matchMedia('(prefers-color-scheme: dark)');
function preference(key, fallback) {
    try { return localStorage.getItem('relay-' + key) || fallback; }
    catch { return fallback; }
}
function remember(key, value) {
    try { localStorage.setItem('relay-' + key, value); } catch {}
}
let themeMode = preference('appearance', 'system');
if (!['system','dark','light'].includes(themeMode)) themeMode = 'system';
function applyTheme() {
    const dark = themeMode === 'dark' || themeMode === 'system' && prefersDark.matches;
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.querySelector('meta[name=theme-color]').content = dark ? '#191d19' : '#efece4';
}
applyTheme();
prefersDark.addEventListener('change', applyTheme);
function uid() { return globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2); }
function sampleSessions() {
    const base = { example: true, model: 'sonnet', mode: 'default', archived: false, workspace: 'ergo-proxy-web', branch: 'feat/command-menu' };
    const text = (role, text) => ({ role, text });
    return [
        { ...base, id: 'sample-menu', title: 'Polish the command menu', messages: [] },
        { ...base, id: 'sample-routing', sampleKind: 'read-only', title: 'Trace the routing flow', branch: 'main', messages: [
                text('user', 'How does the workspace decide which session to open?'),
                { ...text('assistant', 'The router reads the session ID from the URL and checks it against the workspace store. If the ID is missing, it opens the most recent session.\n\nThe entry point is `src/router/workspace.ts`. Session lookup lives in `src/state/sessions.ts`.'), tools: [{id:'sample-route-search',name:'Bash',input:{command:"rg -n 'getSession|mostRecent' src/router/workspace.ts",description:'Trace the session lookup'},output:"12:  const session = getSession(params.id);\n14:  return session ?? mostRecent();"}, {name:'Read',detail:'src/state/sessions.ts'}] }
            ] },
        { ...base, id: 'sample-tokens', sampleKind: 'read-only', title: 'Review the theme tokens', branch: 'main', messages: [
                text('user', 'Which tokens control focus rings and selected items?'),
                { ...text('assistant', 'The workspace uses `--focus-ring` for keyboard focus and `--surface-selected` for a selected row. Both are defined in `src/styles/tokens.css`.\n\nThe sidebar uses the surface token for the current session. Buttons and inputs share the focus ring so keyboard navigation stays consistent.'), tools: [{ name: 'Read', detail: 'src/styles/tokens.css' }] }
            ] }
    ];
}
function blankSession(model = 'sonnet', mode = 'default', remoteId = null, workspace = '') {
    return {id:uid(),title:remoteId ? 'Resumed session ' + remoteId.slice(0,8) : 'New session',
        remoteId,messages:[],model,mode,example:false,createdAt:Date.now(),workspace,archived:false};
}
let sessions = standalone ? sampleSessions() : [blankSession()];
let activeId = sessions[0].id;
let store;
let startupStorageError = false;
const migratedSessionIds = new Map();
try {
    store = sessionRecords(localStorage);
    const legacyRaw = localStorage.getItem(storageKey);
    const legacy = JSON.parse(legacyRaw || 'null');
    let migratedActiveId = legacy?.activeId;
    const valid = s => s && typeof s.id === 'string' && typeof s.title === 'string' && Array.isArray(s.messages);
    if (Array.isArray(legacy?.sessions)) {
        // Keep the legacy history visible if the browser is at its storage limit.
        sessions=legacy.sessions.filter(valid);
        activeId=sessions.find(s=>s.id===legacy.activeId)?.id || sessions[0]?.id;
        // Copy each legacy session independently; migration is restartable after a quota failure.
        for (const session of sessions) {
            const id=store.importLegacy(session.id,session);
            migratedSessionIds.set(session.id,id);
            if (session.id===legacy.activeId) migratedActiveId=id;
        }
    }
    const records = store.list().map(([,session])=>session).filter(valid);
    if (records.length) sessions = records;
    else for (const session of sessions) store.save(session.id,session);
    const last = sessionStorage.getItem('ergo-proxy:active-session') ||
        localStorage.getItem('ergo-proxy:last-session') || migratedActiveId;
    activeId = sessions.find(s=>s.id===last)?.id || sessions[0]?.id;
    if (legacy && Array.isArray(legacy.sessions)) {
        if (activeId) {
            sessionStorage.setItem('ergo-proxy:active-session',activeId);
            if (!localStorage.getItem('ergo-proxy:last-session')) localStorage.setItem('ergo-proxy:last-session',activeId);
        }
        if (localStorage.getItem(storageKey)===legacyRaw) localStorage.removeItem(storageKey);
    }
} catch { startupStorageError = true; }
try { migrateReviewNotes(migratedSessionIds); } catch { startupStorageError=true; }
let projectId = sessions.find(s=>s.id===activeId)?.projectId || 'default';
let statusGeneration = 0;
let projects = [];
let view = activeId ? 'chat' : 'sessions', tab = 'overview', selectedPath = null, handle = null;
let approvalVisit = null, returningToReview = null;
let showRail = !narrow.matches, showInspector = !small.matches && preference('inspector','hidden') === 'visible', filter = '', saveTimer, toastTimer;
let connection = { state: standalone ? 'preview' : 'checking', workspace: '', branch: null, available: false };
let token = '';
try {
    token = standalone ? '' : sessionStorage.getItem('relay-bridge-token') || '';
}
catch { }
let files = [], changesError = '', changesLoading = false, changeGeneration = 0, workspaceKey = '', refreshAfterTurn = new Set();
const active = () => sessions.find(s => s.id === activeId);
const workspace = () => standalone ? active()?.workspace || 'ergo-proxy-web' :
    active()?.example && ['chat','review'].includes(view) ? active().workspace : connection.workspace || 'Workspace';
const branch = () => standalone ? active()?.branch || 'main' : active()?.example ? active().branch : connection.branch;
const showingSession = () => ['chat', 'review'].includes(view) && !!active();
function visibleFiles() { return active()?.example ? (active().sampleKind ? [] : sampleFiles) : files; }
function toast(message) { $('toast').textContent = message; clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').textContent = '', 2900); }
const dirtySessions = new Set();
function flushSessions() {
    clearTimeout(saveTimer);
    for (const session of dirtySessions) {
        try {
            if (!store) throw new Error('Storage unavailable');
            const result = store.save(session.id,session);
            if (result.fields) Object.assign(session,result.fields);
            if (result.recovered) {
                sessions.unshift(result.recovered[1]);
                toast('Concurrent edits were kept in a recovered session.');
            }
            dirtySessions.delete(session);
        } catch { toast('Browser storage is full or unavailable. Export important sessions.'); }
    }
}
function save(session) {
    if (!session) return;
    dirtySessions.add(session);
    clearTimeout(saveTimer);
    saveTimer=setTimeout(flushSessions,220);
}
function saveNow(session) { save(session); flushSessions(); }
function rememberActiveSession() {
    try {
        sessionStorage.setItem('ergo-proxy:active-session',activeId);
        localStorage.setItem('ergo-proxy:last-session',activeId);
    } catch {}
}
window.addEventListener('pagehide',()=>{
    // A reply may have received a final chunk since the last throttled change notification.
    for (const session of sessions) if (isSessionRunning(session.id)) dirtySessions.add(session);
    flushSessions();
});
if (startupStorageError) toast('Browser storage is unavailable. Export important sessions.');
async function request(path, options = {}, project = projectId) {
    if (standalone)
        throw new Error('Open the self-hosted Ergo Proxy client to use your Claude Code server.');
    const headers = new Headers(options.headers || {});
    headers.set('X-Ergo-Proxy-Workspace', project);
    if (token)
        headers.set('Authorization', 'Bearer ' + token);
    const response = await fetch(path, { ...options, headers, cache: 'no-store', credentials: 'same-origin', redirect: 'error' });
    if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        const err = new Error(data.error || 'Bridge returned HTTP ' + response.status);
        err.status = response.status;
        throw err;
    }
    return response;
}
async function status() {
    if (standalone)
        return;
    const generation = ++statusGeneration;
    try {
        const data = await (await request('/api/status', { signal: AbortSignal.timeout(10000) })).json();
        if (generation !== statusGeneration) return;
        if (typeof data.workspace !== 'string' || typeof data.available !== 'boolean')
            throw new Error('Unexpected bridge response.');
        connection = { ...data, state: data.available ? 'ready' : 'missing' };
        if (active() && !active().example && !active().workspace) { active().workspace = data.workspace; save(active()); }
        if (workspaceKey !== data.workspace) {
            workspaceKey = data.workspace;
            files = [];
        }
    }
    catch (e) {
        if (generation !== statusGeneration) return;
        connection = { state: e.status === 401 ? 'locked' : 'offline', available: false, workspace: '', branch: null };
        files = [];
    }
    drawChrome();
    drawHeading();
    handle?.setRepoContext?.(composerRepoContext());
    drawRight();
    if (showingSession() && !active().example)
        loadChanges();
}
const stateNames = { preview: 'Offline preview', checking: 'Checking server', ready: 'CLI connected', missing: 'CLI unavailable', offline: 'Server offline', locked: 'Token required' };
const mobileClose = () => { if (narrow.matches)
    showRail = false; };
function orderedSessions() {
    return sessions.filter(s=>(s.projectId || 'default') === projectId).sort((a,b) => Number(!!b.pinned)-Number(!!a.pinned) ||
        (b.lastOpenedAt || b.createdAt || 0) - (a.lastOpenedAt || a.createdAt || 0));
}
function railSessionContent(s) {
    const pending = s.messages.at(-1)?.inProgress;
    const needsReply = pending && s.messages.at(-1).permissions?.some(p=>p.state==='pending');
    const status = needsReply ? 'Approval requested' : pending ? 'Working' : '';
    const glyph = s.pinned ? 'pin' : needsReply ? 'shield-check' : pending ? 'activity' : 'message-square';
    const meta = s.workspace || connection.workspace || (s.example?'Example':'Project');
    const markup = icon(glyph,15) + '<span class="sess-content"><span class="sess-title">' + esc(s.title) + '</span><span class="sess-meta">' +
        esc(meta + (status?' · '+status:'')) + '</span></span>' +
        (status?'<i class="status-dot ready" aria-label="'+status+'"></i>':'');
    return {markup, title:s.title + (status?' · '+status:'')};
}
function railSession(s) {
    const current = showingSession() && s.id === activeId;
    const {markup,title} = railSessionContent(s);
    return '<button class="sess' + (current?' current':'') + '" data-open="' + esc(s.id) +
        '" title="' + esc(title) + '"' + (current?' aria-current="page"':'') + '>' + markup + '</button>';
}
function refreshRailSession(session) {
    const row = [...$('rail').querySelectorAll('[data-open]')].find(button => button.dataset.open === session.id);
    if (row) {
        const {markup,title} = railSessionContent(session);
        row.title = title;
        row.innerHTML = markup;
    }
}
function drawRail() {
    const recent = orderedSessions().filter(s => !s.archived);
    $('rail').innerHTML = '<div class="rail-brand"><div class="wordmark">' + logo + 'Ergo Proxy</div>' + btn('hide-rail', 'panel-left', 'Hide sidebar') + '</div><div class="rail-scroll"><button class="workspace-pick" id="workspace-pick"><span class="repo-glyph">' + icon('folder-git-2', 19) + '</span><span class="pick-text"><strong>' + esc(workspace()) + '</strong><small>' + (standalone || active()?.example && showingSession() ? 'Example workspace' : 'Server workspace') + '</small></span>' + icon('chevrons-up-down', 14) + '</button><button id="new">' + icon('plus', 17) + 'New session<kbd>' + (/Mac|iPhone|iPad/.test(navigator.platform) ? '⇧ ⌘ O' : 'Ctrl ⇧ O') + '</kbd></button>' +
        nav('sessions', 'layers', 'All sessions') + nav('search', 'search', 'Search', /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K') + nav('archive', 'archive', 'Archive') +
        (recent.some(s=>s.pinned)?'<div class="rail-section">Pinned</div>'+recent.filter(s=>s.pinned).map(railSession).join(''):'') +
        '<div class="rail-section">Recent sessions</div>' + (recent.filter(s=>!s.pinned).slice(0,20).map(railSession).join('') ||
            '<p class="rail-empty">No recent sessions</p>') + '</div><div class="rail-base">' +
        '<button class="rail-link" id="appearance">' + icon('appearance',16) + '<span>Appearance</span></button>' +
        '<button class="rail-link" id="shortcuts">' + icon('keyboard',16) + '<span>Keyboard shortcuts</span></button>' +
        '<button class="rail-link" id="settings">' + icon('settings',16) + '<span>Connection settings</span></button></div>';
    $('rail').hidden = !showRail;
    $('scrim').hidden = !(narrow.matches && showRail);
}
function nav(id, name, label, shortcut = '') { return '<button class="navline' + (view === id ? ' current' : '') + '" data-nav="' + id + '">' + icon(name, 16) + label + (shortcut ? '<kbd>' + shortcut + '</kbd>' : '') + '</button>'; }
function drawTop() {
    $('topbar').innerHTML = '<div class="crumbs">' + (!showRail ? btn('show-rail', 'panel-left', 'Show sidebar') : '') + '<span class="crumb-home">Workspace</span><span class="slash crumb-home">/</span>' + icon('folder', 15) + '<strong>' + esc(workspace()) + '</strong></div><div class="top-tools"><button class="connection-pill" id="connect-top"><i class="status-dot ' + (connection.available ? 'ready' : '') + '"></i>' + esc(stateNames[connection.state]) + '</button>' + (showingSession() ? '<span class="bar-sep"></span>' + btn('terminal-btn','terminal','Open terminal') + btn('inspector-btn', 'panel-right', 'Toggle session inspector', showInspector) : '') + '</div>';
}
function currentApprovals() {
    return pendingApprovals(sessions, activeId, projectId, isSessionRunning);
}
const announcedApprovalRequests = new WeakSet();
function drawApprovalNotice() {
    const list = currentApprovals(), banner = $('approval-notice'), action = $('review-request');
    const arrivals = list.filter(({request}) => !announcedApprovalRequests.has(request));
    for (const {request} of arrivals) announcedApprovalRequests.add(request);
    // A native modal makes live regions outside the dialog inaccessible.
    const announcement = $('dialog').open ? $('dialog-approval-announcement') : $('approval-announcement');
    if (arrivals.length) {
        const {session, request} = arrivals[0];
        const added = arrivals.length === 1 ? (request.name || 'Tool') + ' needs approval · ' + session.title :
            arrivals.length + ' new approval requests';
        announcement.textContent = added + '. Review request available.';
    } else if (!list.length) {
        for (const region of [$('approval-announcement'),$('dialog-approval-announcement')]) {
            if (region?.textContent) region.textContent = '';
        }
    }
    const first = list[0];
    banner.hidden = !first;
    if (!first) {
        delete action.dataset.requestId;
        delete action.dataset.sessionId;
        return;
    }
    const {session, request} = first;
    const context = (request.name || 'Tool') + ' needs approval · ' + session.title;
    const message = context + (list.length > 1 ? ' · ' + list.length + ' pending' : '');
    action.dataset.requestId = request.id;
    action.dataset.sessionId = session.id;
    if ($('approval-description').textContent !== message) {
        $('approval-description').textContent = message;
    }
}
function reviewPendingRequest(action) {
    const target = currentApprovals().find(({session, request}) =>
        session.id === action.dataset.sessionId && request.id === action.dataset.requestId);
    if (!target) { drawApprovalNotice(); return; }
    const {session, request} = target;
    const origin = view === 'review' ? {
        project: {id:projectId,name:workspace()}, sessionId:activeId, location:captureReviewLocation($('content'))
    } : null;
    const priorVisit = approvalVisit;
    approvalVisit = origin ? {sessionId:session.id, requestId:request.id, origin} :
        priorVisit?.sessionId === session.id && priorVisit.requestId === request.id ? priorVisit : null;
    if (small.matches) showInspector = false;
    const targetProject = session.projectId || 'default';
    if (targetProject !== projectId) {
        switchProject({id:targetProject, name:session.workspace || targetProject}, session.id);
    } else if (activeId !== session.id || view !== 'chat') openSession(session.id);
    else if (approvalVisit !== priorVisit) drawMain();
    else { mobileClose(); drawChrome(); drawRight(); }
    handle?.focusPermission(request.id);
}
function backToChanges(requestId) {
    if (!approvalVisit || approvalVisit.requestId !== requestId || approvalVisit.sessionId !== activeId) return;
    const origin = approvalVisit.origin;
    approvalVisit = null;
    if (!sessions.some(s => s.id === origin.sessionId && (s.projectId || 'default') === origin.project.id)) {
        drawMain();
        toast('The original review session is no longer available.');
        return;
    }
    returningToReview = origin;
    if (origin.project.id !== projectId) switchProject(origin.project,origin.sessionId,'review');
    else openSession(origin.sessionId,'review');
    if (active()?.example || standalone) finishReviewReturn();
}
function finishReviewReturn() {
    if (!returningToReview) return;
    const {location} = returningToReview;
    returningToReview = null;
    const message = restoreReviewLocation($('content'),location);
    if (message) toast(message);
}
// A late fetch must never pull the reader back after they start navigating.
for (const event of ['pointerdown','keydown','wheel','touchstart'])
    document.addEventListener(event,() => { returningToReview = null; },{capture:true,passive:true});
function drawChrome() { drawRail(); drawTop(); drawApprovalNotice(); }
function drawHeading() {
    const s = active();
    if (!showingSession()) {
        $('heading').innerHTML = '<div class="title-line list-heading"><h1>' + (view === 'archive' ? 'Archive' : 'All sessions') + '</h1><div class="list-actions">' + (view === 'sessions' && !standalone ? '<button class="secondary" id="resume-session">' + icon('history', 15) + 'Resume from server</button>' : '') + '<button class="secondary" data-action="new">' + icon('plus', 15) + 'New session</button></div></div>';
        return;
    }
    const badge = s.archived?'Archived':s.example?'Example':standalone?'Offline draft':'';
    $('heading').innerHTML = '<div class="session-heading"><div class="session-heading-title"><h1>' + esc(s.title) +
        '</h1>' + (badge?'<span class="tag">'+badge+'</span>':'') + '</div><div class="session-heading-actions"><div class="tabs" role="tablist" aria-label="Session views">' +
        tabButton('chat','messages-square','Conversation','')+tabButton('review','file-diff','Changes',visibleFiles().length)+
        '</div>'+btn('session-menu','ellipsis','Session actions')+'</div></div>';
}
function tabButton(key, name, label, count) { return '<button class="tab" data-view="' + key + '" role="tab" aria-selected="' + (view === key) + '">' + icon(name, 16) + label + (count !== '' ? '<span class="count">' + count + '</span>' : '') + '</button>'; }
function reviewOptions() { return { session: active(), files: visibleFiles(), workspace: workspace(), branch: branch(), selectedPath, tab, loading: active()?.example ? false : changesLoading, error: active()?.example ? '' : changesError, openReview: openReview, onReviewFeedback: addReviewFeedback, onRefresh: () => loadChanges(true), onTab: value => { tab = value; drawRight(); } }; }
function drawRight(refreshReview = true) {
    $('inspector').hidden = !showingSession() || !showInspector;
    $('resize-inspector').hidden = $('inspector').hidden || small.matches;
    if (!$('inspector').hidden)
        renderInspector($('inspector-sections'), reviewOptions());
    if (refreshReview && view === 'review')
        renderReview($('content'), reviewOptions());
    const s = showingSession() ? active() : null;
    terminal.update(s,s ? messagesFor(s) : [],s && isSessionRunning(s.id));
}
async function loadChanges(manual = false) {
    if (!active() || active().example || standalone) {
        if (manual) toast(standalone && !active()?.example ? 'Start the server to view a live working tree.' : 'Example changes are up to date.');
        drawRight();
        return;
    }
    const generation = ++changeGeneration;
    changesLoading = true;
    changesError = '';
    drawRight();
    try {
        const data = await (await request('/api/changes')).json();
        if (generation !== changeGeneration)
            return;
        files = Array.isArray(data.files) ? data.files : [];
        if (data.repository === false)
            changesError = 'The server workspace is outside a Git repository.';
        if (data.truncated)
            toast('Showing the first ' + files.length + ' of ' + data.total + ' files.');
    }
    catch (e) {
        if (generation !== changeGeneration)
            return;
        changesError = e.message;
        files = [];
    }
    finally {
        if (generation === changeGeneration) {
            changesLoading = false;
            const count = $('heading').querySelector('[data-view="review"] .count');
            if (count) count.textContent = String(visibleFiles().length);
            drawRight();
            finishReviewReturn();
            handle?.setChanges?.();
        }
    }
}
function updateSession(s) {
    drawApprovalNotice();
    const idx = sessions.findIndex(item => item.id === s.id);
    if (idx < 0)
        return;
    sessions[idx] = s;
    save(s);
    const running = s.messages.at(-1)?.inProgress === true;
    const previouslyRunning = refreshAfterTurn.has(s.id);
    if (running) refreshAfterTurn.add(s.id);
    const needsApproval = !!s.messages.at(-1)?.permissions?.some(p=>p.state==='pending') && running;
    const heading = s.id === activeId && showingSession() && $('heading').querySelector('h1');
    const renamed = heading && heading.textContent !== s.title;
    if (previouslyRunning !== running || needsApproval !== !!s.awaitingApproval || renamed) {
        s.awaitingApproval = needsApproval;
        if ((s.projectId || 'default') === projectId) refreshRailSession(s);
    }
    if (renamed) {
        heading.textContent = s.title;
        document.title = s.title + ' · Ergo Proxy';
    }
    if (!running && refreshAfterTurn.delete(s.id) && showingSession() && !active().example)
        loadChanges();
    if (s.id === activeId && showingSession()) {
        if (!$('inspector').hidden) updateInspectorSession($('inspector-sections'), s);
        terminal.update(s, messagesFor(s), running);
    }
}
function scopedRequest(s) {
    const id = s.projectId || 'default';
    return (path,options) => request(path,options,id);
}
function composerRepoContext() {
    const sample = !!active()?.example;
    return {
        project:workspace(),openProject:projectDialog,branch:branch(),
        openBranch:() => showWorkingBranch({dialog,close,request,branch:branch(),example:sample || standalone,projectId,onChoose:switchProject,toast}),
        prLabel:'Pull request',
        openPullRequest: branch() && (sample ? !active().sampleKind : !standalone) ? () =>
            showPullRequest({dialog,request,branch:branch(),example:sample,toast}) : undefined
    };
}
function drawMain() {
    if (view !== 'chat' || activeId !== approvalVisit?.sessionId) approvalVisit = null;
    if (view !== 'review' || activeId !== returningToReview?.sessionId || projectId !== returningToReview?.project.id)
        returningToReview = null;
    handle?.destroy();
    handle = null;
    releaseReview($('content'));
    $('content').replaceChildren();
    drawChrome();
    drawHeading();
    if (showingSession() && view === 'chat') {
        handle = mountChat($('content'), { session: active(), repoContext: composerRepoContext(), onUpdate: updateSession, request: scopedRequest(active()), connection: connection.state,
            reviewRequestId:approvalVisit?.requestId, backToChanges,
            onOfflineSend:standalone?connectDialog:undefined, onConnect: connectDialog, onNew: () => newSession(), onResume: openHistory, showChanges: openReview, getChanges: visibleFiles,
            onStartLive: ({ prompt, files, model, mode }) => { if (standalone) {
                connectDialog();
                return false;
            } newSession(model, mode); handle.send(prompt, files); return true; } });
    }
    if (!showingSession())
        drawList();
    drawRight();
    document.title = (showingSession() ? active().title : view === 'archive' ? 'Archive' : 'All sessions') + ' · Ergo Proxy';
}
function openSession(id, dest = 'chat') {
    if (!sessions.some(s => s.id === id))
        return;
    const target = sessions.find(s=>s.id===id);
    if ((target.projectId || 'default') !== projectId) return;
    const changed = activeId !== id;
    activeId = id;
    active().lastOpenedAt = Date.now();
    view = dest;
    selectedPath = dest === 'review' ? returningToReview?.location?.path || null : null;
    tab = 'overview';
    filter = '';
    mobileClose();
    drawMain();
    if(changed) {
        $('content').classList.remove('switching');
        requestAnimationFrame(()=>{ $('content').classList.add('switching'); });
    }
    rememberActiveSession();
    saveNow(active());
    if (!active().example && !(returningToReview && connection.state === 'checking'))
        loadChanges();
}
function newSession(model = 'sonnet', mode = 'default', remoteId = null) {
    const s = blankSession(model, mode, remoteId, standalone?'ergo-proxy-web':connection.workspace || '');
    s.projectId = projectId;
    sessions.unshift(s);
    openSession(s.id);
    handle?.focus();
}
function addReviewFeedback(text) {
    if (!active()) return false;
    const draft = prepareReviewDraft(active().id,text);
    if (draft.overflow) {
        const unit = draft.overflow === 1 ? 'character' : 'characters';
        return {error:'Shorten the notes or draft by ' + draft.overflow.toLocaleString() + ' ' + unit +
            ', or remove a text attachment, then try again. Your notes remain in Changes.'};
    }
    view = 'chat';
    drawMain();
    const result = handle.applyReviewDraft(draft);
    if (result === 'memory') toast('Added to this draft. A saved copy of the notes stays in Changes.');
    return result === 'saved';
}
function openReview(path) {
    returningToReview = null;
    selectedPath = typeof path === 'string' ? path : null;
    if (small.matches)
        showInspector = false;
    view = 'review';
    drawMain();
    if (!active().example)
        loadChanges();
}
function showCollection(dest) { view = dest; mobileClose(); filter = ''; drawMain(); }
function drawList() {
    $('content').innerHTML = '<div class="listview"><div class="list-wrap"><div class="searchbox">' + icon('search', 16) + '<input class="input" type="search" id="collection-search" aria-label="Filter sessions" placeholder="Filter sessions…"></div><div id="results"></div></div></div>';
    $('collection-search').value = filter;
    drawRows();
    $('collection-search').oninput = e => { filter = e.target.value; drawRows(); };
}
function drawRows() {
    const archive = view === 'archive', rows = orderedSessions().filter(s => !!s.archived === archive && s.title.toLowerCase().includes(filter.toLowerCase()));
    $('results').innerHTML = rows.length ? rows.map(s => '<button class="list-row" data-open="' + esc(s.id) + '"><span class="repo-glyph">' + icon('message-square', 17) + '</span><span><strong>' + esc(s.title) + '</strong><small>' + esc(s.example ? 'Example session' : s.workspace || 'Server session') + '</small></span>' + icon('chevron-right', 16) + '</button>').join('') : '<p class="empty-list">' + (filter ? 'No sessions match your search.' : archive ? 'Archived sessions will appear here.' : 'Start a new session to work with Claude Code.') + '</p>';
}
function dialog(title, html) {
    const el = $('dialog');
    el.innerHTML = '<div class="dlg-head"><h2 id="dlg-title">' + esc(title) + '</h2>' + btn('close-dialog', 'x', 'Close dialog') + '</div><div class="dlg-body">' + html + '</div><div class="approval-announcement" id="dialog-approval-announcement" role="status" aria-live="polite" aria-atomic="true"></div>';
    el.setAttribute('aria-labelledby', 'dlg-title');
    if (!el.open)
        el.showModal();
    (el.querySelector('input') || $('close-dialog')).focus();
}
const close = () => { if ($('dialog').open)
    $('dialog').close(); };
function messagesFor(s) {
    return s.example && s.id === 'sample-menu' && !s.messages.length ? commandMenuMessages : s.messages;
}
function searchDialog() {
    const commands = [
        {title:'New session',icon:'plus',run:()=>newSession()},
        {title:'Choose project',icon:'folder-git-2',keywords:'workspace repository',run:projectDialog},
        {title:'All sessions',icon:'layers',run:()=>showCollection('sessions')},
        {title:'Appearance',icon:'appearance',keywords:'theme dark light system',run:appearanceDialog},
        {title:'Connection settings',icon:'settings',keywords:'server token',run:connectDialog},
        {title:'Keyboard shortcuts',icon:'keyboard',run:shortcutDialog}
    ];
    if (!standalone) commands.push({title:'Resume from server',icon:'history',keywords:'history session',run:openHistory});
    if (showingSession()) commands.push(
        {title:'Review changes',icon:'file-diff',keywords:'git diff',run:()=>openReview()},
        {title:'Continue in Claude Code',icon:'terminal',keywords:'official remote control terminal',run:handoffDialog}
    );
    openPalette({dialog,close,sessions:orderedSessions(),messagesFor,openSession,commands});
}
async function projectDialog() {
    dialog('Choose project','<div id="project-choices" class="action-list" aria-live="polite"></div><div class="dlg-actions"><button id="project-settings" class="secondary">Connection settings</button></div>');
    $('project-settings').onclick = connectDialog;
    const container = $('project-choices');
    container.textContent = 'Loading projects…';
    try {
        projects = standalone ? [{id:'default',name:'ergo-proxy-web'}] :
            (await (await request('/api/workspaces',{},'default')).json()).workspaces;
        if (!container.isConnected || !$('dialog').open) return;
        container.replaceChildren();
        for (const project of projects) {
            const row = document.createElement('button');
            row.type = 'button'; row.dataset.project = project.id;
            row.innerHTML = '<span class="repo-glyph">' + icon('folder-git-2',17) +
                '</span><span class="cmd-copy"><span class="cmd-title"></span><span class="cmd-snippet"></span></span>';
            row.querySelector('.cmd-title').textContent = project.name;
            row.querySelector('.cmd-snippet').textContent = project.id === projectId ? 'Current project' : project.id;
            if (project.id === projectId) row.setAttribute('aria-current','true');
            row.onclick = () => { close(); if (project.id !== projectId) switchProject(project); };
            container.append(row);
        }
    } catch (error) {
        if (!container.isConnected || !$('dialog').open) return;
        container.textContent = error.status === 401
            ? 'Enter the server’s bridge token in Connection settings to see its projects.'
            : 'Could not load projects from this server.';
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.textContent = 'Try again';
        retry.onclick = projectDialog;
        container.append(retry);
    }
}
function switchProject(project, sessionId, dest = 'chat') {
    projectId = project.id;
    statusGeneration++;
    changeGeneration++;
    changesError = ''; changesLoading = false; files = []; workspaceKey = '';
    connection = {state:'checking',workspace:project.name,branch:null,available:false};
    const last = sessions.find(s=>s.id===sessionId && (s.projectId || 'default')===projectId) || orderedSessions().find(s=>!s.archived);
    if (last) openSession(last.id,dest);
    else newSession();
    status();
}
function appearanceDialog() {
    dialog('Appearance','<label class="field" for="theme-mode">Color theme</label><select class="input theme-select" id="theme-mode"><option value="system">Match system</option><option value="light">Light</option><option value="dark">Dark</option></select>');
    const select = $('theme-mode');
    select.value = themeMode;
    select.onchange = () => {themeMode = select.value;remember('appearance',themeMode);applyTheme();};
    select.focus();
}
function handoffDialog() {
    showClaudeHandoff({session:active(),dialog,close,toast});
}
function openHistory() {
    if (standalone) { searchDialog(); return; }
    browseServerSessions({
        dialog,close,request,workspace:connection.workspace,onManual:resumeDialog,onConnect:connectDialog,
        onOpen:data => {
            const existing = orderedSessions().find(s => !s.example && s.remoteId === data.id);
            if (existing) {openSession(existing.id);return;}
            const imported = blankSession('sonnet','default',data.id,connection.workspace || '');
            imported.projectId = projectId;
            imported.title = data.title || imported.title;
            imported.messages = data.messages;
            sessions.unshift(imported);
            openSession(imported.id);
            if(data.truncated) toast('Showing the most recent part of this transcript.');
        }
    });
}
function connectDialog() {
    const instructions = standalone ? 'This file previews Ergo Proxy offline. Start Ergo Proxy on your server and open the address it serves to chat with Claude Code.' : 'Ergo Proxy uses the Claude Code installation on the server that serves this page. Enter a bridge token if your server requires one.';
    dialog('Server connection', '<div class="dlg-info"><i class="status-dot ' + (connection.available ? 'ready' : '') + '"></i>' + esc(stateNames[connection.state]) + '</div><p>' + instructions + '</p>' + (standalone ? '<p>From the source folder, run <code>WORKSPACE_DIR=/path/to/repo npm start</code>.</p>' : '<form id="connect-form"><label class="field" for="bridge-token">Bridge token</label><input id="bridge-token" class="input" type="password" autocomplete="off" placeholder="Optional on localhost"><p id="connect-msg" role="status"></p><div class="dlg-actions"><button type="submit" class="primary">Test connection</button></div></form>'));
    if (!standalone) {
        $('bridge-token').value = token;
        $('connect-form').onsubmit = async (e) => {
            e.preventDefault();
            token = $('bridge-token').value.trim();
            const button = e.submitter || e.currentTarget.querySelector('button[type="submit"]');
            button.disabled = true;
            button.textContent = 'Connecting…';
            await status();
            try {
                if (connection.state === 'ready' || connection.state === 'missing')
                    sessionStorage.setItem('relay-bridge-token', token);
            }
            catch { }
            if (!button.isConnected)
                return;
            if (connection.state === 'ready') {
                close();
                toast('Connected to ' + connection.workspace);
                return;
            }
            const indicator = $('dialog').querySelector('.dlg-info');
            indicator.textContent = stateNames[connection.state];
            $('connect-msg').textContent = connection.state === 'locked'
                ? 'Enter the BRIDGE_TOKEN configured on your server and try again.'
                : connection.state === 'missing'
                    ? 'The bridge is reachable. Install Claude Code or set CLAUDE_BIN on the server, then test again.'
                    : 'Check that Ergo Proxy is running. If you connect through an SSH tunnel, reopen the tunnel and try again.';
            button.disabled = false;
            button.textContent = 'Test connection';
        };
    }
}
function resumeDialog() {
    dialog('Resume a server session', '<p>Paste a Claude Code session ID from this server workspace. Claude will continue with the saved context. Ergo Proxy shows messages exchanged in this browser.</p><form id="resume-form"><label class="field" for="resume-id">Session ID</label><input id="resume-id" class="input" placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" required><div class="dlg-actions"><button class="primary" type="submit">Open session</button></div></form>');
    $('resume-form').onsubmit = e => {
        e.preventDefault();
        const input = $('resume-id'), remoteId = input.value.trim().toLowerCase();
        if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(remoteId)) {
            input.setCustomValidity('Enter the complete session UUID.');
            input.reportValidity();
            input.oninput = () => input.setCustomValidity('');
            return;
        }
        const existing = orderedSessions().find(s => s.remoteId === remoteId);
        close();
        if (existing)
            openSession(existing.id);
        else
            newSession('sonnet', 'default', remoteId);
    };
}
function menuDialog() {
    const s = active();
    dialog('Session actions', '<div class="action-list"><button id="pin-session">'+icon('pin',16)+(s.pinned?'Unpin session':'Pin session')+'</button><button id="handoff">'+icon('terminal',16)+'Continue in Claude Code</button><button id="rename">' + icon('pencil', 16) + 'Rename session</button><button id="export">' + icon('file-code-2', 16) + 'Export conversation</button><button id="archive">' + icon('archive', 16) + (s.archived ? 'Restore session' : 'Archive session') + '</button></div>');
    $('pin-session').onclick = () => {s.pinned = !s.pinned;saveNow(s);close();drawRail();toast(s.pinned?'Session pinned':'Session unpinned');};
    $('handoff').onclick = handoffDialog;
    $('rename').onclick = () => { dialog('Rename session', '<form id="rename-form"><label class="field" for="session-title">Session title</label><input class="input" id="session-title" maxlength="160" required><div class="dlg-actions"><button class="primary" type="submit">Save title</button></div></form>'); $('session-title').value = s.title; $('session-title').select(); $('rename-form').onsubmit = e => { e.preventDefault(); if (!$('session-title').value.trim())
        return; s.title = $('session-title').value.trim(); saveNow(s); close(); drawChrome(); drawHeading(); document.title = s.title + ' · Ergo Proxy'; }; };
    $('archive').onclick = () => { s.archived = !s.archived; saveNow(s); close(); showCollection(s.archived ? 'archive' : 'sessions'); toast(s.archived ? 'Session archived' : 'Session restored'); };
    $('export').onclick = () => { const content = { ...s, messages: messagesFor(s) }; if (s.id === 'sample-menu') {
        content.exampleChanges = sampleFiles;
    } const u = URL.createObjectURL(new Blob([JSON.stringify(content, null, 2)], { type: 'application/json' })); const a = document.createElement('a'); a.href = u; a.download = (s.title.replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 80) || 'session') + '.json'; a.click(); setTimeout(() => URL.revokeObjectURL(u), 8000); close(); };
}
function shortcutDialog() {
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    const key = mac ? '⌘' : 'Ctrl';
    dialog('Keyboard shortcuts', [['Quick switcher', key + ' K'], ['New session', key + ' Shift O'], ['Toggle sidebar', key + ' B'], ['Cycle sessions', key + ' Alt ↑ / ↓'], ['Send message', 'Enter'], ['New line', 'Shift Enter'], ['Close dialog', 'Esc']].map(([label, keys]) => '<div class="shortcut">' + label + '<kbd>' + keys + '</kbd></div>').join(''));
}
document.addEventListener('click', e => {
    if (e.target === $('dialog')) {
        const b = $('dialog').getBoundingClientRect();
        if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom)
            close();
        return;
    }
    const target = e.target.closest('button');
    if (!target)
        return;
    if (showingSession() && (target.id==='terminal-btn' || target.hasAttribute('data-open-terminal'))) {
        terminal.open(messagesFor(active()),target.dataset.openTerminal,target);
        return;
    }
    if (target.dataset.open) {
        close();
        openSession(target.dataset.open);
        return;
    }
    if (target.dataset.nav) {
        if (target.dataset.nav === 'search')
            searchDialog();
        else
            showCollection(target.dataset.nav);
        return;
    }
    if (target.dataset.view) {
        if (view === target.dataset.view)
            return;
        if (target.dataset.view === 'review')
            openReview();
        else {
            view = 'chat';
            drawMain();
        }
        return;
    }
    if (target.dataset.action === 'new') {
        newSession();
        return;
    }
    switch (target.id) {
        case 'review-request':
            reviewPendingRequest(target);
            break;
        case 'new':
            newSession();
            break;
        case 'hide-rail':
        case 'show-rail':
        case 'scrim':
            showRail = !showRail;
            drawChrome();
            break;
        case 'inspector-btn':
            showInspector = !showInspector;
            if (!small.matches) remember('inspector',showInspector?'visible':'hidden');
            drawTop();
            drawRight();
            $('inspector-btn')?.focus({preventScroll:true});
            break;
        case 'close-dialog':
            close();
            break;
        case 'workspace-pick':
            projectDialog();
            break;
        case 'settings':
        case 'connect-top':
            connectDialog();
            break;
        case 'appearance':
            appearanceDialog();
            break;
        case 'resume-session':
            openHistory();
            break;
        case 'session-menu':
            menuDialog();
            break;
        case 'shortcuts':
            shortcutDialog();
            break;
    }
});
document.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) return;
    const mod = e.metaKey || e.ctrlKey, key = e.key.toLowerCase();
    if (mod && key === 'k') {
        e.preventDefault();
        searchDialog();
        return;
    }
    if ($('dialog').open)
        return;
    if (mod && e.altKey && ['arrowup','arrowdown'].includes(key) && showingSession()) {
        const recents = sessions.filter(row=>(row.projectId || 'default')===projectId && !row.archived).map(row=>row.id);
        const index = recents.indexOf(activeId);
        if (recents.length > 1 && index>=0) {
            e.preventDefault();
            openSession(recents[(index+(key==='arrowup'?-1:1)+recents.length)%recents.length]);
        }
    }
    if (mod && e.shiftKey && key === 'o') {
        e.preventDefault();
        newSession();
    }
    if (mod && key === 'b') {
        e.preventDefault();
        showRail = !showRail;
        drawChrome();
    }
    if (key === 'escape' && narrow.matches && showRail) {
        showRail = false;
        drawChrome();
    }
    if (key === 'escape' && small.matches && showInspector) {
        showInspector = false;
        drawTop();
        drawRight();
    }
});
const separator = $('resize-inspector');
function setInspectorWidth(value, persist = true) {
    const limit = Math.max(248,Math.min(530,window.innerWidth - 630));
    const width = Math.max(248,Math.min(limit,Math.round(value)));
    if (!Number.isFinite(width)) return;
    $('shell').style.setProperty('--inspector-width', width+'px');
    separator.setAttribute('aria-valuemin','248'); separator.setAttribute('aria-valuemax',String(limit));
    separator.setAttribute('aria-valuenow',String(width));
    if(persist) remember('inspector-width', String(width));
}
setInspectorWidth(Number(preference('inspector-width','290')),false);
window.addEventListener('resize',()=>setInspectorWidth(Number(preference('inspector-width','290')),false));
separator.onpointerdown = e => {
    if (e.button !== 0) return;
    const startX = e.clientX, startWidth = $('inspector').getBoundingClientRect().width;
    separator.setPointerCapture(e.pointerId);
    const move = next => setInspectorWidth(startWidth + startX - next.clientX,false);
    const end = () => {
        remember('inspector-width',separator.getAttribute('aria-valuenow'));
        separator.removeEventListener('pointermove',move);
        separator.removeEventListener('lostpointercapture',end);
    };
    separator.addEventListener('pointermove',move); separator.addEventListener('lostpointercapture',end);
};
separator.onkeydown = e => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    setInspectorWidth(Number(separator.getAttribute('aria-valuenow')) + (e.key==='ArrowLeft'?20:-20));
};
separator.ondblclick = () => setInspectorWidth(290);
narrow.addEventListener('change', () => { showRail = !narrow.matches; drawChrome(); });
small.addEventListener('change', () => { showInspector = !small.matches && preference('inspector','hidden') === 'visible'; drawTop(); drawRight(); });
drawMain();
status();
