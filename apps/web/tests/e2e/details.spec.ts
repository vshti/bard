/** Plan 7: the details of a book. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo, playerSettled } from './helpers';
import { openEbook, pageText, reader, showBars, still } from './readerHelpers';

const sheet = (page: Page) => page.getByRole('dialog', { name: 'Details' });
async function detailsFromMenu(page: Page, title: string): Promise<void> {
  await page.getByRole('button', { name: new RegExp(`^${title},`) }).first().click({ button: 'right' });
  await page.getByRole('navigation', { name: `Actions for ${title}` }).getByRole('button', { name: 'Details' }).click();
  await expect(sheet(page)).toBeVisible();
}

test('from Home: what the book is, on a phone from below and on a computer at the side', async ({ page }, { project }) => {
  await gotoDemo(page);
  await page.locator('.hero').getByRole('button', { name: 'Details' }).click();
  await expect(sheet(page).getByRole('heading', { name: 'The Lantern Road' })).toBeVisible();
  await expect(sheet(page)).toContainText('Audiobooks / The Lantern Road');
  await expect(sheet(page).getByRole('img', { name: /^\d+% done$/ })).toBeAttached();
  await sheet(page).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const box = (await sheet(page).boundingBox())!;
  const view = page.viewportSize()!;
  if (project.name === 'phone') {
    expect(box.x).toBe(0);
    expect(box.y).toBeGreaterThan(20);
  } else {
    expect(box.y).toBe(0);
    expect(box.height).toBe(view.height);
    expect(box.x).toBeGreaterThan(view.width / 2);
  }
  expect(await sheet(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.goBack();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(/#\/$/);
  await expect(page.locator('.hero')).toBeVisible();
});

test('it leads to the other books of the series and back, and to the series', async ({ page }) => {
  await gotoDemo(page);
  await detailsFromMenu(page, 'Book 1 - Kindling');
  await sheet(page).getByRole('button', { name: 'Details of Book 3 - Ash' }).click();
  await expect(sheet(page).getByRole('heading', { name: 'Book 3 - Ash' })).toBeVisible();
  await sheet(page).getByRole('button', { name: 'Back to Book 1 - Kindling' }).click();
  await expect(sheet(page).getByRole('heading', { name: 'Book 1 - Kindling' })).toBeVisible();
  await expect(sheet(page).locator('.details-back')).toHaveCount(0);
  await sheet(page).getByRole('button', { name: 'The Ember Trilogy, book 1' }).click();
  await expect(page).toHaveURL(/#\/series\/demo-ember$/);
  await expect(sheet(page)).toHaveCount(0);
  await page.goBack(); // its own step is gone
  await expect(page.locator('.hero')).toBeVisible();
});

test('Play, Edit and the reading status open in its place and stay', async ({ page }) => {
  await gotoDemo(page);
  await detailsFromMenu(page, 'Book 1 - Kindling');
  await sheet(page).getByRole('button', { name: 'Edit' }).click();
  await expect(page.getByRole('dialog', { name: 'Edit book' })).toBeVisible();
  await expect(sheet(page)).toHaveCount(0);
  await page.getByRole('dialog', { name: 'Edit book' }).getByRole('button', { name: 'Close' }).click();

  await detailsFromMenu(page, 'Book 1 - Kindling');
  await sheet(page).getByRole('button', { name: 'Reading status' }).click();
  await expect(page.getByRole('dialog', { name: 'Reading status' })).toBeVisible();
  await page.waitForTimeout(300); // a step of the history that comes late would close it
  await expect(page.getByRole('dialog', { name: 'Reading status' })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();

  await detailsFromMenu(page, 'Book 1 - Kindling');
  await sheet(page).getByRole('button', { name: 'Play' }).click();
  await playerSettled(page, 'open');
  await expect(page.getByRole('region', { name: 'Player' }).or(page.locator('.player')).first()).toContainText('Book 1 - Kindling');
});

test('what Hardcover says of a matched book stands in it', async ({ page }, { project }) => {
  await gotoDemo(page);
  await page.locator('.hero').getByRole('button', { name: 'Details' }).click();
  await sheet(page).getByRole('button', { name: 'Status: Reading' }).click(); // it is under way
  const status = page.getByRole('dialog');
  await status.getByRole('button', { name: 'Connect to Hardcover' }).click();
  await status.getByRole('button', { name: /The Lantern Road/ }).click();
  await status.getByRole('button', { name: /Audiobook, 10h 0m/ }).click();
  await expect(status.getByText('Genres')).toBeVisible();
  await status.getByRole('button', { name: 'Close' }).click();
  await page.locator('.hero').getByRole('button', { name: 'Details' }).click();
  await expect(sheet(page).getByRole('heading', { name: 'Genres' })).toBeVisible();
  await expect(sheet(page).locator('.hc-mark')).toContainText(/Hardcover/);
  await sheet(page).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  await page.screenshot({ path: `test-results/details-matched-${project.name}.png` });
  await expect(sheet(page)).toContainText('A lamp, a long road');
  await sheet(page).getByRole('button', { name: 'Show more' }).click();
  await expect(sheet(page).getByText('Then it gets dark.')).toBeVisible();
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
    await sheet(page).getByRole('button', { name: 'Edit' }).click();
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
  await expect(sheet(page).getByRole('button', { name: 'Edit' })).toBeVisible();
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
  await expect(sheet(page).getByRole('region', { name: /^Similar/ })).toHaveCount(0);
  await sheet(page).getByRole('button', { name: 'Close' }).click();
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
  const row = sheet(page).getByRole('region', { name: 'Similar in mood' });
  await expect(row.getByRole('button')).toHaveCount(1);
  await row.scrollIntoViewIfNeeded();
  for (const word of await row.locator('.tile-shared span').all()) expect((await word.boundingBox())!.height).toBeLessThan(20); // on one line
  await page.screenshot({ path: `test-results/similar-${project.name}.png` });
  await row.getByRole('button', { name: 'Details of Tidewater, hopeful, dark' }).click();
  await expect(sheet(page).getByRole('heading', { name: 'Tidewater' })).toBeVisible();
  await expect(sheet(page).getByRole('region', { name: 'Similar in mood' }).getByRole('button', { name: 'Details of The Lantern Road, hopeful, dark' })).toBeVisible();
  expect(await sheet(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});
