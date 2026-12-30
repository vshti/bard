/** Plan 6.1: what stays beside the page on a large screen. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo } from './helpers';
import { keptUnits, openEbook, pageText, showBars, still } from './readerHelpers';

let errors: string[] = [];
test.beforeEach(async ({ page }, info) => {
  test.skip(info.project.name === 'phone', 'sets its own sizes');
  errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
});
test.afterEach(() => expect(errors).toEqual([]));

const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: true });
const left = (page: Page) => page.getByRole('complementary', { name: 'Side panel' });
const shot = async (page: Page, name: string): Promise<void> => void (process.env.SHOTS && (await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` })));

test('contents, bookmarks, pinned pages and search on the left, over a restart', async ({ page }) => {
  await gotoDemo(page);
  await openEbook(page, 'Tidewater');
  const wide = (await page.locator('.reader-page').boundingBox())!.width;
  await button(page, 'Show side panel').click();
  await expect(left(page).getByRole('tab', { name: 'Contents' })).toHaveAttribute('aria-selected', 'true');
  const box = (await page.locator('.reader-page').boundingBox())!;
  expect(box.x).toBe(320);
  expect(box.width).toBe(wide - 320);
  await left(page).getByRole('button', { name: /^The First Crossing/ }).click();
  await expect.poll(() => pageText(page)).toContain('Marit untied');
  await expect(left(page).locator('.current')).toContainText('The First Crossing');
  await shot(page, 'left-contents');

  // The page beside it turns, and the panel stays.
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => keptUnits(page, 'demo-tidewater')).toBeGreaterThan(0);
  await still(page);
  await expect(left(page)).toBeVisible();

  await left(page).getByRole('tab', { name: 'Pinned' }).click();
  await left(page).getByRole('button', { name: 'Pin this page' }).click();
  await expect(left(page).getByRole('button', { name: 'Go to this page' })).toBeVisible();
  await expect.poll(async () => (await page.locator('.reader-page').boundingBox())!.x).toBe(320);
  await still(page);
  await shot(page, 'left-pinned');

  await showBars(page);
  await button(page, 'Bookmarks').click(); // at the foot: its tab, no sheet
  await expect(left(page).locator('.reader-mark')).toHaveCount(1);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await shot(page, 'left-marks');
  await left(page).getByRole('tab', { name: 'Search' }).click();
  await left(page).getByRole('searchbox').fill('ferry before');
  await expect(left(page).locator('.reader-hit').first()).toBeVisible();
  await left(page).locator('.reader-hit').nth(1).click();
  await expect(left(page).locator('.reader-hit').first()).toBeVisible();
  await expect(button(page, /^Back to page/)).toBeVisible();

  await button(page, 'Close book').click();
  await openEbook(page, 'Tidewater');
  await expect(left(page).getByRole('tab', { name: 'Search' })).toHaveAttribute('aria-selected', 'true');
  await button(page, 'Close side panel').click();
  await expect(left(page)).toHaveCount(0);
  await expect.poll(async () => (await page.locator('.reader-page').boundingBox())!.x).toBe(0);
  await button(page, 'Contents').click();
  await expect(left(page).getByRole('tab', { name: 'Contents' })).toHaveAttribute('aria-selected', 'true'); // there again, and no sheet
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('a page turned in the instant the panel closes is a whole page', async ({ page }) => {
  await gotoDemo(page);
  await openEbook(page, 'The Paper Compass');
  await still(page);
  for (const key of ['ArrowRight', 'ArrowRight', 'ArrowLeft']) {
    if (!(await left(page).isVisible())) {
      await showBars(page);
      await button(page, 'Contents').click();
    }
    await expect.poll(async () => (await page.locator('.reader-page').boundingBox())!.x).toBe(320);
    await still(page);
    // Both at once: the slide has begun when the page gets its new width.
    await page.evaluate((k) => {
      document.querySelector('.reader-page')!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
      requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector<HTMLElement>('[aria-label="Close side panel"]')!.click()));
    }, key);
    await expect(left(page)).toHaveCount(0);
    await still(page);
  }
});

test('nothing moves from tab to tab, and the edge is dragged to another width that stays', async ({ page }) => {
  await gotoDemo(page);
  await openEbook(page, 'Tidewater');
  await expect(page.locator('.reader-head.narrated')).toBeVisible(); // Read and Listen are there
  await button(page, 'Show side panel').click();
  const places = () =>
    page.locator('.reader-page, .reader-side, .reader-side-head button, .reader-side-body, .reader-head button').evaluateAll((all) => all.map((el) => [el.textContent!.slice(0, 9), ...Object.values(el.getBoundingClientRect().toJSON() as object)].join()));
  const first = await places();
  await left(page).getByRole('tab', { name: 'Pinned' }).click();
  await left(page).getByRole('button', { name: 'Pin this page' }).click();
  await expect(left(page).getByRole('button', { name: 'Go to this page' })).toBeVisible();
  const boxes = (all: string[]) => all.map((one) => one.replace(/^[^,]*,/, ''));
  expect(boxes(await places())).toEqual(boxes(first));
  for (const name of ['Bookmarks', 'Search', 'Contents']) {
    await left(page).getByRole('tab', { name }).click();
    expect(boxes(await places()), name).toEqual(boxes(first));
  }

  const wide = async () => (await left(page).boundingBox())!.width;
  const text = async () => (await page.locator('.reader-page').boundingBox())!.x;
  const edge = page.getByRole('separator', { name: 'Width of the side panel' });
  const drag = async (to: number): Promise<void> => {
    const at = (await edge.boundingBox())!;
    await page.mouse.move(at.x + 8, 300);
    await page.mouse.down();
    await page.mouse.move(to - 60, 300);
    await page.mouse.move(to, 300);
  };
  const place = await keptUnits(page, 'demo-tidewater');
  await drag(520);
  const held = await wide();
  expect(held).toBeGreaterThan(480);
  expect(await text()).toBe(320); // the page waits
  await page.mouse.up();
  await expect.poll(text).toBe(held);
  await drag(50);
  await page.mouse.up();
  await expect.poll(text).toBe(312);
  await left(page).getByRole('tab', { name: 'Pinned' }).click();
  await shot(page, 'left-narrow');
  const last = (await left(page).getByRole('tab', { name: 'Search' }).boundingBox())!;
  expect(last.x + last.width).toBeLessThanOrEqual((await button(page, 'Close side panel').boundingBox())!.x + 0.5);
  const pinned = async () => (await page.locator('.reader-docked').boundingBox())!.width;
  const before = await pinned();
  await drag(560);
  expect(await pinned()).toBeCloseTo(before, 0);
  await page.mouse.up();
  const kept = await wide();
  await expect.poll(text).toBe(kept);
  await expect(edge).not.toBeFocused(); // the arrow keys still turn the page
  await still(page);
  await shot(page, 'left-wide');
  expect(await keptUnits(page, 'demo-tidewater')).toBe(place);
  await button(page, 'Close book').click();
  await openEbook(page, 'Tidewater');
  expect(await wide()).toBe(kept);
});

test('a narrated book is listened to from the foot of the page, beside the panel too', async ({ page }) => {
  await gotoDemo(page);
  await openEbook(page, 'Tidewater');
  await button(page, 'Show side panel').click();
  await expect(button(page, 'Show audio panel')).toHaveCount(0);
  await left(page).getByRole('button', { name: /^The First Crossing/ }).click();
  await expect.poll(() => pageText(page)).toContain('Marit untied');
  await showBars(page);
  await page.locator('.reader-tools').getByRole('button', { name: 'Play narration' }).click();
  await expect(button(page, 'Pause narration')).toBeVisible();
});

/** iPads upright and lying, and a computer. */
for (const [width, height] of [[768, 1024], [1024, 768], [1180, 820], [1440, 900]] as const) {
  test(`nothing overlaps or is cut with the panel at ${width}×${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await gotoDemo(page);
    await openEbook(page, 'Tidewater');
    const check = async (): Promise<void> => {
      const boxes = await page.locator('.reader button').filter({ visible: true }).evaluateAll((all) => all.filter((el) => !el.closest('.reader-rows')).map((el) => ({ name: el.ariaLabel ?? el.textContent, ...el.getBoundingClientRect().toJSON() }) as { name: string; left: number; right: number; top: number; bottom: number }));
      for (const a of boxes) {
        expect(a.left, a.name).toBeGreaterThanOrEqual(0);
        expect(a.right, a.name).toBeLessThanOrEqual(width);
        expect(a.bottom, a.name).toBeLessThanOrEqual(height);
        for (const b of boxes) {
          if (a === b) continue;
          const apart = a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5;
          expect(apart, `${a.name} and ${b.name}`).toBe(true);
        }
      }
      expect((await page.locator('.reader-page').boundingBox())!.width).toBeGreaterThanOrEqual(400);
    };
    await check();
    await button(page, 'Show side panel').click();
    await expect(left(page)).toBeVisible();
    await still(page);
    await check();
    await shot(page, `panels-${width}`);
  });
}

test('a phone on its side, and a small window, stay as they were', async ({ page }) => {
  await page.setViewportSize({ width: 932, height: 430 });
  await gotoDemo(page);
  await openEbook(page, 'Tidewater');
  await expect(button(page, 'Show side panel')).toHaveCount(0);
  await expect(button(page, 'Pinned pages')).toBeVisible();
});
