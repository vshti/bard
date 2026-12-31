/** Skip silence, the boost and the speeds, as each book has them. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo, openBook, playerSettled, wakePhone } from './helpers';
import { openEbook, showBars } from './readerHelpers';

const tool = (page: Page, name: string) => page.getByRole('navigation', { name: 'Player options' }).getByRole('button', { name, exact: true });

test('one book skips silence and is louder; the next one is as Settings says', async ({ page }) => {
  await gotoDemo(page);
  await openBook(page, 'The Lantern Road');
  await wakePhone(page);
  await tool(page, 'Skip silence').click();
  await expect(page.getByText('Skips silence in this book')).toBeVisible();
  await expect(tool(page, 'Skip silence')).toHaveClass(/\bon\b/);
  await tool(page, 'Volume').click();
  await page.getByRole('checkbox', { name: 'Boost quiet narration' }).check();
  await page.evaluate(() => (location.hash = '#/settings'));
  for (const name of ['Skip silence', 'Volume boost']) await expect(page.getByRole('checkbox', { name })).not.toBeChecked();
  const note = page.locator('#effects-note');
  await note.scrollIntoViewIfNeeded();
  await expect(note).toBeVisible();
});

test('a narrated ebook is read along at one speed and listened to at another', async ({ page }) => {
  await gotoDemo(page);
  await openEbook(page, 'Tidewater');
  await showBars(page);
  await page.getByRole('button', { name: 'Speed 1×' }).click();
  await expect(page.getByRole('button', { name: 'Speed 1.3×' })).toBeVisible();
  await page.locator('.reader-head .read-listen').getByRole('button', { name: 'Listen' }).click();
  await playerSettled(page, 'open');
  await wakePhone(page);
  await expect(tool(page, 'Speed')).toHaveText(/1×/);
  await tool(page, 'Speed').click();
  await expect(page.getByText('Reading along has its own speed: 1.3×')).toBeVisible();
  await page.getByRole('button', { name: '2×', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(tool(page, 'Speed')).toHaveText(/2×/);
  await page.locator('.player .read-listen').getByRole('button', { name: 'Read' }).click();
  await showBars(page);
  await expect(page.getByRole('button', { name: 'Speed 1.3×' })).toBeVisible();
});
