/** A book that is only tried: nowhere started, easy to find again, and counted once the listener says so. */
import { expect, test, type Page } from '@playwright/test';
import { begin, gotoDemo, hush, playerSettled } from './helpers';

const page1 = (page: Page) => page.locator('.book-screen');

test('tried from its page, it counts nowhere, stands on Home, and then counts from its place', async ({ page }) => {
  await gotoDemo(page, { hash: '#/book/demo-quiet' });
  await page1(page).getByRole('button', { name: 'Try without starting' }).click();
  await playerSettled(page, 'open');
  const bar = page.locator('.moved-bar');
  await expect(bar).toContainText("doesn't count as started");
  await hush(page);
  await page.goBack();
  await expect(page1(page)).toContainText("You're only trying this book");
  await expect(page1(page).getByRole('button', { name: 'Try without starting' })).toHaveCount(0);
  await page.evaluate(() => (location.hash = '#/library'));
  await expect(page.locator('.under').getByRole('button', { name: /^The Quiet Engine, Not started/ })).toBeVisible();
  await page.evaluate(() => (location.hash = '#/'));
  await expect(page.locator('.hero')).toContainText('The Lantern Road');
  const shelf = page.getByRole('region', { name: 'Trying out' });
  await begin(page, shelf.getByRole('button', { name: /^The Quiet Engine/ }).first());
  await playerSettled(page, 'open');
  await bar.getByRole('button', { name: 'Count it' }).click();
  await expect(bar).toHaveCount(0);
  await hush(page);
  await page.goBack();
  await page.goBack();
  await expect(page.locator('.hero')).toContainText('The Quiet Engine');
  await expect(shelf).toHaveCount(0);
});

test('an ebook from its menu: the reader says so, and counts it', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await page.locator('.under').getByRole('button', { name: /^The Paper Compass,/ }).first().click({ button: 'right' });
  await page.getByRole('button', { name: 'Try without starting' }).click();
  const bar = page.getByRole('group', { name: 'Only trying' });
  await expect(bar).toBeVisible();
  await bar.getByRole('button', { name: 'Count it' }).click();
  await expect(bar).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Close book' })).toBeVisible();
});
