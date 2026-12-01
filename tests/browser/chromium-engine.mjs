import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

export function launchChromium() {
  return chromium.launch({executablePath: process.env.CHROME_BIN || undefined});
}

export async function openPage(route) {
  const browser = await launchChromium();
  try {
    const page = await browser.newPage({acceptDownloads: true});
    await page.route('**/*', async intercepted => {
      const request = intercepted.request();
      await intercepted.fulfill(await route(request.url(), request.method()));
    });
    await page.goto('https://ergo-proxy.test/');
    return {
      evaluate(fn, ...args) {
        return page.evaluate('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')');
      },
      async download(click) {
        const [file] = await Promise.all([page.waitForEvent('download', {timeout: 5000}), click()]);
        const bytes = await readFile(await file.path());
        return {filename: file.suggestedFilename(), bytes};
      },
      close: () => browser.close()
    };
  } catch (error) {
    await browser.close();
    throw error;
  }
}
