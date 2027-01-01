/**
 * Plan 1.7 Task 2: the player is a layer over the library. It slides up from
 * the small player and back, the cover glides between its two places, and the
 * library underneath keeps its place and stays out of reach.
 */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo, openBook, playerSettled, samplePixels, wakePhone } from './helpers';

const BOOK = 'The Lantern Road';
const openButton = (page: Page) => page.getByRole('button', { name: `Open player for ${BOOK}` });

type Layer = { grab(): void; release(t: 'open' | 'closed'): void; progress: { subscribe(fn: (p: number) => void): () => void } };

/** Arranges that the next movement stops somewhere on the way, as a finger would stop it. */
async function catchMidway(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const path = '/src/ui/playerLayer.ts';
    const { playerLayer } = (await import(/* @vite-ignore */ path)) as { playerLayer: Layer };
    const w = window as unknown as { __layer: Layer; __caught: number };
    w.__layer = playerLayer;
    w.__caught = 0;
    const stop = playerLayer.progress.subscribe((p) => {
      if (w.__caught || p <= 0.35 || p >= 0.9) return;
      w.__caught = p;
      queueMicrotask(() => (stop(), playerLayer.grab()));
    });
  });
}
async function caught(page: Page): Promise<number> {
  await page.waitForFunction(() => (window as unknown as { __caught: number }).__caught > 0);
  return page.evaluate(() => (window as unknown as { __caught: number }).__caught);
}
const letGo = (page: Page, target: 'open' | 'closed') =>
  page.evaluate((t) => (window as unknown as { __layer: Layer }).__layer.release(t), target);

const boxOf = async (page: Page, selector: string) => (await page.locator(selector).boundingBox())!;
const focusedIn = (page: Page, selector: string) =>
  page.evaluate((s) => document.activeElement?.closest(s) !== null && document.activeElement !== document.body, selector);
const setAuth = (page: Page, state: string) =>
  page.evaluate(async (state) => {
    const path = '/src/ui/stores/app.ts';
    const m = (await import(/* @vite-ignore */ path)) as { authState: { set(v: string): void } };
    m.authState.set(state);
  }, state);

/** Opens the book once, then goes back to Library, so the small player is there. */
async function libraryWithSmallPlayer(page: Page, scenario: 'library' | 'follow' = 'library'): Promise<void> {
  await gotoDemo(page, { scenario });
  await openBook(page, BOOK);
  await page.evaluate(() => (location.hash = '#/library'));
  await playerSettled(page, 'closed');
  await expect(openButton(page)).toBeVisible();
}

test('halfway, the cover is between its two places and the library shows behind', async ({ page }) => {
  await libraryWithSmallPlayer(page);
  const { width, height } = page.viewportSize()!;
  const small = await boxOf(page, '.mini-cover, .pbar-cover');
  const bar = await boxOf(page, '.mini, .pbar');
  const spot: Array<[number, number]> = [[width - 6, 20]];
  const [home] = await samplePixels(page, spot);
  const tile = await boxOf(page, '.tile >> nth=0');

  await catchMidway(page);
  await openButton(page).click();
  const p = await caught(page);
  const cover = await boxOf(page, '.player-cover-wrap');
  const scene = await boxOf(page, '.player-scene');
  expect(scene.y).toBeCloseTo((1 - p) * bar.y, 0);
  expect(scene.height).toBeCloseTo(height, 1);
  await expect(page.locator('.tile').first()).toBeVisible();
  expect(await boxOf(page, '.tile >> nth=0')).toEqual(tile); // with or without the page's scrollbar
  expect((await samplePixels(page, spot))[0]).toEqual(home); // above the scene

  await letGo(page, 'open');
  await playerSettled(page, 'open');
  const big = await boxOf(page, '.player-cover-wrap');
  const between = (a: number, b: number) => b + (a - b) * p;
  expect(cover.width).toBeCloseTo(between(big.width, small.width), 0);
  expect(cover.x + cover.width / 2).toBeCloseTo(between(big.x + big.width / 2, small.x + small.width / 2), 0);
  expect(cover.y + cover.height / 2).toBeCloseTo(between(big.y + big.height / 2, small.y + small.height / 2), 0);
  expect((await samplePixels(page, spot))[0]).not.toEqual(home);

  // And back, from the button.
  await wakePhone(page);
  await page.mouse.move(width / 2, 200);
  await catchMidway(page);
  await page.getByRole('button', { name: 'Collapse player' }).click();
  await caught(page);
  const shrinking = await boxOf(page, '.player-cover-wrap');
  expect(shrinking.width).toBeGreaterThan(small.width + 1);
  expect(shrinking.width).toBeLessThan(big.width - 1);
  await letGo(page, 'closed');
  await playerSettled(page, 'closed');
  expect(await page.evaluate(() => location.hash)).toBe('#/library');
});

test('with reduced motion it is open within one frame', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await libraryWithSmallPlayer(page);
  const open = await page.evaluate(
    () =>
      new Promise<boolean>((done) => {
        window.addEventListener('hashchange', () => requestAnimationFrame(() => done(document.querySelector('.app-shell.player-open .player') !== null)), { once: true });
        location.hash = '#/player';
      }),
  );
  expect(open).toBe(true);
  expect(await page.locator('.player-scene').evaluate((el) => getComputedStyle(el).transform)).toBe('none');
  await page.evaluate(() => history.back());
  await playerSettled(page, 'closed');
});

test('a click while it moves presses nothing', async ({ page }) => {
  await libraryWithSmallPlayer(page);
  await catchMidway(page);
  await openButton(page).click();
  await caught(page);
  // Play from the keyboard, and the tile that shows above the scene.
  const label = () => page.locator('.player .ctl-play').getAttribute('aria-label');
  const before = await label();
  await page.evaluate(() => (document.querySelector('.player .ctl-play') as HTMLElement).click());
  const tile = await boxOf(page, '.tile >> nth=0');
  await page.mouse.click(tile.x + tile.width / 2, tile.y + 5);
  expect(await label()).toBe(before);
  await letGo(page, 'open');
  await playerSettled(page, 'open');
  await expect(page.locator('.player')).toContainText(BOOK);
});

test('moving between other screens does not involve the player', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await page.evaluate(() => {
    const w = window as unknown as { seen: number };
    w.seen = 0;
    new MutationObserver(() => (w.seen += document.querySelector('.player') ? 1 : 0)).observe(document.body, { childList: true, subtree: true });
    location.hash = '#/settings';
  });
  await expect(page.locator('.settings-screen')).toBeVisible();
  await expect(page.locator('.library-screen')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { seen: number }).seen)).toBe(0);
});

for (const how of ['the button', 'Back'] as const) {
  test(`collapsing by ${how} returns to the same place in the list, with the focus on the open button`, async ({ page }) => {
    await page.setViewportSize({ width: page.viewportSize()!.width, height: 420 });
    await libraryWithSmallPlayer(page);
    await page.evaluate(() => window.scrollTo(0, 120));
    const before = await page.evaluate(() => window.scrollY);
    expect(before).toBeGreaterThan(50);
    await openButton(page).click();
    await playerSettled(page, 'open');
    await expect(page.locator('.player')).toBeFocused();
    if (how === 'Back') await page.evaluate(() => history.back());
    else await page.getByRole('button', { name: 'Collapse player' }).evaluate((el: HTMLElement) => el.click());
    await playerSettled(page, 'closed');
    expect(await page.evaluate(() => window.scrollY)).toBe(before);
    await expect(openButton(page)).toBeFocused();
    expect(await page.evaluate(() => location.hash)).toBe('#/library');
  });
}

test('the focus on the player neither shows nor holds the controls', async ({ page }, info) => {
  await libraryWithSmallPlayer(page);
  await openButton(page).focus();
  await page.keyboard.press('Enter');
  await playerSettled(page, 'open');
  await expect(page.locator('.player')).toBeFocused();
  if (info.project.name === 'phone') await expect(page.locator('.player')).toHaveClass(/\brest\b/);
  else await expect(page.locator('.player')).toHaveClass(/\bresting\b/, { timeout: 4_000 });
  await expect(page.locator('.player')).toHaveCSS('outline-style', 'none');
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

test('started on the player, Home lies underneath and Collapse shows it', async ({ page }) => {
  await gotoDemo(page);
  await openBook(page, BOOK);
  await page.reload();
  await playerSettled(page, 'open');
  await expect(page.locator('.library-screen')).toBeAttached();
  await expect(page.locator('.library-screen')).toBeHidden();
  await page.getByRole('button', { name: 'Collapse player' }).evaluate((el: HTMLElement) => el.click());
  await playerSettled(page, 'closed');
  expect(await page.evaluate(() => location.hash)).toBe('#/');
  await expect(page.getByRole('heading', { name: 'Recent' }).or(page.locator('.tile').first()).first()).toBeVisible();
});

test('nothing of the library can be reached while the player is open', async ({ page }) => {
  await gotoDemo(page);
  await openBook(page, BOOK);
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    expect(await focusedIn(page, '.library-screen, .mini, .pbar, .tabbar'), `Tab ${i + 1}`).toBe(false);
  }
  await expect(page.getByRole('button', { name: /^(Play|Pause)$/ })).toHaveCount(1);
  await expect(page.getByRole('main')).toHaveCount(1);
  // The page under it stays where it is, whatever the wheel does.
  const y = await page.evaluate(() => window.scrollY);
  await page.mouse.move(page.viewportSize()!.width / 2, 300);
  await page.mouse.wheel(0, 400);
  await page.waitForTimeout(150);
  expect(await page.evaluate(() => window.scrollY)).toBe(y);
});

test('a menu opened in the player shows once, whole, over the sidebar', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'the sidebar is on wide screens');
  await gotoDemo(page);
  await openBook(page, BOOK);
  await page.setViewportSize({ width: 900, height: 800 });
  await page.mouse.move(400, 300);
  await page.getByRole('button', { name: 'Sleep timer' }).click();
  const menu = page.getByRole('dialog');
  await expect(menu).toHaveCount(1);
  // Pushed over the rail, it still lies on top and takes the clicks.
  await menu.evaluate((el) => (el.style.left = '20px'));
  const b = (await menu.boundingBox())!;
  for (const [x, y] of [[b.x + 4, b.y + 4], [b.x + 4, b.y + b.height - 4], [b.x + b.width - 4, b.y + b.height - 4]] as const)
    expect(await menu.evaluate((el, [x, y]) => el.contains(document.elementFromPoint(x, y)), [x, y] as const), `${x},${y}`).toBe(true);
});

test('leaving the player closes its menu before it moves', async ({ page }) => {
  await libraryWithSmallPlayer(page);
  await openButton(page).click();
  await playerSettled(page, 'open');
  await wakePhone(page);
  await page.getByRole('button', { name: 'Speed' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await catchMidway(page);
  await page.evaluate(() => history.back());
  await caught(page);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await letGo(page, 'closed');
  await playerSettled(page, 'closed');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(openButton(page)).toBeFocused();
});

test("a library menu does not stay open under the player", async ({ page }) => {
  await libraryWithSmallPlayer(page);
  await page.locator('.tile').first().click({ button: 'right' });
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.evaluate(() => (location.hash = '#/player'));
  await playerSettled(page, 'open');
  await expect(page.locator('[role="dialog"]')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.className)).toBe('');
});

test('the session banner and the "Moved" bar show once: over the open player, else in the library', async ({ page }) => {
  await gotoDemo(page, { scenario: 'follow' });
  await openBook(page, BOOK);
  await setAuth(page, 'expired');
  const banner = page.locator('.banner');
  const moved = page.locator('.moved-bar');
  const signIn = page.getByRole('button', { name: 'Sign in again' });
  const onTop = (sel: string) =>
    page.locator(sel).evaluate((el) => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    });
  await expect(signIn).toBeVisible();
  expect(await onTop('.banner')).toBe(true);
  expect(await onTop('.moved-bar')).toBe(true);
  // The player makes room for it.
  const b = (await banner.boundingBox())!;
  await expect.poll(async () => (await boxOf(page, '.player-top')).y).toBeGreaterThanOrEqual(b.y + b.height);
  expect(await page.locator('.player-scene').evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);

  await catchMidway(page);
  await page.evaluate(() => history.back());
  await caught(page);
  await expect(banner).toHaveCount(1);
  await expect(moved).toHaveCount(1);
  await letGo(page, 'closed');
  await playerSettled(page, 'closed');
  await expect(banner).toHaveCount(1);
  await expect(moved).toHaveCount(1);
  await expect(signIn).toBeVisible();
  // In the page again, so it pushes the library down.
  expect((await boxOf(page, '.library-screen')).y).toBeGreaterThanOrEqual((await boxOf(page, '.banner')).y + 60);
});

test('the "which position?" prompt keeps the focus while the player opens under it', async ({ page }) => {
  await gotoDemo(page, { scenario: 'conflict' });
  await openBook(page, BOOK);
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await page.waitForTimeout(100);
  expect(await focusedIn(page, '[role="alertdialog"]')).toBe(true);
});

test('an unsaved edit sheet opened in the player outlives it', async ({ page }) => {
  await libraryWithSmallPlayer(page);
  await openButton(page).click();
  await playerSettled(page, 'open');
  await wakePhone(page);
  await page.getByRole('button', { name: 'Book menu' }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^Edit/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Edit book' });
  await sheet.getByLabel('Title', { exact: true }).fill('Another title');
  page.once('dialog', (d) => void d.dismiss()); // "Discard your changes?"
  await page.evaluate(() => history.back());
  await playerSettled(page, 'closed');
  await expect(sheet).toBeVisible();
  expect(await focusedIn(page, '[role="dialog"]')).toBe(true);
});

test('too low a window scrolls the scene, whose background goes along', async ({ page }) => {
  await libraryWithSmallPlayer(page);
  await page.setViewportSize({ width: 390, height: 380 }); // wider, it all fits beside the cover (lowWindow.spec.ts)
  await openButton(page).click();
  await playerSettled(page, 'open');
  await wakePhone(page);
  await page.mouse.move(200, 200);
  const scene = page.locator('.player-scene');
  const y = await scene.evaluate((el) => ((el.scrollTop = 60), el.scrollTop));
  expect(y).toBeGreaterThan(0);
  await catchMidway(page);
  await page.evaluate(() => history.back());
  await caught(page);
  expect(await scene.evaluate((el) => el.scrollTop)).toBe(y);
  expect((await boxOf(page, '.player-backdrop')).y).toBeCloseTo((await scene.boundingBox())!.y, 0);

  // Forward again: open, still scrolled, and both layers fill the window.
  await page.evaluate(() => history.forward());
  await playerSettled(page, 'open');
  expect(await scene.evaluate((el) => el.scrollTop)).toBe(y);
  expect((await boxOf(page, '.player-backdrop')).y).toBeCloseTo(0, 1);
  const wave = await boxOf(page, '.audio-wave');
  expect(wave.y + wave.height).toBeCloseTo(380, 1);

  await catchMidway(page);
  await page.evaluate(() => history.back());
  await caught(page);
  await letGo(page, 'closed');
  await playerSettled(page, 'closed');
});

test('a held player is open at once, where the address is, when the window crosses 900 px', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'sets both widths itself');
  await libraryWithSmallPlayer(page);
  for (const [width, bar] of [[700, '.mini'], [1280, '.pbar']] as const) {
    await catchMidway(page);
    await page.evaluate(() => (location.hash = '#/player'));
    await caught(page);
    await page.setViewportSize({ width, height: 800 });
    await playerSettled(page, 'open');
    await expect(page.locator(bar)).toHaveCount(1);
    expect((await boxOf(page, '.player-scene')).y).toBe(0);
    await letGo(page, 'closed'); // the hold is over, so this does nothing
    await page.waitForTimeout(100);
    await playerSettled(page, 'open');
    await page.evaluate(() => (location.hash = '#/library'));
    await playerSettled(page, 'closed');
  }
});

test('from the guide and to a setup screen it does not move', async ({ page }) => {
  await libraryWithSmallPlayer(page);
  await page.evaluate(() => {
    const w = window as unknown as { moved: number };
    w.moved = 0;
    new MutationObserver(() => (w.moved += document.querySelector('.app-shell:not(.player-open) .player') ? 1 : 0)).observe(document.body, {
      childList: true, subtree: true, attributes: true,
    });
    location.hash = '#/guide';
  });
  await expect(page.locator('.sidebar')).toHaveCount(0);
  await page.evaluate(() => (location.hash = '#/player'));
  await playerSettled(page, 'open');
  await expect(page.locator('.library-screen')).toBeAttached(); // Home, not the guide
  await page.evaluate(() => (location.hash = '#/setup/folder'));
  await expect(page.locator('.setup-screen')).toBeVisible();
  await expect(page.locator('.player')).toHaveCount(0);
  await expect(page.locator('.library-screen')).toHaveCount(0);
  await expect(page.locator('.mini, .pbar')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { moved: number }).moved)).toBe(0);
});

test('with nothing playing the player still opens and closes', async ({ page }) => {
  await gotoDemo(page, { scenario: 'empty' });
  await page.evaluate(() => (location.hash = '#/player'));
  await playerSettled(page, 'open');
  await expect(page.getByText(/nothing playing/i)).toBeVisible();
  await page.getByRole('button', { name: 'Collapse player' }).click();
  await playerSettled(page, 'closed');
  await expect(page.getByText(/nothing playing/i)).toHaveCount(0);
  await expect(page.locator('.library-screen')).toBeVisible();
});

test("the bar's volume follows a change made in the player", async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'the bar with a volume slider');
  await gotoDemo(page);
  await openBook(page, BOOK);
  await page.mouse.move(400, 300);
  await page.getByRole('button', { name: 'Volume' }).click();
  await page.getByRole('dialog').getByRole('slider', { name: 'Volume' }).fill('0.4');
  await page.evaluate(() => history.back());
  await playerSettled(page, 'closed');
  await expect(page.locator('.pbar').getByRole('slider', { name: 'Volume' })).toHaveValue('0.4');
});
