/** The page of a book, and its details over the player and an open ebook. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo, playerSettled } from './helpers';
import { openEbook, pageText, reader, showBars, still } from './readerHelpers';

const sheet = (page: Page) => page.getByRole('dialog', { name: 'Details' });
const book = (page: Page) => page.locator('.book-screen');
async function detailsFromMenu(page: Page, title: string): Promise<void> {
  await page.locator('.under').getByRole('button', { name: new RegExp(`^${title},`) }).first().click({ button: 'right' });
  await page.getByRole('navigation', { name: `Actions for ${title}` }).getByRole('button', { name: 'Details' }).click();
  await expect(book(page).getByRole('heading', { level: 1, name: title })).toBeVisible();
}
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test('from Home: a page with what the book is, and Back leads to where Home was', async ({ page }) => {
  await gotoDemo(page);
  await page.evaluate(() => window.scrollTo(0, 60));
  await page.locator('.hero').getByRole('button', { name: 'Details' }).click();
  await expect(page).toHaveURL(/#\/book\/demo-lantern-m4b$/);
  await expect(book(page).getByRole('heading', { level: 1, name: 'The Lantern Road' })).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await expect(book(page)).toContainText('Audiobooks / The Lantern Road');
  await expect(book(page).getByRole('img', { name: /^\d+% done$/ })).toBeAttached();
  await expect(book(page).getByRole('button', { name: /^Resume, \d+m left$/ })).toBeInViewport();
  await expect(book(page).locator('.book-glow')).toHaveAttribute('style', /--glow-1/);
  for (const name of ['Download', 'Mark finished', 'Actions for The Lantern Road']) {
    const box = (await book(page).getByRole('button', { name, exact: name !== 'Download' }).boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  }
  expect(await fits(page)).toBe(true);
  await page.goBack();
  await expect(page.locator('.hero')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(60);
});

test('it leads to the other books of the series and back, and to the series', async ({ page }) => {
  await gotoDemo(page);
  await detailsFromMenu(page, 'Book 1 - Kindling');
  await book(page).getByRole('button', { name: 'Details of Book 3 - Ash' }).click();
  await expect(book(page).getByRole('heading', { level: 1, name: 'Book 3 - Ash' })).toBeVisible();
  await book(page).getByRole('button', { name: 'Back' }).click();
  await expect(book(page).getByRole('heading', { level: 1, name: 'Book 1 - Kindling' })).toBeVisible();
  await book(page).getByRole('button', { name: 'The Ember Trilogy, book 1' }).click();
  await expect(page).toHaveURL(/#\/series\/demo-ember$/);
  await page.goBack();
  await expect(book(page).getByRole('heading', { level: 1, name: 'Book 1 - Kindling' })).toBeVisible();
  await page.goBack();
  await expect(page.locator('.hero')).toBeVisible();
});

test('Finished, a download, Edit, the reading status and Play from it', async ({ page }) => {
  await gotoDemo(page);
  await detailsFromMenu(page, 'Book 1 - Kindling');
  const finished = book(page).getByRole('button', { name: 'Finished' });
  await expect(finished).toHaveText('Mark finished'); // it isn't yet
  await finished.click();
  await expect(finished).toHaveAttribute('aria-pressed', 'true');
  await expect(book(page).locator('.book-place')).toContainText('Finished');
  await finished.click();
  await expect(finished).toHaveText('Mark finished');

  await book(page).getByRole('button', { name: /^Download / }).click();
  const here = book(page).getByRole('button', { name: 'Downloaded' });
  await here.click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove download' }).click();
  await expect(book(page).getByRole('button', { name: /^Download / })).toBeVisible();

  const more = book(page).getByRole('button', { name: 'Actions for Book 1 - Kindling' });
  await more.click();
  expect(await page.locator('.book-menu .bm-item').allInnerTexts()).toEqual(['Add to Up next', 'Text of this audiobook', 'Pair with an ebook', 'Edit book', 'Hide from Bard', 'Delete from Google Drive', 'Merge into one book']);
  await page.getByRole('button', { name: 'Edit book' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit book' });
  await edit.getByLabel('Title').first().fill('Kindling');
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(edit).toHaveCount(0);
  await expect(book(page).getByRole('heading', { level: 1, name: 'Kindling' })).toBeVisible();

  await book(page).getByRole('button', { name: 'Reading status' }).click();
  await page.getByRole('dialog', { name: 'Reading status' }).getByRole('button', { name: 'Close' }).click();
  await book(page).getByRole('button', { name: 'Play' }).click();
  await playerSettled(page, 'open');
  await expect(page.locator('.player')).toContainText('Kindling');
  await page.goBack();
  await expect(book(page).getByRole('heading', { level: 1, name: 'Kindling' })).toBeVisible();
});

test('what Hardcover says of a matched book stands in it', async ({ page }, { project }) => {
  await gotoDemo(page);
  await page.locator('.hero').getByRole('button', { name: 'Details' }).click();
  await book(page).getByRole('button', { name: 'Reading status: Reading' }).click(); // it is under way
  const status = page.getByRole('dialog');
  await status.getByRole('button', { name: 'Connect to Hardcover' }).click();
  await status.getByRole('button', { name: /The Lantern Road/ }).click();
  await status.getByRole('button', { name: /Audiobook, 10h 0m/ }).click();
  await expect(status.getByText('Genres')).toBeVisible();
  await status.getByRole('button', { name: 'Close' }).click();
  await expect(book(page).getByRole('heading', { name: 'Genres' })).toBeVisible();
  await expect(book(page).locator('.hc-mark')).toContainText(/Hardcover/);
  await page.screenshot({ path: `test-results/details-matched-${project.name}.png` });
  await expect(book(page)).toContainText('A lamp, a long road');
  await book(page).getByRole('button', { name: 'Show more' }).click();
  await expect(book(page).getByText('Then it gets dark.')).toBeVisible();
});

test('a book that is gone', async ({ page }) => {
  await gotoDemo(page, { hash: '#/book/nothing' });
  await expect(page.getByText("That book isn't in your library.")).toBeVisible();
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page).toHaveURL(/#\/library$/);
});

for (const title of ['The Paper Compass', 'Tidewater']) {
  test(`from inside a book: ${title}`, async ({ page }) => {
    await gotoDemo(page);
    await openEbook(page, title);
    const text = await still(page);
    const about = reader(page).getByRole('button', { name: `Details of ${title}` });
    if (!(await about.isVisible())) await showBars(page);
    await about.click();
    await expect(sheet(page).getByRole('heading', { name: title })).toBeVisible();
    await expect(sheet(page).getByRole('button', { name: /^(Read|Listen)$/ })).toHaveCount(0); // it is open
    await sheet(page).getByText('About the files').click(); // the focus is nowhere then
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toHaveCount(0);
    await page.waitForTimeout(300);
    await expect(reader(page)).toBeVisible();
    await about.click();
    await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', cancelable: true })));
    await page.goBack();
    await expect(sheet(page)).toHaveCount(0);
    await expect(reader(page)).toBeVisible();
    expect(await pageText(page)).toBe(text);

    await about.click();
    // Its menu lies over it, and closes alone.
    const more = sheet(page).getByRole('button', { name: `Actions for ${title}` });
    await more.click();
    await expect(page.getByRole('button', { name: 'Edit book' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^(Reset progress|Hide from Bard)$/ })).toHaveCount(0); // it is open
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Edit book' })).toHaveCount(0);
    await expect(sheet(page)).toBeVisible();
    await more.click();
    await page.getByRole('button', { name: 'Edit book' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit book' });
    await edit.getByLabel('Title').first().fill('Another Name');
    await edit.getByRole('button', { name: 'Save' }).click();
    await expect(edit).toHaveCount(0);
    await expect(reader(page).getByRole('button', { name: 'Details of Another Name' })).toBeVisible();
    expect(await pageText(page)).toBe(text);

    await reader(page).getByRole('button', { name: 'Close book' }).click();
    await expect(reader(page)).toHaveCount(0);
    await expect(page).toHaveURL(/#\/library$/);
  });
}

test('from a book to another one, which plays, and from the player', async ({ page }) => {
  await gotoDemo(page);
  await openEbook(page, 'The Paper Compass');
  const about = reader(page).getByRole('button', { name: 'Details of The Paper Compass' });
  if (!(await about.isVisible())) await showBars(page);
  await page.evaluate(async () => {
    const path = '/src/ui/stores/app.ts';
    (await import(/* @vite-ignore */ path)).detailsOf.set('demo-tidewater');
  });
  await sheet(page).getByRole('button', { name: 'Listen' }).click();
  await playerSettled(page, 'open');
  await page.evaluate(async () => {
    const path = '/src/ui/stores/app.ts';
    (await import(/* @vite-ignore */ path)).detailsOf.set('demo-tidewater');
  });
  await expect(sheet(page).getByRole('button', { name: 'Finished' })).toBeVisible();
  await expect(sheet(page).getByRole('button', { name: /^(Read|Listen)$/ })).toHaveCount(0);
  await page.goBack();
  await expect(sheet(page)).toHaveCount(0);
  await playerSettled(page, 'open');
  await page.goBack(); // what is said while a book gets ready stands on Home
  await expect(page.locator('.hero')).toBeVisible();
});

test('books that feel similar, by the moods Hardcover knows', async ({ page }, { project }) => {
  await gotoDemo(page, { hash: '#/library' });
  await detailsFromMenu(page, 'The Lantern Road');
  await expect(book(page).getByRole('region', { name: /^Similar/ })).toHaveCount(0);
  await page.goBack();
  const status = page.getByRole('dialog'); // its name changes with its page
  for (const [title, version] of [['The Lantern Road', /Audiobook, 10h 0m/], ['Tidewater', /200 pages/]] as const) {
    await page.getByRole('button', { name: new RegExp(`^${title},`) }).first().click({ button: 'right' });
    await page.getByRole('navigation', { name: `Actions for ${title}` }).getByRole('button', { name: 'Reading status' }).click();
    if (title === 'The Lantern Road') await status.getByRole('button', { name: 'Connect to Hardcover' }).click();
    await status.getByRole('button', { name: new RegExp(title) }).click();
    await status.getByRole('button', { name: version }).click();
    await expect(status.getByRole('region', { name: 'From Hardcover' })).toContainText('hopeful');
    await status.getByRole('button', { name: 'Close' }).click();
    await expect(status).toHaveCount(0);
  }
  await detailsFromMenu(page, 'The Lantern Road');
  const row = book(page).getByRole('region', { name: 'Similar in mood' });
  await expect(row.getByRole('button')).toHaveCount(1);
  await row.scrollIntoViewIfNeeded();
  for (const word of await row.locator('.tile-shared span').all()) expect((await word.boundingBox())!.height).toBeLessThan(20); // on one line
  await page.screenshot({ path: `test-results/similar-${project.name}.png` });
  await row.getByRole('button', { name: 'Details of Tidewater, hopeful, dark' }).click();
  await expect(book(page).getByRole('heading', { level: 1, name: 'Tidewater' })).toBeVisible();
  await expect(book(page).getByRole('region', { name: 'Similar in mood' }).getByRole('button', { name: 'Details of The Lantern Road, hopeful, dark' })).toBeVisible();
  expect(await fits(page)).toBe(true);
});
