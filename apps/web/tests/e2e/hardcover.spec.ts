/** Plan 5: Hardcover, against the demo's own: connect, match, status, progress, and the question. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo } from './helpers';

const menuOf = async (page: Page, title: string): Promise<void> => {
  await page.getByRole('button', { name: new RegExp(`^${title},`) }).first().click({ button: 'right' });
};
const entries = (page: Page): Promise<Array<{ status_id: number; edition_id: number; user_book_reads: Array<Record<string, unknown>> }>> =>
  page.evaluate(() => (window as unknown as { __demo: { hardcover: { entries: never } } }).__demo.hardcover.entries);

async function connectInSheet(page: Page): Promise<void> {
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('button', { name: 'Connect to Hardcover' }).click();
  await expect(sheet.getByText('DEMO-CODE')).toBeVisible();
  await expect(sheet.getByRole('link', { name: 'Open Hardcover' })).toHaveAttribute('href', 'https://hardcover.app/link?c=DEMOCODE');
  await expect(sheet.getByRole('searchbox', { name: 'Search Hardcover' })).toBeVisible();
}

test('a book is matched, read, sent and finished', async ({ page }, { project }) => {
  await gotoDemo(page, { hash: '#/library' });
  await menuOf(page, 'The Lantern Road');
  await page.getByRole('button', { name: 'Reading status' }).click();
  const sheet = page.getByRole('dialog');
  await connectInSheet(page);

  await sheet.getByRole('button', { name: /The Lantern Road/ }).click();
  await expect(sheet.getByRole('listitem').first()).toContainText('Closest to your audiobook');
  await sheet.getByRole('button', { name: /Audiobook, 10h 0m/ }).click();

  await expect(sheet.getByRole('radio', { name: 'Reading' })).toBeChecked();
  await sheet.getByLabel('Started').fill('2026-12-01');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet.getByText('Saved in Bard and on Hardcover.')).toBeVisible();
  await sheet.getByRole('button', { name: 'Send progress now' }).click();
  await expect(sheet.getByText('Your progress is on Hardcover.')).toBeVisible();
  const [there] = await entries(page);
  expect(there).toMatchObject({ status_id: 2, edition_id: 1012, user_book_reads: [{ started_at: '2026-12-01', finished_at: null }] });
  expect(there!.user_book_reads[0]!.progress_seconds).toBeGreaterThan(0);

  // Nothing hangs over the edge.
  expect(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: `test-results/hardcover-${project.name}.png` });
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(sheet).toHaveCount(0);

  await menuOf(page, 'The Lantern Road');
  await page.getByRole('button', { name: 'Mark finished' }).click();
  const question = page.locator('.banner', { hasText: 'You finished The Lantern Road' });
  await expect(question).toBeVisible();
  expect((await entries(page))[0]!.status_id).toBe(2); // nothing before the answer
  await question.getByRole('button', { name: 'Yes' }).click();
  await expect(sheet.getByRole('radio', { name: 'Read', exact: true })).toBeChecked();
  await expect(sheet.getByLabel('Started')).toHaveValue('2026-12-01');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet.getByText('Saved in Bard and on Hardcover.')).toBeVisible();
  expect((await entries(page))[0]).toMatchObject({ status_id: 3 });
  await expect(question).toHaveCount(0);
});

test('Back closes the sheet, and "Not now" leaves Hardcover as it is', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await menuOf(page, 'The Lantern Road');
  await page.getByRole('button', { name: 'Reading status' }).click();
  await connectInSheet(page);
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('button', { name: /The Lantern Road/ }).click();
  await sheet.getByRole('button', { name: /Not sure/ }).click();
  await expect(sheet.getByText('Any version')).toBeVisible();
  await page.goBack();
  await expect(sheet).toHaveCount(0);
  await menuOf(page, 'The Lantern Road');
  await page.getByRole('button', { name: 'Mark finished' }).click();
  const question = page.locator('.banner', { hasText: 'You finished The Lantern Road' });
  await question.getByRole('button', { name: 'Not now' }).click();
  await expect(question).toHaveCount(0);
  expect(await entries(page)).toEqual([]);
});

test('Settings connects and disconnects', async ({ page }, { project }) => {
  await gotoDemo(page, { hash: '#/settings' });
  await page.getByRole('button', { name: 'Connect to Hardcover' }).click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('DEMO-CODE')).toHaveCount(0);
  await page.getByRole('button', { name: 'Connect to Hardcover' }).click();
  await expect(page.getByText('Connected as demo_reader')).toBeVisible();
  await page.screenshot({ path: `test-results/hardcover-settings-${project.name}.png` });
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await expect(page.getByRole('button', { name: 'Connect to Hardcover' })).toBeVisible();
});

test('connecting goes on while Settings is left', async ({ page }) => {
  await gotoDemo(page, { hash: '#/settings' });
  await page.evaluate(() => ((window as unknown as { __demo: { hardcover: { pending: number } } }).__demo.hardcover.pending = 999));
  await page.getByRole('button', { name: 'Connect to Hardcover' }).click();
  await expect(page.getByText('DEMO-CODE')).toBeVisible();
  await page.evaluate(() => (location.hash = '#/library'));
  await expect(page.getByText('DEMO-CODE')).toHaveCount(0);
  await page.evaluate(() => (location.hash = '#/settings'));
  await expect(page.getByText('DEMO-CODE')).toBeVisible();
  await page.evaluate(() => ((window as unknown as { __demo: { hardcover: { pending: number } } }).__demo.hardcover.pending = 0));
  await expect(page.getByText('Connected as demo_reader')).toBeVisible();
});

test('the details of a matched book, and its covers in Edit book', async ({ page }, { project }) => {
  // Hardcover shows its pictures to every page, and lets none have them as data.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAIAAAA2iEnWAAAAEElEQVR4nGNgYPgPRTAGAB/uAv7c2hK5AAAAAElFTkSuQmCC', 'base64');
  await page.route('https://assets.hardcover.app/**', (r) => r.fulfill({ contentType: 'image/png', headers: { 'access-control-allow-origin': 'https://hardcover.app' }, body: png }));
  await gotoDemo(page, { hash: '#/library' });
  await menuOf(page, 'The Lantern Road');
  await page.getByRole('button', { name: 'Reading status' }).click();
  await connectInSheet(page);
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('button', { name: /The Lantern Road/ }).click();
  await sheet.getByRole('button', { name: /Audiobook, 10h 0m/ }).click();
  const details = sheet.getByRole('region', { name: 'From Hardcover' });
  for (const text of ['The Lantern Cycle, book 1', '4.2 of 5 from 1,234 readers', 'Read by Nia Voice', 'Fantasy', 'hopeful']) await expect(details.getByText(text)).toBeVisible();
  await details.getByRole('button', { name: 'Show more' }).click();
  await expect(details.getByText('Then it gets dark.')).toBeInViewport({ ratio: 0.01 });
  await details.getByRole('button', { name: 'Show less' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `test-results/hardcover-details-${project.name}.png` });
  expect(await sheet.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await sheet.getByRole('button', { name: 'Close' }).click();

  await menuOf(page, 'The Lantern Road');
  await page.getByRole('button', { name: 'Edit book' }).click();
  await sheet.getByRole('button', { name: 'Change cover' }).click();
  await expect(sheet.getByRole('heading', { name: 'From Hardcover' })).toBeVisible();
  const first = sheet.locator('.cover-results button').first();
  await expect(first.locator('img')).toBeVisible();
  await page.screenshot({ path: `test-results/hardcover-covers-${project.name}.png` });
  await first.click();
  await expect(sheet.getByRole('alert')).toContainText("This picture can't be saved from here.");
  await expect(sheet.getByRole('link', { name: 'Open the picture' })).toHaveAttribute('href', 'https://assets.hardcover.app/demo/1012.png');
});

test('a matched book shows at a glance whether it syncs', async ({ page }, { project }) => {
  await gotoDemo(page, { hash: '#/library' });
  const tile = page.getByRole('button', { name: /^The Lantern Road,/ }).first();
  await expect(tile).toBeVisible();
  await expect(tile.locator('.hc-mark')).toHaveCount(0);
  await menuOf(page, 'The Lantern Road');
  await page.getByRole('button', { name: 'Reading status' }).click();
  await connectInSheet(page);
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('button', { name: /The Lantern Road/ }).click();
  await sheet.getByRole('button', { name: /Audiobook, 10h 0m/ }).click();
  await sheet.getByRole('radio', { name: 'Reading' }).check();
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet.getByText('Saved in Bard and on Hardcover.')).toBeVisible();
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^The Lantern Road,.*, Syncing with Hardcover$/ }).first()).toBeVisible();
  await expect(tile.locator('.hc-mark-on')).toBeVisible();
  await page.screenshot({ path: `test-results/hardcover-mark-on-${project.name}.png` });
  await page.evaluate(() => (location.hash = '#/'));
  await expect(page.locator('.hero').getByRole('img', { name: 'Syncing with Hardcover' })).toBeVisible();
  await page.locator('.hero').screenshot({ path: `test-results/hero-mark-${project.name}.png` });
  await page.evaluate(() => (location.hash = '#/library'));

  await menuOf(page, 'The Lantern Road');
  const row = page.getByRole('button', { name: 'Reading status' });
  await expect(row).toContainText('Syncing with Hardcover');
  await page.screenshot({ path: `test-results/hardcover-mark-menu-${project.name}.png` });
  await row.click();
  await sheet.getByLabel('Send my progress while I read it').uncheck();
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^The Lantern Road,.*, Hardcover syncing is off$/ }).first()).toBeVisible();
  await tile.click();
  const mark = page.getByRole('main').getByRole('img', { name: 'Hardcover syncing is off' });
  await expect(mark).toBeVisible();
  await page.waitForTimeout(1500); // the player has opened
  await expect(mark).toBeInViewport();
  await page.screenshot({ path: `test-results/hardcover-mark-player-${project.name}.png` });
});
