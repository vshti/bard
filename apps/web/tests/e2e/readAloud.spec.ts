/** Plan 4.3 Task 6: a book read aloud in a real browser: its page follows, and marks what is spoken. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo } from './helpers';
import { openEbook, showBars, still } from './readerHelpers';

let errors: string[] = [];
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
  await gotoDemo(page);
  await openEbook(page, 'Tidewater');
});
test.afterEach(() => expect(errors).toEqual([]));

/** The words that are marked. */
const marked = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const pager = document.querySelector('.reader-page foliate-paginator') as unknown as { getContents(): Array<{ doc: Document }> };
    const seen = pager.getContents()[0]?.doc.defaultView as unknown as { CSS: { highlights: Map<string, Iterable<Range>> } } | null | undefined;
    return [...(seen?.CSS.highlights.get('bard-spoken') ?? [])].map(String).join('');
  });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

test('speaks, marks and turns; the reader can turn away and come back', async ({ page }) => {
  await button(page, 'Play narration').click();
  await expect.poll(() => marked(page)).not.toBe('');
  const first = await marked(page);
  await expect.poll(() => marked(page), { timeout: 10_000 }).not.toBe(first);
  await page.keyboard.press('PageDown');
  await page.keyboard.press('PageDown');
  await page.keyboard.press('PageDown');
  await still(page);
  await showBars(page);
  await button(page, 'Back to narrator').click();
  await expect(button(page, 'Back to narrator')).toHaveCount(0);
  await button(page, 'Pause narration').click();
  const at = await marked(page);
  await button(page, 'Next sentence').click();
  await expect.poll(() => marked(page)).not.toBe(at);
  await button(page, 'Previous sentence').click();
  await expect.poll(() => marked(page)).toBe(at);
});

for (const [width, height] of [[320, 640], [390, 844], [844, 390], [1280, 800]] as const) {
  test(`nothing overlaps or is cut at ${width}×${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const bars = page.locator('.reader-head button, .reader-tools button');
    await expect(bars).toHaveCount(12);
    const boxes = await bars.evaluateAll((all) => all.map((el) => ({ name: el.ariaLabel ?? el.textContent, ...el.getBoundingClientRect().toJSON() }) as { name: string; left: number; right: number; top: number; bottom: number; width: number; height: number }));
    for (const b of boxes) {
      expect(b.left, b.name).toBeGreaterThanOrEqual(0);
      expect(b.right, b.name).toBeLessThanOrEqual(width);
      expect(Math.min(b.width, b.height), b.name).toBeGreaterThanOrEqual(43.9);
    }
    for (const a of boxes) for (const b of boxes) {
      if (a === b) continue;
      const apart = a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5;
      expect(apart, `${a.name} and ${b.name}`).toBe(true);
    }
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/read-${width}.png` });
  });
}
