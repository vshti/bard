/** Plan 4.3 Task 6: a book read aloud in a real browser: its page follows, and marks what is spoken. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo } from './helpers';
import { openEbook, pageText, showBars, still } from './readerHelpers';

let errors: string[] = [];
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const pressed: Record<string, unknown> = {};
    Object.assign(window, { pressed });
    const own = navigator.mediaSession.setActionHandler.bind(navigator.mediaSession);
    navigator.mediaSession.setActionHandler = (action, run) => {
      pressed[action] = run;
      own(action, run);
    };
  });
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

for (const [width, height] of [[320, 640], [360, 740], [390, 844], [844, 390], [1280, 800]] as const) {
  test(`nothing overlaps or is cut at ${width}×${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const bars = page.locator('.reader-head button, .reader-tools button').filter({ visible: true });
    // Light and dark is in the sheet alone where there is no room.
    await expect(bars).toHaveCount(width < 350 ? 12 : width >= 760 && height >= 600 ? 14 : 13);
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

test('closed while it speaks, it goes on; opened again, the page is where it speaks', async ({ page }) => {
  await button(page, 'Play narration').click();
  await expect.poll(() => marked(page)).not.toBe('');
  const first = await marked(page);
  await showBars(page);
  await button(page, 'Close book').click();
  await expect(page.locator('.reader')).toHaveCount(0);
  const small = page.locator('.mini, .pbar');
  await expect(small.getByRole('button', { name: 'Pause' })).toBeVisible();
  // Out of sight and back, as an e-reader's screen goes off and on.
  for (const state of ['hidden', 'visible']) {
    await page.evaluate((s) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s });
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);
    await page.waitForTimeout(1500);
  }
  await openEbook(page, 'Tidewater');
  await expect.poll(() => marked(page)).not.toBe('');
  expect(await marked(page)).not.toBe(first);
  await showBars(page);
  await expect(button(page, 'Pause narration')).toBeVisible();
});

test('Play on headphones starts on the page that is open', async ({ page }) => {
  await button(page, 'Play narration').click();
  await expect.poll(() => marked(page)).not.toBe('');
  await showBars(page);
  await button(page, 'Pause narration').click();
  const before = await marked(page);
  for (let i = 0; i < 3; i++) await page.keyboard.press('PageDown');
  await still(page);
  const shown = await pageText(page);
  await page.evaluate(() => (window as unknown as { pressed: Record<string, () => void> }).pressed.play!());
  await expect.poll(() => marked(page)).not.toBe(before);
  await expect.poll(async () => (await marked(page)).length).toBeGreaterThan(5);
  expect(shown).toContain((await marked(page)).replace(/\s+/g, ' ').trim().slice(0, 12));
});

test('dims the rest of the page around the spoken sentence, in its own colours', async ({ page }) => {
  /** What the words around the sentence are drawn with. */
  const heading = (): Promise<string> =>
    page.evaluate(() => {
      const pager = document.querySelector('.reader-page foliate-paginator') as unknown as { getContents(): Array<{ doc: Document }> };
      const el = pager.getContents()[0]?.doc?.querySelector('h1,h2');
      return el ? el.ownerDocument.defaultView!.getComputedStyle(el).color : '';
    });
  const bright = await heading();
  await showBars(page);
  await button(page, 'How the page looks').click();
  await page.getByRole('tab', { name: 'Colours' }).click();
  await page.getByRole('switch', { name: 'Dim the rest of the page' }).click();
    await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await button(page, 'Play narration').click();
  // The map before the first chapter has no voice.
  await expect.poll(() => marked(page)).not.toBe('');
  await expect.poll(heading).toMatch(/^color\(/);
  expect(await heading()).not.toBe(bright);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/dim-${page.viewportSize()!.width}.png` });
  await button(page, 'Pause narration').click();
  await expect.poll(heading).toBe(bright);
  expect(await marked(page)).not.toBe('');
});
