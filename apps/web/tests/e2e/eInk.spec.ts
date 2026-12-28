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
const running = (page: Page): Promise<string[]> =>
  page.evaluate(() => document.getAnimations().map((a) => (a.effect as KeyframeEffect).target?.outerHTML.slice(0, 150) ?? '?'));

test('every screen is black on white', async ({ page }) => {
  await start(page);
  for (const hash of ['#/', '#/library', '#/series', '#/downloads', '#/finished', '#/settings', '#/folders']) {
    await page.evaluate((h) => (location.hash = h), hash);
    await expect(page.locator('main, .content').first()).toBeVisible();
    await page.waitForTimeout(300);
    expect(await coloured(page), hash).toEqual([]);
    expect(await running(page), hash).toEqual([]);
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
