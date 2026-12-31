/** A book's own files, from Drive to its trash: what is said before, what Bard may not do, and Undo. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo } from './helpers';

const sheetOf = (page: Page) => page.getByRole('dialog', { name: 'Delete from Google Drive' });
const tile = (page: Page, title: string) => page.locator('.under').getByRole('button', { name: new RegExp(`^${title},`) });
async function ask(page: Page, title: string): Promise<void> {
  await page.locator('.under').getByRole('button', { name: `Actions for ${title}` }).click();
  await page.getByRole('button', { name: 'Delete from Google Drive' }).click();
  await expect(sheetOf(page)).toContainText(title);
}

test('a book that was added in Bard goes to the trash after a question, and Undo brings it back', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library', query: 'adds' });
  await page.locator('.under').getByRole('button', { name: 'Add books' }).click();
  await page.locator('input[type=file][multiple]').setInputFiles([{ name: 'Emma.epub', mimeType: 'application/epub+zip', buffer: Buffer.alloc(900, 1) }]);
  const adding = page.getByRole('dialog', { name: 'Add books' });
  await adding.getByRole('button', { name: 'Add to Drive' }).click();
  await expect(adding).toContainText('Added.', { timeout: 20_000 });
  await page.keyboard.press('Escape');
  await expect(tile(page, 'Emma')).toBeVisible({ timeout: 20_000 });

  await ask(page, 'Emma');
  await expect(sheetOf(page)).toContainText('Its file goes to the trash of your Google Drive');
  await sheetOf(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(sheetOf(page)).toHaveCount(0);
  await expect(tile(page, 'Emma')).toBeVisible();

  await ask(page, 'Emma');
  await sheetOf(page).getByRole('button', { name: 'Move to the trash' }).click();
  await expect(page.getByText('Emma is in the trash of your Google Drive')).toBeVisible();
  await expect(tile(page, 'Emma')).toHaveCount(0, { timeout: 20_000 });
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(tile(page, 'Emma')).toBeVisible({ timeout: 20_000 });
});

test('for any other book it leads to its place in Google Drive, and offers no deleting', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library', query: 'adds' });
  await ask(page, 'The Lantern Road');
  const link = sheetOf(page).getByRole('link', { name: 'Open in Google Drive' });
  await expect(link).toHaveAttribute('href', /^https:\/\/drive\.google\.com\/(drive\/folders|file\/d)\//);
  await expect(sheetOf(page)).toContainText("Google doesn't let Bard delete it");
  await expect(sheetOf(page).getByRole('button', { name: 'Move to the trash' })).toHaveCount(0);
  await page.goBack();
  await expect(sheetOf(page)).toHaveCount(0);
});
