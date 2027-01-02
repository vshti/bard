/** A book's page: when it will be done, and reading it again with its first dates kept. */
import { expect, test } from '@playwright/test';
import { gotoDemo, playerSettled } from './helpers';

test('a book under way says about when it will be done', async ({ page }) => {
  await gotoDemo(page, { scenario: 'statistics', hash: '#/book/demo-tidewater' });
  await expect(page.locator('.book-place', { hasText: 'at your usual pace' })).toHaveText(/^(Done around .+|Probably done today) at your usual pace$/);
});

test('a finished book is listened to again, Undo takes that back, and its first time stays', async ({ page }) => {
  await gotoDemo(page, { scenario: 'statistics', hash: '#/book/demo-salt' });
  const place = page.locator('.book-place');
  await expect(place.first()).toContainText(/^Finished \w+ \d+/);
  const day = (await place.first().textContent())!.match(/^Finished (\w+ \d+(?:, \d+)?)/)![1]!;
  const again = page.getByRole('button', { name: 'Listen again' });
  await again.click();
  await playerSettled(page, 'open');
  const bar = page.locator('.moved-bar');
  await expect(bar).toContainText('Salt and Starlight starts again. Its earlier dates are kept.');
  await bar.getByRole('button', { name: 'Undo' }).click();
  await expect(bar).toHaveCount(0);
  await page.goBack();
  await expect(place.first()).toContainText(`Finished ${day}`);
  await expect(page.getByText('Finished once before')).toHaveCount(0);

  await again.click();
  await playerSettled(page, 'open');
  await page.goBack();
  await expect(page.getByText(`Finished once before, ${day}`)).toBeVisible();
  await expect(again).toHaveCount(0);
  await page.getByRole('button', { name: 'See all' }).click();
  const before = page.locator('.details-part', { hasText: 'Times before' });
  await expect(before).toContainText(new RegExp(`\\w+ \\d+(?:, \\d+)? to ${day}\\s*\\dh`));
});
