// Run after "npm ci" in tests/browser; CHROME_BIN can point to an installed Chrome.
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { launchChromium } from './chromium-engine.mjs';
import '../../scripts/build-preview.mjs';

const preview = new URL('../../outputs/ergo-proxy-preview.html', import.meta.url);
const images = new URL('../../docs/images/', import.meta.url);
await mkdir(images, { recursive: true });

const browser = await launchChromium();
try {
  const page = await browser.newPage({
    viewport: { width: 1360, height: 820 },
    deviceScaleFactor: 2,
    colorScheme: 'dark',
    reducedMotion: 'reduce'
  });
  await page.goto(preview.href);
  await page.getByRole('heading', { name: 'Polish the command menu' }).waitFor();
  await page.getByText('Arrow keys now move through the filtered results', { exact: false }).waitFor();
  await page.screenshot({ path: fileURLToPath(new URL('session-workspace.png', images)) });

  await page.getByRole('tab', { name: /Changes/ }).click();
  await page.getByRole('button', { name: 'Review new line 31 of src/components/CommandMenu.tsx', exact: true }).click();
  const note = 'Please cover mixed-case queries in the keyboard tests.';
  await page.getByRole('textbox', { name: /Review note on .*After line 31/ }).fill(note);
  await page.getByRole('button', { name: /Go to note/ }).getByText(note).waitFor();
  await page.screenshot({ path: fileURLToPath(new URL('diff-review.png', images)) });
} finally {
  await browser.close();
}
