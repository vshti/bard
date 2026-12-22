/**
 * Plan 1.2 Task 15: renders the lyre PNGs from docs/brand/*.svg.
 *
 *   pnpm -C apps/web icons
 *
 * Chromium does the rasterizing through Playwright (already a dev
 * dependency for the e2e tests), so this needs no image library. The PNGs
 * are committed; run this again only when the SVGs change.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const brand = join(web, '..', '..', 'docs', 'brand');
const out = join(web, 'public', 'icons');

const jobs = [
  ['bard-icon.svg', 'icon-192.png', 192],
  ['bard-icon.svg', 'icon-512.png', 512],
  ['bard-icon-maskable.svg', 'icon-maskable-512.png', 512],
  ['bard-icon.svg', 'apple-touch-icon-180.png', 180],
  ['bard-icon-small.svg', 'favicon-32.png', 32],
  ['bard-icon-small.svg', 'favicon-16.png', 16],
];

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const [svg, png, size] of jobs) {
    const data = readFileSync(join(brand, svg)).toString('base64');
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
      `<html><body style="margin:0;background:transparent"><img id="i" width="${size}" height="${size}" src="data:image/svg+xml;base64,${data}"></body></html>`,
    );
    await page.locator('#i').evaluate((img) => img.decode());
    await page.screenshot({ path: join(out, png), omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
    console.log(`${png} ← ${svg} (${size}px)`);
  }
} finally {
  await browser.close();
}
