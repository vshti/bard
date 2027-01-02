/** Plan 4.2 Task 9: the reader as a whole: without a connection, for long, and at rest. */
import { expect, test, type Page } from '@playwright/test';
import { begin, gotoDemo } from './helpers';
import { kept, openEbook, pageText, showBars, still } from './readerHelpers';

const setOffline = (page: Page, offline: boolean): Promise<void> =>
  page.evaluate((o) => void ((window as unknown as { __demo: { drive: { offline: boolean } } }).__demo.drive.offline = o), offline);

test('opened once, all of the book is there without a connection', async ({ page }) => {
  await gotoDemo(page);
  await openEbook(page, 'Tidewater');
  // Everything is fetched in the background, and then the map is known to be here.
  await expect.poll(async () => (await kept<{ keptAll?: boolean }>(page, 'ebook/demo-tidewater/list')) !== undefined).toBe(true);
  await expect.poll(() => page.evaluate(async () => (await (window as unknown as { demoStore: { keys(p: string): Promise<string[]> } }).demoStore.keys('ebook/demo-tidewater/')).filter((k) => /map\.svg|part4/.test(k)).length)).toBe(2);
  await page.keyboard.press('ArrowRight');
  await still(page);
  const before = await pageText(page);
  await page.keyboard.press('Escape');
  await setOffline(page, true);
  await openEbook(page, 'Tidewater');
  await expect.poll(() => pageText(page)).toBe(before);
  await showBars(page);
  await page.getByRole('button', { name: 'Contents' }).click();
  await page.getByRole('button', { name: /Slack Tide/ }).click();
  await expect.poll(() => pageText(page)).toContain('Slack Tide');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('a book never opened here says that it needs a connection, and opens when there is one', async ({ page }) => {
  await gotoDemo(page);
  await expect(page.locator('.hero')).toBeVisible();
  await page.evaluate(() => (location.hash = '#/library'));
  await expect(page.getByRole('button', { name: /^The Glass Orchard, Protected/ })).toBeVisible();
  await setOffline(page, true);
  await begin(page, page.getByRole('button', { name: /^The Paper Compass,/ }));
  await expect(page.getByRole('alert')).toContainText('This book needs a connection the first time you open it.');
  await setOffline(page, false);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect.poll(() => pageText(page)).toContain('The Harbour Clock');
});

test('through the whole book and back: one page in memory, and nothing left behind', async ({ page }) => {
  test.setTimeout(60_000);
  await page.addInitScript(() => {
    const w = window as unknown as { blobs: Set<string> };
    w.blobs = new Set();
    const { createObjectURL, revokeObjectURL } = URL;
    URL.createObjectURL = (b: Blob) => {
      const url = createObjectURL.call(URL, b);
      w.blobs.add(url);
      return url;
    };
    URL.revokeObjectURL = (url) => {
      w.blobs.delete(url);
      revokeObjectURL.call(URL, url);
    };
  });
  const blobs = (): Promise<number> => page.evaluate(() => (window as unknown as { blobs: Set<string> }).blobs.size);
  await gotoDemo(page);
  await expect(page.locator('.hero')).toBeVisible();
  await openEbook(page, 'The Paper Compass');
  await still(page);
  const titles = ['A Map with No North', 'Seven Lamps', 'What the Ledger Said', 'The Smallest Key', 'Low Water', 'The House on Tanner Street', 'Señora Álvarez', 'Letters in the Flour', 'The Third Window', 'Paper and Salt', 'Homeward'];
  let level = 0;
  for (let round = 0; round < 3; round += 1) {
    for (const title of titles) {
      await page.getByRole('button', { name: 'Contents' }).click();
      await page.locator('.reader-row', { hasText: title }).click();
      await expect.poll(() => pageText(page)).toContain(title);
    }
    await page.waitForTimeout(300);
    if (round === 0) level = await blobs();
  }
  expect(await blobs()).toBeLessThanOrEqual(level + 1);
  expect(page.frames().length).toBe(2);
  await page.keyboard.press('Escape');
  await expect(page.locator('.reader')).toHaveCount(0);
  await expect.poll(() => page.frames().length).toBe(1);
  expect(await blobs()).toBeLessThan(level);
});

test('at rest it does nothing', async ({ page }) => {
  await gotoDemo(page);
  await openEbook(page, 'The Paper Compass');
  await still(page);
  await page.waitForTimeout(3000); // the next chapter, the rest of the book, the place
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const metrics = async (): Promise<Record<string, number>> => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const before = await metrics();
  await page.waitForTimeout(4000);
  const after = await metrics();
  expect(after.LayoutCount! - before.LayoutCount!).toBe(0);
  expect(after.RecalcStyleCount! - before.RecalcStyleCount!).toBe(0);
  expect((after.TaskDuration! - before.TaskDuration!) * 1000).toBeLessThan(40);
});
