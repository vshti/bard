/** The page of one series. */
import { expect, test } from '@playwright/test';
import { begin, gotoDemo, hush, playerSettled } from './helpers';

const page_ = (page: import('@playwright/test').Page) => page.locator('.series-screen');

test('one button goes on with the right book, and what it did shows', async ({ page }) => {
  await gotoDemo(page, { hash: '#/series/demo-ember' });
  await expect(page_(page).getByText(/^3 books, /)).toBeVisible();
  await expect(page_(page).getByRole('button', { name: 'Start book 1' })).toBeVisible();
  await page_(page).getByRole('button', { name: 'Actions for Book 1 - Kindling' }).click();
  await page.getByRole('button', { name: 'Mark finished' }).click();
  await expect(page_(page).getByText(/^1 of 3 finished, .+ left$/)).toBeVisible();
  await expect(page_(page).getByRole('button', { name: /^Book 1, Book 1 - Kindling, Finished/ })).toBeVisible();
  await page_(page).getByRole('button', { name: 'Go on with book 2' }).click();
  await playerSettled(page, 'open');
  await expect(page.locator('.player')).toContainText('Book 2 - Flame');
  await hush(page);
  await page.goBack();
  await expect(page_(page).getByRole('heading', { level: 1, name: 'The Ember Trilogy' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test('a series in another one, a book of it by a tap, its page, and the way back', async ({ page }) => {
  await gotoDemo(page, { hash: '#/series/demo-north' });
  await expect(page_(page).getByRole('button', { name: 'Start Book 1 - Frost' })).toBeVisible();
  await page_(page).getByRole('link', { name: /Winter Cycle/ }).click();
  await page_(page).getByRole('button', { name: 'Actions for Book 2 - Thaw' }).click();
  await page.getByRole('button', { name: 'Details' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Book 2 - Thaw' })).toBeVisible();
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page_(page).getByRole('heading', { level: 1, name: 'Winter Cycle' })).toBeVisible();
  await begin(page, page_(page).getByRole('button', { name: /^Book 2, Book 2 - Thaw/ }));
  await playerSettled(page, 'open');
});

test('a hidden series leaves its page empty, and Undo brings it back', async ({ page }) => {
  await gotoDemo(page, { hash: '#/series/demo-ember' });
  await page_(page).getByRole('button', { name: 'Actions for The Ember Trilogy' }).click();
  await page.getByRole('button', { name: 'Hide series from Bard' }).click();
  await expect(page.getByText("That series isn't in your library.")).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page_(page).getByRole('heading', { level: 1, name: 'The Ember Trilogy' })).toBeVisible();
});

test('on an e-ink screen there is no light behind it', async ({ page }, { project }) => {
  test.skip(project.name !== 'phone');
  await page.addInitScript(() => localStorage.setItem('bard-e-ink', 'true'));
  for (const hash of ['#/series/demo-ember', '#/book/demo-ember-1']) {
    await gotoDemo(page, { hash });
    await expect(page.locator('.book-title')).toBeVisible();
    await expect(page.locator('.book-glow').filter({ visible: true })).toHaveCount(0);
  }
});
