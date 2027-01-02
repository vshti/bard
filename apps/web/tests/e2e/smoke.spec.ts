/**
 * Plan 1.2 Task 16: the smoke steps that can run without a Google sign-in,
 * in demo mode (fake Drive, real app, real Chromium). The owner runs the
 * same steps against real Drive; see docs/spikes/2026-12-20-local-smoke.md.
 */
import { expect, test, type Page } from '@playwright/test';
import { begin, gotoDemo, playerSettled, openBook, wakePhone } from './helpers';

async function settled(page: Page, name: string) {
  const sheet = page.getByRole('dialog', { name });
  await expect(sheet).toBeVisible();
  await sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  return sheet;
}

async function closeSheet(page: Page, name: string): Promise<void> {
  const sheet = page.getByRole('dialog', { name });
  if (await sheet.isVisible()) await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
}

test('every player sheet does its job', async ({ page }) => {
  await gotoDemo(page);
  await openBook(page, 'The Lantern Road');
  const options = page.getByRole('navigation', { name: 'Player options' });

  // Speed: tap a preset. Phones open at rest (Task 8): wake before each sheet.
  await wakePhone(page);
  await options.getByRole('button', { name: 'Speed' }).click();
  await (await settled(page, 'Speed')).getByRole('button', { name: '1.5×', exact: true }).click();
  await closeSheet(page, 'Speed');
  await expect(options.getByRole('button', { name: 'Speed' })).toHaveText('1.5×');

  // Sleep: pick a duration; the label counts down. Plan 1.3 Task 7: the ☾ is
  // an icon (no text), and the label sits in its own span — the button also
  // carries whitespace text nodes, so anchor the regex on the span.
  await wakePhone(page);
  await options.getByRole('button', { name: 'Sleep timer' }).click();
  await (await settled(page, 'Sleep timer')).getByRole('button', { name: /15/ }).click();
  await closeSheet(page, 'Sleep timer');
  await expect(
    options.getByRole('button', { name: 'Sleep timer' }).locator('.tb-label'),
  ).toHaveText(/^1[45]:\d\d$/);

  // Chapters: jump to chapter 3 (the book is three 60 s chapters; we are 12 s into chapter 2).
  // Plan 1.3 Task 7: the opener is the chapter pill, not a bottom-row button.
  await wakePhone(page);
  await page.getByRole('button', { name: 'Chapters' }).click();
  // Plan 1.4 Task 4: the chapter drawer on desktop, the sheet on phones.
  const wide = page.viewportSize()!.width >= 900;
  const chapters = await settled(page, wide ? 'Chapters, bookmarks and history' : 'Chapters');
  await chapters.getByRole('button', { name: /^3\. / }).click();
  await page.keyboard.press('Escape');
  await expect(chapters).toBeHidden();
  await expect(page.locator('.cp-elapsed')).toHaveText(/^0:0\d$/);
});

test('the book menu downloads and marks finished', async ({ page }) => {
  await gotoDemo(page);
  await openBook(page, 'The Lantern Road');
  const openMenu = async () => {
    await wakePhone(page); // the top bar is pointer-events:none at rest
    await page.getByRole('button', { name: 'Book menu' }).click();
    return page.getByRole('navigation', { name: /^Actions for The Lantern Road/ });
  };
  let menu = await openMenu();
  await menu.getByRole('button', { name: /^Download \(/ }).click();
  await expect(menu).toBeHidden(); // the menu closes as the download starts
  menu = await openMenu();
  await expect(menu.getByRole('button', { name: /Downloading…|Remove download/ })).toBeVisible();
  await expect(menu.getByRole('button', { name: /Remove download/ })).toBeVisible({ timeout: 15_000 });
  await menu.getByRole('button', { name: /Mark finished/ }).click();
  await expect(menu).toBeHidden();
  await page.getByRole('dialog', { name: 'You finished The Lantern Road' }).getByRole('button', { name: 'Done' }).click();
  menu = await openMenu();
  await expect(menu.getByRole('button', { name: /Mark unfinished/ })).toBeVisible();
});

test('the tab bar is hidden on the full player', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'the tab bar is phone-only');
  await gotoDemo(page, { hash: '#/library' });
  await expect(page.getByRole('navigation', { name: 'Tabs' })).toBeVisible();
  await openBook(page, 'The Lantern Road');
  await expect(page.getByRole('navigation', { name: 'Tabs' })).toBeHidden();
});

test('a double tap on two books on a slow network opens the second at its own position', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library', latency: 400 });
  const lantern = page.getByRole('button', { name: /^The Lantern Road,/ });
  const quiet = page.getByRole('button', { name: /^The Quiet Engine,/ });
  await expect(lantern).toBeVisible();
  await begin(page, lantern);
  // The player covers the grid on a phone; tap the second book from Library again at once.
  await page.evaluate(() => (location.hash = '#/library'));
  await begin(page, quiet);
  await expect(page.locator('.player')).toContainText('The Quiet Engine');
  // Give the first open's late network replies time to land: nothing changes.
  await page.waitForTimeout(2_000);
  await expect(page.locator('.player')).toContainText('The Quiet Engine');
  // It plays since the tap, from its beginning; the first book was left at 0:12.
  await expect(page.locator('.cp-elapsed')).toHaveText(/^0:0[0-9]$/);
  await expect(page.locator('.player .ctl-play')).toHaveAttribute('aria-label', 'Pause');
});

test('an offline relaunch still shows the Continue hero', async ({ page }) => {
  await gotoDemo(page, { scenario: 'offline', hash: '#/' });
  const hero = page.getByRole('region', { name: 'Continue listening' });
  await expect(hero).toBeVisible();
  await expect(hero).toContainText('The Lantern Road');
});

test('a book that loads slowly does not pull the player over the screen gone to meanwhile', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library', latency: 1000 });
  await begin(page, page.getByRole('button', { name: /^The Lantern Road,/ }));
  await page.evaluate(() => (location.hash = '#/settings'));
  await expect(page.getByRole('button', { name: 'Open player for The Lantern Road' })).toBeVisible();
  // The small player is there one Drive answer before the book is open.
  await page.waitForTimeout(2_000);
  expect(await page.evaluate(() => location.hash)).toBe('#/settings');
  await expect(page.locator('.player')).toHaveCount(0);
});

test('a player collapsed while the next book loads stays closed', async ({ page }) => {
  test.skip(page.viewportSize()!.width < 900, 'Up next is in the wide drawer');
  await gotoDemo(page, { hash: '#/library', latency: 1000 });
  await page.getByRole('button', { name: 'Open series The Ember Trilogy' }).click();
  await begin(page, page.getByRole('button', { name: /^Book 1, Book 1 - Kindling/ }));
  await playerSettled(page, 'open');
  await page.locator('.player').getByRole('button', { name: 'Chapter list' }).click();
  const next = page.locator('.drawer-next button');
  const title = (await next.locator('.drawer-next-title').innerText()).trim();
  await next.click();
  await page.locator('.player').getByRole('button', { name: 'Collapse player' }).click();
  await playerSettled(page, 'closed');
  await expect(page.getByRole('button', { name: `Open player for ${title}` })).toBeVisible();
  await page.waitForTimeout(2_000); // as above
  await expect(page.locator('.player')).toHaveCount(0);
});
