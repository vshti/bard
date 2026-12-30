/** Plan 6.2: the sleep timer runs out in The Lantern Road (three chapters of 60 s), and Bard offers the way back. */
import { expect, test } from '@playwright/test';
import { gotoDemo, openBook, wakePhone } from './helpers';

test('after the timer has run out: back to where it was set, and forward again with Undo', async ({ page }) => {
  await gotoDemo(page);
  await openBook(page, 'The Lantern Road');
  await wakePhone(page);
  await page.getByRole('button', { name: /^Sleep timer/ }).first().click();
  await page.getByRole('button', { name: 'End of chapter' }).click();
  await page.keyboard.press('Escape');
  // From here on by the player itself: the book is short, and nobody waits for a minute of it.
  await page.evaluate(async () => {
    const path = '/src/ui/stores/app.ts';
    const { getAppContext } = (await import(/* @vite-ignore */ path)) as typeof import('../../src/ui/stores/app');
    const { controller } = getAppContext()!;
    await controller.seekBook(1_000);
    controller.setSleepTimer({ kind: 'endOfChapter' });
    await controller.seekBook(118_500);
    await controller.togglePlay();
  });
  const bar = page.locator('.nap-bar');
  await expect(bar).toContainText('Fell asleep? The timer stopped at 2:0');
  await expect(page.locator('.player .ctl-play')).toHaveAttribute('aria-label', 'Play');
  const back = bar.getByRole('button', { name: /^Timer set 0:01$/ });
  await expect(bar.getByRole('button')).toHaveCount(2); // the last touch was a second before the end
  const box = (await bar.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await back.click();
  await expect(bar).toContainText('Back at 0:01');
  await expect(page.locator('.cp-elapsed')).toHaveText('0:01');
  await bar.getByRole('button', { name: 'Undo' }).click();
  await expect(bar).toHaveCount(0);
  await expect(page.locator('.cp-elapsed')).toHaveText(/^0:0\d$/);
});
