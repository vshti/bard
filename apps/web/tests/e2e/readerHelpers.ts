/** What the tests of the reader share (plan 4.2). */
import { expect, type Page } from '@playwright/test';

export async function openEbook(page: Page, title: string): Promise<void> {
  await page.evaluate(() => (location.hash = '#/library'));
  await page.getByRole('button', { name: new RegExp(`^${title},`) }).first().click();
  // The first tap on a narrated one asks.
  const line = page.locator('.reader-line').first();
  const read = page.locator('.ask-how').getByRole('button', { name: 'Read' });
  await expect(line.or(read)).toBeVisible();
  if (await read.isVisible()) await read.click();
  await expect(line).toContainText('chapter');
}
/** What is on the page, as text. */
export const pageText = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const seen: string[] = [];
    const pager = document.querySelector('.reader-page foliate-paginator') as unknown as { getContents(): Array<{ doc: Document }> } | null;
    const doc = pager?.getContents()[0]?.doc;
    if (!doc?.body) return '';
    const left = doc.defaultView!.frameElement!.getBoundingClientRect().left;
    const box = document.querySelector('.reader-page')!.getBoundingClientRect();
    const walk = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const range = doc.createRange();
      range.selectNodeContents(node);
      for (const r of range.getClientRects()) {
        const x = left + r.left + 2;
        if (r.width > 1 && x >= box.left && x < box.right) {
          seen.push(node.nodeValue!);
          break;
        }
      }
    }
    return seen.join('|').replace(/\s+/g, ' ');
  });
/** How far, in the line at the bottom. */
export const percent = async (page: Page): Promise<number> => parseInt((await page.locator('.reader-line span').last().textContent())!, 10);


/** The start of the first text on the page, long enough to be no other's. */
export async function firstLine(page: Page): Promise<string> {
  await expect.poll(() => pageText(page)).not.toBe('');
  return (await pageText(page)).slice(0, 40);
}
/** The page the reader says it is on: chapter pages left. */
export const line = (page: Page): Promise<string> => page.locator('.reader-line').first().innerText();

/** What Bard keeps on this device under `key`: the demo's is in memory, and it hands it out for this. */
export const kept = <T>(page: Page, key: string): Promise<T | undefined> =>
  page.evaluate((k) => (window as unknown as { demoStore: { get(k: string): Promise<unknown> } }).demoStore.get(k), key) as Promise<T | undefined>;
/** Where the book is, in characters from its start. */
export const keptUnits = async (page: Page, bookId: string): Promise<number | null> => {
  const record = await kept<{ bookPositionMs: number }>(page, `progress/${bookId}`);
  return record ? record.bookPositionMs / 60 : null;
};
export const reader = (page: Page) => page.getByRole('region', { name: /^Reading/ });
/** Shows the bars, as a tap in the middle does. */
export async function showBars(page: Page): Promise<void> {
  const box = (await page.locator('.reader-page').boundingBox())!;
  if (!(await page.locator('.reader-head').isVisible())) await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator('.reader-head')).toBeVisible();
}
/** Waits until no page moves any more, and gives its text. */
export async function still(page: Page): Promise<string> {
  let before = '';
  await expect.poll(async () => {
    const at = await page.evaluate(() => {
      const pager = document.querySelector('.reader-page foliate-paginator') as unknown as { start: number; size: number; scrolled: boolean };
      return !pager || (!pager.scrolled && Math.abs(pager.start / pager.size - Math.round(pager.start / pager.size)) > 0.01) ? '' : `${pager.start}/${pager.size}`;
    }).catch(() => '');
    const same = at !== '' && at === before;
    before = at;
    return same;
  }, { intervals: [120] }).toBe(true);
  return pageText(page);
}
/** Taps something in the book. Its page is in a closed part of the document, so it goes by where it lies. */
export async function tapInBook(page: Page, selector: string): Promise<void> {
  await still(page);
  const at = await page.evaluate((css) => {
    const pager = document.querySelector('.reader-page foliate-paginator') as unknown as { getContents(): Array<{ doc: Document }> };
    const doc = pager.getContents()[0]!.doc;
    const frame = doc.defaultView!.frameElement!.getBoundingClientRect();
    const box = doc.querySelector(css)!.getClientRects()[0]!;
    return { x: frame.left + box.left + box.width / 2, y: frame.top + box.top + box.height / 2 };
  }, selector);
  await page.mouse.click(at.x, at.y);
}

/** The middle of this word, which is on the page that shows. */
export const wordAt = (page: Page, word: string): Promise<{ x: number; y: number }> =>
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
export async function firstCrossing(page: Page): Promise<void> {
  await openEbook(page, 'Tidewater');
  await showBars(page);
  await page.getByRole('button', { name: 'Contents' }).click();
  await page.getByRole('button', { name: /The First Crossing/ }).click();
  await expect.poll(() => pageText(page)).toContain('Marit untied');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await still(page);
}
export async function hold(page: Page, word: string): Promise<void> {
  await still(page);
  const { x, y } = await wordAt(page, word);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(page.getByRole('dialog', { name: word })).toBeVisible();
  await page.mouse.up();
}
export const marked = (page: Page, as = 'bard-found'): Promise<string> =>
  page.evaluate((name) => {
    const pager = document.querySelector('.reader-page foliate-paginator') as unknown as { getContents(): Array<{ doc: Document }> };
    const view = pager.getContents()[0]!.doc.defaultView as unknown as { CSS: { highlights: Map<string, Set<Range>> } };
    return [...(view.CSS.highlights.get(name) ?? [])].map(String).join();
  }, as);

/** To a part of the book by its name. On a wide window the list stands beside the page; it is put away again, for the page to have its width. */
export async function toPart(page: Page, name: RegExp): Promise<void> {
  await page.getByRole('button', { name: 'Contents', exact: true }).click();
  await page.getByRole('button', { name }).click();
  await closeSide(page);
}

export async function closeSide(page: Page): Promise<void> {
  const close = page.getByRole('button', { name: 'Close side panel' });
  if (await close.isVisible()) await close.click();
}
