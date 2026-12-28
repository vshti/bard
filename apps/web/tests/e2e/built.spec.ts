/**
 * Plan 4.2 Task 1: the finished build, with its content policy. Demo mode on
 * `vite preview`, on a port of its own.
 */
import { expect, test } from '@playwright/test';
import { ATTACKS, rawChapter } from '../../src/dev/hostileEpub';
import { gotoDemo, openBook } from './helpers';
import { openEbook, pageText } from './readerHelpers';

// The build leaves the demo's sound out, so it comes from the folder.
test.beforeEach(({ page }) => page.route('**/demo/audio/*', (route) =>
  route.fulfill({ path: `demo/audio/${new URL(route.request().url()).pathname.split('/').at(-1)}`, contentType: 'audio/mpeg' })));

test('the policy alone holds a hostile book, chapter by chapter as it came', async ({ page }) => {
  const seen: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/leak')) seen.push(r.url());
  });
  // Playwright names also those the policy stops before they are sent.
  page.on('requestfailed', (r) => {
    const at = r.failure()?.errorText === 'csp' ? seen.indexOf(r.url()) : -1;
    if (at >= 0) seen.splice(at, 1);
  });
  await gotoDemo(page);
  const chapters = ATTACKS.map((a) => [a.name, rawChapter(a)] as [string, string]);
  await page.evaluate(async (list) => {
    for (const [, source] of list) {
      for (const type of ['application/xhtml+xml', 'text/html']) {
        const frame = document.createElement('iframe');
        frame.setAttribute('sandbox', 'allow-same-origin allow-scripts');
        await new Promise((done) => {
          frame.onload = done;
          frame.src = URL.createObjectURL(new Blob([source], { type }));
          document.body.append(frame);
          setTimeout(done, 1000);
        });
        const doc = frame.contentDocument;
        for (const a of doc?.querySelectorAll<HTMLElement>('p, rect, details') ?? []) a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        for (const a of doc?.querySelectorAll<HTMLElement>('a[href^="javascript"], a.js') ?? []) a.click();
        await new Promise((r) => setTimeout(r, 30));
        frame.remove();
      }
    }
  }, chapters);
  expect(await page.evaluate(() => (window as { pwned?: unknown }).pwned)).toBeUndefined();
  await expect.poll(() => seen).toEqual([]);
  // Bard's own page goes on.
  await openBook(page, 'The Lantern Road');
});

test('Bard itself works under the policy, without one report of it', async ({ page }) => {
  const reports: string[] = [];
  page.on('console', (m) => {
    if (/content security policy/i.test(m.text())) reports.push(m.text());
  });
  page.on('pageerror', (e) => reports.push(e.message));
  await gotoDemo(page);
  await expect(page.locator('[style*="blob:"], img[src^="blob:"]').first()).toBeVisible();
  await openBook(page, 'The Lantern Road', { plays: false });
  await expect(page.locator('.player .ctl-play[aria-label="Pause"]')).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.querySelector('audio')?.currentTime ?? 1)).toBeGreaterThan(0);
  await gotoDemo(page, { scenario: 'first-run' });
  await expect(page.locator('main, .app-shell').first()).toBeVisible();
  expect(reports).toEqual([]);
});

test('an ebook is read, searched and dressed under the policy, without one report of it', async ({ page }) => {
  const reports: string[] = [];
  page.on('console', (m) => m.type() === 'error' && reports.push(m.text()));
  page.on('pageerror', (e) => reports.push(e.message));
  await gotoDemo(page);
  await openEbook(page, 'Tidewater');
  await expect.poll(() => pageText(page)).toContain('Map of the Sound');
  await page.getByRole('button', { name: 'Pinned pages' }).click();
  await page.getByRole('button', { name: 'Pin this page' }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Pinned pages' }).click();
  await expect(page.getByRole('region', { name: 'Pinned pages' })).toBeVisible();
  await page.mouse.click(400, 300);
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByRole('searchbox').fill('Marit untied');
  await page.locator('.reader-hit').first().click();
  await expect.poll(() => pageText(page)).toContain('Marit untied');
  const font = page.waitForResponse((r) => r.url().includes('/fonts/') && r.ok());
  await page.getByRole('button', { name: 'How the page looks' }).click();
  await page.getByRole('button', { name: 'OpenDyslexic' }).click();
  await font;
  await page.waitForTimeout(300);
  expect(reports).toEqual([]);
});
