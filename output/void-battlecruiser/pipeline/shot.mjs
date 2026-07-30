import { chromium } from 'playwright-core';
import { fileURLToPath } from 'url';
import path from 'path';

const dir = path.dirname(fileURLToPath(import.meta.url));
const view = process.argv[2] ?? 'plan';
const out = process.argv[3] ?? `render-${view}.png`;
const W = Number(process.argv[4] ?? 1635);
const H = Number(process.argv[5] ?? 962);
const extra = process.argv[6] === 'strip' ? '&strip=1' : (process.argv[6] ? '&' + process.argv[6] : '');

const browser = await chromium.launch({
  executablePath: '/opt/pw-browsers/chromium',
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--no-sandbox', '--allow-file-access-from-files'],
});
const page = await browser.newPage({ viewport: { width: W, height: H } });
page.on('console', (msg) => console.log('[page]', msg.text()));
page.on('pageerror', (err) => console.error('[pageerror]', err.message));
await page.goto(`file://${dir}/harness.html?view=${view}&w=${W}&h=${H}${extra}`);
await page.waitForFunction('window.renderDone === true', { timeout: 30000 });
if (out.endsWith('.json')) {
  const manifest = await page.evaluate('({...window.partsManifest, renderStats: window.renderStats})');
  const { writeFileSync } = await import('fs');
  writeFileSync(out, JSON.stringify(manifest, null, 2));
} else {
  await page.locator('canvas').screenshot({ path: out });
}
await browser.close();
console.log('wrote', out);
