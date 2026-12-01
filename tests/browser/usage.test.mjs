import assert from 'node:assert/strict';
import { browserTest } from './ergo-proxy-browser.mjs';

async function sendReport(evaluate, text, events) {
  await evaluate(async (text, events) => {
    const fetch = window.fetch;
    window.fetch = function(path, options) {
      if (new URL(path, location.href).pathname !== '/api/chat') return fetch.call(this, path, options);
      const rows = [...events, {type:'text',text}, {type:'done'}];
      return Promise.resolve(new Response(rows.map(row => JSON.stringify(row)).join('\n') + '\n'));
    };
    try {
      const textarea = document.querySelector('.rch-composer textarea');
      textarea.value = 'Show usage';
      textarea.dispatchEvent(new Event('input',{bubbles:true}));
      document.querySelector('button[aria-label="Send message"]').click();
      const deadline = Date.now() + 5000;
      while (!document.querySelector('.rch-messages').textContent.includes(text)) {
        if (Date.now() > deadline) throw new Error('Turn did not finish');
        await new Promise(resolve => setTimeout(resolve,10));
      }
    } finally { window.fetch = fetch; }
  }, text, events);
}

browserTest('composer displays only reported token fields and clears resolved usage limits', async ({evaluate}) => {
  const visible = () => evaluate(() => ({
    tokens: !document.querySelector('.rch-token-report').hidden,
    notice: document.querySelector('.rch-limit-notice').textContent
  }));
  assert.deepEqual(await visible(), {tokens:false,notice:''});
  const reset = Math.floor(Date.now()/1000) + 3600;
  await sendReport(evaluate,'First report',[
    {type:'rate_limit',status:'rejected',resetsAt:reset},
    {type:'usage',counts:{output_tokens:8,cache_read_input_tokens:0}}
  ]);
  const report = await evaluate(() => {
    const details = document.querySelector('.rch-token-report');
    const summary = details.querySelector('summary');
    summary.focus();
    summary.click();
    const open = details.open;
    summary.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    return {
      open, closed:!details.open, summary:summary.textContent, focused:document.activeElement === summary,
      fields:Array.from(details.querySelectorAll('dt,dd'), row => row.textContent)
    };
  });
  assert.deepEqual(report, {open:true,closed:true,summary:'8 output tokens',focused:true,fields:['Output','8','Cache reads','0']});
  assert.match((await visible()).notice, /usage limit\. Resets .+\./);

  await sendReport(evaluate,'Second report',[
    {type:'rate_limit',status:'allowed_warning'},
    {type:'usage',counts:{cache_creation_input_tokens:11}}
  ]);
  assert.deepEqual(await visible(), {tokens:true,notice:'Claude is approaching a usage limit.'});
  assert.equal(await evaluate(() => document.querySelector('.rch-token-report summary').textContent),'Reported tokens');
  await sendReport(evaluate,'Third report',[{type:'rate_limit',status:'allowed_warning'},{type:'rate_limit',status:'allowed'}]);
  assert.deepEqual(await visible(), {tokens:false,notice:''});
  await sendReport(evaluate,'Fourth report',[{type:'rate_limit',status:'rejected',resetsAt:100}]);
  assert.deepEqual(await visible(), {tokens:false,notice:''});
  const soon = Math.floor(Date.now()/1000) + 2;
  await sendReport(evaluate,'Fifth report',[{type:'rate_limit',status:'rejected',resetsAt:soon}]);
  assert.match((await visible()).notice, /Resets/);
  await evaluate(async () => {
    const deadline = Date.now() + 4000;
    while (document.querySelector('.rch-limit-notice').textContent) {
      if (Date.now() > deadline) throw new Error('Reset time passed without clearing the notice');
      await new Promise(resolve => setTimeout(resolve,30));
    }
  });
});
