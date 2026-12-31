/** Books from this device to Drive: what is asked for first, what is chosen and dropped, and how it goes. */
import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { gotoDemo } from './helpers';

const audio = (name: string) => readFile(new URL(`../../demo/audio/${name}`, import.meta.url));
const sheetOf = (page: Page) => page.getByRole('dialog', { name: 'Add books' });
const open = async (page: Page) => {
  await page.locator('.under').getByRole('button', { name: 'Add books' }).click();
  await expect(sheetOf(page)).toBeVisible();
};

test('without the permission it says what it is, and only then asks Google for it', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await open(page);
  await expect(sheetOf(page)).toContainText('Not allowed: change or delete anything else in your Drive.');
  await page.route('https://accounts.google.com/**', (route) => route.fulfill({ body: 'Google' }));
  await sheetOf(page).getByRole('button', { name: 'Allow adding books' }).click();
  await page.waitForURL('https://accounts.google.com/**');
  expect(new URL(page.url()).searchParams.get('scope')).toContain('auth/drive.file');
});

test('chosen files become a book in the library folder, and it shows in the library', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library', query: 'adds' });
  await open(page);
  const mp3 = await audio('cbr-no-xing.mp3');
  await page.locator('input[type=file][multiple]').setInputFiles([
    { name: 'Winter Road - 01.mp3', mimeType: 'audio/mpeg', buffer: mp3 },
    { name: 'Winter Road - 02.mp3', mimeType: 'audio/mpeg', buffer: mp3 },
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('x') },
  ]);
  const sheet = sheetOf(page);
  await expect(sheet.getByRole('textbox', { name: 'Title' })).toHaveValue('Winter Road');
  await expect(sheet).toContainText("1 file isn't part of a book");
  await sheet.getByText('Each audio file is a book of its own').click();
  await expect(sheet.getByRole('button', { name: /^Leave out/ })).toHaveCount(2);
  await sheet.getByText('Each audio file is a book of its own').click();
  await sheet.getByRole('textbox', { name: 'Title' }).fill('The Winter Road');
  await sheet.getByRole('button', { name: 'Add to Drive' }).click();
  await expect(sheet).toContainText('Added.', { timeout: 20_000 });
  await page.goBack();
  await expect(sheet).toHaveCount(0);
  await expect(page.locator('.under').getByRole('button', { name: /^The Winter Road,/ })).toBeVisible({ timeout: 20_000 });
});

test('files dropped on the window open the sheet with them; the page stays', async ({ page }) => {
  await gotoDemo(page, { query: 'adds' });
  const data = await page.evaluateHandle(() => {
    const d = new DataTransfer();
    d.items.add(new File([new Uint8Array(500)], 'Emma.epub'));
    return d;
  });
  await page.dispatchEvent('body', 'dragover', { dataTransfer: data });
  await expect(page.getByText('Drop to add to your Drive')).toBeVisible();
  await page.dispatchEvent('body', 'drop', { dataTransfer: data });
  await expect(page.getByText('Drop to add to your Drive')).toHaveCount(0);
  await expect(sheetOf(page)).toContainText('Emma');
});

test('a library folder that takes nothing: Bard makes one of its own', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library', query: 'adds' });
  await page.evaluate(() => {
    const { drive } = (window as unknown as { __demo: { drive: { closed: Set<string> } } }).__demo;
    for (const id of ['demo-root', 'demo-ebooks']) drive.closed.add(id);
  });
  await open(page);
  await sheetOf(page).getByRole('button', { name: 'Make the folder' }).click();
  await expect(sheetOf(page).getByRole('button', { name: 'Choose files' })).toBeVisible();
  await page.locator('input[type=file][multiple]').setInputFiles([{ name: 'Emma.epub', mimeType: '', buffer: Buffer.alloc(50) }]);
  await expect(sheetOf(page)).toContainText('They go to “Bard” in your Drive.');
});

test('stopped on the way, and a full Drive is told', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library', query: 'adds' });
  await page.evaluate(() => void ((window as unknown as { __demo: { drive: { room: number } } }).__demo.drive.room = 10));
  await open(page);
  await page.locator('input[type=file][multiple]').setInputFiles([{ name: 'Emma.epub', mimeType: '', buffer: Buffer.alloc(5000) }]);
  const sheet = sheetOf(page);
  await sheet.getByRole('button', { name: 'Add to Drive' }).click();
  await expect(sheet.getByRole('alert')).toHaveText('Your Google Drive is full.');
  await sheet.getByRole('button', { name: 'Stop adding Emma' }).click();
  await expect(sheet.getByRole('alert')).toHaveCount(0);
});
