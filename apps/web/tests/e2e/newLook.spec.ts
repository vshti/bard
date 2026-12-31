/** Plan 10: the same things in the same places, and the new look. */
import { expect, test } from '@playwright/test';
import { gotoDemo, openBook, playerSettled } from './helpers';

const isPhone = () => test.info().project.name === 'phone';

test('every tile has its ⋮, and Details has the same actions in the same words', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  const more = page.getByRole('button', { name: 'Actions for The Lantern Road' });
  if (isPhone()) {
    const box = (await more.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  } else {
    await expect(more).toHaveCSS('opacity', '0');
    await page.getByRole('button', { name: /^The Lantern Road,/ }).hover();
  }
  await expect(more).toHaveCSS('opacity', '1');
  await more.click();
  const words = () => page.locator('.book-menu .bm-item').evaluateAll((all) => all.map((b) => b.textContent!.trim().replace(/:.*/, '')));
  const inMenu = await words();
  await page.getByRole('button', { name: 'Details' }).click();
  await expect(page.getByRole('dialog', { name: 'Details' })).toBeVisible();
  expect(await words()).toEqual(inMenu.filter((w) => w !== 'Details' && w !== 'Select'));
  // What it does shows there, and it stays open.
  await page.getByRole('dialog').getByRole('button', { name: 'Mark finished' }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Mark unfinished' })).toBeVisible();
});

test('a series has its ⋮ too', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await page.getByRole('button', { name: 'Open series The Ember Trilogy' }).hover();
  await page.getByRole('button', { name: 'Actions for The Ember Trilogy' }).click();
  await expect(page.getByRole('button', { name: 'Hide series from Bard' })).toBeVisible();
});

test('the small player and the menu are one bar on a phone, off the edges', async ({ page }) => {
  test.skip(!isPhone(), 'the phone’s bar');
  await gotoDemo(page, { hash: '#/library' });
  const tabs = page.locator('.tabbar');
  const alone = (await tabs.boundingBox())!;
  expect(alone.x).toBeGreaterThanOrEqual(10);
  await expect(tabs).toHaveCSS('border-top-left-radius', '24px');
  await openBook(page, 'The Lantern Road');
  await page.goBack();
  await playerSettled(page, 'closed');
  const mini = (await page.locator('.mini').boundingBox())!;
  const below = (await tabs.boundingBox())!;
  expect(Math.abs(mini.y + mini.height - below.y)).toBeLessThanOrEqual(1);
  expect([mini.x, mini.width]).toEqual([below.x, below.width]);
  await expect(tabs).toHaveCSS('border-top-left-radius', '0px');
});

test('Finished and a series keep the Library tab lit, and have their name on top', async ({ page }) => {
  await gotoDemo(page, { hash: '#/finished' });
  await expect(page.getByRole('heading', { level: 1, name: 'Finished' })).toBeVisible();
  if (isPhone()) await expect(page.locator('.tab.active')).toHaveText('Library');
  await page.evaluate(() => (location.hash = '#/library'));
  await expect(page.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible();
  await page.getByRole('button', { name: 'Open series The Ember Trilogy' }).click();
  if (isPhone()) await expect(page.locator('.tab.active')).toHaveText('Library');
});

test('Home has the colours of the cover, and nothing sticks out of the page', async ({ page }) => {
  await gotoDemo(page);
  await expect(page.locator('.hero-glow')).toBeVisible();
  await expect(page.locator('.hero-glow')).toHaveAttribute('style', /--glow-1: ?#[0-9a-f]{6}/);
  // Also on a very wide window, where a shelf stands beside it, it goes from side to side.
  for (const width of [page.viewportSize()!.width, ...(isPhone() ? [] : [2200])]) {
    await page.setViewportSize({ width, height: 900 });
    const [box, inner] = await page.evaluate(() => {
      const r = document.querySelector('.hero-glow')!.getBoundingClientRect();
      return [[r.left, r.right], document.querySelector('.app-shell')!.getBoundingClientRect().right] as const; // without the scrollbar's room
    });
    expect(box[0]).toBeLessThanOrEqual(0);
    expect(box[1]).toBeGreaterThanOrEqual(inner);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  }
});

test('Escape closes the player, after the sheet over it', async ({ page }) => {
  test.skip(isPhone(), 'a keyboard');
  await gotoDemo(page, { hash: '#/library' });
  await openBook(page, 'The Lantern Road');
  await page.getByRole('button', { name: 'Book menu' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(/#\/player$/);
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/#\/library$/);
});

test('the cover grows out of the one that was tapped', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  const tile = page.getByRole('button', { name: /^The Lantern Road,/ });
  const from = (await tile.locator('.cover').boundingBox())!;
  // The first place of the player's cover, as it is drawn.
  const first = page.evaluate(
    () =>
      new Promise<{ x: number; y: number; width: number }>((done) => {
        const look = (): void => {
          const el = document.querySelector<HTMLElement>('.player-cover-wrap');
          const at = el?.style.transform.startsWith('translate') ? el.getBoundingClientRect() : null;
          if (at) done({ x: at.x, y: at.y, width: at.width });
          else requestAnimationFrame(look);
        };
        look();
      }),
  );
  await tile.click();
  const at = await first;
  expect(Math.abs(at.x + at.width / 2 - (from.x + from.width / 2))).toBeLessThan(80);
  expect(Math.abs(at.width - from.width)).toBeLessThan(80);
});
