/** Plan 4.2 Tasks 4 and 5: a book of the demo, read in a real browser, on a phone and a computer. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo } from './helpers';
import { kept, openEbook, pageText, percent, showBars, still } from './readerHelpers';

let errors: string[] = [];
test.beforeEach(({ page }) => {
  errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
});
test.afterEach(() => expect(errors).toEqual([]));

test('opens, turns by tap and key, and is there again', async ({ page }) => {
  await gotoDemo(page);
  await openEbook(page, 'The Paper Compass');
  await expect.poll(() => pageText(page)).toContain('The Harbour Clock');
  const { width, height } = page.viewportSize()!;
  await page.mouse.click(width - 20, height / 2);
  await expect(page.locator('.reader-head')).toHaveCount(0);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => percent(page)).toBeGreaterThan(0);
  const before = await still(page);
  await page.keyboard.press('PageDown');
  await expect.poll(() => pageText(page)).not.toBe(before);
  await page.mouse.click(10, height / 2);
  await expect.poll(() => pageText(page)).toBe(before);
  await showBars(page);
  await page.getByRole('button', { name: 'Close book' }).click();
  await expect(page.locator('.reader')).toHaveCount(0);
  await expect(page).toHaveURL(/#\/library$/);
  await openEbook(page, 'The Paper Compass');
  await expect.poll(() => pageText(page)).toBe(before);
});

test('opened by its address, it closes to Home', async ({ page }) => {
  await gotoDemo(page, { hash: '#/read/demo-paper-compass' });
  await expect.poll(() => pageText(page)).toContain('The Harbour Clock');
  await page.keyboard.press('Escape');
  await expect(page.locator('.reader')).toHaveCount(0);
  await expect(page).toHaveURL(/#\/$/);
});

test('every page of two chapters, on and back; quick taps all count', async ({ page }) => {
  await gotoDemo(page);
  await openEbook(page, 'The Paper Compass');
  const seen = [await still(page)];
  while (!seen.at(-1)!.includes('A Map with No North')) {
    expect(seen.length).toBeLessThan(20);
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => pageText(page)).not.toBe(seen.at(-1));
    seen.push(await still(page));
  }
  for (const text of seen.slice(0, -1).reverse()) {
    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => still(page)).toBe(text);
  }
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(60);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => still(page)).toBe(seen[2]);
});

test('the last page is all of the book', async ({ page }) => {
  await gotoDemo(page);
  await openEbook(page, 'The Paper Compass');
  await page.getByRole('button', { name: 'Contents' }).click();
  await page.getByRole('button', { name: /Homeward/ }).click();
  await expect.poll(() => pageText(page)).toContain('[12.1]');
  await still(page);
  for (let i = 0; i < 20 && (await percent(page)) < 100; i += 1) {
    await page.keyboard.press('ArrowRight');
    await still(page);
  }
  expect(await percent(page)).toBe(100);
  await expect(page.locator('.reader-line').first()).toContainText('Last page of chapter');
});

test('the same words stay on the page while the window changes', async ({ page }) => {
  await gotoDemo(page);
  await openEbook(page, 'The Paper Compass');
  for (let i = 0; i < 3; i += 1) {
    await page.keyboard.press('ArrowRight');
    await still(page);
  }
  const words = await firstWords(page);
  const start = page.viewportSize()!;
  for (const size of [{ width: 390, height: 700 }, { width: 1280, height: 800 }, { width: 844, height: 390 }, { width: 1280, height: 800 }, start]) {
    await page.setViewportSize(size);
    await still(page);
    await expect.poll(() => firstWords(page, true)).toContain(words);
  }
  await expect.poll(() => firstWords(page)).toBe(words);
});

/** The first words whole on the page; `all`: every word on it. */
async function firstWords(page: Page, all = false): Promise<string> {
  return page.evaluate((everything) => {
    const pager = document.querySelector('.reader-page foliate-paginator') as unknown as { getContents(): Array<{ doc: Document }> };
    const doc = pager.getContents()[0]!.doc;
    const { left } = doc.defaultView!.frameElement!.getBoundingClientRect();
    const box = document.querySelector('.reader-page')!.getBoundingClientRect();
    const walk = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    const words: string[] = [];
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      for (const m of node.nodeValue!.matchAll(/\S+/g)) {
        const range = doc.createRange();
        range.setStart(node, m.index);
        range.setEnd(node, m.index + m[0].length);
        const r = range.getBoundingClientRect();
        if (left + r.left >= box.left && left + r.right <= box.right && r.width) words.push(m[0]);
        if (!everything && words.length === 6) return words.join(' ');
      }
    }
    return words.join(' ');
  }, all);
}

test('the look: colours of the page win, sizes keep the place, a choice stays', async ({ page }, info) => {
  await gotoDemo(page);
  await openEbook(page, 'Tidewater');
  await page.getByRole('button', { name: 'Contents' }).click();
  await page.getByRole('button', { name: /The First Crossing/ }).click();
  await expect.poll(() => pageText(page)).toContain('Marit untied');
  await page.keyboard.press('ArrowRight');
  await still(page);
  const words = await firstWords(page);
  await showBars(page);
  await page.getByRole('button', { name: 'How the page looks' }).click();
  const sheet = page.getByRole('dialog', { name: 'How the page looks' });
  await sheet.getByRole('tab', { name: 'Colours' }).click();
  const themes = await sheet.getByRole('group', { name: 'Theme' }).getByRole('button').allTextContents();
  expect(themes.length).toBe(13);
  for (const mode of ['Light', 'Dark']) {
    await sheet.getByRole('button', { name: mode, exact: true }).click();
    for (const name of themes.slice(0, -1).map((t) => t.replace(/^Aa\s*/, ''))) {
      await sheet.getByRole('button', { name, exact: true }).click();
      await expect.poll(() => contrast(page), `${name} ${mode}`).toBeGreaterThanOrEqual(4.5);
      if (name === 'Sepia' || name === 'Nord') await page.screenshot({ path: info.outputPath(`${name}-${mode}.png`) });
    }
  }
  await sheet.getByRole('tab', { name: 'Font' }).click();
  for (let i = 0; i < 6; i += 1) await sheet.getByRole('button', { name: 'Larger' }).click();
  for (let i = 0; i < 9; i += 1) await sheet.getByRole('button', { name: 'Smaller' }).click();
  for (let i = 0; i < 3; i += 1) await sheet.getByRole('button', { name: 'Larger' }).click();
  await expect.poll(() => firstWords(page)).toBe(words);

  const fonts: string[] = [];
  page.on('request', (r) => r.url().includes('/fonts/') && fonts.push(r.url().split('/').at(-1)!));
  await sheet.getByRole('button', { name: 'Atkinson' }).click();
  await expect.poll(() => fonts.length).toBeGreaterThan(0);
  expect(new Set(fonts).size).toBe(fonts.length);
  await expect.poll(() => firstWords(page, true)).toContain(words);
  await sheet.getByRole('tab', { name: 'Page' }).click();
  await sheet.getByRole('button', { name: 'Scrolling' }).click();
  await still(page);
  await expect.poll(() => firstWords(page, true)).toContain(words);
  await page.screenshot({ path: info.outputPath('scrolling.png') });
  await sheet.getByRole('button', { name: 'Pages', exact: true }).click();
  await sheet.getByRole('tab', { name: 'Colours' }).click();
  await sheet.getByRole('button', { name: 'Light', exact: true }).click();
  await sheet.getByRole('button', { name: 'Sepia' }).click();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('.reader')).toHaveCount(0);
  await openEbook(page, 'Tidewater');
  await still(page);
  await expect.poll(() => firstWords(page, true)).toContain(words);
  expect(await page.locator('.reader').evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe('rgb(11, 11, 13)');
  expect(await kept(page, 'reading-look')).toMatchObject({ v: 2, theme: 'sepia', mode: 'light', font: 'atkinson', flow: 'pages' });
});

/** Of the first paragraph on what is behind it. */
const contrast = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const pager = document.querySelector('.reader-page foliate-paginator') as unknown as { getContents(): Array<{ doc: Document }> };
    const doc = pager.getContents()[0]!.doc;
    const light = (c: string): number => {
      const [r, g, b] = c.match(/[\d.]+/g)!.slice(0, 3).map((v) => +v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const p = doc.querySelector('p')!;
    const back = getComputedStyle(document.querySelector('.reader')!).backgroundColor;
    const [a, b] = [light(getComputedStyle(p).color), light(back)].sort((x, y) => y - x);
    return (a! + 0.05) / (b! + 0.05);
  });

test('scrolling: a wheel moves, resting counts, past the end comes the next chapter', async ({ page }) => {
  await gotoDemo(page);
  await openEbook(page, 'The Paper Compass');
  await page.getByRole('button', { name: 'How the page looks' }).click();
  await page.getByRole('dialog').getByRole('tab', { name: 'Page' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Scrolling' }).click();
  await page.keyboard.press('Escape');
  await still(page);
  await page.mouse.move(200, 300);
  await page.mouse.wheel(0, 900);
  await expect(page.locator('.reader-head')).toHaveCount(0);
  await expect.poll(async () => (await kept<{ bookPositionMs: number }>(page, 'progress/demo-paper-compass'))?.bookPositionMs ?? 0).toBeGreaterThan(0);
  await page.keyboard.press('End');
  await still(page);
  for (let i = 0; i < 4; i += 1) {
    await page.mouse.wheel(0, 200);
    await page.waitForTimeout(80);
  }
  await expect.poll(() => pageText(page)).toContain('A Map with No North');
});

test('a turn without animation costs little', async ({ page }) => {
  await gotoDemo(page);
  await openEbook(page, 'The Paper Compass');
  await page.getByRole('button', { name: 'How the page looks' }).click();
  await page.getByRole('dialog').getByRole('tab', { name: 'Page' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'At once' }).click();
  await page.keyboard.press('Escape');
  await still(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const busy = async (): Promise<number> => (await cdp.send('Performance.getMetrics')).metrics.find((m) => m.name === 'TaskDuration')!.value * 1000;
  const costs: number[] = [];
  for (let i = 0; i < 4; i += 1) {
    const before = await busy();
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(150);
    costs.push((await busy()) - before);
  }
  expect(costs.sort((a, b) => a - b)[1]).toBeLessThan(100);
});
