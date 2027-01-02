/** A tap on a book shows its page (the owner, 2027-01-02); the button there, and Resume on Home, play it. */
import { expect, test } from '@playwright/test';
import { begin, gotoDemo, playerSettled } from './helpers';

const TITLE = 'The Lantern Road';

test('a tap on a book shows its page and plays nothing; its button plays, and while it plays goes on', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  const book = page.getByRole('button', { name: new RegExp(`^${TITLE},`) }).first();
  await book.click();
  await expect(page.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
  await expect(page).toHaveURL(/#\/book\/demo-lantern-m4b$/);
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toHaveCount(0);
  await page.goBack();
  await expect(book).toBeFocused(); // where one was
  await begin(page, book);
  await playerSettled(page, 'open');
  const play = page.locator('.player .ctl-play');
  await expect(play).toHaveAttribute('aria-label', 'Pause');
  await page.evaluate(() => (location.hash = '#/library'));
  await playerSettled(page, 'closed');
  await begin(page, book);
  await playerSettled(page, 'open');
  await expect(play).toHaveAttribute('aria-label', 'Pause');
});

test('the cover on Home, a book of a series and one that is searched for show its page too', async ({ page }) => {
  await gotoDemo(page);
  await page.locator('.hero-cover').click();
  await expect(page).toHaveURL(/#\/book\/demo-lantern-m4b$/);
  await page.evaluate(() => (location.hash = '#/series/demo-ember'));
  await page.getByRole('button', { name: /^Book 2, Book 2 - Flame/ }).click();
  await expect(page).toHaveURL(/#\/book\/demo-ember-2$/);
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: 'Search your library' }).fill('quiet');
  await page.getByRole('option', { name: /The Quiet Engine/ }).click();
  await expect(page).toHaveURL(/#\/book\/demo-quiet$/);
  await expect(page.locator('.player')).toHaveCount(0);
});

test('Resume plays, and starting Bard does not', async ({ page }) => {
  await gotoDemo(page);
  const resume = page.getByRole('button', { name: 'Resume', exact: true });
  await expect(resume).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toHaveCount(0);
  await resume.click();
  await playerSettled(page, 'open');
  await expect(page.locator('.player .ctl-play')).toHaveAttribute('aria-label', 'Pause');
});

test('a question about the place comes first, and the answer plays', async ({ page }) => {
  await gotoDemo(page, { scenario: 'conflict', hash: '#/library' });
  await begin(page, page.getByRole('button', { name: new RegExp(`^${TITLE},`) }).first());
  const question = page.getByRole('alertdialog');
  await expect(question).toBeVisible();
  await expect(page.locator('.player .ctl-play')).toHaveAttribute('aria-label', 'Play');
  await question.getByRole('button').first().click();
  await expect(page.locator('.player .ctl-play')).toHaveAttribute('aria-label', 'Pause');
});
