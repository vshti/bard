/** The pictures of a book in one place, in Contents: those from further on stay covered. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo } from './helpers';
import { keptUnits, openEbook, pageText, showBars, still } from './readerHelpers';

let errors: string[] = [];
test.beforeEach(({ page }) => {
  errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
});
test.afterEach(() => expect(errors).toEqual([]));

const shot = async (page: Page, name: string): Promise<void> => void (process.env.SHOTS && (await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` })));
const list = (page: Page) => page.locator('#contents-part');
const soFar = (page: Page) => list(page).getByRole('list', { name: 'Pictures so far' }).getByRole('button');
const covered = (page: Page) => list(page).getByRole('button', { name: /^Show the picture on page/ });
async function openPictures(page: Page): Promise<void> {
  await showBars(page);
  await page.getByRole('button', { name: 'Contents', exact: true }).click();
  await page.getByRole('tab', { name: 'Pictures' }).click();
}
/** The book's first picture, on the page that shows. */
const isOnPage = (page: Page): Promise<boolean> =>
  page.evaluate(() => {
    const pager = document.querySelector('.reader-page foliate-paginator') as unknown as { getContents(): Array<{ doc: Document }> };
    const doc = pager.getContents()[0]?.doc;
    const box = doc?.querySelector('img')?.getBoundingClientRect();
    if (!doc || !box) return false;
    const x = doc.defaultView!.frameElement!.getBoundingClientRect().left + box.left + box.width / 2;
    const at = document.querySelector('.reader-page')!.getBoundingClientRect();
    return x > at.left && x < at.right;
  });
const drawn = (page: Page) => expect.poll(() => list(page).locator('img').evaluateAll((all) => all.length > 0 && all.every((i) => (i as HTMLImageElement).naturalWidth > 0))).toBe(true);

test('later pictures are covered until one is tapped, or the reader is there', async ({ page }, info) => {
  await gotoDemo(page);
  await openEbook(page, 'The Paper Compass');
  await openPictures(page);
  await expect(covered(page)).toHaveCount(2);
  await expect(list(page).locator('img')).toHaveCount(0);
  await expect(list(page)).not.toContainText('north'); // its name would tell too
  await shot(page, `${info.project.name}-covered`);
  await covered(page).last().click();
  await drawn(page);
  await expect(covered(page)).toHaveCount(1);
  await expect(list(page)).toContainText('The letter from the flour');

  // A look at a later chapter uncovers nothing; a page turned there does.
  const chapters = page.getByRole('tab', { name: 'Chapters' });
  await chapters.click();
  await page.getByRole('button', { name: /^Seven Lamps/ }).click();
  await still(page);
  await openPictures(page);
  await expect(covered(page)).toHaveCount(2);
  await page.keyboard.press('Escape');
  const close = page.getByRole('button', { name: 'Close side panel' });
  if (await close.isVisible()) await close.click();
  await page.locator('.reader-page').focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => keptUnits(page, 'demo-paper-compass')).toBeGreaterThan(0);
  await still(page);
  await openPictures(page);
  await expect(soFar(page)).toHaveCount(1);
  await expect(soFar(page)).toContainText('The map with no north');
  await expect(covered(page)).toHaveCount(1);
  await drawn(page);
  await shot(page, `${info.project.name}-known`);
});

test('a map from before the story: large, pinned, and its page', async ({ page }, info) => {
  await gotoDemo(page);
  await openEbook(page, 'Tidewater');
  await openPictures(page);
  await expect(covered(page)).toHaveCount(0);
  await soFar(page).click();
  const view = page.getByRole('dialog', { name: 'Map of the Sound' });
  await expect(view.locator('img')).toBeVisible();
  await view.getByRole('button', { name: 'Pin', exact: true }).click();
  await expect(view.getByRole('button', { name: 'Pinned' })).toHaveAttribute('aria-pressed', 'true');
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('Tab');
    expect(await view.evaluate((v) => v.contains(document.activeElement))).toBe(true);
  }
  await shot(page, `${info.project.name}-large`);
  await page.keyboard.press('Escape');
  await expect(view).toHaveCount(0);
  await expect(soFar(page)).toHaveCount(1); // the list is still there
  await page.getByRole('tab', { name: 'Chapters' }).click();
  await page.getByRole('button', { name: /^The First Crossing/ }).click();
  await expect.poll(() => pageText(page)).toContain('Marit untied');
  await openPictures(page);
  await soFar(page).click();
  await view.getByRole('button', { name: /^Go to page/ }).click();
  await expect.poll(() => isOnPage(page)).toBe(true); // alone there, on a low window
  await expect(page.getByRole('button', { name: /^Back to/ })).toBeVisible();
  await showBars(page);
  const bookmarks = page.getByRole('button', { name: 'Bookmarks', exact: true });
  await bookmarks.click();
  await expect(page.locator('.reader-mark')).toContainText('Map of the Sound');
  await expect(page.getByRole('button', { name: 'Pin Map of the Sound' })).toHaveAttribute('aria-pressed', 'true');
});
