import { resolveObjectURL } from 'node:buffer';
import { setTimeout as delay } from 'node:timers/promises';
import { Browser } from 'happy-dom';

export async function openPage(route) {
  const browser = new Browser({
    settings: {
      enableJavaScriptEvaluation: true,
      // The fixture router serves the local Ergo Proxy source and in-memory API responses.
      suppressInsecureJavaScriptEnvironmentWarning: true,
      fetch: {
        interceptor: {
          async beforeAsyncRequest({ request, window }) {
            const { status, contentType, body } = await route(request.url, request.method);
            return new window.Response(body, { status, headers: { 'Content-Type': contentType } });
          }
        }
      }
    }
  });
  const page = browser.newPage();
  try {
    await page.goto('https://ergo-proxy.test/');
  } catch (error) {
    await browser.close();
    throw error;
  }

  return {
    async evaluate(fn, ...args) {
      const result = await page.evaluate(`(${fn.toString()})(...${JSON.stringify(args)})`);
      return structuredClone(result);
    },
    async download(trigger) {
      const { HTMLAnchorElement, URL } = page.mainFrame.window;
      const originalClick = HTMLAnchorElement.prototype.click;
      const downloads = [];
      HTMLAnchorElement.prototype.click = function () {
        if (!this.hasAttribute('download')) return originalClick.call(this);
        const blob = resolveObjectURL(this.href);
        if (!blob) throw new Error('Download does not reference a live Blob URL');
        downloads.push({ filename: this.download, blob, url: this.href });
      };
      try {
        await trigger();
        if (downloads.length !== 1) throw new Error(`Expected one download, received ${downloads.length}`);
        const { filename, blob } = downloads[0];
        return { filename, bytes: Buffer.from(await blob.arrayBuffer()) };
      } finally {
        HTMLAnchorElement.prototype.click = originalClick;
        for (const { url } of downloads) URL.revokeObjectURL(url);
      }
    },
    async close() {
      try {
        // Let any submitted turn finish before disposing of the document it updates.
        // Waiting for every window timer also waits for unused network timeout signals.
        const signal = AbortSignal.timeout(5000);
        while (page.mainFrame.document.querySelector('button[aria-label="Stop response"]')) {
          await delay(10, undefined, { signal });
        }
      } finally {
        await browser.close();
      }
    }
  };
}
