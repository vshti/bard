/** Plan 4.1 Task 7: Settings › Library folders in the demo, in a real layout and with a real Back. */
import { expect, test, type Page } from '@playwright/test';
import { begin, gotoDemo, playerSettled } from './helpers';

const row = (page: Page, name: string) => page.locator('.chosen li').filter({ hasText: name });
const use = (page: Page, name: string) => page.getByRole('button', { name: `Use “${name}”` });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test('add a folder of My Drive and one that is shared, and remove one', async ({ page }) => {
  await gotoDemo(page, { hash: '#/settings', latency: 60 });
  await page.getByRole('button', { name: 'Library folders: 2' }).click();
  await expect(page).toHaveURL(/#\/settings\/folders$/);
  await expect(page.getByRole('heading', { name: 'Library folders' })).toBeInViewport();
  await expect(row(page, 'Audiobooks')).toContainText('8 audiobooks');
  await expect(row(page, 'Ebooks')).toContainText('3 ebooks, 1 with narration');
  await expect(row(page, 'Ebooks')).toContainText('My Drive');

  await button(page, 'Add a folder').click();
  await button(page, 'Radio plays').click();
  await expect(button(page, 'Signal Hill')).toBeVisible();
  await use(page, 'Radio plays').click();
  await expect(row(page, 'Radio plays')).toContainText('Scanning…');
  await expect(row(page, 'Radio plays')).toContainText('2 audiobooks');

  await button(page, 'Add a folder').click();
  await button(page, 'Shared with me').click();
  await button(page, 'Book club').click();
  await use(page, 'Book club').click();
  await expect(row(page, 'Book club')).toContainText('1 ebook');
  await expect(row(page, 'Book club')).toContainText('Shared with me');
  expect(await fits(page)).toBe(true);

  const asked: string[] = [];
  page.once('dialog', (d) => {
    asked.push(d.message());
    void d.accept();
  });
  await button(page, 'Remove Radio plays').click();
  await expect(row(page, 'Radio plays')).toHaveCount(0);
  expect(asked[0]).toContain('Removing a folder only hides its books in Bard.');
  await expect(button(page, 'Add a folder')).toBeFocused();
  // The adding left no step behind.
  await page.goBack();
  await expect(page).toHaveURL(/#\/settings$/);
});

test('with the keyboard into folders, and Back out of them, one by one', async ({ page }) => {
  await gotoDemo(page, { hash: '#/settings' });
  await page.evaluate(() => (location.hash = '#/settings/folders'));
  await button(page, 'Add a folder').focus();
  await page.keyboard.press('Enter');
  await expect(use(page, 'My Drive')).toBeEnabled();
  await button(page, 'Audiobooks').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.crumbs strong')).toBeFocused();
  await button(page, 'The Ember Trilogy').click();
  await expect(use(page, 'The Ember Trilogy')).toBeEnabled();
  await page.goBack();
  await expect(use(page, 'Audiobooks')).toBeEnabled();
  await page.goBack();
  await expect(use(page, 'My Drive')).toBeEnabled();
  await page.goBack();
  await expect(row(page, 'Audiobooks')).toBeVisible();
  await expect(button(page, 'Add a folder')).toBeFocused();
  await page.goForward();
  await expect(use(page, 'My Drive')).toBeEnabled();
  await page.goBack();
  await expect(row(page, 'Audiobooks')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/#\/settings$/);
});

test('a folder that is gone: its books stay, and the library leads to it', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await expect(page.getByRole('button', { name: /^Tidewater,/ })).toBeVisible();
  await page.evaluate(() => {
    const { drive } = (window as unknown as { __demo: { drive: { deleteFile(id: string): void } } }).__demo;
    drive.deleteFile('demo-ebooks');
  });
  await button(page, 'Refresh library').click();
  await expect(page.getByText("Bard can't read one of your library folders.")).toBeVisible();
  await expect(page.getByRole('button', { name: /^Tidewater,/ })).toBeVisible();
  await page.getByRole('link', { name: 'See library folders' }).click();
  await expect(row(page, 'Ebooks')).toContainText("This folder can't be found in Drive. Its books stay listed.");
  await expect(row(page, 'Ebooks')).toContainText('3 ebooks');
  expect(await fits(page)).toBe(true);
});

test('leaving the picker by the menu or by the player, Back leads to the folder it was in', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await begin(page, page.getByRole('button', { name: /^Salt and Starlight,/ }));
  await expect(page).toHaveURL(/#\/player$/);
  await page.goBack();
  await page.evaluate(() => (location.hash = '#/settings/folders'));
  await button(page, 'Add a folder').click();
  await button(page, 'Audiobooks').click();
  await expect(use(page, 'Audiobooks')).toBeEnabled();

  await page.getByRole('link', { name: 'Library', exact: true }).filter({ visible: true }).click();
  await expect(page).toHaveURL(/#\/library$/);
  await page.goBack();
  await expect(use(page, 'Audiobooks')).toBeEnabled();

  await page.getByRole('button', { name: /^Open player/ }).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/#\/player$/);
  await playerSettled(page, 'open');
  await expect(page.locator('.folders-screen :focus')).toHaveCount(0);
  await page.goBack();
  await playerSettled(page, 'closed');
  await expect(use(page, 'Audiobooks')).toBeEnabled();
  await page.goBack();
  await expect(use(page, 'My Drive')).toBeEnabled();
  await page.goBack();
  await expect(button(page, 'Add a folder')).toBeFocused();
});
