/** Plan 4.3.1: the look in small steps, themes, fonts of the reader's own, the lines around the text, taps. */
import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { gotoDemo } from './helpers';
import { kept, openEbook, pageText, showBars, still } from './readerHelpers';

let errors: string[] = [];
test.beforeEach(({ page }) => {
  errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
});
test.afterEach(() => expect(errors).toEqual([]));

async function openLook(page: Page, tab: string): Promise<Locator> {
  await showBars(page);
  await page.getByRole('button', { name: 'How the page looks' }).click();
  const sheet = page.getByRole('dialog', { name: 'How the page looks' });
  await sheet.getByRole('tab', { name: tab }).click();
  return sheet;
}
const shut = async (page: Page): Promise<void> => {
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
};
/** A computed style of the first paragraph. */
const styled = (page: Page, name: string): Promise<string> =>
  page.evaluate((n) => {
    const pager = document.querySelector('.reader-page foliate-paginator') as unknown as { getContents(): Array<{ doc: Document }> };
    const p = [...pager.getContents()[0]!.doc.querySelectorAll('p')].find((el) => el.textContent!.length > 80)!;
    return getComputedStyle(p).getPropertyValue(n);
  }, name);
const back = (page: Page): Promise<string> => page.locator('.reader').evaluate((el) => getComputedStyle(el).backgroundColor);

test('steps, typed numbers, a held button, and back to the start', async ({ page }) => {
  await gotoDemo(page);
  await openEbook(page, 'The Paper Compass');
  await still(page);
  const sheet = await openLook(page, 'Layout');
  await sheet.getByRole('button', { name: 'Line spacing: more' }).click();
  await expect.poll(async () => parseFloat(await styled(page, 'line-height'))).toBeCloseTo(18 * 1.65, 1);
  const words = sheet.getByRole('spinbutton', { name: 'Word spacing' });
  await words.fill('3');
  await words.press('Enter');
  await expect.poll(() => styled(page, 'word-spacing')).toBe('3px');
  await words.fill('900');
  await words.press('Enter');
  await expect(words).toHaveValue('8');
  await words.fill('no');
  await words.press('Enter');
  await expect(words).toHaveValue('8');
  const top = sheet.getByRole('spinbutton', { name: 'Top', exact: true });
  const more = sheet.getByRole('button', { name: 'Top: more' });
  await more.click({ delay: 900 });
  const value = Number(await top.inputValue());
  expect(value).toBeGreaterThan(76);
  await page.waitForTimeout(300);
  await expect(top).toHaveValue(String(value));
  await more.click();
  await expect(top).toHaveValue(String(value + 4));
  await sheet.getByRole('button', { name: "First line: Book's" }).click();
  await expect.poll(() => styled(page, 'text-indent')).toBe('27px');
  await sheet.getByRole('button', { name: /^Reset/ }).click();
  await expect(top).toHaveValue('64');
  await expect.poll(() => styled(page, 'word-spacing')).toBe('0px');
});

test('follows the device, and a theme of the reader, tried out on the page', async ({ page }, info) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await gotoDemo(page);
  await openEbook(page, 'Tidewater');
  await still(page);
  const sheet = await openLook(page, 'Colours');
  await sheet.getByRole('button', { name: 'Grass' }).click();
  await expect.poll(() => back(page)).toBe('rgb(51, 54, 39)');
  await sheet.getByRole('button', { name: 'As device' }).click();
  await expect.poll(() => back(page)).toBe('rgb(215, 219, 189)');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => back(page)).toBe('rgb(51, 54, 39)');

  await sheet.getByRole('button', { name: 'Your own' }).click();
  await sheet.getByLabel('Dark: Page').fill('#102030');
  await expect.poll(() => back(page)).toBe('rgb(16, 32, 48)');
  await page.screenshot({ path: info.outputPath('editor.png') });
  await sheet.getByRole('button', { name: 'Cancel' }).click();
  await expect.poll(() => back(page)).toBe('rgb(51, 54, 39)');
  await expect(sheet.getByRole('button', { name: 'Your own' })).toHaveCount(1);

  await sheet.getByRole('button', { name: 'Your own' }).click();
  await sheet.getByLabel('Name of the theme').fill('Deep sea');
  await sheet.getByLabel('Dark: Page').fill('#102030');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet.getByRole('button', { name: 'Deep sea', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await shut(page);
  await page.keyboard.press('Escape');
  await expect(page.locator('.reader')).toHaveCount(0);
  await openEbook(page, 'Tidewater');
  await still(page);
  await expect.poll(() => back(page)).toBe('rgb(16, 32, 48)');
  await (await openLook(page, 'Colours')).getByRole('button', { name: 'Change “Deep sea”' }).click();
  await sheet.getByRole('button', { name: 'Delete' }).click();
  await expect.poll(() => back(page)).toBe('rgb(11, 11, 13)');
});

test("Bookerly comes from the reader's own files, and is there when the book opens again", async ({ page }) => {
  await gotoDemo(page);
  await openEbook(page, 'The Paper Compass');
  await still(page);
  const sheet = await openLook(page, 'Font');
  await sheet.getByRole('button', { name: 'Bookerly' }).click();
  await expect(sheet.getByText('Bookerly belongs to Amazon')).toBeVisible();
  const buffer = readFileSync(new URL('../../public/fonts/bitter-latin-wght-normal.woff2', import.meta.url));
  await sheet.getByLabel('Font files').setInputFiles([
    { name: 'Bookerly-Regular.woff2', mimeType: 'font/woff2', buffer },
    { name: 'letter.ttf', mimeType: 'font/ttf', buffer: Buffer.from('not a font at all, only some words that go on for a while') },
  ]);
  await expect(sheet.getByRole('button', { name: 'Bookerly', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(sheet.getByText(/letter\.ttf: this isn't a font file/)).toBeVisible();
  const drawn = (): Promise<boolean> =>
    page.evaluate(() => {
      const pager = document.querySelector('.reader-page foliate-paginator') as unknown as { getContents(): Array<{ doc: Document }> };
      return [...pager.getContents()[0]!.doc.fonts].some((f) => f.family.includes('Bard Own') && f.status === 'loaded');
    });
  await expect.poll(drawn).toBe(true);
  await shut(page);
  await page.keyboard.press('Escape');
  await expect(page.locator('.reader')).toHaveCount(0);
  await openEbook(page, 'The Paper Compass');
  await still(page);
  await expect.poll(drawn).toBe(true);
  await (await openLook(page, 'Font')).getByRole('button', { name: 'Remove Bookerly' }).click();
  await expect.poll(() => styled(page, 'font-family')).not.toContain('Bard Own');
});

test('the lines around the text, and what a tap does', async ({ page }, info) => {
  await gotoDemo(page);
  await openEbook(page, 'The Paper Compass');
  await still(page);
  let sheet = await openLook(page, 'Page');
  await sheet.getByLabel('Title and chapter above').check();
  await sheet.getByRole('group', { name: 'Progress' }).getByRole('button', { name: 'Page' }).click();
  await sheet.getByLabel('Time left in chapter').check();
  await sheet.getByRole('button', { name: '24 h' }).click();
  await sheet.getByLabel('Progress bar').check();
  await sheet.getByLabel('Both sides go forward').check();
  await shut(page);
  const first = await still(page);
  const { width, height } = page.viewportSize()!;
  await page.mouse.click(width / 2, height / 2);
  await expect(page.locator('.reader-head')).toHaveCount(0);
  await page.waitForTimeout(450); // right after a sheet, taps don't turn
  await page.mouse.click(10, height / 2);
  await expect.poll(() => pageText(page)).not.toBe(first);
  await still(page);
  await expect(page.locator('.reader-line.head')).toContainText('The Paper Compass');
  const foot = page.locator('.reader-line.resting').last();
  await expect(foot).toContainText(/min left/);
  await expect(foot).toContainText(/\d\d:\d\d · Page \d+ of \d+/);
  await expect(foot.getByRole('progressbar')).toBeVisible();
  await page.screenshot({ path: info.outputPath('lines.png') });
  // Neither line is over the text.
  const clear = await page.evaluate(() => {
    const frame = document.querySelector('.reader-page foliate-paginator')!.getBoundingClientRect();
    const [head, line] = [...document.querySelectorAll('.reader-line.resting')].map((l) => l.getBoundingClientRect());
    return { above: frame.top - head!.bottom, below: line!.top - frame.bottom };
  });
  expect(clear.above).toBeGreaterThanOrEqual(0);
  expect(clear.below).toBeGreaterThanOrEqual(0);

  sheet = await openLook(page, 'Page');
  await sheet.getByLabel('Tap the sides to turn').uncheck();
  await shut(page);
  const now = await still(page);
  if (await page.locator('.reader-head').count()) await page.mouse.click(width / 2, height / 2);
  await expect(page.locator('.reader-head')).toHaveCount(0);
  await page.mouse.click(width - 10, height / 2);
  await expect(page.locator('.reader-head')).toHaveCount(1);
  expect(await pageText(page)).toBe(now);
  expect(await kept(page, 'reading-look')).toMatchObject({ v: 2, tapTurns: false, clock: '24', progress: 'page' });
});

test('no setting moves the place or hides text, margins of 0 included', async ({ page }, info) => {
  await gotoDemo(page);
  await openEbook(page, 'The Paper Compass');
  await still(page);
  for (let i = 0; i < 3; i += 1) {
    await page.keyboard.press('ArrowRight');
    await still(page);
  }
  const place = await expect.poll(() => kept(page, 'progress/demo-paper-compass')).toBeTruthy().then(() => kept(page, 'progress/demo-paper-compass'));
  const sheet = await openLook(page, 'Layout');
  for (const name of ['Top', 'Bottom', 'Left', 'Right']) {
    const box = sheet.getByRole('spinbutton', { name, exact: true });
    await box.fill('0');
    await box.press('Enter');
  }
  for (const name of ['Line spacing', 'Paragraph gap', 'First line', 'Word spacing', 'Letter spacing']) await sheet.getByRole('button', { name: `${name}: more` }).click();
  await sheet.getByRole('tab', { name: 'Font' }).click();
  await sheet.getByRole('button', { name: 'Weight: more' }).click();
  await sheet.getByRole('button', { name: 'Vollkorn' }).click();
  await sheet.getByRole('tab', { name: 'Colours' }).click();
  await sheet.getByRole('button', { name: 'Nord' }).click();
  await still(page);
  await shut(page);
  if (await page.locator('.reader-head').count()) await page.mouse.click(page.viewportSize()!.width / 2, page.viewportSize()!.height / 2);
  await still(page);
  await page.waitForTimeout(500);
  expect(await kept(page, 'progress/demo-paper-compass')).toEqual(place);
  await page.screenshot({ path: info.outputPath('zero.png') });
  // The text ends above the line at the bottom, and no word of the next page counts as here.
  const seen = await page.evaluate(() => {
    const pager = document.querySelector('.reader-page foliate-paginator')!;
    return { bottom: pager.getBoundingClientRect().bottom, line: document.querySelector('.reader-line.resting')!.getBoundingClientRect().top };
  });
  expect(seen.bottom).toBeLessThanOrEqual(seen.line);
});

test('Back in the theme editor keeps nothing of it', async ({ page }) => {
  await gotoDemo(page);
  await openEbook(page, 'Tidewater');
  await still(page);
  const sheet = await openLook(page, 'Colours');
  await sheet.getByRole('button', { name: 'Your own' }).click();
  await expect(sheet.getByRole('group', { name: 'Your theme' })).toBeFocused();
  for (const part of ['Page', 'Text']) await sheet.getByLabel(`Dark: ${part}`).fill('#102030');
  await expect(sheet.getByText('hard to read')).toBeVisible();
  await page.goBack();
  await expect(sheet).toHaveCount(0);
  await expect.poll(() => back(page)).toBe('rgb(11, 11, 13)');
  expect(await kept(page, 'reading-themes')).toBeFalsy();
  await openLook(page, 'Colours');
  await expect(sheet.getByRole('button', { name: 'Bard', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(sheet.getByRole('button', { name: 'No name' })).toHaveCount(0);
});

for (const [width, height] of [[320, 568], [844, 390]] as const) {
  test(`every row of the sheet fits at ${width} × ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await gotoDemo(page);
    await openEbook(page, 'Tidewater');
    await still(page);
    const sheet = await openLook(page, 'Font');
    for (const tab of ['Font', 'Layout', 'Colours', 'Page']) {
      await sheet.getByRole('tab', { name: tab }).click();
      const cut = await sheet.evaluate((el) =>
        [...el.querySelectorAll('.look-row, .look-steps, .look-group, .look-chips, .look-themes')].filter((r) => r.scrollWidth > r.clientWidth + 1).map((r) => r.textContent!.trim()),
      );
      expect(cut, tab).toEqual([]);
    }
  });
}
