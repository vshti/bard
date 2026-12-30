/** Plan 6.4: maps and PDFs of an audiobook, beside the player on wide screens and over it on others. */
import { expect, test } from '@playwright/test';
import { gotoDemo, openBook, wakePhone } from './helpers';

test('a map and a booklet, while the book stays at hand', async ({ page }) => {
  await gotoDemo(page);
  await openBook(page, 'The Quiet Engine');
  await wakePhone(page);
  await page.getByRole('button', { name: 'Maps and PDFs' }).click();
  const panel = page.locator('.maps-panel');
  await panel.getByRole('button', { name: 'Map of the Works' }).click();
  const map = panel.getByRole('img', { name: 'Map of the Works' });
  await expect(map).toBeVisible();
  await expect.poll(() => map.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
  const size = page.viewportSize()!;
  const box = (await panel.boundingBox())!;
  if (size.width >= 900) {
    const player = (await page.locator('.player .ctl-play').boundingBox())!;
    expect(player.x + player.width <= box.x || player.x >= box.x + box.width).toBe(true);
    expect(box.width).toBeGreaterThan(size.width / 3);
  } else {
    expect([Math.round(box.width), Math.round(box.height)]).toEqual([size.width, size.height]);
    await expect(panel.getByRole('button', { name: /^(Play|Pause)$/ })).toBeVisible();
  }

  // Larger by a double tap, and whole again.
  const area = panel.locator('.maps-area');
  await area.dblclick();
  await expect(map).toHaveAttribute('style', /scale\(3\)/);
  await area.dblclick();
  await expect(map).toHaveAttribute('style', /scale\(1\)/);

  await panel.getByRole('button', { name: 'Booklet' }).click();
  await expect(panel.locator('iframe[src^="blob:"]')).toBeVisible();
  await expect(panel.getByRole('link', { name: 'Open in Google Drive' })).toBeVisible();
  await panel.getByRole('button', { name: 'Close maps' }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.locator('.player .ctl-play')).toBeVisible();
});

test('Back closes the maps and not the player; another book has none', async ({ page }) => {
  await gotoDemo(page);
  await openBook(page, 'The Quiet Engine');
  await wakePhone(page);
  await page.getByRole('button', { name: 'Maps and PDFs' }).click();
  await expect(page.locator('.maps-panel')).toBeVisible();
  await page.waitForTimeout(300);
  if (page.viewportSize()!.width >= 900) {
    await page.locator('.player .tool-row').getByRole('button', { name: 'Speed' }).click();
    await page.keyboard.press('Escape');
    await expect(page.locator('.popover')).toHaveCount(0);
    await expect(page.locator('.maps-panel')).toBeVisible();
  }
  await page.keyboard.press('Escape');
  await expect(page.locator('.maps-panel')).toHaveCount(0);
  await expect(page.locator('.player .ctl-play')).toBeVisible();
  await gotoDemo(page);
  await openBook(page, 'The Lantern Road');
  await wakePhone(page);
  await expect(page.getByRole('button', { name: 'Maps and PDFs' })).toHaveCount(0);
});
