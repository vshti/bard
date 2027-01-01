/**
 * Plan 1.5 Task 3: Bard continues from the newest listening and says so in
 * the "Moved" bar. The `follow` demo has Android at 1:12 and, later, the iPad
 * at 2:20 of The Lantern Road (three chapters of 60 s).
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { contrast, gotoDemo, openBook, playerSettled, rgbOf, wakePhone } from './helpers';

const BOOK = 'The Lantern Road';
const bar = (page: Page): Locator => page.locator('.moved-bar');
/** Time into the current chapter: 2:20 is 0:20 into the third, 1:12 is 0:12 into the second. */
const chapter = (page: Page): Locator => page.locator('.cp-elapsed');

type Box = { x: number; y: number; width: number; height: number };
const overlaps = (a: Box, b: Box): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

async function boxOf(l: Locator): Promise<Box> {
  await expect(l).toBeVisible();
  return (await l.boundingBox())!;
}

/** The control's centre belongs to the control: nothing lies over it. */
const onTop = (l: Locator): Promise<boolean> =>
  l.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
  });

/** Renames the iPad in Drive before the book is opened. */
const renameDevice = (page: Page, name: string): Promise<void> =>
  page.evaluate((name) => {
    const { drive } = (window as unknown as { __demo: { drive: { appData(n: string): { text: string }; writeAppData(n: string, t: string): void } } }).__demo;
    const file = 'progress/demo-lantern-m4b.json';
    drive.writeAppData(file, drive.appData(file).text.replaceAll('"iPad"', JSON.stringify(name)));
  }, name);

async function showUpdateToast(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const path = '/src/app/serviceWorker.ts';
    const m = (await import(/* @vite-ignore */ path)) as { updateReady: { set(v: boolean): void } };
    m.updateReady.set(true);
  });
}

/** Chapter times shortly after a tap: last heard long ago, so the sound began 10 s before the place, and was paused at once. */
const FROM_20 = /^0:1[0-3]$/;

test('opens at the newest position, and Undo goes back', async ({ page }) => {
  await gotoDemo(page, { scenario: 'follow' });
  await openBook(page, BOOK);
  await expect(bar(page)).toContainText('Moved to 2:20 from iPad');
  await expect(chapter(page)).toHaveText(FROM_20);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await bar(page).getByRole('button', { name: 'Undo' }).click();
  await expect(bar(page)).toHaveCount(0);
  await expect(chapter(page)).toHaveText('0:12');
});

test('tapped while another book plays, a book opens where it was left', async ({ page }) => {
  const inDrive = (): Promise<number> =>
    page.evaluate(() => {
      const { drive } = (window as unknown as { __demo: { drive: { appData(n: string): { text: string } } } }).__demo;
      return (JSON.parse(drive.appData('progress/demo-lantern-m4b.json').text) as { bookPositionMs: number }).bookPositionMs;
    });
  await gotoDemo(page, { scenario: 'follow' });
  await openBook(page, BOOK);
  await expect(chapter(page)).toHaveText(FROM_20);
  await openBook(page, 'The Quiet Engine');
  await page.getByRole('button', { name: 'Play', exact: true }).first().dispatchEvent('click');
  await expect(page.getByRole('button', { name: 'Pause', exact: true }).first()).toBeAttached();
  await page.waitForTimeout(1_500); // some sound, so there is a place to save
  await openBook(page, BOOK);
  await expect(page.locator('.player')).toContainText(BOOK);
  await page.waitForTimeout(1_000); // a wrong place would be saved by now
  await expect(chapter(page)).toHaveText(FROM_20);
  const place = await inDrive(); // 2:20 is where it was left first
  expect(place).toBeGreaterThanOrEqual(130_000);
  expect(place).toBeLessThan(134_000);
});

test('a place whose file is gone: about the same time, and says so', async ({ page }) => {
  await gotoDemo(page, { scenario: 'gone' });
  await openBook(page, BOOK, { plays: false });
  await wakePhone(page);
  await expect(page.locator('.player .ctl-play')).toHaveAttribute('aria-label', 'Play');
  await expect(bar(page)).toHaveText(/^\s*The file you were in is gone\. This is about the same place\.\s*$/);
  await expect(chapter(page)).toHaveText('0:12');
  await expect(bar(page).getByRole('button', { name: 'Undo' })).toHaveCount(0);
  const text = bar(page).locator('.moved-text');
  expect(await text.evaluate((el) => el.scrollHeight <= el.clientHeight + 1), 'all of it can be read').toBe(true);
  const box = await boxOf(bar(page));
  for (const sel of ['.player-top', '.player-title', '.player-controls'])
    expect(overlaps(box, await boxOf(page.locator(sel))), sel).toBe(false);
  await bar(page).getByRole('button', { name: 'Dismiss' }).click();
  await expect(bar(page)).toHaveCount(0);
});

test('closing the bar keeps the position', async ({ page }) => {
  await gotoDemo(page, { scenario: 'follow' });
  await openBook(page, BOOK);
  await bar(page).getByRole('button', { name: 'Dismiss' }).click();
  await expect(bar(page)).toHaveCount(0);
  await expect(chapter(page)).toHaveText(FROM_20);
});

test('the conflict demo still asks', async ({ page }) => {
  await gotoDemo(page, { scenario: 'conflict' });
  await openBook(page, BOOK);
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
});

test('on the player the bar covers no control and no title', async ({ page }) => {
  await gotoDemo(page, { scenario: 'follow' });
  await openBook(page, BOOK);
  await wakePhone(page);
  const box = await boxOf(bar(page));
  for (const sel of ['.player-top', '.player-title', '.player-controls'])
    expect(overlaps(box, await boxOf(page.locator(sel))), sel).toBe(false);
  // Centred on the window, like the cover.
  expect(Math.abs(box.x + box.width / 2 - page.viewportSize()!.width / 2)).toBeLessThan(2);
  for (const name of ['Undo', 'Dismiss']) {
    const button = bar(page).getByRole('button', { name });
    const b = await boxOf(button);
    expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(44);
    expect(await onTop(button)).toBe(true);
  }
  const bg = await rgbOf(bar(page), 'backgroundColor');
  for (const part of [bar(page).locator('.moved-text'), bar(page).getByRole('button', { name: 'Undo' })])
    expect(contrast(await rgbOf(part, 'color'), bg)).toBeGreaterThanOrEqual(4.5);
});

test('the bar outlives the controls, and using it does not wake them', async ({ page }, info) => {
  await gotoDemo(page, { scenario: 'follow' });
  await openBook(page, BOOK);
  const controls = page.locator('.ctl-group');
  await expect(controls).toHaveClass(/ctl-hidden/, { timeout: 6_000 });
  await expect(bar(page)).toBeVisible();
  // Counts every time the controls show, however briefly.
  await controls.evaluate((el) => {
    const w = window as unknown as { woken: number };
    w.woken = 0;
    new MutationObserver(() => (w.woken += el.classList.contains('ctl-hidden') ? 0 : 1)).observe(el, { attributeFilter: ['class'] });
  });
  const woken = () => page.evaluate(() => (window as unknown as { woken: number }).woken);
  const text = await boxOf(bar(page).locator('.moved-text'));
  if (info.project.name === 'phone') {
    await page.touchscreen.tap(text.x + 10, text.y + text.height / 2);
    expect(await woken()).toBe(0);
    await bar(page).getByRole('button', { name: 'Undo' }).tap();
  } else {
    // A mouse has to cross the page to get here, which does wake them, and so does a key;
    // the focus alone, or a pointer's click (detail 1), must not.
    await bar(page).getByRole('button', { name: 'Undo' }).focus();
    expect(await woken()).toBe(0);
    await bar(page).getByRole('button', { name: 'Undo' }).dispatchEvent('click', { detail: 1 });
  }
  await expect(bar(page)).toHaveCount(0);
  expect(await woken()).toBe(0);
});

test('a banner above the player pushes the bar down with the header', async ({ page }) => {
  await gotoDemo(page, { scenario: 'follow' });
  await openBook(page, BOOK);
  await page.evaluate(async () => {
    const path = '/src/ui/stores/app.ts';
    const m = (await import(/* @vite-ignore */ path)) as { authState: { set(v: string): void } };
    m.authState.set('expired');
  });
  await wakePhone(page);
  const box = await boxOf(bar(page));
  expect(overlaps(box, await boxOf(page.getByRole('alert')))).toBe(false);
  expect(overlaps(box, await boxOf(page.locator('.player-top')))).toBe(false);
});

test('outside the player it stays clear of the player bar and the update toast', async ({ page }) => {
  await gotoDemo(page, { scenario: 'follow' });
  await openBook(page, BOOK);
  await page.evaluate(() => (location.hash = '#/library'));
  await playerSettled(page, 'closed');
  const mini = page.locator('.mini, .pbar');
  expect(overlaps(await boxOf(bar(page)), await boxOf(mini))).toBe(false);
  await showUpdateToast(page);
  const toast = await boxOf(page.locator('.update-toast'));
  const box = await boxOf(bar(page));
  expect(overlaps(box, toast)).toBe(false);
  expect(overlaps(box, await boxOf(mini))).toBe(false);
  await page.evaluate(() => (location.hash = '#/player'));
  await expect(page.locator('.player')).toBeVisible();
  expect(overlaps(await boxOf(bar(page)), await boxOf(page.locator('.update-toast')))).toBe(false);
});

test('a double tap on Undo opens nothing underneath', async ({ page }) => {
  await gotoDemo(page, { scenario: 'follow' });
  await openBook(page, BOOK);
  await page.evaluate(() => (location.hash = '#/library'));
  await playerSettled(page, 'closed');
  // So low a window that Undo lies over a book.
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 400 });
  const b = await boxOf(bar(page).getByRole('button', { name: 'Undo' }));
  const at: [number, number] = [b.x + b.width / 2, b.y + b.height / 2];
  expect(await page.evaluate(([x, y]) => document.elementsFromPoint(x, y).some((el) => el.matches('.tile')), at)).toBe(true);
  await page.mouse.dblclick(...at);
  await expect(bar(page)).toHaveCount(0);
  // A press on the tile below would open that book in the player.
  await expect(page.locator('.mini, .pbar')).toContainText('Two');
  await expect(page.locator('.player')).toHaveCount(0);
  expect(new URL(page.url()).hash).toBe('#/library');
});

test('an open sheet lies over the bar', async ({ page }) => {
  await gotoDemo(page, { scenario: 'follow' });
  await openBook(page, BOOK);
  await page.evaluate(() => (location.hash = '#/library'));
  await playerSettled(page, 'closed');
  await page.locator('.tile').first().click({ button: 'right' });
  const sheet = page.getByRole('dialog');
  await expect(sheet).toBeVisible();
  expect(await onTop(bar(page))).toBe(false);
  await sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  for (const button of await sheet.getByRole('button').all()) {
    if (!(await button.isVisible())) continue;
    await button.scrollIntoViewIfNeeded(); // the menu of a book can be longer than the sheet
    expect(await onTop(button)).toBe(true);
  }
});

test('at 360 px a long device name keeps Undo and ✕ on the screen', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'phone width');
  await page.setViewportSize({ width: 360, height: 800 });
  await gotoDemo(page, { scenario: 'follow' });
  await renameDevice(page, "Grandmother's old living-room tablet with the cracked screen (do not update)");
  await openBook(page, BOOK);
  for (const where of ['#/player', '#/library']) {
    await page.evaluate((h) => (location.hash = h), where);
    await playerSettled(page, where === '#/player' ? 'open' : 'closed');
    const box = await boxOf(bar(page));
    expect(box.x).toBeGreaterThanOrEqual(8);
    expect(box.x + box.width).toBeLessThanOrEqual(352);
    expect(box.height).toBeLessThanOrEqual(72);
    for (const name of ['Undo', 'Dismiss']) {
      const button = bar(page).getByRole('button', { name });
      const b = await boxOf(button);
      expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width);
      expect(await onTop(button)).toBe(true);
    }
  }
});

for (const name of ['Undo', 'Dismiss'])
  for (const where of ['#/player', '#/library'])
    test(`${name} from the keyboard leaves the focus on the play button (${where})`, async ({ page }) => {
      await gotoDemo(page, { scenario: 'follow' });
      await openBook(page, BOOK);
      await page.evaluate((h) => (location.hash = h), where);
      await playerSettled(page, where === '#/player' ? 'open' : 'closed');
      await bar(page).getByRole('button', { name }).focus();
      await page.keyboard.press('Enter');
      await expect(bar(page)).toHaveCount(0);
      await expect(page.locator(where === '#/player' ? '.player .ctl-play' : '.pbar .ctl-play, .mini-toggle')).toBeFocused();
    });

test('empty, it takes no space and catches no taps', async ({ page }) => {
  await gotoDemo(page, { scenario: 'follow' });
  await openBook(page, BOOK);
  await bar(page).getByRole('button', { name: 'Dismiss' }).click();
  await expect(bar(page)).toHaveCount(0);
  const empty = page.locator('[role="status"]:empty');
  expect(await empty.count()).toBeGreaterThanOrEqual(2); // the bar's and the player's
  for (const el of await empty.all()) {
    const r = await el.evaluate((e) => {
      const { width, height } = e.getBoundingClientRect();
      return width * height;
    });
    expect(r).toBe(0);
  }
});

test('the bar does not get in the way of the "which position?" prompt', async ({ page }) => {
  await gotoDemo(page, { scenario: 'follow' });
  await openBook(page, BOOK);
  await expect(bar(page)).toBeVisible();
  // This device's own pause, some seconds before 2:20, is in Drive: on its way there it would go over the iPad's place.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const { drive } = (window as unknown as { __demo: { drive: { appData(n: string): { text: string } } } }).__demo;
        return (JSON.parse(drive.appData('progress/demo-lantern-m4b.json').text) as { partOffsetMs: number }).partOffsetMs;
      }),
    )
    .toBeLessThan(140_000);
  // Asked first from now on, and the iPad has gone on to 2:55.
  await page.evaluate(async () => {
    const path = '/src/ui/stores/app.ts';
    const m = (await import(/* @vite-ignore */ path)) as { settings: { update(fn: (s: object) => object): void } };
    m.settings.update((s) => ({ ...s, followLastPosition: false }));
    const { drive } = (window as unknown as { __demo: { drive: { appData(n: string): { text: string }; writeAppData(n: string, t: string): void } } }).__demo;
    const file = 'progress/demo-lantern-m4b.json';
    const now = new Date().toISOString();
    const r = JSON.parse(drive.appData(file).text) as object;
    drive.writeAppData(file, JSON.stringify({ ...r, deviceId: 'demo-ipad', deviceName: 'iPad', bookPositionMs: 175_000, partOffsetMs: 175_000, listenedAt: now, updatedAt: now }));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const prompt = page.getByRole('alertdialog');
  await expect(prompt).toBeVisible();
  await prompt.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
  if (await bar(page).count()) {
    expect(await onTop(bar(page).getByRole('button', { name: 'Undo' }))).toBe(false);
    expect(await onTop(bar(page).getByRole('button', { name: 'Dismiss' }))).toBe(false);
  }
  const buttons = await prompt.getByRole('button').all();
  expect(buttons.length).toBeGreaterThanOrEqual(2);
  for (const b of buttons) expect(await onTop(b)).toBe(true);
  await buttons[0]!.click();
  await expect(prompt).toHaveCount(0);
  await expect(chapter(page)).toHaveText('0:55');
});
