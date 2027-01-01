/** An audiobook and an ebook of one book, paired from a book's menu: one book that is read and heard. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo } from './helpers';
import { marked, pageText, reader } from './readerHelpers';

let errors: string[] = [];
test.beforeEach(({ page }) => {
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
});
test.afterEach(() => expect(errors).toEqual([]));

const SHOTS = process.env.PAIR_SHOTS;
const shot = async (page: Page, name: string): Promise<void> => void (SHOTS && (await page.waitForTimeout(700), await page.screenshot({ path: `${SHOTS}/${page.viewportSize()!.width}-${name}.png` })));
/** The tiles of both kinds, the audiobook's first. */
const tiles = (page: Page) => page.locator('.under').getByRole('button', { name: /^The Lantern Road,/ });
async function pairFrom(page: Page, as: string): Promise<void> {
  await tiles(page).first().click({ button: 'right' });
  await page.getByRole('button', { name: as }).click();
}
const both = (page: Page) => page.getByRole('dialog', { name: 'Ebook and audiobook' });

test('paired, they are one book with one place, and two again when they are parted', async ({ page }) => {
  await gotoDemo(page, { scenario: 'paired', hash: '#/library' });
  await expect(tiles(page)).toHaveCount(2);
  await pairFrom(page, 'Pair with an ebook');
  const sheet = page.getByRole('dialog', { name: 'Pair with an ebook' });
  const first = sheet.locator('.series-row').first();
  await expect(first).toContainText('The Lantern Road');
  await expect(first).toContainText('Same title');
  await shot(page, '1-choose');
  await first.click();
  await expect(both(page)).toContainText('are one book now', { timeout: 15_000 });
  await shot(page, '2-ready');
  await both(page).getByRole('button', { name: 'Read', exact: true }).click();
  // Where the audiobook was, in its second chapter.
  await expect(reader(page)).toBeVisible();
  await expect.poll(() => pageText(page)).toContain('at number 19');
  await page.getByRole('button', { name: 'Play narration' }).click();
  await expect.poll(() => marked(page, 'bard-spoken'), { timeout: 10_000 }).toMatch(/^(He put it|They lit|Somebody did|The lamplighter|“Nobody|There was)/);
  await shot(page, '3-heard');
  await page.getByRole('button', { name: 'Pause narration' }).click();
  await page.goBack();
  await expect(tiles(page)).toHaveCount(1);
  await shot(page, '4-library');

  await pairFrom(page, 'Ebook and audiobook');
  await both(page).getByRole('button', { name: 'Make them two books again' }).click();
  await expect(tiles(page)).toHaveCount(2);
});

test('an audiobook that is not written down waits for its text, and the pair can be taken back', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await pairFrom(page, 'Pair with an ebook');
  await page.getByRole('dialog', { name: 'Pair with an ebook' }).getByRole('button', { name: /The Paper Compass/ }).click();
  await expect(both(page)).toContainText('Bard needs the text of the audiobook first');
  await shot(page, '5-waits');
  await both(page).getByRole('button', { name: 'Ask my PC' }).click();
  await expect(page.getByRole('dialog', { name: 'Text of this audiobook' })).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await pairFrom(page, 'Ebook and audiobook');
  await both(page).getByRole('button', { name: "Don't pair them" }).click();
  await expect(page.getByRole('dialog', { name: 'Pair with an ebook' })).toBeVisible();
});

test('a phone writes down the text itself, without a PC, and then the two are one book', async ({ page }) => {
  await gotoDemo(page, { scenario: 'phone-writes', hash: '#/library' });
  await pairFrom(page, 'Pair with an ebook');
  await page.getByRole('dialog', { name: 'Pair with an ebook' }).locator('.series-row').first().click();
  await expect(both(page)).toContainText('This device can write it down itself, without a PC.');
  await shot(page, '6-phone-can');
  await both(page).getByRole('button', { name: 'Write down the text' }).click();
  const text = page.getByRole('dialog', { name: 'Text of this audiobook' });
  await expect(text).toContainText('Bard loads 488.1 MB for it.');
  await shot(page, '7-phone-text');
  // The PC can still be asked, and that can be called off.
  await text.getByRole('button', { name: 'Ask my PC instead' }).click();
  await text.getByRole('button', { name: 'Call it off' }).click();
  await text.getByRole('button', { name: 'Write down the text' }).click();
  await expect(text.getByRole('progressbar')).toBeVisible();
  await shot(page, '8-phone-writes');
  await expect(text).toContainText('This book is written down', { timeout: 15_000 });
  await page.goBack();
  await expect(text).toHaveCount(0);
  await expect(tiles(page)).toHaveCount(1, { timeout: 15_000 });

  await page.evaluate(() => (location.hash = '#/settings'));
  await expect(page.getByLabel('Write down every audiobook')).toHaveCount(0);
  await page.getByRole('button', { name: 'Remove what Bard needs for listening' }).click();
  await expect(page.getByText('Text of audiobooks')).toHaveCount(0);
});
