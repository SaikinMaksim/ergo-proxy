import { icon } from './icons.js';

function element(tag, text, className = '') {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

function externalLink(label, value, primary = false) {
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.username || url.password || url.port) return null;
  const anchor = element('a',label,primary ? 'primary' : 'secondary');
  anchor.href = url.href; anchor.target = '_blank'; anchor.rel = 'noopener noreferrer';
  return anchor;
}

export async function showPullRequest({dialog,request,branch,example}) {
  dialog('Pull request', '<div id="pr-content" aria-live="polite">Checking the current branch…</div>');
  const root = document.getElementById('pr-content');
  const current = () => root.isConnected && root.closest('dialog').open;
  const refresh = async () => {
    root.textContent = 'Checking the current branch…';
    try {
      const data = example ? {
        branch, status:'ready', checksAvailable:true, pullRequest:{
          number:24,title:'Polish command filtering and keyboard selection',state:'OPEN',
          checks:[{name:'TypeScript',status:'SUCCESS'},{name:'Keyboard navigation',status:'SUCCESS'}]
        }
      } : await (await request('/api/pull-request')).json();
      if (!current()) return;
      root.replaceChildren();
      const meta = element('div',null,'dlg-info');
      meta.innerHTML = icon('git-branch',15);
      meta.append(element('span',data.branch || branch || 'No checked-out branch'));
      if (example) meta.append(element('span','Example data','tag'));
      root.append(meta);
      const pr = data.pullRequest;
      if (pr) {
        const summary = element('div',null,'pr-summary');
        summary.append(element('strong','#' + pr.number + ' · ' + pr.title),element('span',pr.state,'tag'));
        root.append(summary);
        if (pr.checks?.length) {
          root.append(element('h3','Checks','field'));
          const list = element('ul',null,'pr-checks');
          for (const check of pr.checks) {
            const status = String(check.status || 'unknown').toLowerCase().replace(/_/g,' ');
            const category = /success|passed|pass/.test(status) ? 'passed' :
              /fail|cancel|error|timed out|action required/.test(status) ? 'failed' : 'pending';
            const row = element('li',null,'pr-check ' + (status==='skipped'?'skipped':category));
            row.innerHTML = icon(status === 'skipped' ? 'minus' : category === 'passed' ? 'check' : category === 'failed' ? 'x' : 'clock',14);
            const detail = externalLink(check.name,check.url);
            if (detail) detail.className = 'pr-check-link';
            row.append(detail || element('span',check.name),element('small',status));
            list.append(row);
          }
          root.append(list);
        } else root.append(element('p', data.checksAvailable ? 'No checks reported yet.' : 'Check results are unavailable.'));
      } else {
        const states = {'no-pr':'No open pull request for this branch.', 'no-remote':'Configure a GitHub remote to open a pull request.', 'detached':'Pull requests require a named branch.', 'not-git':'This workspace is outside a Git repository.', unavailable:'Pull request details are unavailable.'};
        root.append(element('p', data.note || states[data.status] || 'No pull request information available.'));
      }
      const actions = element('div',null,'dlg-actions');
      const action = pr ? externalLink('Open pull request',pr.url,true) : externalLink('Compare on GitHub',data.compareUrl,true);
      if (action) actions.append(action);
      if (!example) {
        const reload = element('button','Refresh','secondary');reload.type='button';reload.onclick=refresh;actions.append(reload);
      }
      if(actions.childElementCount) root.append(actions);
    } catch (e) {
      if (!current()) return;
      root.replaceChildren(element('p',e.message));
      const retry=element('button','Try again','secondary'); retry.onclick=refresh; root.append(retry);
    }
  };
  await refresh();
}

export async function showWorkingBranch({dialog,close,request,branch,example,projectId,onChoose,toast}) {
  dialog('Working branch','<label class="field" for="checkout-name">Current checkout</label><div class="branch-command"><input id="checkout-name" class="input" readonly><button type="button" class="secondary" id="copy-branch">Copy</button></div><div class="action-list" id="checkout-options"></div>');
  const input = document.getElementById('checkout-name');
  input.value=branch || 'No branch selected';
  const copy = document.getElementById('copy-branch');
  copy.disabled = !branch;
  copy.onclick=async()=>{try{await navigator.clipboard.writeText(branch);toast('Branch name copied');}catch{input.focus();input.select();}};
  const list=document.getElementById('checkout-options');
  if (example) return;
  list.textContent = 'Reading configured checkouts…';
  try {
    const data=await (await request('/api/checkouts')).json();
    if (!list.isConnected) return;
    list.replaceChildren();
    const others=data.checkouts.filter(row=>row.id!==projectId);
    if (!others.length) {
      list.append(element('p','Ergo Proxy runs in this checkout. Add another Git worktree to ERGO_PROXY_WORKSPACES to select its branch here.'));
      return;
    }
    list.append(element('div','Other configured checkouts','command-group-label'));
    for (const item of others) {
      const row=element('button'); row.type='button';row.innerHTML=icon('git-branch',15);
      row.append(element('span',item.branch || 'Detached checkout'),element('small',item.name));
      row.onclick=()=>{close();onChoose(item);}; list.append(row);
    }
  } catch(e) {if(list.isConnected) list.textContent=e.message;}
}
