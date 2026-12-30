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
