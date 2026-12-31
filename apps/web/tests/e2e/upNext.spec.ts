/** The "Up next" list: from a book's menu to Home and its page, in an order made by hand, by menu and by keys. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo } from './helpers';

const go = (page: Page, hash: string): Promise<void> => page.evaluate((h) => void (location.hash = h), hash);
const rows = (page: Page) => page.locator('.up-next ol .row-text');
const order = (page: Page): Promise<string[]> => rows(page).evaluateAll((all) => all.map((el) => el.firstChild!.textContent!.trim()));
const handle = (page: Page, title: string) => page.getByRole('button', { name: new RegExp(`^Move ${title},`) });

async function add(page: Page, ...titles: string[]): Promise<void> {
  await go(page, '#/library');
  for (const title of titles) {
    await page.locator('.under').getByRole('button', { name: new RegExp(`^${title},`) }).first().click({ button: 'right' });
    await page.getByRole('button', { name: 'Add to Up next' }).click();
    await expect(page.getByRole('button', { name: 'Add to Up next' })).toHaveCount(0);
  }
}

test('books put there from their menus stand on Home, and are put in order', async ({ page }) => {
  await gotoDemo(page);
  await expect(page.locator('.hero')).toBeVisible();
  const titles = ['Tidewater', 'The Paper Compass', 'Salt and Starlight'];
  await go(page, '#/up-next');
  await expect(page.getByRole('heading', { name: 'Up next', level: 1 })).toBeVisible();
  await expect(page.getByText('it gets a shelf on Home')).toBeVisible();
  await add(page, ...titles);

  await go(page, '#/');
  const shelf = page.getByRole('region', { name: 'Up next' });
  await expect(shelf.getByRole('button', { name: /^Tidewater,/ })).toBeVisible();
  await shelf.getByRole('link').first().click();
  await expect(page).toHaveURL(/#\/up-next$/);
  expect(await order(page)).toEqual(titles);

  // By hand: the last one before the first.
  const from = (await handle(page, titles[2]!).boundingBox())!;
  const to = (await handle(page, titles[0]!).boundingBox())!;
  await page.mouse.move(from.x + 20, from.y + 20);
  await page.mouse.down();
  await page.mouse.move(to.x + 20, to.y + 30, { steps: 5 });
  await page.mouse.move(to.x + 20, to.y + 5, { steps: 3 });
  await page.mouse.up();
  await expect.poll(() => order(page)).toEqual([titles[2], titles[0], titles[1]]);
  await expect(page.getByRole('dialog')).toHaveCount(0); // that was no tap

  // By the small menu.
  await handle(page, titles[2]!).click();
  await page.getByRole('button', { name: 'To the end' }).click();
  await expect.poll(() => order(page)).toEqual(titles);

  // By keys, which stay on the book.
  await handle(page, titles[0]!).focus();
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => order(page)).toEqual([titles[1], titles[0], titles[2]]);
  await expect(handle(page, titles[0]!)).toBeFocused();

  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

  // Kept, and gone again from the same menu.
  await page.getByRole('button', { name: `Actions for ${titles[1]}` }).click();
  await page.getByRole('button', { name: 'Remove from Up next' }).click();
  await expect.poll(() => order(page)).toEqual([titles[0], titles[2]]);
});

test('what is to be read on Hardcover can be added', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await page.locator('.under').getByRole('button', { name: /^Tidewater,/ }).first().click({ button: 'right' });
  await page.getByRole('button', { name: 'Reading status' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('button', { name: 'Connect to Hardcover' }).click();
  await sheet.getByRole('button', { name: /Tidewater/ }).first().click();
  await sheet.getByRole('listitem').first().getByRole('button').first().click();
  await sheet.getByRole('radio', { name: 'Want to read' }).check({ force: true });
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet.getByText('Saved in Bard and on Hardcover.')).toBeVisible();
  await sheet.getByRole('button', { name: 'Close' }).click();
  await go(page, '#/up-next');
  const wanted = page.getByRole('region', { name: 'Want to read on Hardcover' });
  await wanted.getByRole('button', { name: 'Add Tidewater to Up next' }).click();
  await expect(wanted).toHaveCount(0);
  expect(await order(page)).toEqual(['Tidewater']);
});

test('the switch in Downloads brings what is under way', async ({ page }) => {
  await gotoDemo(page, { hash: '#/downloads' });
  await page.getByRole('checkbox', { name: "Keep the books you're in the middle of downloaded" }).check();
  await expect(page.getByText(/Added by Bard/).first()).toBeVisible({ timeout: 15_000 });
});
