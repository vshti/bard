/** The text of audiobooks: "Just said", search, Explain and "Where was I?" in the player, and how the Windows app is told to write one down. */
import { expect, test, type Page } from '@playwright/test';
import { saidIn } from '../../src/dev/fakeScribe';
import { makeEpub } from '../../src/dev/makeEpub';
import { gotoDemo, openBook, playerSettled, wakePhone } from './helpers';

let errors: string[] = [];
test.beforeEach(({ page }) => {
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
});
test.afterEach(() => expect(errors).toEqual([]));

async function addKey(page: Page): Promise<void> {
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.getByLabel('Your Gemini key').fill('a-made-up-key-123');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Your Gemini key is on this device')).toBeVisible();
  await page.evaluate(() => (location.hash = '#/library'));
}
const place = (page: Page): Promise<number> =>
  page.evaluate(async () => {
    const path = '/src/ui/stores/app.ts';
    const { getAppContext } = (await import(/* @vite-ignore */ path)) as typeof import('../../src/ui/stores/app');
    return getAppContext()!.controller.exactly().offsetMs;
  });
async function openSaid(page: Page): Promise<void> {
  await openBook(page, 'The Lantern Road');
  await playerSettled(page, 'open');
  await wakePhone(page);
  await page.getByRole('button', { name: 'What did they just say?' }).click();
  await expect(page.locator('.just-said .said').first()).toBeVisible();
}

test('an audiobook says what was just said, finds a line and jumps to it', async ({ page }) => {
  await gotoDemo(page, { scenario: 'spoken' });
  await openSaid(page);
  await expect(page.locator('.just-said [aria-current="true"]')).toHaveCount(1);
  const search = page.getByLabel('Search for a spoken line');
  await search.fill('at number 7');
  const hits = page.locator('.just-said .said');
  await expect(hits).toHaveCount(1);
  await expect(hits.first()).toContainText('at number 7');
  await expect(hits.first()).toContainText('0:24');
  await hits.first().click();
  await expect.poll(() => place(page)).toBeGreaterThan(24_000);
  expect(await place(page)).toBeLessThan(40_000);
  // The way back that every jump has: to the beginning of the scene, where the book went on after five weeks.
  await expect(page.getByRole('button', { name: /^Back to 2:00/ })).toBeVisible();
});

test('a line that was said can be explained', async ({ page }) => {
  await gotoDemo(page, { scenario: 'spoken' });
  await addKey(page);
  await openSaid(page);
  const line = page.locator('.just-said [aria-current="true"]');
  const words = (await line.innerText()).trim();
  await line.click();
  await expect(page.getByRole('button', { name: 'Play from here' })).toBeVisible();
  await page.getByRole('button', { name: 'Explain', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Explain' });
  await expect(sheet).toContainText('This is the demo');
  await expect(sheet.locator('blockquote')).toHaveText(words);
  await expect(page.locator('.just-said')).toHaveCount(0);
  await page.goBack();
  await expect(sheet).toHaveCount(0);
  await expect(page.locator('.player')).toBeVisible();
});

test('after five weeks it offers to tell where the story was', async ({ page }) => {
  await gotoDemo(page, { scenario: 'spoken' });
  await addKey(page);
  await openBook(page, 'The Lantern Road');
  await playerSettled(page, 'open');
  await expect(page.getByText('Last heard 5 weeks ago.')).toBeVisible();
  await page.getByRole('button', { name: 'Where was I?' }).click();
  const sheet = page.getByRole('dialog', { name: 'Where was I?' });
  await expect(sheet).toContainText('This is the demo');
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(page.getByText('Last heard 5 weeks ago.')).toHaveCount(0);
});

test('the Windows app writes a book down, and can delete it again', async ({ page }) => {
  await gotoDemo(page, { scenario: 'spoken' });
  await page.evaluate(() => (location.hash = '#/library'));
  await page.getByRole('button', { name: /^Salt and Starlight,/ }).first().click({ button: 'right' });
  await page.getByRole('button', { name: 'Text of this audiobook' }).click();
  const sheet = page.getByRole('dialog', { name: 'Text of this audiobook' });
  await expect(sheet).toContainText('Bard loads 2.4 GB');
  await sheet.getByRole('button', { name: 'Write down the text' }).click();
  await expect(sheet.getByRole('progressbar')).toBeVisible();
  await expect(sheet).toContainText('This book is written down', { timeout: 15_000 });
  const inDrive = () => page.evaluate((id) => (globalThis as unknown as { __demo: { drive: { appData(name: string): unknown } } }).__demo.drive.appData(`transcripts/${id}.json`) !== null, 'demo-salt');
  await expect.poll(inDrive).toBe(true);
  await sheet.getByRole('button', { name: 'Delete the text' }).click();
  await sheet.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(sheet.getByRole('button', { name: 'Write down the text' })).toBeVisible();
  await expect.poll(inDrive).toBe(false);
});

test('with the ebook the names are spelt right, before or after', async ({ page }) => {
  // The demo hears "Ilse"; her name in the book is another.
  const ebook = (title: string, name: string, lines: string[]) => makeEpub({ title, chapters: [{ path: 'one.xhtml', title: 'One', body: lines.map((l) => `<p>${l.replaceAll('Ilse', name)}</p>`).join('') }] } as never).then((bytes) => ({ name: `${title}.epub`, mimeType: 'application/epub+zip', buffer: Buffer.from(bytes) }));
  const own = await ebook('Salt and Starlight', 'Ilzeth', saidIn(0, 180_000).map((l) => l.text));
  const other = await ebook('Trains', '', Array.from({ length: 90 }, (_, i) => `The train number ${i} to the north was late again, so we waited.`));
  await gotoDemo(page, { scenario: 'spoken' });
  await page.evaluate(() => (location.hash = '#/library'));
  await page.getByRole('button', { name: /^Salt and Starlight,/ }).first().click({ button: 'right' });
  await page.getByRole('button', { name: 'Text of this audiobook' }).click();
  const sheet = page.getByRole('dialog', { name: 'Text of this audiobook' });
  await expect(sheet.getByRole('button', { name: 'Add the ebook' })).toBeVisible();
  await expect(sheet).toContainText('It isn’t put into Google Drive.');
  await sheet.getByLabel('Ebook of this audiobook').setInputFiles(own);
  await expect(sheet).toContainText('from “Salt and Starlight.epub”');
  await sheet.getByRole('button', { name: 'Remove', exact: true }).click();
  await sheet.getByRole('button', { name: 'Write down the text' }).click();
  await expect(sheet).toContainText('This book is written down', { timeout: 15_000 });
  await sheet.getByLabel('Ebook of this audiobook').setInputFiles(other);
  await expect(sheet.getByRole('alert')).toContainText('another book');
  await sheet.getByLabel('Ebook of this audiobook').setInputFiles(own);
  await expect(sheet).toContainText('Done: names and spelling now come from the ebook.');
  const inDrive = () => page.evaluate(() => JSON.stringify((globalThis as unknown as { __demo: { drive: { appData(name: string): unknown } } }).__demo.drive.appData('transcripts/demo-salt.json')));
  await expect.poll(inDrive).toContain('Ilzeth');
  expect(await inDrive()).not.toContain('Ilse');
});

test('every audiobook, from the settings', async ({ page }) => {
  await gotoDemo(page, { scenario: 'spoken' });
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.getByLabel('Write down every audiobook').check();
  await expect(page.locator('.set-dict').filter({ hasText: /% *$|%, about|% *\./ }).first()).toBeVisible();
  await page.getByLabel('Write down every audiobook').uncheck();
  const remove = page.getByRole('button', { name: 'Remove: On the graphics card' });
  await expect(remove).toBeVisible();
  await page.getByRole('radio', { name: 'On the processor, with Parakeet' }).check();
  await expect(page.locator('#spoken-note')).toContainText('Bard loads 488.1 MB more');
  await remove.click();
  await expect(remove).toHaveCount(0);
});

test('elsewhere nothing of it is offered', async ({ page }) => {
  await gotoDemo(page);
  await page.evaluate(() => (location.hash = '#/settings'));
  await expect(page.getByRole('heading', { name: 'Listening' })).toBeVisible();
  await expect(page.getByLabel('Write down every audiobook')).toHaveCount(0);
});

test('"Just said" shows what was said; on a touch screen no keyboard comes over it', async ({ page }) => {
  await gotoDemo(page, { scenario: 'spoken' });
  await openBook(page, 'The Lantern Road');
  await wakePhone(page);
  await page.getByRole('button', { name: 'What did they just say?' }).click();
  const field = page.getByRole('searchbox', { name: 'Search for a spoken line' });
  await expect(field).toBeVisible();
  await page.waitForTimeout(300);
  const isTouch = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
  if (isTouch) await expect(field).not.toBeFocused();
  else await expect(field).toBeFocused();
});
