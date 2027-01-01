/** The search inside all books: from the search of the library to the very line, without giving away what comes. */
import { expect, test } from '@playwright/test';
import { gotoDemo, playerSettled } from './helpers';

test('finds a line in an ebook whose text was fetched, and opens it there without starting the book', async ({ page }) => {
  await gotoDemo(page, { scenario: 'spoken', hash: '#/inside' });
  const field = page.getByLabel('Search inside your books');
  await expect(field).toBeFocused();
  await field.fill('the');
  await page.getByRole('button', { name: /Get it and search there too/ }).click();
  const compass = page.getByRole('region', { name: 'The Paper Compass' });
  await expect(compass).toBeVisible();
  await expect(page.locator('.rest')).toHaveCount(0);
  await expect(compass.locator('.place')).toHaveCount(0);
  await compass.getByRole('button', { name: /in a book you haven't started/ }).click();
  await expect(compass.locator('.place')).toHaveCount(3);
  await compass.getByRole('button', { name: /^Show all/ }).click();
  await compass.locator('.place').nth(5).click();
  await expect(page.getByRole('button', { name: 'Close book' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Only trying' })).toBeVisible();
  await page.goBack();
  await expect(field).toHaveValue('the');
  await expect(compass).toBeVisible();
});

test('from the search of the library, and plays an audiobook from a line', async ({ page }) => {
  await gotoDemo(page, { scenario: 'spoken', hash: '#/' });
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.getByRole('combobox', { name: 'Search your library' }).fill('light');
  await page.getByText('Search their text for “light”').click();
  await page.getByRole('button', { name: /Get it and search there too/ }).click();
  const road = page.getByRole('region', { name: 'The Lantern Road' });
  await expect(road).toBeVisible();
  await road.locator('.place').first().click();
  await playerSettled(page, 'open');
});
