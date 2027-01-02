/** The Library's parts and the small player on a phone, the search from anywhere, and several books at once. */
import { expect, test, type Page } from '@playwright/test';
import { begin, gotoDemo, openBook, playerSettled } from './helpers';

const isPhone = (): boolean => test.info().project.name === 'phone';
const tile = (page: Page, title: string) => page.getByRole('button', { name: new RegExp(`^${title},`) }).first();

test('a phone has four places, and the Library three parts', async ({ page }) => {
  test.skip(!isPhone(), 'the phone’s menu');
  await gotoDemo(page, { hash: '#/library' });
  await expect(page.locator('.tabbar .tab')).toHaveText(['Home', 'Library', 'Statistics', 'Settings']);
  const parts = page.getByRole('navigation', { name: 'Library' });
  await parts.getByRole('link', { name: 'Series' }).click();
  await expect(page).toHaveURL(/#\/series$/);
  await expect(page.getByRole('button', { name: 'Open series The Ember Trilogy' })).toContainText('3 books, not started');
  await parts.getByRole('link', { name: 'Downloads' }).click();
  await expect(page.getByText('The Quiet Engine')).toBeVisible();
  await expect(page.locator('.tab.active')).toHaveText('Library');
  await parts.getByRole('link', { name: 'Books' }).click();
  await expect(tile(page, 'The Lantern Road')).toBeVisible();
});

test('the small player names the book and goes back, and its parts do not overlap at 320 px', async ({ page }) => {
  test.skip(!isPhone(), 'the phone’s player');
  await page.setViewportSize({ width: 320, height: 640 });
  await gotoDemo(page, { hash: '#/library' });
  await openBook(page, 'The Lantern Road');
  await page.goBack();
  await playerSettled(page, 'closed');
  const mini = page.locator('.mini');
  await expect(mini.locator('.mini-title')).toHaveText('The Lantern Road');
  const [text, back, play] = await Promise.all(['.mini-text', '.mini-skip', '.mini-toggle'].map(async (s) => (await mini.locator(s).boundingBox())!));
  expect(text!.width).toBeGreaterThan(60);
  expect(text!.x + text!.width).toBeLessThanOrEqual(back!.x);
  expect(back!.x + back!.width).toBeLessThanOrEqual(play!.x + 1);
  const far = () => mini.locator('.mini-fill').evaluate((el) => parseFloat((el as HTMLElement).style.width));
  const before = await far();
  await mini.getByRole('button', { name: 'Skip back 15 seconds' }).click();
  await expect.poll(far).toBeLessThan(before);
  await expect(page).toHaveURL(/#\/library$/);
});

test('search from Home leads to a book, an author’s books, and back with Escape', async ({ page }) => {
  await gotoDemo(page);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const field = page.getByRole('combobox', { name: 'Search your library' });
  await expect(field).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(field).toHaveCount(0);
  await page.keyboard.press('Control+k');
  await field.fill('holt');
  await expect(page.getByRole('option', { name: /Mira Holt.*1 book/ })).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#\/library$/);
  await expect(page.locator('#library-search')).toHaveValue('Mira Holt');
  await expect(page.locator('.grid .tile')).toHaveCount(1);
});

test('a bookmark in a book that is read is found from Home, and opens its page', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await begin(page, tile(page, 'The Paper Compass'));
  const reader = page.locator('.reader');
  await expect(reader).toBeVisible();
  await page.evaluate(() => (location.hash = '#/'));
  await expect(reader).toHaveCount(0);
  await page.evaluate(async () => {
    const { getAppContext, library } = (await import(/* @vite-ignore */ '/src/ui/stores/app.ts' as string)) as typeof import('../../src/ui/stores/app');
    let fileId = '';
    library.subscribe((lib) => (fileId = lib.books['demo-paper-compass']!.epub!.fileId))();
    await getAppContext()!.services.addPageMark('demo-paper-compass', { partFileId: `${fileId}`, partOffsetMs: 60_000, bookPositionMs: 60_000 }, 'The needle turns');
  });
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: 'Search your library' }).fill('needle');
  await page.getByRole('option', { name: /The needle turns/ }).click();
  await expect(page).toHaveURL(/#\/read\/demo-paper-compass$/);
  await expect(reader).toContainText(/Back to your page/);
});

test('hold a book, tap others, finish them, and take it back', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await tile(page, 'The Lantern Road').click({ delay: 800 });
  const bar = page.getByRole('toolbar', { name: 'Selected books' });
  await expect(bar).toContainText('1 book selected');
  await expect(page).toHaveURL(/#\/library$/);
  await tile(page, 'The Quiet Engine').click();
  await page.getByRole('button', { name: 'Series The Ember Trilogy' }).click();
  await expect(bar).toContainText('5 books selected');
  await bar.getByRole('button', { name: 'Mark finished' }).click();
  await expect(bar).toHaveCount(0);
  await expect(tile(page, 'The Lantern Road')).toHaveAccessibleName(/Finished/);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(tile(page, 'The Lantern Road')).toHaveAccessibleName(/left/);
});

test('a finger’s long press selects also where the browser tells of it first; Escape ends it; the ⋮ has Select', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  const bar = page.getByRole('toolbar', { name: 'Selected books' });
  await tile(page, 'The Lantern Road').evaluate((el) => el.dispatchEvent(new PointerEvent('contextmenu', { bubbles: true, cancelable: true, pointerType: 'touch' })));
  await expect(bar).toContainText('1 book selected');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);
  await tile(page, 'The Lantern Road').hover();
  await page.getByRole('button', { name: 'Actions for The Lantern Road' }).click();
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await expect(bar).toBeVisible();
  // Nothing lies over its buttons, and hiding has its own bar with Undo.
  await bar.getByRole('button', { name: 'Hide' }).click();
  await expect(tile(page, 'The Lantern Road')).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(tile(page, 'The Lantern Road')).toBeVisible();
});
