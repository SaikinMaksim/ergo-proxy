import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {extname} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Browser} from 'happy-dom';

const origin = 'https://review-workflows.test';
const resources = new URL('../../public/', import.meta.url);
const mime = {'.html':'text/html', '.css':'text/css', '.js':'application/javascript'};
const changedFile = {path:'app.ts',status:'modified',added:1,removed:1,diff:'@@ -1 +1 @@\n-old\n+new'};
export async function until(predicate, description) {
  const end = Date.now() + 5000;
  while (!predicate()) {
    if (Date.now() >= end) assert.fail('Timed out waiting for ' + description);
    await delay(10);
  }
}

// Each browser owns its JS module cache, document and sessionStorage. The caller
// can share only localStorage between pages to model separate same-origin tabs.
export function sharedStorage() {
  const entries = new Map();
  return {
    get length() { return entries.size; },
    key(index) { return [...entries.keys()][index] ?? null; },
    getItem(key) { return entries.get(key) ?? null; },
    setItem(key, value) { entries.set(key,String(value)); },
    removeItem(key) { entries.delete(key); }
  };
}

export async function openTab(t, {storage = sharedStorage(), sessionSeed = {}, width = 1200, api, getChanges = () => [changedFile]} = {}) {
  const browser = new Browser({settings:{
    viewport:{width,height:844},
    enableJavaScriptEvaluation:true,
    suppressInsecureJavaScriptEnvironmentWarning:true,
    fetch:{interceptor:{async beforeAsyncRequest({request,window}) {
      const url = new URL(request.url);
      assert.equal(url.origin,origin);
      const path = url.pathname;
      if (path === '/api/status') return window.Response.json({workspace:'repo',available:true,branch:'main'});
      if (path === '/api/changes') return window.Response.json({repository:true,files:await getChanges(request)});
      if (path.startsWith('/api/')) {
        const response = await api?.(path,request,window);
        assert.ok(response,'Unexpected request ' + path);
        return response;
      }
      const filename = path === '/' ? 'index.html' : path.slice(1);
      const type = mime[extname(filename)];
      assert.ok(type && /^[\w.-]+$/.test(filename),'Unexpected asset ' + filename);
      if (filename === 'app.js') {
        Object.defineProperty(window,'localStorage',{configurable:true,value:storage});
        for (const [key,value] of Object.entries(sessionSeed)) window.sessionStorage.setItem(key,value);
      }
      return new window.Response(await readFile(new URL(filename,resources)),{headers:{'Content-Type':type}});
    }}}
  }});
  const page = browser.newPage();
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    // Let in-flight fixture responses finish rendering before the document is detached.
    await delay(30);
    const window = page.mainFrame.window;
    window.dispatchEvent(new window.Event('pagehide'));
    await browser.close();
  }
  t.after(close);
  await page.goto(origin+'/');
  const w = page.mainFrame.window;
  const d = w.document;
  const q = selector => d.querySelector(selector);
  await until(() => q('#connect-top')?.textContent.includes('CLI connected') && q('.rch-composer textarea'),'live app');
  const click = selector => {const el=q(selector);assert.ok(el,selector);el.click();return el;};
  const type = (selector,value) => {
    const input=q(selector);
    assert.ok(input,selector);
    input.value=value;
    input.dispatchEvent(new w.Event('input',{bubbles:true}));
  };
  return {d,w,q,click,type,close};
}

