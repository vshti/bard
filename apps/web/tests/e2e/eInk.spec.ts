/** Plan 4b: Bard on an e-ink screen, at the size of a Boox Go 7: black, white and greys, and nothing that moves. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo, openBook, playerSettled } from './helpers';
import { openEbook, pageText, showBars, still } from './readerHelpers';

test.use({ viewport: { width: 674, height: 896 } });
test.beforeEach(() => test.skip(test.info().project.name !== 'phone', 'one size: that of the Boox'));

const start = async (page: Page, on = true): Promise<void> => {
  await page.addInitScript((v) => localStorage.setItem('bard-e-ink', v), String(on));
  await gotoDemo(page);
};

/** What is drawn in a colour, pictures aside. */
const coloured = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const isGrey = (r: number, g: number, b: number) => Math.max(r, g, b) - Math.min(r, g, b) < 6;
    const bad = new Set<string>();
    for (const el of document.querySelectorAll('body *')) {
      if (el.closest('#demo-badge') || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      for (const pseudo of [null, '::before', '::after']) {
        const style = getComputedStyle(el, pseudo);
        if (pseudo && style.content === 'none') continue;
        for (const prop of ['color', 'background-color', 'background-image', 'border-top-color', 'fill', 'stroke', 'stop-color', 'outline-color']) {
          const value = style.getPropertyValue(prop);
          if (prop === 'border-top-color' && style.borderTopWidth === '0px') continue;
          if (prop === 'outline-color' && style.outlineStyle === 'none') continue;
          for (const [, r, g, b, a] of value.matchAll(/rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)/g)) {
            if (a !== '0' && !isGrey(+r!, +g!, +b!)) bad.add(`${el.tagName}.${el.getAttribute('class')}${pseudo ?? ''} ${prop} ${value.slice(0, 80)}`);
          }
          for (const [, r, g, b] of value.matchAll(/color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)/g)) {
            if (!isGrey(+r! * 255, +g! * 255, +b! * 255)) bad.add(`${el.tagName}.${el.getAttribute('class')} ${prop} ${value.slice(0, 80)}`);
          }
          if (/oklch|oklab|hsl/.test(value)) bad.add(`${el.tagName}.${el.getAttribute('class')} ${prop} ${value.slice(0, 80)}`);
        }
      }
    }
    return [...bad];
  });
/** Letters on a ground of much the same grey. */
const unreadable = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    /** From 0 to 255. All is grey here, so one of the three will do. */
    const grey = (value: string) => Number(value.match(/[\d.]+/)![0]) * (value.startsWith('color') ? 255 : 1);
    return [...document.querySelectorAll('body *')]
      .filter((el) => !el.closest('#demo-badge, .cover-art, .cover, option') && el.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
      .filter((el) => el.matches('button, select, input') || [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.nodeValue!.trim()))
      .filter((el) => {
        let ground: Element = el;
        // What lies thinly over the ground doesn't count.
        while (ground.parentElement && /^rgba.*, 0(\.\d+)?\)$|\/ 0/.test(getComputedStyle(ground).backgroundColor)) ground = ground.parentElement;
        return Math.abs(grey(getComputedStyle(el).color) - grey(getComputedStyle(ground).backgroundColor)) < 100;
      })
      .map((el) => el.outerHTML.slice(0, 120));
  });
const running = (page: Page): Promise<string[]> =>
  page.evaluate(() => document.getAnimations().map((a) => (a.effect as KeyframeEffect).target?.outerHTML.slice(0, 150) ?? '?'));

for (const night of [false, true]) test(`every screen is ${night ? 'white on black' : 'black on white'}`, async ({ page }) => {
  if (night) await page.addInitScript(() => localStorage.setItem('bard-ink-night', 'true'));
  await start(page);
  for (const hash of ['#/', '#/up-next', '#/library', '#/series', '#/downloads', '#/finished', '#/settings', '#/folders']) {
    await page.evaluate((h) => (location.hash = h), hash);
    await expect(page.locator('main, .content').first()).toBeVisible();
    await page.waitForTimeout(300);
    expect(await coloured(page), hash).toEqual([]);
    expect(await running(page), hash).toEqual([]);
    expect(await unreadable(page), hash).toEqual([]);
  }
});

test('the player keeps still while a book plays, and its time moves on once a minute', async ({ page }) => {
  await start(page);
  await openBook(page, 'The Lantern Road');
  expect(await coloured(page)).toEqual([]);
  await expect(page.locator('.ctl-group')).not.toHaveClass(/ctl-hidden/);
  await page.locator('.player .ctl-play').click();
  await expect(page.locator('.player .ctl-play')).toHaveAttribute('aria-label', 'Pause');
  await page.waitForTimeout(4000); // until every cover is there
  const changes = await page.evaluate(
    () =>
      new Promise<string[]>((done) => {
        const seen: string[] = [];
        const watch = new MutationObserver((all) => seen.push(...all.map((m) => `${m.type} ${m.attributeName ?? ''} ${(m.target as Element).className ?? m.target.nodeValue}`)));
        watch.observe(document.querySelector('.app-shell')!, { subtree: true, childList: true, characterData: true, attributes: true });
        setTimeout(() => (watch.disconnect(), done(seen)), 8000);
      }),
  );
  expect(changes).toEqual([]);
  expect(await running(page)).toEqual([]);
});

test('a book: at once from page to page, black on white, and cleared at a new chapter', async ({ page }) => {
  await start(page);
  await openEbook(page, 'The Paper Compass');
  const first = await still(page);
  await page.evaluate(() => {
    const w = window as unknown as { clearings: number };
    w.clearings = 0;
    new MutationObserver((all) => {
      for (const m of all) for (const n of m.addedNodes) if (n instanceof HTMLElement && n.matches('.screen-clearer')) w.clearings++;
    }).observe(document.body, { subtree: true, childList: true });
  });
  const clearings = () => page.evaluate(() => (window as unknown as { clearings: number }).clearings);
  await page.keyboard.press('PageDown');
  await expect.poll(() => pageText(page)).not.toBe(first);
  expect(await clearings()).toBe(0);
  expect(await coloured(page)).toEqual([]);
  for (let i = 0; i < 20 && !(await still(page)).includes('A Map with No North'); i++) await page.keyboard.press('PageDown');
  await expect.poll(clearings).toBe(1);
  await expect(page.locator('.screen-clearer')).toHaveCount(0);

  await showBars(page);
  await page.getByRole('button', { name: /look|Aa|text/i }).first().click();
  await page.getByRole('tab', { name: 'Colours' }).or(page.getByRole('button', { name: 'Colours' })).first().click();
  await expect(page.getByText('White on black')).toBeVisible();
  await expect(page.getByText('Invert pictures')).toHaveCount(0);
  expect(await coloured(page)).toEqual([]);
});

test('a page button moves the library by a window, at once', async ({ page }) => {
  await start(page);
  await page.evaluate(() => (location.hash = '#/settings'));
  await expect(page.getByLabel('E-ink screen')).toBeChecked();
  await page.keyboard.press('PageDown');
  expect(await page.evaluate(() => document.scrollingElement!.scrollTop)).toBeGreaterThan(100);
});

test('off again, Bard is as it was', async ({ page }) => {
  await start(page, false);
  const look = () => page.evaluate(() => [getComputedStyle(document.body).backgroundColor, getComputedStyle(document.body).color]);
  const before = await look();
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.getByLabel('E-ink screen').check();
  await expect(page.getByText('Player background')).toHaveCount(0);
  expect(await look()).not.toEqual(before);
  await page.getByLabel('E-ink screen').uncheck();
  expect(await look()).toEqual(before);
  await openBook(page, 'The Lantern Road');
  await playerSettled(page, 'open');
});

test('a key moves a slider from where the book is, not from where it was drawn', async ({ page }) => {
  await start(page);
  await openBook(page, 'The Lantern Road');
  const slider = page.getByLabel('Chapter position');
  const drawn = Number(await slider.inputValue());
  await page.locator('.player .ctl-play').click();
  await page.waitForTimeout(5000);
  expect(Number(await slider.inputValue()) - drawn).toBeLessThan(1000);
  await slider.press('ArrowRight');
  await expect.poll(async () => Number(await slider.inputValue()) - drawn).toBeGreaterThan(3000);
});

test('white on black, what is chosen and what is typed can be read', async ({ page }) => {
  await start(page);
  await openEbook(page, 'The Paper Compass');
  await showBars(page);
  await page.getByRole('button', { name: /look|Aa|text/i }).first().click();
  const contrasts = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.sheet button, .sheet input[type="text"]')]
        .filter((el) => el.checkVisibility())
        .filter((el) => {
          const { color } = getComputedStyle(el);
          let ground: Element | null = el;
          while (ground && getComputedStyle(ground).backgroundColor === 'rgba(0, 0, 0, 0)') ground = ground.parentElement;
          return ground && getComputedStyle(ground).backgroundColor === color;
        })
        .map((el) => el.outerHTML.slice(0, 120)),
    );
  const tab = (name: string) => page.getByRole('tab', { name, exact: true }).click();
  await tab('Colours');
  await page.getByText('White on black').click();
  for (const name of ['Colours', 'Font', 'Layout', 'Page']) {
    await tab(name);
    expect(await contrasts(), name).toEqual([]);
  }
  await tab('Colours');
  const ground = (text: string) => page.locator('.look-group button', { hasText: text }).evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(await ground('White on black')).not.toBe(await ground('Black on white'));
});

test('one tap turns the page white on black and back, at the same place', async ({ page }) => {
  await start(page);
  await openEbook(page, 'The Paper Compass');
  await showBars(page);
  const text = await pageText(page);
  const ground = () => page.locator('.reader').evaluate((el) => getComputedStyle(el).backgroundColor);
  await page.getByRole('button', { name: 'Dark page' }).click();
  expect(await ground()).toBe('rgb(0, 0, 0)');
  expect(await pageText(page)).toBe(text);
  await page.getByRole('button', { name: 'Light page' }).click();
  expect(await ground()).toBe('rgb(255, 255, 255)');
});

test('white on black everywhere but on the page of a book, which keeps its own', async ({ page }) => {
  await start(page);
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.getByLabel('White on black').check();
  const ground = (of: string) => page.locator(of).evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(await ground('html')).toBe('rgb(0, 0, 0)');
  await openBook(page, 'The Lantern Road');
  await playerSettled(page, 'open');
  expect(await coloured(page)).toEqual([]);
  expect(await unreadable(page)).toEqual([]);
  await page.evaluate(() => (location.hash = '#/'));
  await openEbook(page, 'The Paper Compass');
  await showBars(page);
  expect(await ground('.reader')).toBe('rgb(255, 255, 255)');
  expect(await unreadable(page)).toEqual([]);
  await page.getByRole('button', { name: 'How the page looks' }).click();
  await expect(page.locator('.sheet')).toBeVisible();
  expect(await unreadable(page)).toEqual([]);
});

test('the menu turns it round at one tap, on any screen and at any width', async ({ page }) => {
  await start(page);
  const ground = () => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
  const tap = (name: string) => page.getByRole('button', { name, exact: true }).filter({ visible: true }).click();
  for (const width of [674, 360, 1000]) {
    await page.setViewportSize({ width, height: 896 });
    for (const hash of ['#/', '#/up-next', '#/library', '#/settings']) {
      await page.evaluate((h) => (location.hash = h), hash);
      await tap('Switch to dark');
      expect(await ground()).toBe('rgb(0, 0, 0)');
      expect(await coloured(page)).toEqual([]);
      await tap('Switch to light');
      expect(await ground()).toBe('rgb(255, 255, 255)');
    }
  }
  await page.getByLabel('E-ink screen').uncheck();
  await expect(page.getByRole('button', { name: 'Switch to dark' })).toHaveCount(0);
});

for (const width of [674, 412])
  test(`light and dark lies at the same spot in a book and in the menu, ${width} wide`, async ({ page }) => {
    await page.setViewportSize({ width, height: 896 });
    await start(page);
    // Across, from the right side: here the menu makes room for a scrollbar, which a phone lays over the page.
    const middle = async (name: string, within: string, inset = 0) => {
      const box = (await page.getByRole('button', { name }).filter({ visible: true }).locator('svg').boundingBox())!;
      const all = (await page.locator(within).boundingBox())!;
      return { x: all.x + all.width + inset - (box.x + box.width / 2), y: box.y + box.height / 2 };
    };
    const inMenu = await middle('Switch to dark', '.tabbar', 12);
    for (const title of ['The Paper Compass', 'Tidewater']) {
      await openEbook(page, title);
      await showBars(page);
      const inBook = await middle('Dark page', '.reader');
      expect(Math.abs(inBook.x - inMenu.x), `${title}, across`).toBeLessThanOrEqual(2);
      expect(Math.abs(inBook.y - inMenu.y), `${title}, down`).toBeLessThanOrEqual(2);
      await page.getByRole('button', { name: 'Close book' }).click();
    }
  });

test('the pictures of a book, together and large', async ({ page }) => {
  await start(page);
  await openEbook(page, 'The Paper Compass');
  await showBars(page);
  await page.getByRole('button', { name: 'Contents', exact: true }).click();
  await page.getByRole('tab', { name: 'Pictures' }).click();
  await page.getByRole('button', { name: /^Show the picture on page/ }).first().click();
  await expect(page.locator('.reader-tile img')).toBeVisible();
  expect(await coloured(page)).toEqual([]);
  expect(await unreadable(page)).toEqual([]);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/ink-list.png` });
  await page.getByRole('button', { name: /^The map with no north/ }).click();
  await page.getByRole('button', { name: 'Pin', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Pinned', exact: true })).toBeVisible();
  expect(await coloured(page)).toEqual([]);
  expect(await unreadable(page)).toEqual([]);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/ink-large.png` });
});
