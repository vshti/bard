/** A tap on a book, and Resume on Home, play it (owner, 2026-12-25). */
import { expect, test } from '@playwright/test';
import { gotoDemo, playerSettled } from './helpers';

const TITLE = 'The Lantern Road';

test('a tap on a book plays it, and a tap on it while it plays goes on', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  const book = page.getByRole('button', { name: new RegExp(`^${TITLE},`) }).first();
  await book.click();
  await playerSettled(page, 'open');
  const play = page.locator('.player .ctl-play');
  await expect(play).toHaveAttribute('aria-label', 'Pause');
  await page.evaluate(() => (location.hash = '#/library'));
  await playerSettled(page, 'closed');
  await book.click();
  await playerSettled(page, 'open');
  await expect(play).toHaveAttribute('aria-label', 'Pause');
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
  await page.getByRole('button', { name: new RegExp(`^${TITLE},`) }).first().click();
  const question = page.getByRole('alertdialog');
  await expect(question).toBeVisible();
  await expect(page.locator('.player .ctl-play')).toHaveAttribute('aria-label', 'Play');
  await question.getByRole('button').first().click();
  await expect(page.locator('.player .ctl-play')).toHaveAttribute('aria-label', 'Pause');
});
