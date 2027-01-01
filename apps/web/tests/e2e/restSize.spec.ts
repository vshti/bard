/** The player is larger while its controls are hidden, as much as was chosen. */
import { expect, test, type Page } from '@playwright/test';
import { chooseText, gotoDemo, openBook, playerSettled, wakePhone } from './helpers';

let errors: string[] = [];
test.beforeEach(({ page }) => {
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
});
test.afterEach(() => expect(errors).toEqual([]));

const slider = (page: Page) => page.getByRole('slider', { name: 'Size without controls' });
const heightOf = (page: Page, what: string): Promise<number> => page.locator(what).first().evaluate((el) => el.getBoundingClientRect().height);

async function open(page: Page): Promise<void> {
  await gotoDemo(page, { scenario: 'spoken' });
  await openBook(page, 'The Lantern Road');
  await playerSettled(page, 'open');
}

/** On a slow start they hide again before the click. */
async function wake(page: Page): Promise<void> {
  await wakePhone(page);
  await page.mouse.move(300, 300);
}

async function openSize(page: Page): Promise<void> {
  await wake(page);
  await page.getByRole('button', { name: 'Book menu' }).click();
  await page.getByRole('button', { name: 'Size without controls' }).click();
  await expect(slider(page)).toBeVisible();
  await page.waitForTimeout(700); // the move between the two views
}

async function choose(page: Page, size: number): Promise<void> {
  await slider(page).fill(String(size));
  await page.waitForTimeout(800);
}

/** All that shows at rest is inside the window, one below the other. */
async function fits(page: Page): Promise<void> {
  const { width, height } = page.viewportSize()!;
  const boxes = await page.locator('.player-cover-wrap, .wheel, .player-title, .player-author, .focus-info').evaluateAll((all) => all.map((el) => {
    const { left, right, top, bottom } = el.getBoundingClientRect();
    return { name: el.className, left, right, top, bottom };
  }));
  for (const b of boxes) {
    expect(b.left, b.name).toBeGreaterThanOrEqual(-1);
    expect(b.right, b.name).toBeLessThanOrEqual(width + 1);
    expect(b.top, b.name).toBeGreaterThanOrEqual(0);
    expect(b.bottom, b.name).toBeLessThanOrEqual(height);
  }
  const of = (name: string) => boxes.find((b) => b.name.includes(name));
  // The title isn't shown with the text, and only what is under the cover has to clear it.
  const title = of('player-title');
  if (title) expect(title.top).toBeGreaterThanOrEqual(of('player-cover-wrap')!.bottom - 1);
  expect(of('focus-info')!.top).toBeGreaterThanOrEqual((title ?? of('wheel') ?? of('player-cover-wrap'))!.bottom - 1);
  expect(await page.locator('.player-scene').evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);
}

test('the cover and the title grow with the slider, stay in the window, and it is remembered', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('bard-text-beside-cover', 'off'));
  await open(page);
  await openSize(page);
  const cover = await heightOf(page, '.player-cover-wrap');
  const title = await heightOf(page, '.player-title');
  await choose(page, 50);
  const half = await heightOf(page, '.player-cover-wrap');
  expect(half).toBeGreaterThan(cover * 1.02);
  await fits(page);
  await choose(page, 100);
  expect(await heightOf(page, '.player-cover-wrap')).toBeGreaterThan(half * 1.02);
  expect(await heightOf(page, '.player-title')).toBeGreaterThan(title * 1.2);
  await fits(page);

  // With the controls it is as it was.
  await page.keyboard.press('Escape');
  await expect(slider(page)).toHaveCount(0);
  await wake(page);
  await expect(page.locator('.player')).not.toHaveClass(/\brest(ing)?\b/);
  await expect.poll(() => heightOf(page, '.player-cover-wrap')).toBeLessThanOrEqual(cover + 1);

  await open(page);
  await openSize(page);
  await expect(slider(page)).toHaveValue('100');
  await choose(page, 0);
  expect(Math.abs((await heightOf(page, '.player-cover-wrap')) - cover)).toBeLessThan(1);
});

test('the text beside the cover grows too', async ({ page }) => {
  await open(page);
  await wake(page);
  await chooseText(page, 'Beside the cover');
  await expect(page.locator('.wheel-row.now')).toBeVisible();
  await openSize(page);
  const line = await heightOf(page, '.wheel-row.now');
  await choose(page, 100);
  expect(await heightOf(page, '.wheel-row.now')).toBeGreaterThan(line * 1.15);
  await fits(page);
  expect(await page.locator('.wheel-row').evaluateAll((all) => all.filter((el) => el.scrollWidth > el.clientWidth).length)).toBe(0);
});

test('the text under the cover grows too', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('bard-text-beside-cover', 'under'));
  await open(page);
  await expect(page.locator('.wheel-row.now')).toBeVisible();
  await openSize(page);
  const line = await heightOf(page, '.wheel-row.now');
  await choose(page, 100);
  expect(await heightOf(page, '.wheel-row.now')).toBeGreaterThan(line * 1.1);
  await fits(page);
});
