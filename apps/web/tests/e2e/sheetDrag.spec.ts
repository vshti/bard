/** Plan 1.7 Task 4: sheets dragged down and the chapter drawer dragged right, by finger and by mouse. */
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { dragBy, gotoDemo, openBook, wakePhone } from './helpers';

const BOOK = 'The Lantern Road';
const WAYS = ['touch', 'mouse'] as const;
type Way = (typeof WAYS)[number];
const down = (y: number) => ({ x: 0, y });
const right = (x: number) => ({ x, y: 0 });

const phoneOnly = (info: TestInfo) => test.skip(info.project.name !== 'phone', 'the player has sheets on phones only');
const sheet = (page: Page) => page.locator('.sheet');
const drawer = (page: Page) => page.locator('.drawer');

const boxOf = (l: Locator) =>
  l.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
const middle = async (l: Locator) => {
  const b = await boxOf(l);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};
/** On the sheet's title: neither a button nor the middle of anything. */
const header = (page: Page) => middle(page.locator('.sheet-title'));

/** Open, and its entry over. */
async function whole(panel: Locator): Promise<void> {
  await expect(panel).toBeVisible();
  await panel.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
}
/** In its place, with nothing left of a drag. */
async function atRest(page: Page, panel: Locator): Promise<void> {
  await expect(panel).not.toHaveAttribute('style', /./);
  await expect(panel).toHaveCSS('transform', 'none');
  const backdrop = page.locator('.sheet-backdrop, .drawer-backdrop');
  await expect(backdrop).toHaveCount(1);
  await expect(backdrop).toHaveCSS('opacity', '1');
  const b = await boxOf(panel);
  const vp = page.viewportSize()!;
  expect(Math.abs(b.y + b.height - vp.height)).toBeLessThanOrEqual(1);
  expect(b.x).toBeGreaterThanOrEqual(0);
  expect(b.x + b.width).toBeLessThanOrEqual(vp.width);
}

const SPEED = '.player .tool-row .tb[aria-label^="Speed"]';
const LIST = '.player .player-chapters';

/** The player with one of its sheets, or the drawer. */
async function openFrom(page: Page, opener: string, panel: Locator): Promise<void> {
  await gotoDemo(page);
  await openBook(page, BOOK);
  await wakePhone(page);
  await page.locator(opener).click();
  await whole(panel);
}
/** Enough rows to scroll. */
const lengthen = (page: Page) =>
  page.locator('.bm-list').evaluate((ul) => {
    for (let i = 0; i < 80; i++) {
      const row = ul.firstElementChild!.cloneNode(true) as Element;
      row.querySelector('[aria-current]')?.removeAttribute('aria-current');
      ul.append(row);
    }
  });
const scrollTo = (l: Locator, top: number) => l.evaluate((el, y) => void (el.scrollTop = y), top);
const scrollTop = (l: Locator) => l.evaluate((el) => el.scrollTop);

/** The names of the controller's calls from now on. */
async function watch(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(async () => {
    const path = '/src/ui/stores/app.ts';
    const m = await import(/* @vite-ignore */ path);
    const calls: string[] = ((window as unknown as { __calls: string[] }).__calls = []);
    const c = m.getAppContext().controller;
    for (const name of ['togglePlay', 'skip', 'seekBook', 'seekPlace', 'nextChapter', 'previousChapter', 'setSpeed', 'setSleepTimer']) {
      const was = c[name];
      c[name] = function (...args: unknown[]) {
        calls.push(name);
        return was.apply(this, args);
      };
    }
  });
  return () => page.evaluate(() => (window as unknown as { __calls: string[] }).__calls);
}

for (const way of WAYS) {
  test.describe(`a sheet, by ${way}`, () => {
    test.beforeEach(({}, info) => phoneOnly(info));

    test('follows its header over a still player, and closes half-way', async ({ page }) => {
      await openFrom(page, SPEED, sheet(page));
      const calls = await watch(page);
      const { y, height } = await boxOf(sheet(page));
      const by = Math.round(height / 2) + 10;
      const held = await dragBy(page, await header(page), down(by), { with: way, ms: 300, release: false });
      await expect.poll(async () => Math.abs((await boxOf(sheet(page))).y - y - (by - 10))).toBeLessThanOrEqual(1);
      const fade = () => page.locator('.sheet-backdrop').evaluate((el) => Number(getComputedStyle(el).opacity));
      await expect.poll(async () => Math.abs((await fade()) - 0.5)).toBeLessThan(0.02);
      const still = async () => {
        await expect(page.locator('.player.moving')).toHaveCount(0);
        expect((await boxOf(page.locator('.player-scene'))).y).toBe(0);
        expect(await page.evaluate(() => location.hash)).toBe('#/player');
      };
      await still();
      await held.release();
      await expect(sheet(page)).toHaveCount(0);
      await expect(page.locator('html')).not.toHaveClass(/sheet-open/);
      await expect(page.locator(SPEED)).toBeFocused();
      await still();
      expect(await calls()).toEqual([]);
    });

    test('a tenth of the way springs back; a flick closes', async ({ page }) => {
      await openFrom(page, SPEED, sheet(page));
      const { height } = await boxOf(sheet(page));
      await dragBy(page, await header(page), down(height * 0.1 + 10), { with: way, ms: 400 });
      await atRest(page, sheet(page));
      await dragBy(page, await header(page), down(65), { with: way, ms: 65 });
      await expect(sheet(page)).toHaveCount(0);
    });

    test('caught while it comes in, it follows from there', async ({ page }) => {
      await openFrom(page, SPEED, sheet(page));
      const { y } = await boxOf(sheet(page));
      await page.keyboard.press('Escape');
      await expect(sheet(page)).toHaveCount(0);
      // The entry, stopped near its end.
      await page.addStyleTag({ content: '.sheet { animation-delay: -150ms !important; animation-play-state: paused !important; }' });
      await page.locator(SPEED).click();
      await expect(sheet(page)).toBeVisible();
      const caught = (await boxOf(sheet(page))).y;
      expect(caught).toBeGreaterThan(y + 2);
      const held = await dragBy(page, await header(page), down(30), { with: way, ms: 300, release: false });
      await expect.poll(async () => Math.abs((await boxOf(sheet(page))).y - caught - 20)).toBeLessThanOrEqual(1);
      await held.release();
      await atRest(page, sheet(page));
    });

    test('its slider sets the speed and leaves it, however the finger moves', async ({ page }) => {
      await openFrom(page, SPEED, sheet(page));
      const slider = page.getByRole('slider', { name: 'Playback speed' });
      const before = await slider.inputValue();
      const b = await boxOf(slider);
      const at = { x: b.x + b.width * 0.25, y: b.y + b.height / 2 };
      await dragBy(page, at, { x: b.width * 0.5, y: 0 }, { with: way, ms: 300 });
      await expect.poll(() => slider.inputValue()).not.toBe(before);
      await atRest(page, sheet(page));
      await dragBy(page, at, down(150), { with: way, ms: 300 });
      await atRest(page, sheet(page));
    });

    test('from a button it moves, and the button is not pressed', async ({ page }) => {
      await openFrom(page, SPEED, sheet(page));
      const calls = await watch(page);
      const from = await middle(page.locator('.sheet-actions button').last());
      await dragBy(page, from, down(30), { with: way, ms: 400 }); // springs back under the finger
      await atRest(page, sheet(page));
      await dragBy(page, from, down(65), { with: way, ms: 65 });
      await expect(sheet(page)).toHaveCount(0);
      expect(await calls()).toEqual([]);
    });

    test('a changed edit sheet asks; "no" brings it back with its text, "yes" closes it', async ({ page }) => {
      await gotoDemo(page, { hash: '#/library' });
      await page.getByRole('button', { name: /^The Quiet Engine,/ }).click({ button: 'right' });
      await page.getByRole('button', { name: 'Edit book' }).click();
      const title = page.getByLabel('Title', { exact: true });
      await expect(title).toBeVisible();
      await whole(sheet(page));
      await title.fill('Unsaved');
      const asked: string[] = [];
      let answer = false;
      page.on('dialog', (d) => {
        asked.push(d.message());
        void (answer ? d.accept() : d.dismiss());
      });
      for (const times of [1, 2]) {
        await dragBy(page, await header(page), down(400), { with: way, ms: 300 });
        await expect.poll(() => asked.length).toBe(times);
        await atRest(page, sheet(page));
        await expect(title).toHaveValue('Unsaved');
      }
      // The chapter names are a view of the same sheet: only that view closes.
      await page.getByRole('button', { name: /^Chapter names/ }).click();
      await expect(page.getByRole('dialog', { name: 'Chapter names' })).toBeVisible();
      await dragBy(page, await header(page), down(500), { with: way, ms: 300 });
      await expect(page.getByRole('dialog', { name: 'Edit book' })).toBeVisible();
      await atRest(page, sheet(page));
      await expect(title).toHaveValue('Unsaved');
      expect(asked).toHaveLength(2);
      answer = true;
      await dragBy(page, await header(page), down(400), { with: way, ms: 300 });
      await expect(sheet(page)).toHaveCount(0);
      expect(asked).toEqual(Array(3).fill('Discard your changes?'));
    });
  });

  test(`Back while a changed edit sheet goes out asks once, by ${way}`, async ({ page }, info) => {
    phoneOnly(info);
    await gotoDemo(page);
    await page.evaluate(() => (location.hash = '#/library'));
    await page.getByRole('button', { name: /^The Quiet Engine,/ }).click({ button: 'right' });
    await page.getByRole('button', { name: 'Edit book' }).click();
    const title = page.getByLabel('Title', { exact: true });
    await expect(title).toBeVisible();
    await whole(sheet(page));
    await title.fill('Unsaved');
    const asked: string[] = [];
    let answer = false;
    page.on('dialog', (d) => {
      asked.push(d.message());
      void (answer ? d.accept() : d.dismiss());
    });
    const outAndBack = async () => {
      const held = await dragBy(page, await header(page), down(250), { with: way, ms: 300, release: false });
      await page.evaluate(() => window.addEventListener('pointerup', () => setTimeout(() => history.back()), { once: true }));
      await held.release();
    };
    await outAndBack();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/');
    await expect.poll(() => asked.length).toBe(1);
    await page.waitForTimeout(700); // the way out and in again
    await atRest(page, sheet(page));
    await expect(title).toHaveValue('Unsaved');
    expect(asked).toHaveLength(1);
    answer = true;
    await page.evaluate(() => (location.hash = '#/series'));
    await expect(sheet(page)).toHaveCount(0);
    expect(asked).toHaveLength(2);
  });

  test.describe(`the drawer, by ${way}`, () => {
    test.use({ hasTouch: way === 'touch' });
    test.beforeEach(async ({ page }, info) => {
      test.skip(info.project.name !== 'desktop', 'the drawer is desktop-only');
      await openFrom(page, LIST, drawer(page));
    });

    test('follows to the right from a chapter, closes, and picks nothing', async ({ page }) => {
      const calls = await watch(page);
      const { x, width } = await boxOf(drawer(page));
      const row = await boxOf(drawer(page).locator('.chapter-row').last());
      const from = { x: row.x + 20, y: row.y + row.height / 2 };
      const held = await dragBy(page, from, right(width / 2 + 10), { with: way, ms: 1000, release: false });
      await expect.poll(async () => Math.abs((await boxOf(drawer(page))).x - x - width / 2)).toBeLessThanOrEqual(1);
      await held.release();
      await expect(drawer(page)).toHaveCount(0);
      await expect(page.locator(LIST)).toBeFocused();
      expect(await calls()).toEqual([]);
    });

    test('a tenth of the way springs back; a flick closes', async ({ page }) => {
      const from = await middle(page.locator('.drawer-head'));
      await dragBy(page, from, right(40), { with: way, ms: 400 });
      await atRest(page, drawer(page));
      await dragBy(page, from, right(80), { with: way, ms: 80 });
      await expect(drawer(page)).toHaveCount(0);
    });

    test('up and down it stays, the list scrolls by touch, and no chapter is picked', async ({ page }) => {
      await lengthen(page);
      const calls = await watch(page);
      const list = page.locator('.drawer-scroll');
      await scrollTo(list, 0);
      const { x, y } = await middle(list);
      await dragBy(page, { x, y: y + 100 }, { x: 30, y: -200 }, { with: way, ms: 400 });
      if (way === 'touch') await expect.poll(() => scrollTop(list)).toBeGreaterThan(100);
      await atRest(page, drawer(page));
      await dragBy(page, { x, y: y - 100 }, { x: 30, y: 300 }, { with: way, ms: 400 });
      if (way === 'touch') await expect.poll(() => scrollTop(list)).toBe(0);
      await atRest(page, drawer(page));
      expect(await calls()).toEqual([]);
    });
  });
}

test.describe('a long list of chapters', () => {
  test.beforeEach(async ({ page }, info) => {
    phoneOnly(info);
    await openFrom(page, LIST, sheet(page));
    await lengthen(page);
  });

  test('scrolled back to the top in one touch it stays; the next drag closes it', async ({ page }) => {
    const calls = await watch(page);
    await scrollTo(sheet(page), 120);
    const { x, y } = await boxOf(sheet(page));
    const from = { x: x + 150, y: y + 60 };
    const held = await dragBy(page, from, down(420), { with: 'touch', ms: 600, release: false });
    await expect.poll(() => scrollTop(sheet(page))).toBe(0);
    await atRest(page, sheet(page));
    await held.release();
    await page.waitForTimeout(500);
    await atRest(page, sheet(page));
    await dragBy(page, from, down(420), { with: 'touch', ms: 1500 }); // slow: native scrolling gets its chance
    await expect(sheet(page)).toHaveCount(0);
    expect(await calls()).toEqual([]);
  });

  test('at the top, up scrolls the list', async ({ page }) => {
    await scrollTo(sheet(page), 0);
    const { x, y, height } = await boxOf(sheet(page));
    await dragBy(page, { x: x + 150, y: y + height - 100 }, down(-250), { with: 'touch', ms: 400 });
    await expect.poll(() => scrollTop(sheet(page))).toBeGreaterThan(150);
    await atRest(page, sheet(page));
  });

  test('what is left to see of the header drags it, also when the list is scrolled', async ({ page }) => {
    await scrollTo(sheet(page), 12);
    await dragBy(page, await header(page), down(400), { with: 'touch', ms: 400 });
    await expect(sheet(page)).toHaveCount(0);
  });
});

test('a sheet comes up, but with reduced motion it is there at once', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  // The book menu is a sheet on phones only; this one is everywhere.
  await page.getByRole('button', { name: /^The Quiet Engine,/ }).click({ button: 'right' });
  await page.getByRole('button', { name: 'Edit book' }).click();
  await expect(sheet(page)).toHaveCSS('animation-name', 'sheet-up');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(sheet(page)).toHaveCSS('animation-name', 'none');
});

test('the mouse selects text in a field and leaves the sheet', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await page.getByRole('button', { name: /^The Quiet Engine,/ }).click({ button: 'right' });
  await page.getByRole('button', { name: 'Edit book' }).click();
  const title = page.getByLabel('Title', { exact: true });
  await expect(title).toBeVisible();
  await whole(sheet(page));
  const b = await boxOf(title);
  const selected = () => title.evaluate((el: HTMLInputElement) => el.selectionEnd! - el.selectionStart!);
  for (const y of [0, 250]) {
    await title.evaluate((el: HTMLInputElement) => el.setSelectionRange(0, 0));
    await dragBy(page, { x: b.x + 14, y: b.y + b.height / 2 }, { x: 70, y }, { with: 'mouse', ms: 300 });
    await expect.poll(selected).toBeGreaterThan(2);
    await atRest(page, sheet(page));
  }
});

test("the player bar's sheet on a wide screen follows the mouse; its popover does not", async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'wide only');
  await gotoDemo(page);
  await openBook(page, BOOK);
  await page.locator('.player-more').click();
  const popover = page.locator('.popover');
  await expect(popover).toBeVisible();
  const before = await boxOf(popover);
  const held = await dragBy(page, { x: before.x + 5, y: before.y + 5 }, down(200), { with: 'mouse', ms: 200, release: false });
  expect(await boxOf(popover)).toEqual(before);
  await held.release();
  await page.keyboard.press('Escape');
  await expect(popover).toHaveCount(0);

  await page.evaluate(() => (location.hash = '#/library'));
  const opener = page.getByRole('region', { name: 'Player bar' }).getByRole('button', { name: 'Chapters' });
  await opener.click();
  await whole(sheet(page));
  await atRest(page, sheet(page));
  const { height } = await boxOf(sheet(page));
  await dragBy(page, await header(page), down(height / 2), { with: 'mouse', ms: 300 });
  await expect(sheet(page)).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test('a book menu dragged down in the library does not refresh it', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'by touch');
  await gotoDemo(page, { hash: '#/library' });
  await page.evaluate(async () => {
    const path = '/src/ui/stores/app.ts';
    const ctx = (await import(/* @vite-ignore */ path)).getAppContext();
    const w = window as unknown as { __refreshed: number };
    w.__refreshed = 0;
    const was = ctx.refreshLibrary;
    ctx.refreshLibrary = () => {
      // Starting up refreshes too, perhaps only now.
      if (new Error().stack!.includes('Library.svelte')) w.__refreshed++;
      return was();
    };
  });
  await page.getByRole('button', { name: /^The Quiet Engine,/ }).click({ button: 'right' });
  await whole(sheet(page));
  await dragBy(page, await header(page), down(250), { with: 'touch', ms: 300 });
  await expect(sheet(page)).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __refreshed: number }).__refreshed)).toBe(0);
});
