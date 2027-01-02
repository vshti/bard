/** Plan 1.4 Task 4: the desktop chapter drawer, in a real layout. */
import { expect, test, type Page } from '@playwright/test';
import { begin, gotoDemo, openBook, wakePhone } from './helpers';

const BOOK = 'The Lantern Road'; // three 60 s chapters, opened 12 s into the second
const drawer = (page: Page) => page.getByRole('dialog', { name: 'Chapters, bookmarks and history' });
const listButton = (page: Page) => page.getByRole('button', { name: 'Chapter list' });
const pill = (page: Page) => page.locator('.player-pill');

async function settled(page: Page): Promise<void> {
  await expect(drawer(page)).toBeVisible();
  await drawer(page).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
}

test.describe('desktop', () => {
  test.beforeEach(async ({ page }, info) => {
    test.skip(info.project.name !== 'desktop', 'the drawer is desktop-only');
    await gotoDemo(page);
  });

  test('the list button and the pill both open it, 300 px wide and full height', async ({ page }) => {
    await openBook(page, BOOK);
    for (const width of [900, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      for (const opener of [listButton(page), pill(page)]) {
        await opener.click();
        await settled(page);
        expect(await drawer(page).boundingBox()).toEqual({ x: width - 300, y: 0, width: 300, height: 800 });
        await page.keyboard.press('Escape');
        await expect(drawer(page)).toHaveCount(0);
      }
    }
  });

  test('nothing under it moves', async ({ page }) => {
    await openBook(page, BOOK);
    const parts = ['.player-cover-wrap', '.player-title', '.player-stack', '.player-top', '.sidebar'];
    const boxes = () => Promise.all(parts.map((sel) => page.locator(sel).boundingBox()));
    const before = await boxes();
    await listButton(page).click();
    await settled(page);
    expect(await boxes()).toEqual(before);
  });

  test('Escape, × and a click on the scene close it and focus goes back', async ({ page }) => {
    await openBook(page, BOOK);
    const playing = await page.locator('.player .ctl-play').getAttribute('aria-label');
    const play = (await page.locator('.player .ctl-play').boundingBox())!;
    const closers = [
      () => page.keyboard.press('Escape'),
      () => drawer(page).getByRole('button', { name: 'Close' }).click(),
      () => page.mouse.click(play.x + play.width / 2, play.y + play.height / 2), // right on Play
    ];
    for (const opener of [listButton(page), pill(page)]) {
      for (const close of closers) {
        await opener.click();
        await settled(page);
        expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
        await close();
        await expect(drawer(page)).toHaveCount(0);
        await expect(opener).toBeFocused();
      }
    }
    expect(await page.locator('.player .ctl-play').getAttribute('aria-label')).toBe(playing);
  });

  test('picking a chapter jumps there and leaves it open', async ({ page }) => {
    await openBook(page, BOOK);
    await listButton(page).click();
    await expect(drawer(page).locator('[aria-current="true"]')).toHaveText(/Two/);
    await expect(drawer(page).locator('.done')).toHaveCount(1);
    await drawer(page).getByRole('button', { name: /Three/ }).click();
    await expect(drawer(page).locator('[aria-current="true"]')).toHaveText(/Three/);
    await expect(page.locator('.pill-text')).toHaveText('Chapter 3 of 3 · Three');
    await expect(drawer(page)).toBeVisible();
  });

  test('a long list scrolls inside, and Up next stays in view', async ({ page }) => {
    await page.evaluate(() => (location.hash = '#/library'));
    await page.getByRole('button', { name: 'Open series The Ember Trilogy' }).click();
    await begin(page, page.getByRole('button', { name: /^Book 1, Book 1 - Kindling/ })); // has a next book
    await expect(page.locator('.player')).toBeVisible();
    await listButton(page).click();
    await settled(page);
    await drawer(page).locator('.bm-list').evaluate((ul) => {
      for (let i = 0; i < 80; i++) ul.append(ul.firstElementChild!.cloneNode(true));
    });
    expect(await page.locator('.player-scene').evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);
    const list = drawer(page).locator('.drawer-scroll');
    expect(await list.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(1000);
    const next = (await drawer(page).locator('.drawer-next').boundingBox())!;
    expect(next.y + next.height).toBeLessThanOrEqual(800);
    expect(next.y).toBeGreaterThan(600);
    const box = (await list.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(next.y);
  });

  test('it opens at the current chapter and scrolls only its own list', async ({ page }) => {
    await openBook(page, BOOK);
    await listButton(page).click();
    await drawer(page).getByRole('button', { name: /Three/ }).click();
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1280, height: 200 }); // room for about two rows
    await page.evaluate(() => window.scrollTo(0, 0));
    await pill(page).evaluate((el: HTMLElement) => el.click()); // no scrolling to reach it
    await settled(page);
    const list = (await drawer(page).locator('.drawer-scroll').boundingBox())!;
    const row = (await drawer(page).locator('[aria-current="true"]').boundingBox())!;
    expect(row.y).toBeGreaterThanOrEqual(list.y - 0.5);
    expect(row.y + row.height).toBeLessThanOrEqual(list.y + list.height + 0.5);
    expect(await drawer(page).locator('.drawer-scroll').evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
  });

  test('controls and drawer stay when the idle time runs out', async ({ page }) => {
    await page.clock.install();
    await openBook(page, BOOK);
    await listButton(page).click();
    await expect(drawer(page)).toBeVisible();
    await page.clock.fastForward(5000);
    await expect(page.locator('.ctl-group')).not.toHaveClass(/ctl-hidden/);
    await expect(page.locator('.sidebar')).not.toHaveClass(/chrome-hidden/);
    await expect(drawer(page)).toBeVisible();
    await page.mouse.click(300, 300); // close it: they hide again
    await page.clock.fastForward(5000);
    await expect(page.locator('.ctl-group')).toHaveClass(/ctl-hidden/);
  });

  test('a bookmark added with Mark shows under Bookmarks and can be deleted', async ({ page }) => {
    await openBook(page, BOOK);
    await page.getByRole('button', { name: 'Add bookmark' }).click();
    await expect(page.locator('.toast')).toHaveText('Bookmark added');
    await listButton(page).click();
    await drawer(page).getByRole('tab', { name: 'Bookmarks' }).click();
    const del = drawer(page).getByRole('button', { name: 'Delete bookmark' });
    await expect(del).toHaveCount(1);
    const box = (await del.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(1280);
    await del.click();
    await expect(drawer(page).getByText('No bookmarks yet.')).toBeVisible();
  });

  test('it slides in, or just appears with reduced motion', async ({ page }) => {
    await openBook(page, BOOK);
    await listButton(page).click();
    await expect(drawer(page)).toHaveCSS('animation-duration', '0.3s');
    await expect(drawer(page)).not.toHaveCSS('animation-name', 'none');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(drawer(page)).toHaveCSS('animation-name', 'none');
  });

  test("outside the player the bar's chapter list opens at its button", async ({ page }) => {
    await openBook(page, BOOK);
    await page.evaluate(() => (location.hash = '#/library'));
    await page.getByRole('region', { name: 'Player bar' }).getByRole('button', { name: 'Chapters' }).click();
    await expect(page.locator('.popover .chapter-row').first()).toBeVisible();
    await expect(page.locator('.sheet')).toHaveCount(0);
    await expect(drawer(page)).toHaveCount(0);
  });
});

test('the phone keeps its sheet with tabs', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'phone-only');
  await gotoDemo(page);
  await openBook(page, BOOK);
  await wakePhone(page);
  await listButton(page).click();
  await expect(page.locator('.sheet')).toBeVisible();
  await expect(page.locator('.sheet').getByRole('tab')).toHaveText(['Chapters', 'Bookmarks', 'History']);
  await expect(drawer(page)).toHaveCount(0);
});
