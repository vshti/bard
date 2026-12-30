/** Plan 4.2 Task 7: bookmarks, and pages that stay beside the text. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo } from './helpers';
import { keptUnits, openEbook, pageText, showBars, still } from './readerHelpers';

/** What the pinned page holds: its text, and how many pictures. */
const paneText = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const pager = document.querySelector('.reader-pane foliate-paginator') as unknown as { getContents(): Array<{ doc: Document }> } | null;
    const body = pager?.getContents()[0]?.doc.body;
    return body ? `${body.textContent} ${body.querySelectorAll('img').length} pictures` : '';
  });

test('pin a map and a list of people, and read on beside them', async ({ page }, info) => {
  // A larger screen has its panel (readerPanels.spec.ts).
  if (info.project.name === 'desktop') await page.setViewportSize({ width: 1280, height: 590 });
  await gotoDemo(page);
  await openEbook(page, 'Tidewater');
  await page.getByRole('button', { name: 'Pinned pages' }).click(); // none yet: the list
  await page.getByRole('button', { name: 'Pin this page' }).click();
  const sheet = page.getByRole('dialog', { name: 'Bookmarks' });
  await expect(sheet.locator('.reader-mark')).toContainText('Map of the Sound');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Contents' }).click();
  await page.getByRole('button', { name: /People of Tidewater/ }).click();
  await expect.poll(() => pageText(page)).toContain('Marit Reed');
  await page.getByRole('button', { name: 'Bookmarks' }).click();
  await sheet.getByRole('button', { name: 'Pin this page' }).click();
  await expect(sheet.locator('.reader-mark')).toHaveCount(2);
  await page.screenshot({ path: info.outputPath('list.png') });
  await sheet.getByRole('button', { name: 'Rename People of Tidewater' }).click();
  await page.getByRole('textbox', { name: 'Name of the bookmark' }).fill('Who is who');
  await page.keyboard.press('Enter');
  await expect(sheet.locator('.reader-mark').nth(1)).toContainText('Who is who');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Contents' }).click();
  await page.getByRole('button', { name: /The First Crossing/ }).click();
  await expect.poll(() => pageText(page)).toContain('Marit untied');
  await page.keyboard.press('ArrowRight');
  await still(page);
  await expect.poll(() => keptUnits(page, 'demo-tidewater')).toBeGreaterThan(0);
  const units = await keptUnits(page, 'demo-tidewater');
  await showBars(page);
  await page.getByRole('button', { name: 'Pinned pages' }).click();
  const pane = page.getByRole('region', { name: 'Pinned pages' });
  await expect(pane.getByRole('tab')).toHaveCount(2);
  await pane.getByRole('tab', { name: 'Who is who' }).click();
  await expect.poll(() => paneText(page)).toContain('Marit Reed');
  await still(page);
  await page.screenshot({ path: info.outputPath('pane.png') });
  await pane.getByRole('tab', { name: 'Map of the Sound' }).click();
  await expect.poll(() => paneText(page)).toContain('1 pictures');
  await page.screenshot({ path: info.outputPath('pane-map.png') });
  const box = (await pane.locator('.reader-pane-view').boundingBox())!;
  await page.mouse.move(box.x + 60, box.y + 60);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -200);
  await page.keyboard.up('Control');
  await expect.poll(async () => (await pane.locator('.reader-pane-view').boundingBox())!.width).toBeGreaterThan(box.width * 1.3);
  await page.mouse.wheel(0, 150);
  await page.waitForTimeout(700);
  expect(await keptUnits(page, 'demo-tidewater')).toBe(units);

  // The text beside it turns.
  const at = (await page.locator('.reader-page').boundingBox())!;
  const before = await still(page);
  await page.mouse.click(at.x + at.width - 15, at.y + at.height / 2);
  await expect.poll(() => pageText(page)).not.toBe(before);
  await expect.poll(() => keptUnits(page, 'demo-tidewater')).toBeGreaterThan(units!);

  await pane.getByRole('button', { name: 'Go to this page' }).click();
  await expect.poll(() => pageText(page)).toContain('Map of the Sound');
  await page.getByRole('button', { name: 'Back to your page' }).click();
  await still(page);
  await pane.getByRole('button', { name: 'Unpin' }).click();
  await expect(pane.getByRole('tab')).toHaveCount(1);
  await pane.getByRole('button', { name: 'Close pinned page' }).click();
  await expect(pane).toHaveCount(0);

  await showBars(page);
  await page.getByRole('button', { name: 'Close book' }).click();
  await openEbook(page, 'Tidewater');
  await still(page);
  await page.getByRole('button', { name: 'Bookmarks' }).click();
  await expect(sheet.getByText('Who is who')).toBeVisible();
  await expect(sheet.locator('.reader-mark')).toHaveCount(2);
});
