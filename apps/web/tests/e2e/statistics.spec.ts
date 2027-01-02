/** Plan 9: reading and listening are counted in a real browser. */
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

test.describe('from listening to reading', () => {
  const play = (page: Page) => page.getByRole('button', { name: 'Play narration', exact: true }).click();
  const pause = async (page: Page): Promise<void> => {
    await showBars(page);
    await page.getByRole('button', { name: 'Pause narration', exact: true }).click();
    await page.waitForTimeout(500);
  };
  /** Since the voice began: a slow machine may count the page before it as read. */
  const of = async (page: Page, way: string): Promise<Row[]> => {
    const all = await rows(page);
    return all.slice(Math.max(0, all.findIndex((r) => r[1] === 'L'))).filter((r) => r[1] === way);
  };

  test.beforeEach(async ({ page }) => {
    await page.clock.install();
    await gotoDemo(page);
    await openEbook(page, 'Tidewater');
    await play(page);
    await page.waitForTimeout(6000);
  });

  test('a pause in the narration is not reading', async ({ page }) => {
    await pause(page);
    await page.clock.fastForward(50_000);
    await showBars(page);
    await play(page);
    await page.waitForTimeout(4000);
    await pause(page);
    await expect.poll(async () => (await of(page, 'L')).reduce((sum, r) => sum + r[5], 0)).toBeGreaterThanOrEqual(7);
    expect(await of(page, 'R')).toEqual([]);
  });

  test('whoever reads on after the pause has read from where the voice stopped', async ({ page }) => {
    await pause(page);
    await page.clock.fastForward(40_000);
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => of(page, 'R')).toHaveLength(1);
    const [[, , from, to, , secs]] = (await of(page, 'R')) as [Row];
    const heard = (await of(page, 'L')).at(-1)!;
    expect(Math.abs(from - heard[3])).toBeLessThan(40);
    expect(to).toBeGreaterThan(from);
    expect(secs).toBeGreaterThanOrEqual(40);
    expect(secs).toBeLessThan(50);
  });

  test('also from the player, with a pause there and one while reading', async ({ page }) => {
    await showBars(page);
    await page.getByRole('button', { name: 'Listen', exact: true }).click();
    await page.waitForTimeout(2000);
    await page.getByRole('button', { name: 'Pause', exact: true }).first().evaluate((b: HTMLElement) => b.click());
    await page.clock.fastForward(50_000);
    await page.getByRole('button', { name: 'Read', exact: true }).evaluate((b: HTMLElement) => b.click()); // the player's buttons rest
    await still(page);
    await page.waitForTimeout(500);
    await page.clock.fastForward(20_000);
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.clock.fastForward(600_000);
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.clock.fastForward(20_000);
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => of(page, 'R')).not.toEqual([]);
    await page.waitForTimeout(500);
    const read = await of(page, 'R');
    const heard = (await of(page, 'L')).at(-1)!;
    expect(Math.abs(read[0]![2] - heard[3])).toBeLessThan(40);
    const secs = read.reduce((sum, r) => sum + r[5], 0);
    expect(secs).toBeGreaterThanOrEqual(38);
    expect(secs).toBeLessThan(50);
  });
});
