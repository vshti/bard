/** Plan 8: reading and listening are counted in a real browser. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo } from './helpers';
import { kept, openEbook, showBars, still } from './readerHelpers';

type Row = [book: number, way: string, from: number, to: number, at: number, secs: number, speed: number];
/** What this device has listed in this month. */
async function rows(page: Page): Promise<Row[]> {
  const month = await page.evaluate(() => new Date().toISOString().slice(0, 7));
  const log = await kept<{ text: string }>(page, `bard-stats/own/${month}`);
  return log ? (JSON.parse(log.text) as { rows: Row[] }).rows : [];
}

test('a page that was read counts, and one that is flicked past does not', async ({ page }) => {
  await page.clock.install();
  await gotoDemo(page);
  await openEbook(page, 'The Paper Compass');
  await still(page);
  await page.keyboard.press('ArrowRight');
  await still(page);
  await page.waitForTimeout(500);
  const before = await rows(page);
  await page.clock.fastForward(30_000);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => rows(page)).toHaveLength(before.length + 1);
  const [, way, from, to, , secs] = (await rows(page)).at(-1)!;
  expect(way).toBe('R');
  expect(to).toBeGreaterThan(from);
  expect(secs).toBeGreaterThanOrEqual(30);
  expect(secs).toBeLessThan(40);
});

test('while the narrator speaks it is listening, also with the page open', async ({ page }) => {
  await gotoDemo(page);
  await openEbook(page, 'Tidewater');
  await page.getByRole('button', { name: 'Play narration', exact: true }).click();
  await page.waitForTimeout(6000);
  await showBars(page);
  await page.getByRole('button', { name: 'Pause narration', exact: true }).click();
  await expect.poll(async () => (await rows(page)).at(-1)?.[1]).toBe('L'); // a slow machine may count the page before it as read
  const all = await rows(page);
  expect(all.filter((r) => r[1] === 'L')).toHaveLength(1);
  const [, , from, to, , secs] = all.at(-1)!;
  expect(to).toBeGreaterThan(from);
  expect(secs).toBeGreaterThanOrEqual(3);
  expect(secs).toBeLessThan(9);
});
