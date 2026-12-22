/**
 * Plan 1.5 Task 4: the Screen on button, against a stubbed Wake Lock that
 * behaves like the browser's: it refuses while the page is hidden, and hiding
 * the page releases every lock.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { gotoDemo, openBook, wakePhone, type Scenario } from './helpers';

const BOOK = 'The Lantern Road';
const LABELS = { phone: 'Screen', desktop: 'Screen on' } as const;
const button = (page: Page): Locator => page.getByRole('button', { name: 'Keep screen on' });
const toast = (page: Page): Locator => page.getByText("Your device didn't allow this");

type Stub = { active: number; requests: number; refuse: boolean; show(state: 'visible' | 'hidden'): void };
const stub = <T>(page: Page, fn: (s: Stub) => T): Promise<T> =>
  page.evaluate(`(${fn.toString()})(window.__screen)`) as Promise<T>;
const active = (page: Page): Promise<number> => stub(page, (s) => s.active);

async function stubWakeLock(page: Page, kind: 'works' | 'missing' | 'needs-tap' = 'works'): Promise<void> {
  await page.addInitScript((kind) => {
    if (kind === 'missing') {
      Object.defineProperty(Navigator.prototype, 'wakeLock', { configurable: true, value: undefined });
      return;
    }
    const held = new Set<() => void>();
    let state = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    const s = {
      requests: 0,
      refuse: false,
      get active() {
        return held.size;
      },
      show(next: string) {
        state = next;
        if (next === 'hidden') [...held].forEach((drop) => drop());
        document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
      },
    };
    (window as unknown as { __screen: unknown }).__screen = s;
    // Like WebKit: refused until the page has been tapped. Set by hand, because
    // Playwright's own calls count as gestures.
    let tapped = kind !== 'needs-tap';
    if (!tapped) {
      Object.defineProperty(Navigator.prototype, 'userActivation', { configurable: true, value: { get isActive() { return tapped; } } });
      for (const type of ['pointerup', 'keydown']) window.addEventListener(type, () => (tapped = true), true);
    }
    const wakeLock = {
      request: async () => {
        s.requests += 1;
        if (!tapped || s.refuse || state !== 'visible') throw new DOMException('no', 'NotAllowedError');
        const sentinel = Object.assign(new EventTarget(), { released: false, release: async () => drop() });
        const drop = (): void => {
          if (!held.delete(drop)) return;
          sentinel.released = true;
          sentinel.dispatchEvent(new Event('release'));
        };
        held.add(drop);
        return sentinel;
      },
    };
    Object.defineProperty(Navigator.prototype, 'wakeLock', { configurable: true, value: wakeLock });
  }, kind);
}

async function openPlayer(page: Page, scenario: Scenario = 'library'): Promise<void> {
  await gotoDemo(page, { scenario });
  await openBook(page, BOOK);
  await wakePhone(page);
}

async function leavePlayer(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Collapse player' }).click();
  await expect(page.locator('.player')).toHaveCount(0);
  await expect(page.locator('html')).not.toHaveClass(/player-transition/);
}

type Box = { x: number; y: number; width: number; height: number };
const overlaps = (a: Box, b: Box): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

async function boxOf(l: Locator): Promise<Box> {
  await expect(l).toBeVisible();
  return (await l.boundingBox())!;
}

test('holds one lock on the player only, and comes back without a tap', async ({ page }) => {
  await stubWakeLock(page);
  await openPlayer(page);
  expect(await active(page)).toBe(0);
  await button(page).click();
  await expect(button(page)).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => active(page)).toBe(1);
  await leavePlayer(page);
  await expect.poll(() => active(page)).toBe(0);
  await page.evaluate(() => (location.hash = '#/player'));
  await expect(page.locator('.player')).toBeVisible();
  await expect.poll(() => active(page)).toBe(1);
  expect(await stub(page, (s) => s.requests)).toBe(2);
});

test('locking and unlocking the device keeps the screen on again without a tap', async ({ page }) => {
  await stubWakeLock(page);
  await openPlayer(page);
  await button(page).click();
  await expect.poll(() => active(page)).toBe(1);
  await stub(page, (s) => s.show('hidden'));
  expect(await active(page)).toBe(0);
  await stub(page, (s) => s.show('visible'));
  await expect.poll(() => active(page)).toBe(1);
});

test('10 minutes paused lets the screen sleep; playing keeps it on again', async ({ page }) => {
  await stubWakeLock(page);
  await gotoDemo(page);
  await page.clock.install();
  await openBook(page, BOOK);
  // The clock is not still: the cover's CSS transition and the app run on.
  await wakePhone(page);
  await button(page).click();
  const play = page.locator('.ctl-play');
  await play.click();
  await expect(play).toHaveAttribute('aria-label', 'Pause');
  await play.click();
  await expect(play).toHaveAttribute('aria-label', 'Play');
  await page.clock.fastForward('09:30');
  expect(await active(page)).toBe(1);
  await page.clock.fastForward('00:31');
  await expect.poll(() => active(page)).toBe(0);
  // Unlocking the device does not light it up again.
  await stub(page, (s) => (s.show('hidden'), s.show('visible')));
  expect(await active(page)).toBe(0);
  await wakePhone(page);
  await page.mouse.move(200, 120); // wakes the desktop controls
  await expect(button(page)).toHaveAttribute('aria-pressed', 'true');
  await play.click();
  await expect.poll(() => active(page)).toBe(1);
});

test('a refusal turns the button off, and the toast covers nothing', async ({ page }) => {
  await stubWakeLock(page);
  await openPlayer(page, 'follow');
  await page.evaluate(async () => {
    const path = '/src/app/serviceWorker.ts';
    const m = (await import(/* @vite-ignore */ path)) as { updateReady: { set(v: boolean): void } };
    m.updateReady.set(true);
  });
  await stub(page, (s) => void (s.refuse = true));
  await button(page).click();
  const box = await boxOf(toast(page));
  await expect(button(page)).toHaveAttribute('aria-pressed', 'false');
  for (const sel of ['.moved-bar', '.update-toast', '.player-top', '.player-title', '.player-controls'])
    expect(overlaps(box, await boxOf(page.locator(sel))), sel).toBe(false);
  expect(Math.abs(box.x + box.width / 2 - page.viewportSize()!.width / 2)).toBeLessThan(2);
  expect(box.height).toBeLessThan(40); // one line
  await expect(toast(page)).toHaveCount(0, { timeout: 5_000 });
});

test('a refusal is seen while the controls are hidden', async ({ page }) => {
  await stubWakeLock(page);
  await page.addInitScript(() => localStorage.setItem('bard-keep-screen-on', 'true'));
  await gotoDemo(page);
  await stub(page, (s) => void (s.refuse = true));
  await openBook(page, BOOK);
  await expect(toast(page)).toBeVisible();
  const opacity = await toast(page).evaluate((el) => {
    let o = 1;
    for (let e: Element | null = el; e; e = e.parentElement) o *= Number(getComputedStyle(e).opacity);
    return o;
  });
  expect(opacity).toBe(1);
});

test('refused only for want of a tap: the button stays on, and the next tap gets the lock', async ({ page }) => {
  await stubWakeLock(page, 'needs-tap');
  await page.addInitScript(() => localStorage.setItem('bard-keep-screen-on', 'true'));
  await gotoDemo(page, { hash: '#/library' });
  // Opened without pointer events: a book that opened long after its tap.
  await page.getByRole('button', { name: new RegExp(`^${BOOK},`) }).first().dispatchEvent('click');
  await expect(page.locator('.player')).toBeVisible();
  await expect(page.locator('html')).not.toHaveClass(/player-transition/);
  await expect.poll(() => stub(page, (s) => s.requests)).toBe(1);
  await expect(button(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(toast(page)).toHaveCount(0);
  expect(await active(page)).toBe(0);
  await page.mouse.click(page.viewportSize()!.width / 2, 200);
  await expect.poll(() => active(page)).toBe(1);
  await expect(button(page)).toHaveAttribute('aria-pressed', 'true');
});

test('no button without a Wake Lock, and the row keeps its five tools', async ({ page }) => {
  await stubWakeLock(page, 'missing');
  await openPlayer(page);
  await expect(button(page)).toHaveCount(0);
  await expect(page.locator('.tool-row .tb')).toHaveCount(5);
});

for (const width of [360, 390, 1180, 1280]) {
  test(`six tools fit on one row at ${width} px, with their widest labels`, async ({ page }, info) => {
    const phone = width < 900;
    test.skip((info.project.name === 'phone') !== phone, 'the other size');
    await page.setViewportSize({ width, height: 800 });
    await stubWakeLock(page);
    await openPlayer(page);
    await button(page).click();
    // Wider than anything on offer: 60 minutes show as 59:59 after a second,
    // and the controller rounds speeds to one decimal, so that label is written by hand.
    await page.evaluate(async () => {
      const path = '/src/ui/stores/app.ts';
      const m = (await import(/* @vite-ignore */ path)) as {
        getAppContext(): { controller: { setSleepTimer(t: unknown): void } };
      };
      m.getAppContext().controller.setSleepTimer({ kind: 'minutes', minutes: 90 });
      document.querySelector('[aria-label="Speed"] .tb-label')!.textContent = '1.25×';
    });
    const tools = page.locator('.tool-row .tb');
    await expect(tools.locator('.tb-label')).toHaveText([/^1:\d\d:\d\d$/, '1.25×', 'Mark', /ilence$/, '100%', LABELS[phone ? 'phone' : 'desktop']]);
    const row = await boxOf(page.locator('.tool-row'));
    const boxes = await Promise.all((await tools.all()).map(boxOf));
    boxes.forEach((b, i) => {
      expect(b.y, 'one row').toBe(boxes[0]!.y);
      if (phone) expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(44);
      expect(b.x).toBeGreaterThanOrEqual(row.x);
      expect(b.x + b.width).toBeLessThanOrEqual(row.x + row.width);
      if (i > 0) expect(b.x, 'side by side').toBeGreaterThanOrEqual(boxes[i - 1]!.x + boxes[i - 1]!.width);
    });
    for (const label of await tools.locator('.tb-label').all()) {
      const own = await boxOf(label);
      const tool = await boxOf(label.locator('..'));
      expect(own.x).toBeGreaterThanOrEqual(tool.x);
      expect(own.x + own.width).toBeLessThanOrEqual(tool.x + tool.width);
      expect(await label.evaluate((el) => el.scrollWidth <= Math.ceil(el.getBoundingClientRect().width))).toBe(true);
    }
  });
}
