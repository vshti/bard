/** Plan 1.7 Task 5: pull to refresh that follows the finger, by finger and by mouse. */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { dragBy, gotoDemo } from './helpers';

type Counts = { __refreshed: number };

/** The library, long enough to scroll, with the screen's own refreshes counted. */
async function openLibrary(page: Page): Promise<() => Promise<number>> {
  await gotoDemo(page, { hash: '#/library' });
  await expect(page.locator('.tile').first()).toBeVisible();
  await expect(page.locator('.refresh-pill')).toHaveCount(0);
  await page.addStyleTag({ content: '.library-screen { min-height: 3000px }' });
  await page.evaluate(async () => {
    const path = '/src/ui/stores/app.ts';
    const ctx = (await import(/* @vite-ignore */ path)).getAppContext();
    const w = window as unknown as Counts;
    w.__refreshed = 0;
    const was = ctx.refreshLibrary;
    ctx.refreshLibrary = () => {
      // Starting up refreshes too, perhaps only now.
      if (new Error().stack!.includes('Library.svelte')) w.__refreshed++;
      return was();
    };
  });
  return () => page.evaluate(() => (window as unknown as Counts).__refreshed);
}

const scrollY = (page: Page) => page.evaluate(() => window.scrollY);
/** Waits until the page no longer scrolls. */
async function settled(page: Page): Promise<void> {
  let last = -1;
  await expect
    .poll(async () => {
      const was = last;
      last = await scrollY(page);
      return last === was;
    })
    .toBe(true);
}

test('an ordinary swipe further down does not refresh', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'by touch');
  const refreshed = await openLibrary(page);
  await page.evaluate(() => window.scrollTo(0, 300));
  await expect.poll(() => scrollY(page)).toBe(300);
  await dragBy(page, { x: 195, y: 200 }, { x: 0, y: 200 }, { with: 'touch', ms: 400 });
  await expect.poll(() => scrollY(page)).toBeLessThan(300);
  await page.waitForTimeout(300);
  expect(await refreshed()).toBe(0);
});

const indicator = (page: Page) => page.locator('.pull-indicator');
const sheets = (page: Page) => page.locator('.sheet, .popover');
const selected = (page: Page) => page.getByRole('toolbar', { name: 'Selected books' });
/** On the first screen of a phone. */
const tile = (page: Page) => page.locator('.tile', { hasText: 'Salt and Starlight' });
const boxOf = async (l: Locator) => (await l.boundingBox())!;
const middle = async (l: Locator) => {
  const b = await boxOf(l);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};
/** Under the chips, on a tile or between two. */
const inList = (page: Page) => ({ x: page.viewportSize()!.width / 2, y: 250 });
const down = (y: number) => ({ x: 0, y });
/** How far below its hidden place the indicator is. */
const lowered = async (page: Page) =>
  (await boxOf(indicator(page))).y - ((await boxOf(page.locator('.library-screen'))).y - 36);

/** `refreshLibrary` answers when told to, from now on. */
async function holdRefresh(page: Page): Promise<(how: 'done' | 'fail') => Promise<void>> {
  await page.evaluate(async () => {
    const path = '/src/ui/stores/app.ts';
    const ctx = (await import(/* @vite-ignore */ path)).getAppContext();
    const counted = ctx.refreshLibrary;
    ctx.refreshLibrary = () => {
      void counted();
      return new Promise((done, fail) => Object.assign(window, { __done: done, __fail: () => fail(new Error('no')) }));
    };
  });
  return (how) => page.evaluate((h) => (window as unknown as Record<string, () => void>)[`__${h}`]!(), how);
}

for (const way of ['touch', 'mouse'] as const) {
  test.describe(`by ${way}`, () => {
    test.use({ hasTouch: way === 'touch' });
    const pull = (page: Page, from: { x: number; y: number }, by: number, ms = 400) =>
      dragBy(page, from, down(by), { with: way, ms });

    test('the indicator comes down half as far, says when to let go, and the list stays', async ({ page }) => {
      const refreshed = await openLibrary(page);
      await expect(indicator(page)).toHaveCount(0);
      const still = await boxOf(page.locator('.tile').first());
      const held = await dragBy(page, inList(page), down(60), { with: way, ms: 300, release: false });
      await expect.poll(async () => Math.abs((await lowered(page)) - 30)).toBeLessThanOrEqual(1);
      await expect(indicator(page)).not.toHaveClass(/ready/);
      await expect(indicator(page).locator('[data-icon]')).toHaveAttribute('data-icon', 'chevron-down');
      await expect(indicator(page)).toHaveCSS('pointer-events', 'none');
      await expect(indicator(page)).toHaveAttribute('aria-hidden', 'true');
      await held.by(down(40), 200);
      await expect.poll(async () => Math.abs((await lowered(page)) - 50)).toBeLessThanOrEqual(1);
      await expect(indicator(page)).toHaveClass(/ready/);
      await expect(indicator(page).locator('[data-icon]')).toHaveAttribute('data-icon', 'refresh');
      expect(await boxOf(page.locator('.tile').first())).toEqual(still);
      expect(await scrollY(page)).toBe(0);
      expect(await refreshed()).toBe(0);
      await held.release();
      await expect.poll(refreshed).toBe(1);
      await expect(indicator(page)).toHaveCount(0);
    });

    test('too little, a flick, or taken back does not refresh', async ({ page }) => {
      const refreshed = await openLibrary(page);
      await pull(page, inList(page), 60);
      await expect(indicator(page)).toHaveCount(0);
      await pull(page, inList(page), 60, 60);
      const held = await dragBy(page, inList(page), down(100), { with: way, ms: 300, release: false });
      await held.by(down(-80), 300);
      await held.release();
      await expect(indicator(page)).toHaveCount(0);
      expect(await refreshed()).toBe(0);
    });

    test('from a tile it refreshes and does not open the book, however long it is held', async ({ page }) => {
      const refreshed = await openLibrary(page);
      const held = await dragBy(page, await middle(tile(page)), down(100), { with: way, ms: 200, release: false });
      await page.waitForTimeout(800); // longer than a long-press
      await expect(sheets(page)).toHaveCount(0);
      await held.release();
      await expect.poll(refreshed).toBe(1);
      await page.waitForTimeout(300);
      await expect(sheets(page)).toHaveCount(0);
      await expect(page.locator('.player')).toHaveCount(0);
      expect(await page.evaluate(() => location.hash)).toBe('#/library');
    });

    test('a long press selects the book, and moving on from there refreshes nothing', async ({ page }) => {
      const refreshed = await openLibrary(page);
      const held = await dragBy(page, await middle(tile(page)), down(0), { with: way, ms: 32, release: false });
      await expect(selected(page)).toBeVisible();
      await held.by(down(120), 300);
      await expect(indicator(page)).toHaveCount(0);
      await held.release();
      await page.waitForTimeout(300);
      expect(await refreshed()).toBe(0);
    });

    test("not from a book menu's backdrop", async ({ page }) => {
      const refreshed = await openLibrary(page);
      await tile(page).click({ button: 'right' });
      await expect(sheets(page)).toBeVisible();
      await pull(page, { x: 8, y: 150 }, 250);
      await page.waitForTimeout(300);
      expect(await refreshed()).toBe(0);
    });

    test('not while refreshing; again after it ends, also when it failed', async ({ page }) => {
      const refreshed = await openLibrary(page);
      const end = await holdRefresh(page);
      const box = await boxOf(tile(page));
      const from = { x: box.x + box.width / 2, y: box.y + 10 };
      expect(box.height).toBeGreaterThan(115); // it ends on the same tile, which it must not press
      for (const [times, how] of [[1, 'fail'], [2, 'done']] as const) {
        await pull(page, from, 100);
        await expect(page.locator('.refresh-pill')).toBeVisible();
        await expect(indicator(page)).toHaveCount(0);
        const held = await dragBy(page, from, down(100), { with: way, ms: 200, release: false });
        await expect(indicator(page)).toHaveCount(0);
        await held.release();
        await page.waitForTimeout(100); // a late click
        expect(await refreshed()).toBe(times);
        await expect(page.locator('.player')).toHaveCount(0);
        await end(how);
        await expect(page.locator('.refresh-pill')).toHaveCount(0);
      }
      await pull(page, from, 100);
      await expect.poll(refreshed).toBe(3);
      expect(await page.evaluate(() => location.hash)).toBe('#/library');
    });

    test('taken back to the start, or above, the indicator is gone', async ({ page }) => {
      await openLibrary(page);
      const held = await dragBy(page, inList(page), down(60), { with: way, ms: 200, release: false });
      await expect(indicator(page)).toHaveCount(1);
      for (const by of [-60, -20]) {
        await held.by(down(by), 100);
        await expect(indicator(page)).toHaveCount(0);
      }
      await held.by(down(60), 100);
      await expect(indicator(page)).toHaveCount(1);
      await held.release();
      await expect(indicator(page)).toHaveCount(0);
    });

    test('a short pull on a tile, held on, opens neither its menu nor the book', async ({ page }) => {
      const refreshed = await openLibrary(page);
      const held = await dragBy(page, await middle(tile(page)), down(35), { with: way, ms: 150, release: false });
      await expect(indicator(page)).toHaveCount(1);
      await page.waitForTimeout(800); // longer than a long-press
      await expect(sheets(page)).toHaveCount(0);
      await held.release();
      await page.waitForTimeout(300);
      await expect(sheets(page)).toHaveCount(0);
      await expect(page.locator('.player')).toHaveCount(0);
      expect(await page.evaluate(() => location.hash)).toBe('#/library');
      expect(await refreshed()).toBe(0);
    });

    test('with reduced motion it follows, and is gone at once', async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await openLibrary(page);
      const held = await dragBy(page, inList(page), down(100), { with: way, ms: 300, release: false });
      await expect.poll(async () => Math.abs((await lowered(page)) - 50)).toBeLessThanOrEqual(1);
      await held.release();
      expect(await indicator(page).count()).toBe(0);
    });
  });
}

test('a finger that slips a little still taps, and still long-presses', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'by touch');
  await openLibrary(page);
  const from = await middle(tile(page));
  const held = await dragBy(page, from, down(6), { with: 'touch', ms: 60, release: false });
  await expect(selected(page)).toBeVisible();
  await held.release();
  await page.keyboard.press('Escape');
  await expect(selected(page)).toHaveCount(0);
  await dragBy(page, from, down(6), { with: 'touch', ms: 60 });
  await expect(page.locator('.app-shell.player-open')).toHaveCount(1);
});

test('two fingers still zoom the page, also when the first has moved a little', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'by touch');
  const refreshed = await openLibrary(page);
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...ys: number[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: ys.map((y, id) => ({ x: 195, y, id })) });
  await touch('touchStart', 400);
  await touch('touchMove', 404);
  await touch('touchMove', 408);
  await touch('touchStart', 408, 300);
  for (let d = 0; d <= 160; d += 10) await touch('touchMove', 408 + d, 300 - d);
  await touch('touchEnd');
  await expect.poll(() => page.evaluate(() => window.visualViewport!.scale)).toBeGreaterThan(1.3);
  await expect(indicator(page)).toHaveCount(0);
  expect(await refreshed()).toBe(0);
});

test('by touch the page still scrolls, and a pull at the top does not move it', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'by touch');
  const refreshed = await openLibrary(page);
  await expect(page.locator('html')).toHaveCSS('overscroll-behavior-y', 'contain');
  const top = await boxOf(page.locator('.tile').first());
  await dragBy(page, { x: 195, y: 600 }, down(-300), { with: 'touch', ms: 400 });
  await expect.poll(() => scrollY(page)).toBeGreaterThan(150);
  await expect(indicator(page)).toHaveCount(0);
  await settled(page); // the fling goes on after the finger
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect.poll(() => scrollY(page)).toBe(0);
  await dragBy(page, inList(page), down(200), { with: 'touch', ms: 1200 }); // slow: native scrolling gets its chance
  await expect.poll(refreshed).toBe(1);
  expect(await scrollY(page)).toBe(0);
  expect(await boxOf(page.locator('.tile').first())).toEqual(top);
});
