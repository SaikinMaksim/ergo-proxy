import assert from 'node:assert/strict';
import {browserTest} from './ergo-proxy-browser.mjs';

browserTest('the project picker retries a failed request and keeps the current session', async ({evaluate}) => {
  const result = await evaluate(async () => {
    const originalFetch = window.fetch;
    const title = document.querySelector('#heading h1').textContent;
    let attempts = 0;
    window.fetch = function(path, options) {
      if (new URL(path, location.href).pathname === '/api/workspaces' && ++attempts === 1) {
        return Promise.resolve(Response.json({error:'Unavailable'}, {status:503}));
      }
      return originalFetch.call(this,path,options);
    };
    try {
      document.querySelector('#workspace-pick').click();
      const until = async predicate => {
        for (let i=0; i<100 && !predicate(); i++) await new Promise(resolve => setTimeout(resolve,10));
        if (!predicate()) throw new Error('Project picker did not update');
      };
      await until(() => document.querySelector('#project-choices button')?.textContent === 'Try again');
      document.querySelector('#project-choices button').click();
      await until(() => document.querySelector('[data-project="default"]'));
      document.querySelector('[data-project="default"]').click();
      return {attempts, same:document.querySelector('#heading h1').textContent===title, closed:!document.querySelector('#dialog').open};
    } finally { window.fetch = originalFetch; }
  });
  assert.deepEqual(result, {attempts:2,same:true,closed:true});
});

browserTest('a plan approval renders the supplied Markdown alongside its original arguments', async ({evaluate}) => {
  const result = await evaluate(async () => {
    const originalFetch = window.fetch;
    const detail = JSON.stringify({plan:'## Rollout\n\n- Update the fixture\n- Keep `<input>` literal'});
    window.fetch = function(path, options) {
      if (new URL(path,location.href).pathname === '/api/chat') {
        const rows = [{type:'permission',id:'plan-approval',name:'ExitPlanMode',detail},{type:'done'}];
        return Promise.resolve(new Response(rows.map(row=>JSON.stringify(row)).join('\n')+'\n'));
      }
      return originalFetch.call(this,path,options);
    };
    try {
      const field = document.querySelector('.rch-composer textarea');
      field.value='Review this plan';
      field.dispatchEvent(new Event('input',{bubbles:true}));
      document.querySelector('[aria-label="Send message"]').click();
      for (let i=0; i<100 && !document.querySelector('.rch-plan'); i++) await new Promise(resolve=>setTimeout(resolve,10));
      const card = document.querySelector('[data-request-id="plan-approval"]');
      const plan = card.querySelector('.rch-plan');
      return {heading:plan.querySelector('.rch-markdown h2,.rch-markdown h3,.rch-markdown h4')?.textContent,
        code:plan.querySelector('code')?.textContent, raw:JSON.parse(card.querySelector('.rch-raw-input pre').textContent).plan};
    } finally { window.fetch = originalFetch; }
  });
  assert.equal(result.heading,'Rollout');
  assert.equal(result.code,'<input>');
  assert.ok(result.raw.startsWith('## Rollout'));
});
