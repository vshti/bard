/** Back after a jump that was a mistake: at once by the bar, and later by the history. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo, openBook, playerSettled, wakePhone } from './helpers';
import { openEbook, showBars } from './readerHelpers';

/** Where the book is, by the player itself. */
const at = (page: Page): Promise<number> =>
  page.evaluate(async () => {
    const path = '/src/ui/stores/app.ts';
    const { controllerState } = (await import(/* @vite-ignore */ path)) as typeof import('../../src/ui/stores/app');
    let ms = -1;
    controllerState.subscribe((s) => (ms = s?.bookMs ?? -1))();
    return ms;
  });
async function openList(page: Page): Promise<void> {
  await wakePhone(page);
  await page.locator('.player-pill').click();
}
async function inside(page: Page, selector: string): Promise<void> {
  const box = (await page.locator(selector).first().boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
}

test('a chapter tapped by mistake: the bar leads back to where the listener was', async ({ page }) => {
  await gotoDemo(page);
  await openBook(page, 'The Lantern Road');
  await page.evaluate(async () => {
    const path = '/src/ui/stores/app.ts';
    const { getAppContext } = (await import(/* @vite-ignore */ path)) as typeof import('../../src/ui/stores/app');
    await getAppContext()!.controller.seekBook(5_000);
  });
  await openList(page);
  await page.getByRole('button', { name: /^3\./ }).click();
  await expect.poll(() => at(page)).toBeGreaterThanOrEqual(120_000);
  await page.keyboard.press('Escape');
  const bar = page.locator('.moved-bar');
  await expect(bar).toContainText('Jumped to 2:00');
  await inside(page, '.moved-bar');
  await bar.getByRole('button', { name: 'Back to 0:05' }).click();
  await expect(bar).toHaveCount(0);
  expect(await at(page)).toBe(5_000);
});

test('the history of a narrated ebook has both ways, and leads there', async ({ page }) => {
  await gotoDemo(page, { scenario: 'statistics' });
  await openEbook(page, 'Tidewater');
  await showBars(page);
  await page.locator('.reader-head .read-listen').getByRole('button', { name: 'Listen' }).click();
  await playerSettled(page, 'open');
  await openList(page);
  await page.getByRole('tab', { name: 'History' }).click();
  const rows = page.locator('.past');
  await expect(rows.first()).toContainText(/^Yesterday, .* Read /);
  await expect(rows.filter({ hasText: 'Listened' }).first()).toBeVisible();
  await inside(page, '.past-ways');
  const go = rows.last().getByRole('button', { name: /^Go to where this began/ });
  const ms = (await go.innerText()).replace('Start ', '').split(':').reduce((sum, n) => sum * 60 + Number(n), 0) * 1000;
  const box = (await go.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  await go.click();
  await expect.poll(async () => Math.abs((await at(page)) - ms)).toBeLessThan(5_000);
});
