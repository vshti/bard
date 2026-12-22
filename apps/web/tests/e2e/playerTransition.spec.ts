/**
 * Expanding and collapsing the player: the background fades between the app
 * theme and the book's colours, and the small cover glides into the big one.
 */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo, openBook, samplePixels, wakePhone } from './helpers';

const BOOK = 'The Lantern Road';
const GROUP = '::view-transition-group(book-cover)';

/** Names of the running route-transition animations. */
const running = (page: Page) =>
  page.evaluate(() =>
    document.getAnimations().map((a) => (a.effect as KeyframeEffect).pseudoElement ?? '').filter((p) => p.startsWith('::view-transition')),
  );

/** Stops the transition halfway, so a slow machine sees the same frame. */
async function holdHalfway(page: Page): Promise<void> {
  await page.waitForFunction(() =>
    document.getAnimations().some((a) => (a.effect as KeyframeEffect).pseudoElement?.startsWith('::view-transition')),
  );
  await page.evaluate(() => {
    for (const a of document.getAnimations()) {
      if (!(a.effect as KeyframeEffect).pseudoElement?.startsWith('::view-transition')) continue;
      a.pause();
      a.currentTime = Number(a.effect!.getComputedTiming().duration) / 2;
    }
  });
}

const release = (page: Page) => page.evaluate(() => document.getAnimations().forEach((a) => a.playState === 'paused' && a.play()));

/** The class goes on with the address change and comes off with the last frame. */
const settled = (page: Page) => expect(page.locator('html')).not.toHaveClass(/player-transition/);

/** Opens the book once, then goes to Library, so the small player is there. */
async function libraryWithSmallPlayer(page: Page): Promise<void> {
  await gotoDemo(page);
  await openBook(page, BOOK);
  await settled(page);
  await page.evaluate(() => (location.hash = '#/library'));
  await expect(page.getByRole('button', { name: `Open player for ${BOOK}` })).toBeVisible();
  await settled(page);
}

test('expanding and collapsing glide the cover and fade the background', async ({ page }) => {
  await libraryWithSmallPlayer(page);
  const vp = page.viewportSize()!;
  // Free of text and covers on both screens, and coloured in the player.
  const spot: Array<[number, number]> = [vp.width < 900 ? [vp.width - 6, 101] : [1000, 600]];
  const red = async () => (await samplePixels(page, spot))[0]![0]!;
  const home = await red();

  await page.getByRole('button', { name: `Open player for ${BOOK}` }).click();
  await holdHalfway(page);
  expect(await running(page)).toContain(GROUP);
  const opening = await red();
  await release(page);
  await settled(page);
  const player = await red();
  expect(player - home).toBeGreaterThan(8);
  expect(opening).toBeGreaterThan(home + 1);
  expect(opening).toBeLessThan(player - 1);

  await wakePhone(page);
  await page.mouse.move(vp.width / 2, 200);
  await page.getByRole('button', { name: 'Collapse player' }).click();
  await holdHalfway(page);
  expect(await running(page)).toContain(GROUP);
  const closing = await red();
  await release(page);
  expect(closing).toBeGreaterThan(home + 1);
  expect(closing).toBeLessThan(player - 1);
  await expect(page.locator('.player')).toHaveCount(0);
});

test('with reduced motion it only fades: the cover does not travel', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await libraryWithSmallPlayer(page);
  await page.getByRole('button', { name: `Open player for ${BOOK}` }).click();
  await holdHalfway(page);
  expect(await running(page)).not.toContain(GROUP);
  await release(page);
  await expect(page.locator('.player')).toBeVisible();
});

test('a press during the transition ends it at once', async ({ page }) => {
  await libraryWithSmallPlayer(page);
  await page.getByRole('button', { name: `Open player for ${BOOK}` }).click();
  await holdHalfway(page); // paused, so only the press can end it
  await page.mouse.click(page.viewportSize()!.width / 2, 300);
  await settled(page);
  await expect(page.locator('.player')).toBeVisible();
});

test('moving between other screens does not animate', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await page.evaluate(() => {
    const w = window as unknown as { calls: number };
    w.calls = 0;
    const real = document.startViewTransition.bind(document);
    document.startViewTransition = ((cb: () => void) => (w.calls++, real(cb))) as typeof document.startViewTransition;
    location.hash = '#/settings';
  });
  await expect(page.locator('.settings-screen')).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { calls: number }).calls)).toBe(0);
});

test('collapsing returns to the same place in the list', async ({ page }) => {
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 420 });
  await libraryWithSmallPlayer(page);
  await page.evaluate(() => window.scrollTo(0, 120));
  const before = await page.evaluate(() => window.scrollY);
  expect(before).toBeGreaterThan(50);
  await page.getByRole('button', { name: `Open player for ${BOOK}` }).click();
  await expect(page.locator('.player')).toBeVisible();
  await settled(page);
  await page.evaluate(() => history.back());
  await expect(page.locator('.player')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(before);
});

test('going back at once ends on the right screen', async ({ page }) => {
  await libraryWithSmallPlayer(page);
  await page.evaluate(() => {
    location.hash = '#/player';
    setTimeout(() => (location.hash = '#/library'), 60);
  });
  await page.waitForTimeout(900);
  await expect(page.locator('.player')).toHaveCount(0);
  await expect(page.locator('.tile').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.className)).toBe('');
});
