/**
 * Plan 1.3 Task 7: the desktop player — centring, the tool
 * row's auto-hide and the focus view. Real layout (jsdom does no layout), so
 * these run the app in demo mode in Chromium. Every test is desktop-only:
 * the phone layout is Task 8.
 *
 * Clock safety: `page.clock.install()` runs after `gotoDemo` (boot complete)
 * and before `openBook` — the open path carries no timers (gotoDemo's default
 * latency is 0), so the idle tracker's 2500 ms timer is the only one fake
 * time has to hold. CSS transitions are not faked and stay real.
 */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo, openBook, samplePixels, wakePhone } from './helpers';

const DESKTOP = 'desktop player layout (plan 1.3 Task 7)';
const PHONE = 'phone player layout (plan 1.3 Task 8)';
const BOOK = 'The Lantern Road'; // three 60 s chapters, 180 s in all

const overflow = (page: Page) => page.locator('.player-scene').evaluate((el) => el.scrollHeight - el.clientHeight);

/** Cover, title, controls and tool row stand below each other inside the window. */
async function expectNoOverlap(page: Page, label: string): Promise<void> {
  const height = page.viewportSize()!.height;
  const parts = ['.player-top', '.player-cover-wrap', '.player-title', '.ctl-group', '.tool-row'];
  const boxes = await Promise.all(parts.map(async (sel) => (await page.locator(sel).boundingBox())!));
  for (let i = 1; i < boxes.length; i++) {
    expect(boxes[i]!.y, `${label}: ${parts[i]} below ${parts[i - 1]}`).toBeGreaterThanOrEqual(boxes[i - 1]!.y + boxes[i - 1]!.height - 0.5);
  }
  const last = boxes[boxes.length - 1]!;
  expect(last.y + last.height, `${label}: inside the window`).toBeLessThanOrEqual(height);
}

test('the cover and the series line are centred on the window from 900 to 1920 px wide', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', DESKTOP);
  await gotoDemo(page);
  await openBook(page, BOOK);
  for (const width of [900, 1000, 1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 800 });
    // The rail and the reserved right column are equally wide, so the centre
    // column's midpoint is the window's midpoint (plan 1.4 Task 3).
    const half = await page.evaluate(() => window.innerWidth / 2);
    for (const sel of ['.player-cover-wrap', '.player-series']) {
      const box = (await page.locator(sel).boundingBox())!;
      expect(Math.abs(box.x + box.width / 2 - half), `${sel} at ${width}`).toBeLessThanOrEqual(2);
    }
  }
});

test('the cover is as tall as the window allows, and nothing scrolls or overlaps', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', DESKTOP);
  await gotoDemo(page);
  await openBook(page, BOOK);
  const least: Record<string, number> = { '1000x640': 220, '1280x720': 260, '1280x800': 350, '1920x1080': 520, '2560x1240': 700 };
  for (const [size, min] of Object.entries(least)) {
    const [width, height] = size.split('x').map(Number) as [number, number];
    await page.setViewportSize({ width, height });
    const cover = (await page.locator('.player-cover-wrap').boundingBox())!;
    expect(cover.width, size).toBeGreaterThanOrEqual(min);
    expect(cover.width, size).toBeLessThanOrEqual(width < 1800 ? 520 : 720);
    expect(Math.abs(cover.width - cover.height), size).toBeLessThanOrEqual(0.5);
    expect(await overflow(page), size).toBeLessThanOrEqual(0);
    await expectNoOverlap(page, size);
  }
});

test('a two-line title, an author and a banner shrink the cover instead of scrolling', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', DESKTOP);
  await gotoDemo(page);
  await openBook(page, BOOK);
  await page.evaluate(() => {
    const title = document.querySelector('.player-title')!;
    title.textContent = 'A very long title that goes on and on '.repeat(5);
    title.insertAdjacentHTML('afterend', '<p class="player-author">An Author</p>');
    document.querySelector('.notices')!.insertAdjacentHTML('afterbegin', '<div class="banner">Your session expired.</div>');
  });
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await expectNoOverlap(page, 'long title');
  const cover = (await page.locator('.player-cover-wrap').boundingBox())!;
  expect(cover.width).toBeGreaterThanOrEqual(220);
  expect(Math.abs(cover.width - cover.height)).toBeLessThanOrEqual(0.5);
});

test('collapse sits by the rail, the chapter list and ⋮ at the window edge', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', DESKTOP);
  await gotoDemo(page);
  await openBook(page, BOOK);
  for (const width of [900, 1280, 1920]) {
    await page.setViewportSize({ width, height: 800 });
    const list = (await page.getByRole('button', { name: 'Chapter list' }).boundingBox())!;
    const more = (await page.getByRole('button', { name: 'Book menu' }).boundingBox())!;
    const collapse = (await page.getByRole('button', { name: 'Collapse player' }).boundingBox())!;
    expect(width - (more.x + more.width), `${width}`).toBeLessThanOrEqual(24);
    expect(width - (more.x + more.width), `${width}`).toBeGreaterThanOrEqual(0);
    expect(more.x - (list.x + list.width), `${width}`).toBeGreaterThanOrEqual(0);
    expect(more.x - (list.x + list.width), `${width}`).toBeLessThanOrEqual(16);
    expect(collapse.x - 64, `${width}`).toBeGreaterThanOrEqual(0);
    expect(collapse.x - 64, `${width}`).toBeLessThanOrEqual(24);
  }
  await expect(page.locator('.player-side')).toHaveCount(0);
});

test('the cover does not move when the controls hide', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', DESKTOP);
  await gotoDemo(page);
  await page.clock.install();
  await openBook(page, BOOK);
  // The stack holds every control; the author line is conditional (the demo
  // books carry no author metadata), so it is not part of the comparison.
  const parts = ['.player-cover-wrap', '.player-title', '.player-stack'];
  const before: Record<string, unknown> = {};
  for (const sel of parts) before[sel] = await page.locator(sel).boundingBox();
  await page.clock.fastForward(3000); // past the 2500 ms idle timeout
  await expect(page.locator('.ctl-group')).toHaveClass(/ctl-hidden/);
  for (const sel of parts) {
    expect(await page.locator(sel).boundingBox(), sel).toEqual(before[sel]);
  }
});

test('focus view shows chapter and book percentage', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', DESKTOP);
  await gotoDemo(page);
  await page.clock.install();
  await openBook(page, BOOK);
  const focus = page.locator('.focus-info');
  const opacity = () => focus.evaluate((el) => getComputedStyle(el).opacity);
  await expect.poll(opacity).toBe('0'); // controls show: the focus view is hidden
  await page.clock.fastForward(3000);
  await expect
    .poll(opacity, { timeout: 3000 })
    .toBe('1'); // controls hidden: it crossfades in (450 ms, real time)
  // The pill counts ("Chapter 2 of 3 · Two"); the focus line only names it.
  await expect(page.locator('.pill-text')).toHaveText('Chapter 2 of 3 · Two');
  await expect(page.locator('.fi-chapter')).toHaveText('Chapter 2 · Two');
  await expect(page.locator('.fi-pct')).toHaveText(/\d+% of book/);
  await page.mouse.move(640, 300); // any movement wakes the controls
  await expect
    .poll(opacity, { timeout: 3000 })
    .toBe('0');
});

test('controls hide after 2.5 s without movement and return on mouse move', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', DESKTOP);
  await gotoDemo(page);
  await page.clock.install();
  await openBook(page, BOOK);
  await page.clock.fastForward(3000);
  // The transport's group and the sidebar chrome both fade (Task 6 mechanism).
  await expect(page.locator('.ctl-group')).toHaveClass(/ctl-hidden/);
  await expect(page.locator('.sidebar')).toHaveClass(/chrome-hidden/);
  await page.mouse.move(640, 300);
  await expect(page.locator('.ctl-group')).not.toHaveClass(/ctl-hidden/);
  await expect(page.locator('.sidebar')).not.toHaveClass(/chrome-hidden/);
});

test('controls stay while the chapter drawer is open', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', DESKTOP);
  await gotoDemo(page);
  await page.clock.install();
  await openBook(page, BOOK);
  await page.getByRole('button', { name: 'Chapters' }).click(); // the pill
  const menu = page.getByRole('dialog', { name: 'Chapters, bookmarks and history' });
  await expect(menu).toBeVisible();
  await page.clock.fastForward(5000); // the open drawer outranks the idle timer
  await expect(page.locator('.ctl-group')).not.toHaveClass(/ctl-hidden/);
  await expect(menu).toBeVisible();
});

test('dragging the book bar past the timeout keeps controls visible and seeks', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', DESKTOP);
  await gotoDemo(page);
  await page.clock.install();
  await openBook(page, BOOK);
  const slider = page.locator('input[aria-label="Book position"]');
  const box = (await slider.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 2, box.y + box.height / 2);
  await page.clock.fastForward(3000); // Review Focus 5: timeout runs out mid-drag
  await expect(page.locator('.ctl-group')).not.toHaveClass(/ctl-hidden/);
  await page.mouse.up();
  // The drag seeks to the midpoint of the book (three 60 s chapters). A click
  // at the track's midpoint lands a hair past 50 % — the thumb's inset shifts
  // the value mapping — so 50 or 51 % both prove the seek happened.
  await expect(page.locator('.bp-mid')).toHaveText(/^Book · 5[01]%( · ends .*)?$/);
});

test('clicking the middle of the book bar changes the chapter', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', DESKTOP);
  await gotoDemo(page);
  await openBook(page, BOOK);
  // Start from chapter 1, picked in the chapter list.
  await page.getByRole('button', { name: 'Chapter list' }).click();
  const list = page.getByRole('dialog', { name: /^Chapters/ });
  await list.getByRole('button', { name: /One/ }).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.pill-text')).toHaveText('Chapter 1 of 3 · One');
  // Click the middle of the book bar: 50 % of 180 s lands in chapter 2.
  const box = (await page.locator('input[aria-label="Book position"]').boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator('.pill-text')).toHaveText('Chapter 2 of 3 · Two');
});

test('⋮ → Always show keeps controls after 3 s', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', DESKTOP);
  await gotoDemo(page);
  await page.clock.install();
  await openBook(page, BOOK);
  await page.getByRole('button', { name: 'Book menu' }).click(); // ⋮
  await page.getByRole('radio', { name: 'Always show' }).click();
  await page.keyboard.press('Escape');
  await page.clock.fastForward(3000); // pin mode ignores the idle timer
  await expect(page.locator('.ctl-group')).not.toHaveClass(/ctl-hidden/);
  await expect(page.locator('.sidebar')).not.toHaveClass(/chrome-hidden/);
});

test('in hide mode the ⋮ menu still opens once the controls have hid', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', DESKTOP);
  await gotoDemo(page);
  await page.clock.install();
  await openBook(page, BOOK);
  await page.getByRole('button', { name: 'Book menu' }).click(); // ⋮
  await page.getByRole('radio', { name: 'Hidden' }).click();
  await page.keyboard.press('Escape');
  await page.clock.fastForward(3000); // past the 2500 ms idle timeout: the scene is at rest
  // Hide mode keeps the top bar faintly visible and clickable (mockup .soft),
  // so the wake-tap suppression must not swallow this click.
  await page.getByRole('button', { name: 'Book menu' }).click();
  await expect(page.getByRole('navigation', { name: /^Actions for The Lantern Road/ })).toBeVisible();
});

// ------------------------------------- Plan 1.3 fix F4: focus and auto-hide

test('controls hide again after clicking play', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', DESKTOP);
  await gotoDemo(page);
  await page.clock.install();
  await openBook(page, BOOK);
  await page.locator('.player .ctl-play').click(); // a mouse click leaves the button focused
  await expect(page.locator('.player .ctl-play')).toBeFocused();
  await page.clock.fastForward(3000);
  await expect(page.locator('.ctl-group')).toHaveClass(/ctl-hidden/);
});

test('controls hide again after a menu closes', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', DESKTOP);
  await gotoDemo(page);
  await page.clock.install();
  await openBook(page, BOOK);
  await page.getByRole('button', { name: 'Speed' }).click();
  await expect(page.getByRole('dialog', { name: 'Speed' })).toBeVisible();
  await page.mouse.click(640, 200); // outside: closes, and focus returns to the opener
  await expect(page.getByRole('dialog', { name: 'Speed' })).toHaveCount(0);
  await page.clock.fastForward(3000);
  await expect(page.locator('.ctl-group')).toHaveClass(/ctl-hidden/);
});

test('a key press brings the controls back', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', DESKTOP);
  await gotoDemo(page);
  await page.clock.install();
  await openBook(page, BOOK);
  await page.clock.fastForward(3000);
  await expect(page.locator('.ctl-group')).toHaveClass(/ctl-hidden/);
  await page.keyboard.press('Shift');
  await expect(page.locator('.ctl-group')).not.toHaveClass(/ctl-hidden/);
});

test('tabbing into the controls shows them and keeps them', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', DESKTOP);
  await gotoDemo(page);
  await page.clock.install();
  await openBook(page, BOOK);
  await page.clock.fastForward(3000);
  await expect(page.locator('.ctl-group')).toHaveClass(/ctl-hidden/);
  // From wherever focus is, Tab until it lands in the transport group.
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press('Tab');
    if (await page.evaluate(() => !!document.activeElement?.closest('.ctl-group'))) break;
  }
  expect(await page.evaluate(() => !!document.activeElement?.closest('.ctl-group'))).toBe(true);
  await page.clock.fastForward(10_000); // keyboard focus inside: never hides
  await expect(page.locator('.ctl-group')).not.toHaveClass(/ctl-hidden/);
});

// ------------------------------------- Plan 1.3 Task 2 popovers (restored pins)
//
// The Task 2 popover e2e pins were dropped during the Task 7 rewrite; Review
// Focus 4 needs them back: a menu at the window's right edge stays inside the
// window, and a menu with no room below flips above its anchor. The library
// tiles anchor the placement pins (right-click opens the menu — tiles have no
// visible ⋮); the player's own ⋮ and the tool row cover the two edges that
// matter.

test('the book menu opens next to its anchor', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'popover is desktop-only');
  await page.setViewportSize({ width: 1280, height: 900 }); // room for the whole menu under the tile
  await gotoDemo(page, { hash: '#/library' });
  const tile = page.locator('.tile').first();
  await expect(tile).toBeVisible();
  // Right-click to open the menu (the ⋮ button is on the player screen; tiles use contextmenu).
  await tile.click({ button: 'right' });
  const popover = page.getByRole('dialog');
  await expect(popover).toBeVisible();
  const popBox = (await popover.boundingBox())!;
  const tileBox = (await tile.boundingBox())!;
  // The popover's top is within 24 px of the anchor's bottom, or a little higher, so that its last row is in the window.
  const room = page.viewportSize()!.height - popBox.height - 24;
  expect(popBox.y).toBeGreaterThanOrEqual(Math.min(tileBox.y + tileBox.height - 24, room));
  expect(popBox.y).toBeLessThanOrEqual(tileBox.y + tileBox.height + 24);
  // Horizontally overlapping the anchor.
  expect(popBox.x).toBeLessThan(tileBox.x + tileBox.width);
  expect(popBox.x + popBox.width).toBeGreaterThan(tileBox.x);
});

test('a menu near the right edge stays inside the window', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'popover is desktop-only');
  await gotoDemo(page, { hash: '#/library' });
  // Find the last tile (likely near the right edge in a grid).
  const tiles = page.locator('.tile');
  const count = await tiles.count();
  const lastTile = tiles.nth(count - 1);
  await expect(lastTile).toBeVisible();
  const tileBox = (await lastTile.boundingBox())!;
  // Only test if the tile is actually near the right edge.
  const vp = page.viewportSize()!;
  if (tileBox.x + tileBox.width < vp.width - 100) {
    test.skip(true, 'no tile near the right edge in this layout');
    return;
  }
  await lastTile.click({ button: 'right' });
  const popover = page.getByRole('dialog');
  await expect(popover).toBeVisible();
  const popBox = (await popover.boundingBox())!;
  // The popover must stay fully inside the window.
  expect(popBox.x).toBeGreaterThanOrEqual(0);
  expect(popBox.y).toBeGreaterThanOrEqual(0);
  expect(popBox.x + popBox.width).toBeLessThanOrEqual(vp.width);
  expect(popBox.y + popBox.height).toBeLessThanOrEqual(vp.height);
});

test('opening the menu moves nothing', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'popover is desktop-only');
  await gotoDemo(page, { hash: '#/library' });
  const tile = page.locator('.tile').first();
  await expect(tile).toBeVisible();
  const before = await tile.boundingBox();
  await tile.click({ button: 'right' });
  await expect(page.getByRole('dialog')).toBeVisible();
  const after = await tile.boundingBox();
  expect(after).toEqual(before);
});

test('the player ⋮ menu stays inside the window', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', DESKTOP);
  await gotoDemo(page);
  await page.clock.install();
  await openBook(page, BOOK);
  const more = page.getByRole('button', { name: 'Book menu' }); // ⋮
  const moreBox = (await more.boundingBox())!;
  const vp = page.viewportSize()!;
  // Only the chapter list button stands between ⋮ and the window's edge.
  expect(moreBox.x + moreBox.width).toBeGreaterThan(vp.width - 80);
  await more.click();
  const menu = page.getByRole('navigation', { name: /^Actions for/ });
  await expect(menu).toBeVisible();
  const menuBox = (await menu.boundingBox())!;
  expect(menuBox.x).toBeGreaterThanOrEqual(0);
  expect(menuBox.y).toBeGreaterThanOrEqual(0);
  expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(vp.width);
  expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(vp.height);
});

test('a menu with no room below flips above its anchor', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', DESKTOP);
  await gotoDemo(page);
  await page.clock.install();
  await openBook(page, BOOK);
  await page.mouse.move(640, 300); // reveal the controls past the idle timeout
  // The tool row sits near the bottom of the window: the Speed popover has no
  // room below its anchor, so it must render fully above (Review Focus 4).
  const speed = page.getByRole('button', { name: 'Speed' });
  const btnBox = (await speed.boundingBox())!;
  await speed.click();
  const pop = page.getByRole('dialog', { name: 'Speed' });
  await expect(pop).toBeVisible();
  const popBox = (await pop.boundingBox())!;
  const vp = page.viewportSize()!;
  // Not parked at the unmeasured {0,0} origin.
  expect(popBox.y).toBeGreaterThan(10);
  expect(popBox.y + popBox.height).toBeLessThanOrEqual(btnBox.y);
  expect(popBox.x).toBeGreaterThanOrEqual(0);
  expect(popBox.x + popBox.width).toBeLessThanOrEqual(vp.width);
  expect(popBox.y + popBox.height).toBeLessThanOrEqual(vp.height);
});

test('the book menu is still a bottom sheet on phone', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'sheet is phone-only');
  await gotoDemo(page, { hash: '#/library' });
  const tile = page.locator('.tile').first();
  await expect(tile).toBeVisible();
  await tile.click({ button: 'right' });
  // On phone it should be a Sheet (bottom sheet), not a Popover.
  const sheet = page.locator('.sheet');
  await expect(sheet).toBeVisible();
  const sheetBox = (await sheet.boundingBox())!;
  const vp = page.viewportSize()!;
  // A bottom sheet's bottom edge is at or near the viewport bottom.
  expect(sheetBox.y + sheetBox.height).toBeGreaterThanOrEqual(vp.height - 50);
});

// ------------------------------------------------- Plan 1.3 Task 8: phone player

test.describe('phone player', () => {
  test('opens at rest: the controls are hidden and the cover fills the scene', async ({ page }, info) => {
    test.skip(info.project.name !== 'phone', PHONE);
    await gotoDemo(page);
    await openBook(page, BOOK);
    await expect(page.locator('.ctl-group')).toHaveClass(/ctl-hidden/);
    await expect(page.locator('.ctl-group')).toHaveCSS('opacity', '0');
    const cover = (await page.locator('.player-cover-wrap').boundingBox())!;
    const vp = page.viewportSize()!;
    expect(cover.width / vp.width).toBeGreaterThanOrEqual(0.7);
  });

  test('a tap on empty space shows the controls and does not change play state', async ({ page }, info) => {
    test.skip(info.project.name !== 'phone', PHONE);
    await gotoDemo(page);
    await openBook(page, BOOK);
    // The transport is hidden but mounted: tap exactly where the play button
    // sits. If resting controls still took pointer events, this would toggle
    // playback instead of waking the scene. A touch, not a mouse click: a
    // synthetic mouse move before the press would wake the controls first and
    // never exercise the resting path.
    const play = page.locator('.transport .ctl-play');
    const before = await play.getAttribute('aria-label');
    const box = (await play.boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.locator('.ctl-group')).toHaveCSS('opacity', '1');
    expect(await play.getAttribute('aria-label')).toBe(before);
  });

  test('controls return to rest after 4 s of stillness', async ({ page }, info) => {
    test.skip(info.project.name !== 'phone', PHONE);
    await gotoDemo(page);
    await page.clock.install(); // boot done; the open path carries no timers
    await openBook(page, BOOK);
    await wakePhone(page);
    await page.clock.fastForward(4500); // past the 4 s phone timeout
    await expect(page.locator('.ctl-group')).toHaveClass(/ctl-hidden/);
  });

  test('with controls shown the cover and the controls do not overlap', async ({ page }, info) => {
    test.skip(info.project.name !== 'phone', PHONE);
    await gotoDemo(page);
    await openBook(page, BOOK);
    await wakePhone(page);
    const cover = (await page.locator('.player-cover-wrap').boundingBox())!;
    const controls = (await page.locator('.ctl-group').boundingBox())!;
    expect(cover.y + cover.height).toBeLessThanOrEqual(controls.y);
  });

  test('touch targets in the transport and tool row are at least 44 px', async ({ page }, info) => {
    test.skip(info.project.name !== 'phone', PHONE);
    await gotoDemo(page);
    await openBook(page, BOOK);
    await wakePhone(page);
    const buttons = await page.locator('.transport button, .tool-row button').all();
    expect(buttons.length).toBeGreaterThanOrEqual(8);
    for (const b of buttons) {
      const box = (await b.boundingBox())!;
      const name = (await b.getAttribute('aria-label')) ?? 'unlabelled';
      expect(box.width, name).toBeGreaterThanOrEqual(44);
      expect(box.height, name).toBeGreaterThanOrEqual(44);
    }
  });
});