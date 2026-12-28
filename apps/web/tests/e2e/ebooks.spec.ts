/** Plan 4.1 Task 6: ebooks in the library of the demo, in a real layout and with a real Back. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo } from './helpers';

const tile = (page: Page, title: string) => page.getByRole('button', { name: new RegExp(`^${title},`) });

test('Ebooks filter, a tap, the page; Back closes it, and nothing is played', async ({ page }) => {
  const streamed: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/stream/')) streamed.push(r.url());
  });
  await gotoDemo(page, { hash: '#/settings' });
  await page.evaluate(() => (location.hash = '#/library'));
  await page.getByRole('button', { name: 'Ebooks', exact: true }).click();
  await expect(page.locator('.tile')).toHaveCount(3);
  const cover = (await tile(page, 'Tidewater').locator('.cover').boundingBox())!;
  expect(cover.height / cover.width).toBeCloseTo(1.5, 1);

  await tile(page, 'Tidewater').click();
  const reader = page.getByRole('region', { name: 'Reading Tidewater' });
  await expect(reader.locator('.reader-line').first()).toContainText('chapter');

  await page.goBack();
  await expect(reader).toHaveCount(0);
  expect(new URL(page.url()).hash).toBe('#/library');
  await expect(page.getByRole('button', { name: 'Ebooks', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(tile(page, 'Tidewater')).toBeFocused();

  // Closed by its button, it leaves no step in the history: Back goes to the screen before.
  await expect(page.getByRole('button', { name: /^The Glass Orchard, Protected/ })).toBeVisible(); // its file was read
  await tile(page, 'The Glass Orchard').click();
  const locked = page.getByRole('dialog', { name: 'The Glass Orchard' });
  await expect(locked).toContainText("Protected, can't be opened");
  await locked.getByRole('button', { name: 'Close' }).click();
  await expect(locked).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => history.state)).toBeNull();
  await page.goBack();
  await expect(page).toHaveURL(/#\/settings$/);

  await expect(page.locator('.player')).toHaveCount(0);
  expect(streamed).toEqual([]);
});

test('the words, the pictures and the chips fit on every tile', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  for (const filter of ['All', 'Ebooks']) {
    await page.getByRole('button', { name: filter, exact: true }).click();
    for (const title of ['The Paper Compass', 'Tidewater', 'The Glass Orchard']) {
      const el = tile(page, title);
      await el.scrollIntoViewIfNeeded();
      const fits = await el.evaluate((node) => {
        const box = node.querySelector('.cover')!.getBoundingClientRect();
        const kind = node.querySelector('.ebook-kind')!.getBoundingClientRect();
        const words = node.querySelector('.tile-sub')!;
        return {
          inside: kind.left >= box.left && kind.right <= box.right && kind.bottom <= box.bottom,
          whole: words.scrollWidth <= words.clientWidth + 1,
        };
      });
      expect(fits, `${title} in ${filter}`).toEqual({ inside: true, whole: true });
    }
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
