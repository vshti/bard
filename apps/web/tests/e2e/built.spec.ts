/**
 * Plan 4.2 Task 1: the finished build, with its content policy. Demo mode on
 * `vite preview`, on a port of its own.
 */
import { expect, test } from '@playwright/test';
import { ATTACKS, rawChapter } from '../../src/dev/hostileEpub';
import { gotoDemo, openBook } from './helpers';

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
  const chapters = ATTACKS
    // These lead the frame itself elsewhere. The policy has no say in that: only the cleaner does, and the frame stays
    // without rights over Bard's page.
    .filter((a) => a.name !== 'refresh')
    .map((a) => [a.name, rawChapter(a)] as [string, string]);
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
