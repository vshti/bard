/** Plan 4.4: a held word, its meaning and picture, Listen from here, own dictionaries, footnotes. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo } from './helpers';
import { line, openEbook, pageText, showBars, still, tapInBook } from './readerHelpers';

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
let asked: string[] = [];
/** Wikimedia, as the tests know it: only "ferry" and "bell" are words. */
async function wikimedia(page: Page): Promise<void> {
  asked = [];
  const headers = { 'access-control-allow-origin': '*' };
  await page.route(/https:\/\/(?:\w+\.wiktionary|\w+\.wikipedia|(?:thumb|upload)\.wikimedia)\.org\//, async (route) => {
    const url = new URL(route.request().url());
    asked.push(url.href);
    if (url.host.endsWith('.wikimedia.org')) return route.fulfill({ body: PIXEL, contentType: 'image/png', headers });
    const word = decodeURIComponent(url.pathname.split('/').at(-1)!).toLowerCase();
    if (url.host === 'en.wiktionary.org' && ['ferry', 'bell'].includes(word))
      return route.fulfill({ headers, json: { en: [{ partOfSpeech: 'Noun', language: 'English', definitions: [{ definition: `A <b>${word}</b>, as Wiktionary says.` }] }] } });
    if (url.host.endsWith('wikipedia.org')) {
      const title = url.searchParams.get('titles') ?? 'x';
      return route.fulfill({ headers, json: { query: { pages: [{ title, description: 'Boat that carries people', extract: 'A ferry is a boat that carries people, and sometimes cars, over water.', thumbnail: { source: 'https://thumb.wikimedia.org/a.png', width: 1, height: 1 }, original: { source: 'https://upload.wikimedia.org/a.png', width: 1, height: 1 } }] } } });
    }
    return route.fulfill({ status: 404, headers, json: {} });
  });
}
let errors: string[] = [];
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('console', (m) => m.type() === 'error' && !/404/.test(m.text()) && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
  await wikimedia(page);
  await gotoDemo(page);
});
test.afterEach(() => expect(errors).toEqual([]));

/** The middle of this word, which is on the page that shows. */
const wordAt = (page: Page, word: string): Promise<{ x: number; y: number }> =>
  page.evaluate((w) => {
    const pager = document.querySelector('.reader-page foliate-paginator') as unknown as { getContents(): Array<{ doc: Document }> };
    const doc = pager.getContents()[0]!.doc;
    const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
    const box = document.querySelector('.reader-page')!.getBoundingClientRect();
    const walk = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      for (const m of node.nodeValue!.matchAll(new RegExp(`\\b${w}\\b`, 'g'))) {
        const range = doc.createRange();
        range.setStart(node, m.index);
        range.setEnd(node, m.index + w.length);
        const r = range.getBoundingClientRect();
        const at = { x: frame.left + r.left + r.width / 2, y: frame.top + r.top + r.height / 2 };
        if (at.x > box.left && at.x < box.right && r.width) return at;
      }
    }
    throw new Error(`${w} is not on the page`);
  }, word);
/** The demo's narrated book has a ferry, a bell and a note at the start of its first chapter. */
async function firstCrossing(page: Page): Promise<void> {
  await openEbook(page, 'Tidewater');
  await showBars(page);
  await page.getByRole('button', { name: 'Contents' }).click();
  await page.getByRole('button', { name: /The First Crossing/ }).click();
  await expect.poll(() => pageText(page)).toContain('Marit untied');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await still(page);
}
async function hold(page: Page, word: string): Promise<void> {
  await still(page);
  const { x, y } = await wordAt(page, word);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(page.getByRole('dialog', { name: word })).toBeVisible();
  await page.mouse.up();
}
const marked = (page: Page, as = 'bard-found'): Promise<string> =>
  page.evaluate((name) => {
    const pager = document.querySelector('.reader-page foliate-paginator') as unknown as { getContents(): Array<{ doc: Document }> };
    const view = pager.getContents()[0]!.doc.defaultView as unknown as { CSS: { highlights: Map<string, Set<Range>> } };
    return [...(view.CSS.highlights.get(name) ?? [])].map(String).join();
  }, as);

test('a held word: its meaning, its picture, and the page stays', async ({ page }) => {
  await firstCrossing(page);
  const before = await pageText(page);
  await hold(page, 'ferry');
  const sheet = page.getByRole('dialog', { name: 'ferry' });
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText('A ferry, as Wiktionary says.');
  await expect(sheet).toContainText('A ferry is a boat');
  await expect(sheet.getByRole('link', { name: 'Search Google' })).toHaveAttribute('href', 'https://www.google.com/search?q=ferry');
  expect(await marked(page)).toBe('ferry');
  expect(asked.every((url) => /ferry|a\.png/i.test(url))).toBe(true);

  await sheet.getByRole('button', { name: /^Picture:/ }).click();
  await expect(page.locator('.reader-picture')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  expect(await marked(page)).toBe('');
  expect(await pageText(page)).toBe(before);

  // Back closes it too, and leaves the book open.
  await hold(page, 'bell');
  await expect(page.getByRole('dialog', { name: 'bell' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.reader')).toBeVisible();
});

test('by touch: the finger that lifts turns no page, and a short tap still does', async ({ page, browserName }, info) => {
  test.skip(info.project.name !== 'phone' || browserName !== 'chromium');
  await firstCrossing(page);
  const before = await pageText(page);
  const touch = await page.context().newCDPSession(page);
  const at = await wordAt(page, 'ferry');
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
  await expect(page.getByRole('dialog', { name: 'ferry' })).toBeVisible();
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: at.x - 90, y: at.y }] });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(500);
  await expect(page.getByRole('dialog', { name: 'ferry' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await pageText(page)).toBe(before);
  await page.waitForTimeout(450);
  const { width, height } = page.viewportSize()!;
  await page.touchscreen.tap(width - 10, height / 2);
  await expect.poll(() => pageText(page)).not.toBe(before);
});

test('a slow swipe that begins on a word turns the page, and looks nothing up', async ({ page, browserName }, info) => {
  test.skip(info.project.name !== 'phone' || browserName !== 'chromium');
  await firstCrossing(page);
  const before = await pageText(page);
  const touch = await page.context().newCDPSession(page);
  const { x: from, y } = await wordAt(page, 'ferry');
  const step = from > 200 ? -4 : 4; // to the side with more room; the first page of a chapter also has one before it
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: from, y }] });
  for (let i = 1; i <= 45; i++) {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from + i * step, y }] });
    await page.waitForTimeout(15);
  }
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(() => pageText(page)).not.toBe(before);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await still(page);
  // The whole page, not two halves.
  expect(await page.evaluate(() => {
    const pager = document.querySelector('.reader-page foliate-paginator') as unknown as { start: number; size: number };
    return Math.abs(pager.start / pager.size - Math.round(pager.start / pager.size)) < 0.01;
  })).toBe(true);
});

test('a word that is typed, by the keyboard alone', async ({ page }) => {
  await openEbook(page, 'The Paper Compass');
  await showBars(page);
  await page.getByRole('button', { name: 'Search' }).click();
  await page.getByRole('searchbox').fill('bell');
  await page.getByRole('button', { name: 'Look up “bell”' }).press('Enter');
  await expect(page.getByRole('dialog', { name: 'bell' })).toContainText('A bell, as Wiktionary says.');
  // Only in a book that speaks, and for a word of its page.
  await expect(page.getByRole('button', { name: 'Listen from here' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.reader')).toBeVisible();
});

test('Listen from here starts at the held word', async ({ page }) => {
  await firstCrossing(page);
  // The second sentence that is spoken on this page.
  const word = await page.evaluate(() => {
    const pager = document.querySelector('.reader-page foliate-paginator') as unknown as { getContents(): Array<{ doc: Document }> };
    const said = [...pager.getContents()[0]!.doc.querySelectorAll('p:not(.first) span')][1]!;
    said.id = 'wanted';
    const text = said.firstChild!;
    const range = said.ownerDocument.createRange();
    const [w] = /\p{L}{4,}/u.exec(text.nodeValue!)!;
    range.setStart(text, text.nodeValue!.indexOf(w));
    range.setEnd(text, text.nodeValue!.indexOf(w) + w.length);
    const r = range.getBoundingClientRect();
    const frame = said.ownerDocument.defaultView!.frameElement!.getBoundingClientRect();
    return { w, x: frame.left + r.left + r.width / 2, y: frame.top + r.top + r.height / 2, sentence: said.textContent! };
  });
  await page.mouse.move(word.x, word.y);
  await page.mouse.down();
  await page.getByRole('dialog', { name: word.w }).getByRole('button', { name: 'Listen from here' }).waitFor();
  await page.mouse.up();
  await page.getByRole('button', { name: 'Listen from here' }).click();
  await expect.poll(() => marked(page, 'bard-spoken')).toBe(word.sentence);
  await showBars(page);
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
});

test('an own dictionary from Drive answers when online is off', async ({ page }) => {
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.getByRole('checkbox', { name: 'Look words up online' }).uncheck();
  await page.getByRole('button', { name: 'Find in Drive' }).click();
  await page.getByRole('button', { name: 'Keep harbour on this device' }).click();
  await expect(page.getByRole('button', { name: 'Remove Harbour words' })).toBeVisible();
  await firstCrossing(page);
  await hold(page, 'ferry');
  const sheet = page.getByRole('dialog', { name: 'ferry' });
  await expect(sheet).toContainText('A boat that carries people and goods across water');
  await expect(sheet.getByRole('heading', { name: 'Harbour words' })).toBeVisible();
  expect(asked).toEqual([]);
});

test('a footnote lies over the page; its place is one tap away, and so is the way back', async ({ page }) => {
  await firstCrossing(page);
  const before = await line(page);
  await tapInBook(page, 'sup');
  const sheet = page.getByRole('dialog', { name: 'Note 1' });
  await expect(sheet).toContainText('The bell of Saint Oda');
  await expect(sheet).not.toContainText('Back');
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  expect(await line(page)).toBe(before);
  await tapInBook(page, 'sup');
  await sheet.getByRole('button', { name: 'Go to the note' }).click();
  await expect.poll(() => pageText(page)).toContain('Notes');
  await showBars(page);
  await expect(page.locator('.reader-back')).toBeVisible();
});

test('a name: where it came up before, up to here, and Wikipedia is not asked until told to', async ({ page }) => {
  await firstCrossing(page);
  // Reading on, past the start of the next chapter.
  await showBars(page);
  await page.getByRole('button', { name: 'Contents' }).click();
  await page.getByRole('button', { name: /^Fog/ }).click();
  await expect.poll(() => pageText(page)).toContain('Marit untied');
  await page.keyboard.press('PageDown');
  await still(page);
  await page.keyboard.press('PageUp');
  await expect.poll(() => pageText(page)).toContain('Marit untied');
  await hold(page, 'Marit');
  const sheet = page.getByRole('dialog', { name: 'Marit' });
  await expect(sheet.getByRole('status')).toHaveText('3 places up to here');
  await expect(sheet.locator('.word-mention')).toHaveText([/^Marit Reed: Keeps the ferry/, /^Wren: Marit’s sister/, /^Marit untied the ferry/]);
  await expect(sheet.getByRole('heading', { level: 3 })).toHaveText(['People of Tidewater', 'The First Crossing']);
  expect(asked).toEqual([]);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/who-${page.viewportSize()!.width}.png` });
  await sheet.getByRole('tab', { name: 'Dictionary' }).click();
  await expect.poll(() => asked.length).toBeGreaterThan(0);
  await sheet.getByRole('tab', { name: 'In this book' }).click();
  await sheet.locator('.word-mention').first().click();
  await expect.poll(() => pageText(page)).toContain('Marit Reed');
  expect(await marked(page)).toBe('Marit');
  await showBars(page);
  await expect(page.getByRole('button', { name: /^Back to page/ })).toBeVisible();
});
