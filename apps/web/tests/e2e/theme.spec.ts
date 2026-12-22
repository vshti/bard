/** Plan 1.4 Task 1: the near-black theme, in real pixels. */
import { expect, test, type Locator } from '@playwright/test';
import { contrast, gotoDemo, openBook, rgbOf, samplePixels } from './helpers';

const bg = (l: Locator) => l.evaluate((el) => getComputedStyle(el).backgroundColor);
const borderless = (l: Locator) =>
  l.evaluate((el) => {
    const s = getComputedStyle(el);
    return parseFloat(s.borderTopWidth) === 0 || s.borderTopColor === 'rgba(0, 0, 0, 0)';
  });

for (const hash of ['#/', '#/library', '#/downloads', '#/settings']) {
  test(`${hash} sits on near-black`, async ({ page }) => {
    await gotoDemo(page, { hash });
    await expect(page.locator('main')).toBeVisible();
    await page.waitForTimeout(700); // any tint transition
    const { width } = page.viewportSize()!;
    for (const px of await samplePixels(page, [[2, 2], [width - 20, 4]])) {
      for (const c of px) expect(c).toBeLessThanOrEqual(24);
      expect(Math.max(...px) - Math.min(...px)).toBeLessThanOrEqual(6);
    }
  });
}

test('the hero has no box and Settings sections are plain raised surfaces', async ({ page }) => {
  await gotoDemo(page);
  const hero = page.locator('.hero');
  await expect(hero).toBeVisible();
  expect(await bg(hero)).toBe('rgba(0, 0, 0, 0)');
  expect(await borderless(hero)).toBe(true);
  await page.evaluate(() => (location.hash = '#/settings'));
  const card = page.locator('.settings-screen .card').first();
  await expect(card).toBeVisible();
  expect(await bg(card)).toBe('rgb(20, 20, 23)');
  expect(await borderless(card)).toBe(true);
});

test('filters are plain text, the active one with a gold underline, 44 px tall', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  const on = page.locator('.chip.active');
  const off = page.locator('.chips .chip:not(.active)').first();
  await expect(on).toBeVisible();
  for (const chip of [on, off]) {
    expect(await bg(chip)).toBe('rgba(0, 0, 0, 0)');
    expect(await borderless(chip)).toBe(true);
    expect((await chip.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await expect(on).toHaveCSS('text-decoration-line', 'underline');
  await expect(on).toHaveCSS('text-decoration-color', 'rgb(240, 214, 142)');
  await expect(on).toHaveCSS('text-decoration-thickness', '2px');
  await expect(off).toHaveCSS('text-decoration-line', 'none');
});

test("the current chapter's name is readable outside the player", async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'the player bar is desktop-only');
  await gotoDemo(page);
  await openBook(page, 'The Lantern Road');
  await page.evaluate(() => (location.hash = '#/library'));
  const bar = page.getByRole('region', { name: 'Player bar' });
  await bar.getByRole('button', { name: 'Chapters' }).click();
  const sheet = page.getByRole('dialog', { name: 'Chapters' });
  const current = sheet.locator('.chapter-row.current');
  await expect(current).toHaveCSS('color', 'rgb(240, 214, 142)');
  expect(contrast(await rgbOf(current, 'color'), await rgbOf(sheet, 'backgroundColor'))).toBeGreaterThanOrEqual(4.5);
  // The bar is outside the player too: its play button is gold, not the cover's colour.
  await expect(bar.locator('.ctl-play')).toHaveCSS('background-color', 'rgb(240, 214, 142)');
});
