/** A phone on its side: everything of the player is within the window, beside the cover. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo, openBook, type Scenario } from './helpers';

/** Narrower and wider than where Bard takes a window for a computer's. */
const SIZES = [{ width: 740, height: 360 }, { width: 844, height: 390 }, { width: 915, height: 412 }];

async function openLow(page: Page, size: { width: number; height: number }, scenario: Scenario, controls = 'auto'): Promise<void> {
  await page.setViewportSize(size);
  await page.addInitScript((mode) => localStorage.setItem('bard-player-controls', mode), controls);
  await gotoDemo(page, { scenario });
  await openBook(page, 'The Lantern Road');
}
/** Shows the controls by a tap on the cover. */
async function wake(page: Page): Promise<void> {
  const box = (await page.locator('.player-cover-wrap').boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator('.ctl-group')).not.toHaveClass(/ctl-hidden/);
  await page.waitForTimeout(700);
}
async function expectInside(page: Page, selector: string): Promise<void> {
  const { width, height } = page.viewportSize()!;
  for (const box of await page.locator(selector).evaluateAll((all) => all.map((el) => el.getBoundingClientRect().toJSON() as DOMRect))) {
    expect(box.top).toBeGreaterThanOrEqual(0);
    expect(box.bottom).toBeLessThanOrEqual(height);
    expect(box.right).toBeLessThanOrEqual(width);
  }
}

for (const size of SIZES) {
  test(`${size.width} × ${size.height}: every control is in sight, beside the cover`, async ({ page }) => {
    await openLow(page, size, 'library');
    await wake(page);
    await expectInside(page, '.player :is(.ctl, .tb, .pl-slider, .player-title, .player-cover-wrap)');
    const cover = (await page.locator('.player-cover-wrap').boundingBox())!;
    const play = page.locator('.player .ctl-play');
    expect((await play.boundingBox())!.x).toBeGreaterThan(cover.x + cover.width);
    await play.click();
    await expect(play).toHaveAttribute('aria-label', 'Pause');
  });

  test(`${size.width} × ${size.height}: the text gives its place to the controls`, async ({ page }) => {
    await openLow(page, size, 'spoken');
    await wake(page);
    await expectInside(page, '.player :is(.ctl, .tb, .pl-slider)');
    await expect(page.locator('.wheel')).toHaveCSS('opacity', '0');
    await page.mouse.move(5, 5);
    await expect(page.locator('.ctl-group')).toHaveClass(/ctl-hidden/, { timeout: 8000 });
    await expect(page.locator('.wheel')).toHaveCSS('opacity', '1');
    const wheel = (await page.locator('.wheel').boundingBox())!;
    const info = (await page.locator('.fi-chapter').boundingBox())!;
    expect(info.y).toBeGreaterThanOrEqual(wheel.y + wheel.height - 2);
    await expectInside(page, '.wheel, .focus-info, .player-cover-wrap');
  });
}

test('controls that always show leave the text the place of the cover', async ({ page }) => {
  await openLow(page, SIZES[1]!, 'spoken', 'pin');
  await page.waitForTimeout(700);
  await expect(page.locator('.wheel')).toHaveCSS('opacity', '1');
  const wheel = (await page.locator('.wheel').boundingBox())!;
  const play = (await page.locator('.player .ctl-play').boundingBox())!;
  const title = (await page.locator('.player .pl-slider').first().boundingBox())!;
  expect(wheel.x + wheel.width).toBeLessThan(title.x);
  expect(play.y + play.height).toBeLessThan(SIZES[1]!.height);
});
