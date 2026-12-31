/** Sort and filter on the Library page. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo } from './helpers';

const sheet = (page: Page) => page.getByRole('dialog', { name: 'Sort and filter' });
const open = (page: Page) => page.getByRole('button', { name: 'Sort and filter' }).click();
const titles = (page: Page) => page.locator('.grid .tile-title').allTextContents();
const status = (page: Page) => page.locator('.library-chosen [role=status]');

/** What a match with Hardcover leaves behind, for three books. */
async function matched(page: Page): Promise<void> {
  await page.evaluate(() => {
    const { drive } = (window as unknown as { __demo: { drive: { addFile(parent: string, f: object): void } } }).__demo;
    const at = '2026-12-01T00:00:00.000Z';
    const add = (bookId: string, id: number, genres: string[], moods: string[], rating: number, year: number): void => {
      const fields = {
        match: { at, value: { id, title: bookId, edition: null } },
        details: { at, value: { bookId: id, editionId: null, genres, moods, rating, year, askedOn: '2026-12-01' } },
      };
      drive.addFile('appDataFolder', { name: `hardcover/${bookId}.json`, text: JSON.stringify({ schemaVersion: 1, bookId, fields }) });
    };
    add('demo-salt', 1, ['Fantasy', 'Adventure', 'Young Adult'], ['hopeful', 'adventurous'], 4.4, 2019);
    add('demo-frost', 2, ['Fantasy', 'Mystery'], ['dark', 'tense'], 3.9, 2021);
    add('demo-ember-1', 3, ['Fantasy', 'Romance'], ['dark', 'emotional'], 4.1, 2008);
  });
  await page.evaluate(() => window.dispatchEvent(new Event('online'))); // then it is read
}

test('sorted by title and round, with the order kept after a reload', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await expect(page.locator('.grid')).toContainText('The Ember Trilogy');
  await open(page);
  await sheet(page).getByRole('button', { name: 'Title' }).click();
  await expect(status(page)).toHaveText(/^\d+ books · Title, A to Z$/);
  const up = await titles(page);
  expect(up.length).toBeGreaterThan(7);
  expect(up.indexOf('The Lantern Road')).toBeLessThan(up.indexOf('Salt and Starlight')); // at L
  expect(up).not.toContain('The Ember Trilogy');
  await sheet(page).getByRole('button', { name: 'Z to A' }).click();
  expect(await titles(page)).toEqual([...up].reverse());
  await sheet(page).getByRole('button', { name: /^Show \d+ books$/ }).click();
  await expect(sheet(page)).toHaveCount(0);
  await page.reload();
  await expect(status(page)).toHaveText(/Title, Z to A$/);
});

test('genres and moods narrow it together, stay after a visit to a series, and go one by one', async ({ page }, { project }) => {
  await gotoDemo(page, { hash: '#/library' });
  await expect(page.locator('.grid')).toContainText('The Ember Trilogy');
  await matched(page);
  await open(page);
  await sheet(page).getByRole('button', { name: /^Fantasy/ }).click();
  await expect(status(page)).toHaveText('3 books');
  await sheet(page).getByRole('button', { name: /^dark/ }).click();
  await expect(status(page)).toHaveText('2 books');
  expect((await titles(page)).sort()).toEqual(['Book 1 - Frost', 'Book 1 - Kindling']);

  // Every button can be hit, and nothing hangs over the edge.
  expect(await sheet(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  for (const b of await sheet(page).locator('.pick').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await sheet(page).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  await page.screenshot({ path: `test-results/library-sheet-${project.name}.png` });
  await page.keyboard.press('Escape');
  await page.screenshot({ path: `test-results/library-filtered-${project.name}.png` });

  await page.evaluate(() => (location.hash = '#/series/demo-ember'));
  await expect(page.getByRole('heading', { name: /The Ember Trilogy/ })).toBeVisible();
  await page.goBack();
  await expect(status(page)).toHaveText('2 books');
  await page.getByRole('button', { name: 'Remove dark' }).click();
  await expect(status(page)).toHaveText('3 books');
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await expect(page.locator('.grid')).toContainText('The Ember Trilogy');
  await expect(status(page)).toHaveCount(0);
});

test('the chips count together, and Series shows those with a book that fits', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await page.getByRole('button', { name: 'Audiobooks', exact: true }).click();
  await page.getByRole('button', { name: 'Finished', exact: true }).click();
  await expect(status(page)).toHaveText('1 book');
  expect(await titles(page)).toEqual(['Salt and Starlight']);
  await page.getByRole('button', { name: 'Not started', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Finished', exact: true })).toHaveAttribute('aria-pressed', 'false');
  // On a phone Series is a part of the Library, not a chip.
  const series = page.getByRole('button', { name: 'Series', exact: true });
  if (test.info().project.name === 'phone') return expect(series).toHaveCount(0);
  await series.click();
  await expect(status(page)).toHaveText('3 series');
});

test('on an e-ink screen', async ({ page }, { project }) => {
  test.skip(project.name !== 'phone', 'one size: that of the Boox');
  await page.setViewportSize({ width: 674, height: 896 });
  await page.addInitScript(() => localStorage.setItem('bard-e-ink', 'true'));
  await gotoDemo(page, { hash: '#/library' });
  await expect(page.locator('.grid')).toContainText('The Ember Trilogy');
  await matched(page);
  await open(page);
  await sheet(page).getByRole('button', { name: /^Fantasy/ }).click();
  const on = await sheet(page).getByRole('button', { name: /^Fantasy/ }).evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).color]);
  expect(on).toEqual(['rgb(0, 0, 0)', 'rgb(255, 255, 255)']);
  await page.screenshot({ path: 'test-results/library-sheet-eink.png' });
});
