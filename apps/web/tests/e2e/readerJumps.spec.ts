/** Plan 4.2 Task 6: looking up another part of the book, and the way back. */
import { expect, test } from '@playwright/test';
import { gotoDemo } from './helpers';
import { keptUnits, openEbook, pageText, showBars, still, tapInBook } from './readerHelpers';

test('contents, and back: the place is the old one until a page is turned', async ({ page }) => {
  await gotoDemo(page);
  await openEbook(page, 'The Paper Compass');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => keptUnits(page, 'demo-paper-compass')).toBeGreaterThan(0);
  const before = await still(page);
  const units = await keptUnits(page, 'demo-paper-compass');
  await showBars(page);
  await page.getByRole('button', { name: 'Contents' }).click();
  await expect(page.locator('.reader-row.current')).toContainText('The Harbour Clock');
  await page.getByRole('button', { name: /The House on Tanner Street/ }).click();
  await expect.poll(() => pageText(page)).toContain('[7.1]');
  const back = page.getByRole('button', { name: /^Back to page \d+$/ });
  await expect(back).toBeVisible();
  await page.waitForTimeout(300);
  expect(await keptUnits(page, 'demo-paper-compass')).toBe(units);
  await back.click();
  await expect.poll(() => pageText(page)).toBe(before);
  await expect(back).toHaveCount(0);

  // With a page turned there, the way back stores the old page again.
  await page.getByRole('button', { name: 'Contents' }).click();
  await page.getByRole('button', { name: /The House on Tanner Street/ }).click();
  await expect.poll(() => pageText(page)).toContain('[7.1]');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => keptUnits(page, 'demo-paper-compass')).toBeGreaterThan(units! * 3);
  await still(page);
  await expect(page.locator('.reader-head')).toHaveCount(0);
  await back.click();
  await expect.poll(() => pageText(page)).toBe(before);
  await expect.poll(() => keptUnits(page, 'demo-paper-compass')).toBe(units);
});

test('search: accents, the word marked on its page, words kept', async ({ page }) => {
  await gotoDemo(page);
  await openEbook(page, 'The Paper Compass');
  await page.getByRole('button', { name: 'Search' }).click();
  const box = page.getByRole('searchbox', { name: 'Search in this book' });
  await box.fill('senora alv');
  const hit = page.locator('.reader-hit').first();
  await expect(hit.locator('b')).toHaveText('Señora Álv');
  await hit.click();
  await expect.poll(() => pageText(page)).toContain('Señora Álvarez');
  const marked = await page.evaluate(() => {
    const pager = document.querySelector('.reader-page foliate-paginator') as unknown as { getContents(): Array<{ doc: Document }> };
    const highlights = (pager.getContents()[0]!.doc.defaultView as unknown as { CSS: { highlights: Map<string, Set<Range>> } }).CSS.highlights;
    return [...(highlights.get('bard-found') ?? [])].map(String);
  });
  expect(marked).toEqual(['Señora Álv']);
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(box).toHaveValue('senora alv');
  await expect(page.locator('.reader-hit').first()).toBeVisible();
  await box.fill('zzzz');
  await expect(page.getByText('Nothing found')).toBeVisible();
  await page.goBack();
  await expect(box).toHaveCount(0);
  await expect(page.locator('.reader')).toBeVisible();
});

test('a link to a note and back, one out of Bard, and the map', async ({ page }, info) => {
  await gotoDemo(page);
  await openEbook(page, 'Tidewater');
  await page.getByRole('button', { name: 'Contents' }).click();
  await page.getByRole('button', { name: /The First Crossing/ }).click();
  await expect.poll(() => pageText(page)).toContain('Marit untied');
  await tapInBook(page, 'a#ref1');
  await page.getByRole('button', { name: 'Go to the note' }).click();
  await expect.poll(() => pageText(page)).toContain('long frost');
  await page.getByRole('button', { name: /^Back to page/ }).click();
  await expect.poll(() => pageText(page)).toContain('Map of the Sound');

  await page.screenshot({ path: info.outputPath('map.png') });
  await tapInBook(page, 'img');
  const picture = page.getByRole('dialog', { name: 'Map of the Sound' });
  await expect(picture).toBeVisible();
  const { width } = (await picture.locator('img').boundingBox())!;
  await page.mouse.move(150, 300);
  await page.mouse.wheel(0, -400);
  await expect.poll(async () => (await picture.locator('img').boundingBox())!.width).toBeGreaterThan(width * 1.5);
  await page.screenshot({ path: info.outputPath('large.png') });
  await page.keyboard.press('Escape');
  await expect(picture).toHaveCount(0);

  await page.getByRole('button', { name: 'Contents' }).click();
  await page.getByRole('button', { name: /^Fog/ }).click();
  await expect.poll(() => pageText(page)).toContain('Marit untied');
  await page.keyboard.press('End');
  await expect.poll(() => pageText(page)).toContain('example.com');
  await tapInBook(page, 'a[data-bard-outside]');
  await expect(page.getByText('This link leaves Bard: example.com')).toBeVisible();
  const open = page.getByRole('link', { name: 'Open' });
  await expect(open).toHaveAttribute('href', 'https://example.com/coast');
  await expect(open).toHaveAttribute('rel', 'noopener noreferrer');
  await page.goBack();
  await expect(open).toHaveCount(0);
  await expect(page.locator('.reader')).toBeVisible();
});
