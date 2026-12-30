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
const right = (page: Page) => page.getByRole('complementary', { name: 'Audio panel' });
const shot = async (page: Page, name: string): Promise<void> => void (process.env.SHOTS && (await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` })));

test('contents, bookmarks, pinned pages and search on the left, over a restart', async ({ page }) => {
  await gotoDemo(page);
  await openEbook(page, 'Tidewater');
  const wide = (await page.locator('.reader-page').boundingBox())!.width;
  await button(page, 'Show side panel').click();
  await expect(left(page).getByRole('tab', { name: 'Contents' })).toHaveAttribute('aria-selected', 'true');
  const box = (await page.locator('.reader-page').boundingBox())!;
  expect(box.x).toBe(364);
  expect(box.width).toBe(wide - 364);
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
  await expect.poll(async () => (await page.locator('.reader-page').boundingBox())!.x).toBe(440);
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
  await expect(page.getByRole('dialog', { name: 'Contents' })).toBeVisible();
});

test('the voice on the right: before it ever spoke, while it speaks, and paused', async ({ page }) => {
  await gotoDemo(page);
  await openEbook(page, 'Tidewater');
  await button(page, 'Contents').click();
  await button(page, /^The First Crossing/).click();
  await expect.poll(() => pageText(page)).toContain('Marit untied');
  await button(page, 'Show audio panel').click();
  await expect(page.locator('.reader-tools').getByRole('button', { name: 'Play narration' })).toHaveCount(0);
  const bar = right(page).getByRole('slider', { name: 'Chapter position' });
  await expect(bar).toBeVisible();
  await expect(right(page).locator('.reader-voice-chapter')).toHaveText('The First Crossing');
  const start = Number(await bar.inputValue());
  await right(page).getByRole('button', { name: 'Play narration' }).click();
  await expect(right(page).getByRole('button', { name: 'Pause narration' })).toBeVisible();
  await expect.poll(async () => Number(await bar.inputValue())).toBeGreaterThan(start);
  await shot(page, 'right-playing');
  // They float: a gap on every side of the card.
  const card = (await right(page).boundingBox())!;
  const window_ = page.viewportSize()!;
  expect([card.y, window_.width - card.x - card.width, window_.height - card.y - card.height]).toEqual([12, 12, 12]);
  const text = (await page.locator('.reader-page').boundingBox())!;
  expect(card.x - text.x - text.width).toBe(12);

  await right(page).getByRole('button', { name: 'Next chapter' }).click();
  await expect(right(page).locator('.reader-voice-chapter')).toHaveText('Fog');
  await expect.poll(() => still(page)).toContain('Marit untied');
  await right(page).getByRole('button', { name: 'Pause narration' }).click();
  await expect(right(page).getByRole('button', { name: 'Play narration' })).toBeVisible();

  // Paused, it moves the place and the page, and there is a way back.
  const before = (await keptUnits(page, 'demo-tidewater'))!;
  await right(page).getByRole('button', { name: 'Next chapter' }).click();
  await expect(right(page).locator('.reader-voice-chapter')).toHaveText('The Surveyor’s Table');
  await expect.poll(() => keptUnits(page, 'demo-tidewater')).toBeGreaterThan(before);
  await showBars(page);
  await expect(button(page, /^Back to page/)).toBeVisible();
  const page1 = await still(page);
  await button(page, /^Back to page/).click();
  await expect.poll(() => keptUnits(page, 'demo-tidewater')).toBe(before);
  await expect.poll(() => still(page)).not.toBe(page1);
  await expect(right(page).locator('.reader-voice-chapter')).toHaveText('Fog');

  await right(page).getByRole('button', { name: 'Next chapter' }).click();
  await expect(right(page).locator('.reader-voice-chapter')).toHaveText('The Surveyor’s Table');
  await bar.focus();
  const first = Number(await bar.inputValue());
  for (let i = 0; i < 4; i++) await bar.press('ArrowRight');
  await expect.poll(async () => Number(await bar.inputValue())).toBe(first + 2000);
  const at = Number(await bar.inputValue());
  const high = Number(await bar.getAttribute('max'));
  const box = (await bar.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.6, box.y + box.height / 2);
  await expect.poll(async () => Number(await bar.inputValue())).toBeGreaterThan(Math.max(at, high * 0.4));
  // Play goes on from there.
  const paused = Number(await bar.inputValue());
  await right(page).getByRole('button', { name: 'Play narration' }).click();
  await expect.poll(async () => Number(await bar.inputValue())).toBeGreaterThan(paused);
  expect(Number(await bar.inputValue())).toBeLessThan(paused + high * 0.4);
});

test('a book without a voice has no audio panel, also when it was left open', async ({ page }) => {
  await gotoDemo(page);
  await openEbook(page, 'Tidewater');
  await button(page, 'Show audio panel').click();
  await expect(right(page)).toBeVisible();
  await button(page, 'Close book').click();
  await openEbook(page, 'The Paper Compass');
  await expect(right(page)).toHaveCount(0);
  await expect(button(page, 'Show audio panel')).toHaveCount(0);
});

/** iPads upright and lying, a computer, and a short window. `both`: they fit side by side. */
for (const [width, height, both] of [[768, 1024, false], [1024, 768, true], [1180, 820, true], [1440, 900, true]] as const) {
  test(`nothing overlaps or is cut with panels at ${width}×${height}`, async ({ page }) => {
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
    await button(page, 'Show audio panel').click();
    await expect(right(page).getByRole('slider')).toBeVisible();
    await check();
    await button(page, 'Show side panel').click();
    await expect(left(page)).toBeVisible();
    await expect(right(page)).toHaveCount(both ? 1 : 0);
    await still(page);
    await check();
    await shot(page, `panels-${width}`);
    if (!both) await button(page, 'Close side panel').click(); // the other comes back
    await expect(right(page)).toBeVisible();
  });
}

test('a phone on its side, and a small window, stay as they were', async ({ page }) => {
  await page.setViewportSize({ width: 932, height: 430 });
  await gotoDemo(page);
  await openEbook(page, 'Tidewater');
  await expect(button(page, 'Show side panel')).toHaveCount(0);
  await expect(button(page, 'Show audio panel')).toHaveCount(0);
  await expect(button(page, 'Pinned pages')).toBeVisible();
});
