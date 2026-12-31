/** Plan 11: a drag through the book, and what becomes of it. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo } from './helpers';
import { keptUnits, openEbook, pageText, percent, showBars, still } from './readerHelpers';

const BOOK = 'demo-paper-compass';
const slider = (page: Page) => page.getByRole('slider', { name: 'Skim through the book' });
/** Picks the thumb up and takes it to this part of the way. */
async function drag(page: Page, to: number, letGo = true): Promise<void> {
  const box = (await slider(page).boundingBox())!;
  const at = Number(await slider(page).inputValue()) / Number(await slider(page).getAttribute('max'));
  const y = box.y + box.height / 2;
  const x = (share: number) => box.x + 7 + share * (box.width - 14);
  await page.mouse.move(x(at), y);
  await page.mouse.down();
  await page.mouse.move(x((at + to) / 2), y, { steps: 5 });
  await page.mouse.move(x(to), y, { steps: 5 });
  if (letGo) await page.mouse.up();
}
async function open(page: Page): Promise<string> {
  await gotoDemo(page);
  await openEbook(page, 'The Paper Compass');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => keptUnits(page, BOOK)).toBeGreaterThan(0);
  const before = await still(page);
  await showBars(page);
  return before;
}

test('the page goes along with the finger; back again, and nothing was stored', async ({ page }, info) => {
  const before = await open(page);
  const units = await keptUnits(page, BOOK);
  await drag(page, 0.6, false);
  await expect(page.locator('.reader-skimmed.page')).toHaveText(/^Page \d+ of \d+$/);
  await expect.poll(() => pageText(page)).not.toBe(before);
  await expect(page.locator('.reader-head')).toBeHidden();
  await still(page);
  await page.screenshot({ path: info.outputPath('held.png') });
  await page.mouse.up();
  const stay = page.getByRole('button', { name: 'Stay here' });
  await expect(stay).toBeVisible();
  expect(Math.abs((await percent(page)) - 60)).toBeLessThan(6);
  await still(page);
  await page.screenshot({ path: info.outputPath('let-go.png') });
  await drag(page, 0.9);
  await expect.poll(() => percent(page)).toBeGreaterThan(80);
  expect(await keptUnits(page, BOOK)).toBe(units);
  await page.getByRole('button', { name: /^Back to page/ }).click();
  await expect.poll(() => pageText(page)).toBe(before);
  await expect(stay).toHaveCount(0);
  expect(await keptUnits(page, BOOK)).toBe(units);
});

test('stay there: it is the place, also after the book was closed', async ({ page }) => {
  await open(page);
  const units = (await keptUnits(page, BOOK))!;
  await drag(page, 0.6);
  await page.getByRole('button', { name: 'Stay here' }).click();
  await expect.poll(() => keptUnits(page, BOOK)).toBeGreaterThan(units * 3);
  await expect(page.getByRole('button', { name: /^Back to page/ })).toHaveCount(0);
  const there = await still(page);
  await page.getByRole('button', { name: 'Close book' }).click();
  await openEbook(page, 'The Paper Compass');
  await expect.poll(() => pageText(page)).toBe(there);
});

test('on an e-ink screen the page comes where the finger rests', async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem('bard-e-ink', 'true'));
  await open(page);
  await expect(page.locator('html')).toHaveClass(/e-ink/);
  const shows = () => page.evaluate(() => (window as unknown as { shows: number }).shows);
  await page.evaluate(() => {
    const w = window as unknown as { shows: number };
    w.shows = 0;
    document.querySelector('.reader-page foliate-paginator')!.addEventListener('relocate', () => w.shows++);
  });
  const box = (await slider(page).boundingBox())!;
  await page.mouse.move(box.x + 30, box.y + box.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) {
    await page.mouse.move(box.x + 30 + (i * box.width) / 20, box.y + box.height / 2);
    await page.waitForTimeout(40);
  }
  expect(await shows()).toBe(0);
  await expect.poll(shows).toBeGreaterThan(0);
  await still(page);
  await page.screenshot({ path: info.outputPath('ink-held.png') });
  await page.mouse.up();
  await expect(page.getByRole('button', { name: 'Stay here' })).toBeVisible();
  await page.waitForTimeout(600);
  await page.screenshot({ path: info.outputPath('ink-let-go.png') });
});

test('a page button that is held on an e-ink screen flips on, and leads back', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('bard-e-ink', 'true'));
  const before = await open(page);
  const units = await keptUnits(page, BOOK);
  const from = await percent(page);
  // Held down, a key of a real keyboard repeats by itself. Playwright repeats it with every further `down`.
  for (let i = 0; i < 25; i++) {
    await page.keyboard.down('PageDown');
    await page.waitForTimeout(100);
  }
  await page.keyboard.up('PageDown');
  await expect(page.getByRole('button', { name: 'Stay here' })).toBeVisible();
  expect(await percent(page)).toBeGreaterThan(from);
  expect(await still(page)).not.toBe(before);
  expect(await keptUnits(page, BOOK)).toBe(units);
  await page.getByRole('button', { name: /^Back to page/ }).click();
  await expect.poll(() => pageText(page)).toBe(before);
  expect(await keptUnits(page, BOOK)).toBe(units);
});
