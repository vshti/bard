/** Hidden books: out of every list, and back from Settings. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo, hush, openBook } from './helpers';

const tile = (page: Page, title: string) => page.locator('.under').getByRole('button', { name: new RegExp(`^${title},`) });
const menuOf = async (page: Page, name: RegExp, action: string): Promise<void> => {
  await page.locator('.under').getByRole('button', { name }).first().click({ button: 'right' });
  await page.getByRole('button', { name: action }).click();
};

test('a book hidden from its menu is gone from Home and the library, and Undo brings it back', async ({ page }) => {
  await gotoDemo(page);
  await expect(page.locator('.hero')).toContainText('The Lantern Road');
  await page.evaluate(() => (location.hash = '#/library'));
  await menuOf(page, /^The Lantern Road,/, 'Hide from Bard');
  await expect(tile(page, 'The Lantern Road')).toHaveCount(0);
  await expect(page.locator('.moved-bar')).toContainText('“The Lantern Road” is hidden');
  await page.evaluate(() => (location.hash = '#/'));
  await expect(page.getByRole('region', { name: 'Recently added' })).toBeVisible();
  await expect(page.locator('.under')).not.toContainText('The Lantern Road');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.hero')).toContainText('The Lantern Road');
  await expect(page.locator('.moved-bar')).toHaveCount(0);
});

test('Hidden books in Settings: details, and the way back', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await menuOf(page, /^Tidewater,/, 'Details');
  const sheet = page.locator('.book-screen');
  await sheet.getByRole('button', { name: 'Actions for Tidewater' }).click();
  await page.getByRole('button', { name: 'Hide from Bard' }).click();
  await expect(sheet.getByRole('button', { name: 'Bring back to Bard' })).toBeVisible();
  await page.goBack();
  await expect(tile(page, 'Tidewater')).toHaveCount(0);

  await page.evaluate(() => (location.hash = '#/settings'));
  await page.getByRole('button', { name: 'Hidden books: 1' }).click();
  await page.getByRole('button', { name: 'Details of Tidewater' }).click();
  await expect(sheet.getByRole('button', { name: 'Read', exact: true })).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Bring back to Bard' }).click();
  await expect(sheet.getByRole('button', { name: 'Read', exact: true })).toBeVisible();
  await page.goBack();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByText('No books are hidden.')).toBeVisible();
});

test('several at once, with a search between; Back leaves the choice, not the page', async ({ page }) => {
  await gotoDemo(page, { hash: '#/settings/hidden' });
  const choose = page.getByRole('button', { name: 'Choose books to hide' });
  await choose.click();
  await expect(page.getByRole('heading', { name: 'Choose books to hide' })).toBeFocused();
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Hidden books' })).toBeVisible();
  await choose.click();
  await page.getByRole('checkbox', { name: /Tidewater/ }).check();
  await page.getByLabel('Search books').fill('lantern');
  await page.getByRole('checkbox', { name: /The Lantern Road/ }).check();
  const hide = page.getByRole('button', { name: 'Hide 2 books' });
  // It is over the bars of the app, and can be pressed.
  expect(await hide.evaluate((el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  })).toBe(true);
  await hide.click();
  await expect(page.getByRole('button', { name: /^Bring back / })).toHaveCount(2);
  await expect(page).toHaveURL(/#\/settings\/hidden$/);
  await page.getByRole('button', { name: 'Bring back Tidewater' }).click();
  await expect(page.getByRole('button', { name: /^Bring back / })).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test('a series hides as a whole, and its tile goes', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await menuOf(page, /^Open series The Ember Trilogy/, 'Hide series from Bard');
  await expect(page.getByRole('button', { name: 'Open series The Ember Trilogy' })).toHaveCount(0);
  await expect(page.locator('.moved-bar')).toContainText('3 books are hidden');
});

test('the small player lets go of a hidden book', async ({ page }, { project }) => {
  await gotoDemo(page);
  await openBook(page, 'Salt and Starlight', { plays: false });
  await hush(page);
  await page.goBack();
  const bar = page.locator(project.name === 'phone' ? '.mini' : '.pbar');
  await expect(bar).toBeVisible();
  await menuOf(page, /^Salt and Starlight,/, 'Hide from Bard');
  await expect(bar).toHaveCount(0);
});

test("a hidden book is not among the books that another one's details lead to", async ({ page }) => {
  await gotoDemo(page, { hash: '#/series/demo-ember' });
  await page.evaluate(() => (location.hash = '#/library'));
  await page.getByLabel('Search books').fill('Ash');
  await menuOf(page, /^Book 3 - Ash,/, 'Hide from Bard');
  await page.getByLabel('Search books').fill('Kindling');
  await menuOf(page, /^Book 1 - Kindling,/, 'Details');
  const sheet = page.locator('.book-screen');
  await expect(sheet.getByRole('region', { name: 'In this series' }).getByRole('button')).toHaveCount(1);
  await expect(sheet.getByRole('button', { name: 'Details of Book 3 - Ash' })).toHaveCount(0);
});
