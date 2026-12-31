/** A finger that slides up or down on the left or right of a book's page, with real touches. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo } from './helpers';
import { openEbook, pageText, showBars, still } from './readerHelpers';

test.beforeEach(({ browserName }, info) => test.skip(info.project.name !== 'phone' || browserName !== 'chromium', 'touch'));

/** From `x`, `y` by `dx`, `dy`, in small steps. `during` runs before the finger lifts. */
async function slide(page: Page, x: number, y: number, dx: number, dy: number, during?: () => Promise<void>): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const send = (type: string, touchPoints: Array<{ x: number; y: number }>) => cdp.send('Input.dispatchTouchEvent', { type: type as 'touchMove', touchPoints });
  await send('touchStart', [{ x, y }]);
  for (let i = 1; i <= 20; i++) await send('touchMove', [{ x: x + (dx * i) / 20, y: y + (dy * i) / 20 }]);
  await during?.();
  await send('touchEnd', []);
}
const veil = (page: Page): Promise<number> => page.evaluate(() => Number(document.querySelector<HTMLElement>('.reader-veil')?.style.opacity ?? 0));

async function onAPage(page: Page): Promise<string> {
  await gotoDemo(page);
  await openEbook(page, 'The Paper Compass');
  await still(page);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  return still(page);
}

for (const [where, side] of [['beside the text', 6], ['on the text', 60], ['on the text at the right', -60], ['beside it at the right', -6]] as const) {
  test(`down is darker and up is lighter, and the page stays: ${where}`, async ({ page }) => {
    const before = await onAPage(page);
    const x = side < 0 ? page.viewportSize()!.width + side : side;
    await slide(page, x, 300, 4, 200, async () => {
      await expect(page.locator('.reader-brightness')).toBeVisible();
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/brightness-${x}.png` });
    });
    const dark = await veil(page);
    expect(dark).toBeGreaterThan(0.2);
    await expect(page.locator('.reader-brightness')).toHaveCount(0);
    expect(await still(page)).toBe(before);
    await expect(page.locator('.reader-head')).toHaveCount(0);
    await slide(page, x, 500, 0, -100);
    expect(await veil(page)).toBeLessThan(dark);
    await slide(page, x, 700, 0, -500);
    await expect(page.locator('.reader-veil')).toHaveCount(0);
    expect(await still(page)).toBe(before);
  });
}

test('a swipe to the side still turns, and elsewhere or in a text that scrolls nothing gets darker', async ({ page }) => {
  const before = await onAPage(page);
  await slide(page, 60, 400, 250, 30);
  await expect.poll(() => still(page)).not.toBe(before);
  await slide(page, 210, 300, 0, 200);
  expect(await veil(page)).toBe(0);

  await showBars(page);
  await page.getByRole('button', { name: 'How the page looks' }).click();
  await page.getByRole('tab', { name: 'Page' }).click();
  await page.getByText('Scrolling', { exact: true }).click();
  await expect(page.getByRole('switch', { name: 'Slide at the sides for brightness' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await still(page).catch(() => '');
  const text = await pageText(page);
  await slide(page, 40, 600, 0, -350);
  await expect.poll(() => page.evaluate(() => (document.querySelector('.reader-page foliate-paginator') as unknown as { start: number }).start)).toBeGreaterThan(100);
  expect(text).not.toBe('');
  expect(await veil(page)).toBe(0);
});

test('the look settings give the own brightness back, and the rest of Bard was never darker', async ({ page }) => {
  await onAPage(page);
  await slide(page, 40, 300, 0, 200);
  const dark = await veil(page);
  await showBars(page);
  await page.getByRole('button', { name: 'Close book' }).click();
  await expect(page.locator('.reader-veil')).toHaveCount(0);
  await openEbook(page, 'The Paper Compass');
  expect(await veil(page)).toBe(dark);
  await showBars(page);
  await page.getByRole('button', { name: 'How the page looks' }).click();
  await page.getByRole('tab', { name: 'Page' }).click();
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/brightness-look.png` });
  await page.getByRole('button', { name: "Back to the screen's own brightness" }).click();
  await expect(page.locator('.reader-veil')).toHaveCount(0);
  await page.getByRole('slider', { name: 'Brightness' }).fill('50');
  expect(await veil(page)).toBeCloseTo(0.35);
});

test('of two fingers, the first one counts, also when it lifts first', async ({ page }) => {
  await onAPage(page);
  const cdp = await page.context().newCDPSession(page);
  const send = (type: string, touchPoints: Array<{ x: number; y: number; id: number }>) => cdp.send('Input.dispatchTouchEvent', { type: type as 'touchMove', touchPoints });
  const first = (y: number) => ({ x: 60, y, id: 1 });
  const second = (y: number) => ({ x: 60, y, id: 2 });
  await send('touchStart', [first(300)]);
  for (let y = 310; y <= 400; y += 10) await send('touchMove', [first(y)]);
  const dark = await veil(page);
  expect(dark).toBeGreaterThan(0.05);
  await send('touchStart', [first(400), second(700)]);
  await send('touchEnd', [second(700)]);
  await send('touchMove', [second(690)]);
  await send('touchEnd', []);
  expect(await veil(page)).toBe(dark);
  await expect(page.locator('.reader-brightness')).toHaveCount(0);
});
