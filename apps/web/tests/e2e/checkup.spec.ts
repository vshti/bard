/** The books of a series that aren't in the library, and the library check-up. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo } from './helpers';

const fits = (page: Page): Promise<boolean> => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test('a series shows what is missing and what is coming, once one of its books is matched', async ({ page }) => {
  await gotoDemo(page, { hash: '#/series/demo-ember' });
  const screen = page.locator('.series-screen');
  await expect(screen.getByRole('heading', { name: 'Coming' })).toHaveCount(0);
  await screen.getByRole('button', { name: 'Actions for Book 1 - Kindling' }).click();
  await page.getByRole('button', { name: 'Reading status' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('button', { name: 'Connect to Hardcover' }).click();
  await sheet.getByRole('button', { name: /^Kindling/ }).click();
  await sheet.getByRole('button', { name: /Audiobook, 1h 0m/ }).click();
  await sheet.getByRole('button', { name: 'Close' }).click();

  await expect(screen.getByRole('heading', { name: 'Coming' })).toBeVisible();
  await expect(screen.getByRole('link', { name: 'Book 5, Phoenix, Comes March 9, 2030, opens Hardcover' })).toHaveAttribute('href', 'https://hardcover.app/books/phoenix');
  await expect(screen.getByText('Announced, no date yet')).toBeVisible();
  await expect(screen.locator('.not-owned')).toHaveCount(4);
  await expect(screen.getByRole('link', { name: 'Book 4, Cinder, 2024, opens Hardcover' })).toBeVisible();
  await expect(screen.getByRole('link', { name: 'Book 0.5, Spark, 2020, opens Hardcover' })).toBeVisible();
  expect(await fits(page)).toBe(true);
});

test('the check-up lists a book that cannot be opened, and leaves out what is fine', async ({ page }) => {
  await gotoDemo(page, { hash: '#/settings' });
  await page.getByRole('button', { name: /^Library check-up: 1 to look at/ }).click();
  const screen = page.locator('.checkup-screen');
  await expect(screen.getByRole('heading', { name: 'May not play' })).toBeVisible();
  await expect(screen.getByText("It is copy-protected, so Bard can't open it.")).toBeVisible();
  expect(await fits(page)).toBe(true);
  await screen.getByRole('button', { name: 'Ignore The Glass Orchard' }).click();
  await expect(screen.getByText('Nothing to put right.')).toBeVisible();
  await screen.getByRole('button', { name: 'Show ignored (1)' }).click();
  await screen.getByRole('button', { name: 'Look at The Glass Orchard again' }).click();
  await expect(screen.getByRole('heading', { level: 1, name: 'Library check-up' })).toBeVisible();
  await expect(screen.getByRole('button', { name: 'Ignore The Glass Orchard' })).toBeVisible();
  await screen.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
});

test('each kind of problem has its list, and leads to where it is put right', async ({ page }) => {
  await gotoDemo(page, { scenario: 'checkup', hash: '#/settings/checkup' });
  const screen = page.locator('.checkup-screen');
  await expect(screen.getByText("The file couldn't be read as sound, so it may not play.")).toBeVisible({ timeout: 15_000 });
  await expect(screen.getByRole('listitem').filter({ hasText: 'Salt and Starlight' }).first().getByRole('button', { name: /^Salt and Starlight/ })).toHaveCount(2);
  await expect(screen.getByText(/^Audiobooks \/ .*Salt and Starlight/)).toHaveCount(2); // which copy is which
  await expect(screen.getByRole('link', { name: /The Ember Trilogy.*Book 2 is missing/ })).toBeVisible();
  expect(await fits(page)).toBe(true);
  await screen.getByRole('button', { name: 'Add a cover to Lost Harbour' }).click();
  await expect(page.getByRole('dialog', { name: 'Edit book' })).toBeVisible();
  await page.keyboard.press('Escape');
  await screen.getByRole('link', { name: /The Ember Trilogy/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'The Ember Trilogy' })).toBeVisible();
});
