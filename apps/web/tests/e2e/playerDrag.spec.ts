/**
 * Plan 1.7 Task 3: the player follows a finger or a held mouse button down into
 * the small player, and up again. No drag touches the playback.
 */
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { dragBy, gotoDemo, openBook, playerSettled, wakePhone } from './helpers';

const BOOK = 'The Lantern Road';
const WAYS = ['touch', 'mouse'] as const;
type Way = (typeof WAYS)[number];
/** Touch on the phone, the mouse on both sizes. */
const skipTouch = (way: Way, info: TestInfo) =>
  test.skip(way === 'touch' && info.project.name !== 'phone', 'touch is for the phone');

const hash = (page: Page) => page.evaluate(() => location.hash);
/** `boundingBox` that also answers for what is hidden under the player. */
const boxOf = (page: Page, selector: string) =>
  page.evaluate((s) => {
    const r = document.querySelector(s)!.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2 };
  }, selector);
const middle = async (page: Page, selector: string) => {
  const b = await boxOf(page, selector);
  return { x: b.cx, y: b.cy };
};
const travel = async (page: Page) => (await boxOf(page, '.mini, .pbar')).y;
const sceneY = async (page: Page) => (await boxOf(page, '.player-scene')).y;
const down = (y: number) => ({ x: 0, y });

/** The player, opened from Library. */
async function openPlayer(page: Page): Promise<void> {
  await gotoDemo(page);
  await openBook(page, BOOK);
}
async function smallPlayer(page: Page): Promise<void> {
  await openPlayer(page);
  await page.evaluate(() => history.back());
  await playerSettled(page, 'closed');
  await expect(page.locator('.mini, .pbar')).toBeVisible();
}

/** Notes, one frame after each move, where the finger and the scene are. */
async function follow(page: Page): Promise<() => Promise<{ finger: number; scene: number }[]>> {
  await page.evaluate(() => {
    const w = window as unknown as { __way: { finger: number; scene: number }[] };
    w.__way = [];
    let finger = 0;
    let asked = false;
    window.addEventListener('pointermove', (e) => {
      finger = e.clientY;
      if (asked) return;
      asked = true;
      requestAnimationFrame(() => {
        asked = false;
        const scene = document.querySelector('.player.moving .player-scene');
        if (scene) w.__way.push({ finger, scene: scene.getBoundingClientRect().y });
      });
    }, true);
  });
  return () => page.evaluate(() => (window as unknown as { __way: { finger: number; scene: number }[] }).__way);
}

type Seen = { calls: string[]; hashes: string[]; settled: number };
type Win = Window & { __seen: Seen; __pos: () => number; __playing: () => boolean };

/** Writes down what reaches the controller and the audio element, and each address change. */
async function watch(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const path = '/src/ui/stores/app.ts';
    const m = await import(/* @vite-ignore */ path);
    const w = window as unknown as Win;
    w.__seen = { calls: [], hashes: [], settled: 0 };
    const { calls } = w.__seen;
    const c = m.getAppContext().controller;
    for (const name of [
      'togglePlay', 'skip', 'seekBook', 'seekPlace', 'nextChapter', 'previousChapter', 'setSpeed', 'setVolume', 'setSleepTimer', 'choose', 'open',
    ]) {
      const was = c[name];
      c[name] = function (...args: unknown[]) {
        calls.push(name);
        return was.apply(this, args);
      };
    }
    const media = HTMLMediaElement.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
    for (const name of ['play', 'pause', 'load']) {
      const was = media[name]!;
      media[name] = function (...args: unknown[]) {
        calls.push(`audio.${name}`);
        return was.apply(this, args);
      };
    }
    for (const name of ['currentTime', 'playbackRate', 'src']) {
      const d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, name)!;
      Object.defineProperty(HTMLMediaElement.prototype, name, {
        ...d,
        set(v) {
          calls.push(`audio.${name}=`);
          d.set!.call(this, v);
        },
      });
    }
    let st: { bookMs: number; playing: boolean };
    m.controllerState.subscribe((s: typeof st) => (st = s));
    w.__pos = () => st.bookMs;
    w.__playing = () => st.playing;
    window.addEventListener('hashchange', () => w.__seen.hashes.push(location.hash));
  });
}
const calls = (page: Page) => page.evaluate(() => (window as unknown as Win).__seen.calls);
const hashes = (page: Page) => page.evaluate(() => (window as unknown as Win).__seen.hashes);
const position = (page: Page) => page.evaluate(() => (window as unknown as Win).__pos());
const playing = (page: Page) => page.evaluate(() => (window as unknown as Win).__playing());

/** One player or none, one set of controls, and nothing left half-way. */
async function wholeAndOpen(page: Page): Promise<void> {
  await playerSettled(page, 'open');
  expect(await sceneY(page)).toBe(0);
  await expect(page.locator('.player')).toHaveCount(1);
  await expect(page.locator('.player .transport')).toHaveCount(1);
  await expect(page.locator('.mini, .pbar')).toHaveCount(1);
  expect(await page.locator('.player-scene').evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
  expect(await hash(page)).toBe('#/player');
}

for (const way of WAYS) {
  test.describe(way, () => {
    test.beforeEach(({}, info) => skipTouch(way, info));

    test('down: the scene follows, and letting go half-way collapses it', async ({ page }) => {
      await openPlayer(page);
      await watch(page);
      const length = await travel(page);
      const y = Math.round(length / 2);
      const from = await middle(page, '.player-cover-wrap');
      const big = await boxOf(page, '.player-cover-wrap');
      const small = await boxOf(page, '.mini-cover, .pbar-cover');
      const samples = await follow(page);
      const held = await dragBy(page, from, down(y), { with: way, ms: 400, release: false });
      await expect.poll(async () => Math.abs((await sceneY(page)) - (y - 10))).toBeLessThanOrEqual(2);
      // On the way too, a frame behind the finger at most.
      const seen = await samples();
      expect(seen.length).toBeGreaterThan(5);
      for (const s of seen) expect(Math.abs(s.scene - (s.finger - from.y - 10)), JSON.stringify(s)).toBeLessThanOrEqual(2);
      // The cover is as far between its two places.
      const p = 1 - (y - 10) / length;
      const cover = await boxOf(page, '.player-cover-wrap');
      for (const k of ['width', 'cx', 'cy'] as const) expect(Math.abs(cover[k] - (small[k] + (big[k] - small[k]) * p)), k).toBeLessThanOrEqual(2);
      await expect(page.locator('.tile').first()).toBeVisible();
      expect(await hash(page)).toBe('#/player');
      await held.release();
      await playerSettled(page, 'closed');
      await expect.poll(() => hashes(page)).toEqual(['#/library']);
      await expect(page.locator('.under')).not.toHaveAttribute('inert');
      expect(await calls(page)).toEqual([]);
    });

    test('down: a little way springs back, a flick collapses, a flick up stays', async ({ page }) => {
      await openPlayer(page);
      await watch(page);
      const length = await travel(page);
      const from = await middle(page, '.player-cover-wrap');
      await dragBy(page, from, down(length * 0.15), { with: way, ms: 700 });
      await wholeAndOpen(page);

      const held = await dragBy(page, from, down(length * 0.6), { with: way, ms: 400, release: false });
      await expect.poll(() => sceneY(page)).toBeGreaterThan(length * 0.5);
      await held.by(down(-80), 80);
      await held.release();
      await wholeAndOpen(page);
      expect(await hashes(page)).toEqual([]);

      await dragBy(page, from, down(60), { with: way, ms: 60 });
      await playerSettled(page, 'closed');
      await expect.poll(() => hashes(page)).toEqual(['#/library']);
      expect(await calls(page)).toEqual([]);
    });

    test('up from the small player: it follows and opens', async ({ page }) => {
      await smallPlayer(page);
      await watch(page);
      const length = await travel(page);
      const y = Math.round(length / 2);
      const from = await middle(page, '.mini-open, .pbar-now');
      const samples = await follow(page);
      const held = await dragBy(page, from, down(-y), { with: way, ms: 400, release: false });
      // The grabbed node is inert by now, and the drag goes on.
      await expect(page.locator('.under-bars')).toHaveAttribute('inert');
      await expect.poll(async () => Math.abs((await sceneY(page)) - (length - y + 10))).toBeLessThanOrEqual(2);
      const seen = await samples();
      expect(seen.length).toBeGreaterThan(5);
      for (const s of seen) expect(Math.abs(s.scene - (length + s.finger - from.y + 10)), JSON.stringify(s)).toBeLessThanOrEqual(2);
      await held.by(down(-50), 100);
      await expect.poll(async () => Math.abs((await sceneY(page)) - (length - y - 40))).toBeLessThanOrEqual(2);
      expect(await hash(page)).toBe('#/library');
      await held.release();
      await wholeAndOpen(page);
      expect(await hashes(page)).toEqual(['#/player']);
      expect(await calls(page)).toEqual([]);
    });

    test('up from the small player: early it springs back, a flick opens, a flick down does not', async ({ page }) => {
      await smallPlayer(page);
      await watch(page);
      const length = await travel(page);
      const from = await middle(page, '.mini-open, .pbar-now');
      await dragBy(page, from, down(-length * 0.15), { with: way, ms: 700 });
      await playerSettled(page, 'closed');
      const held = await dragBy(page, from, down(-length * 0.6), { with: way, ms: 400, release: false });
      await held.by(down(80), 80);
      await held.release();
      await playerSettled(page, 'closed');
      expect(await hashes(page)).toEqual([]);

      // The library can be used, and one tap opens the player.
      await expect(page.locator('.under[inert], .under-bars[inert]')).toHaveCount(0);
      await page.locator('.tile').first().click({ button: 'right' });
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);

      await dragBy(page, from, down(-60), { with: way, ms: 60 });
      await wholeAndOpen(page);
      expect(await hashes(page)).toEqual(['#/player']);
      expect(await calls(page)).toEqual([]);
    });

    test('while playing nothing reaches the player, and the position goes on', async ({ page }) => {
      await openPlayer(page);
      await wakePhone(page);
      await page.locator('.player .ctl-play').click();
      await watch(page);
      await expect.poll(() => playing(page)).toBe(true);
      const before = await position(page);
      await expect.poll(() => position(page)).toBeGreaterThan(before);
      // Play itself swaps the audio element, whose seek can come a little later.
      await page.evaluate(() => (window as unknown as Win).__seen.calls.splice(0));

      const start = await position(page);
      const held = await dragBy(page, await middle(page, '.player-cover-wrap'), down(300), { with: way, ms: 300, release: false });
      const during = await position(page);
      await expect.poll(() => position(page)).toBeGreaterThan(during);
      await held.release();
      await playerSettled(page, 'closed');
      const closed = await position(page);
      await expect.poll(() => position(page)).toBeGreaterThan(closed);
      await dragBy(page, await middle(page, '.mini-open, .pbar-now'), down(-300), { with: way, ms: 300 });
      await playerSettled(page, 'open');
      const end = await position(page);
      await expect.poll(() => position(page)).toBeGreaterThan(end);
      expect(start).toBeGreaterThanOrEqual(before);
      expect(end - start).toBeLessThan(25_000); // it ran, it did not jump
      expect(await playing(page)).toBe(true);
      expect(await calls(page)).toEqual([]);
    });

    test('from Play, down and up: it moves, and Play is not pressed', async ({ page }) => {
      await openPlayer(page);
      await wakePhone(page);
      await watch(page);
      await dragBy(page, await middle(page, '.player .ctl-play'), down(300 * (page.viewportSize()!.height / 844)), { with: way, ms: 150 });
      await playerSettled(page, 'closed');
      await dragBy(page, await middle(page, '.mini-toggle, .pbar .ctl-play'), down(-300), { with: way, ms: 300 });
      await playerSettled(page, 'open');
      await page.waitForTimeout(100); // a late click
      expect(await playing(page)).toBe(false);
      expect(await calls(page)).toEqual([]);
      // And the next press counts.
      await wakePhone(page);
      await page.locator('.player .ctl-play').click();
      await expect.poll(() => calls(page)).toContain('togglePlay');
    });

    test('a slider keeps the finger', async ({ page }) => {
      await openPlayer(page);
      await wakePhone(page);
      await page.evaluate(() => {
        const w = window as unknown as { moved: number };
        w.moved = 0;
        new MutationObserver(() => (w.moved += document.querySelector('.player.moving') ? 1 : 0)).observe(document.body, {
          childList: true, subtree: true, attributes: true, attributeFilter: ['class'],
        });
      });
      // Up as far as the window goes: the sliders stand near its bottom.
      const vp = page.viewportSize()!;
      const pull = async (selector: string) => {
        const from = await middle(page, selector);
        await dragBy(page, from, down(Math.min(200, vp.height - from.y - 2)), { with: way, ms: 200 });
      };
      await pull('.player .cp-slider');
      await pull('.player .bp-slider');
      await page.getByRole('button', { name: 'Volume' }).click();
      const volume = page.getByRole('dialog').getByRole('slider', { name: 'Volume' });
      await expect(volume).toBeVisible();
      await page.waitForTimeout(300); // the sheet comes in
      const v = (await volume.boundingBox())!;
      await dragBy(page, { x: v.x + v.width / 2, y: v.y + v.height / 2 }, down(Math.min(200, vp.height - v.y - 20)), { with: way, ms: 200 });
      await page.waitForTimeout(100);
      expect(await page.evaluate(() => (window as unknown as { moved: number }).moved)).toBe(0);
      expect(await hash(page)).toBe('#/player');
      await expect(page.locator('.app-shell.player-open')).toHaveCount(1);
    });

    test('a slider still seeks sideways', async ({ page }) => {
      await openPlayer(page);
      await wakePhone(page);
      await watch(page);
      const b = await boxOf(page, '.player .bp-slider');
      await dragBy(page, { x: b.x + b.width * 0.3, y: b.cy }, { x: b.width * 0.4, y: 0 }, { with: way, ms: 300 });
      await expect.poll(() => calls(page)).toContain('seekBook');
      await expect(page.locator('.bp-mid')).toHaveText(/^Book · (69|7[01])%( · ends .*)?$/);
      expect(await sceneY(page)).toBe(0);
    });

    test('Back in the middle of a drag wins, once', async ({ page }) => {
      await openPlayer(page);
      await watch(page);
      const held = await dragBy(page, await middle(page, '.player-cover-wrap'), down(120), { with: way, ms: 200, release: false });
      await page.evaluate(() => history.back());
      await playerSettled(page, 'closed');
      await held.by(down(-100), 100);
      await held.release();
      await page.waitForTimeout(600);
      await expect(page.locator('.player')).toHaveCount(0);
      expect(await hashes(page)).toEqual(['#/library']);
      expect(await calls(page)).toEqual([]);
    });

    test('a link in the middle of a drag up wins, once', async ({ page }) => {
      await smallPlayer(page);
      await watch(page);
      const held = await dragBy(page, await middle(page, '.mini-open, .pbar-now'), down(-120), { with: way, ms: 200, release: false });
      await page.evaluate(() => (location.hash = '#/settings'));
      await playerSettled(page, 'closed');
      await held.by(down(-200), 100);
      await held.release();
      await page.waitForTimeout(600);
      await expect(page.locator('.player')).toHaveCount(0);
      await expect(page.locator('.settings-screen')).toBeVisible();
      expect(await hashes(page)).toEqual(['#/settings']);
    });

    // A phone's address bar shows or hides.
    test('the window gets lower and higher: the drag goes on, down and up', async ({ page }) => {
      await openPlayer(page);
      await watch(page);
      const { width, height } = page.viewportSize()!;
      const at = (y: number) => expect.poll(async () => Math.abs((await sceneY(page)) - y)).toBeLessThanOrEqual(2);
      const resized = async (h: number, y: number) => {
        await page.setViewportSize({ width, height: h });
        await expect.poll(() => page.evaluate(() => window.innerHeight)).toBe(h);
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        await expect(page.locator('.player.moving:not(.settling)')).toHaveCount(1);
        await at(y);
        // The cover lies as far between its two places as the scene has come.
        const p = 1 - y / (await travel(page));
        const small = await boxOf(page, '.mini-cover, .pbar-cover');
        const big = await page.locator('.player-cover-wrap').evaluate((el: HTMLElement) => el.offsetWidth);
        const cover = await boxOf(page, '.player-cover-wrap');
        expect(Math.abs(cover.width - (small.width + (big - small.width) * p))).toBeLessThanOrEqual(2);
      };
      let held = await dragBy(page, await middle(page, '.player-cover-wrap'), down(250), { with: way, ms: 300, release: false });
      await at(240);
      await resized(height - 60, 240);
      await held.by(down(20), 60);
      await resized(height, 260);
      await held.by(down(100), 200);
      await at(360);
      await held.release();
      await playerSettled(page, 'closed');
      await expect.poll(() => hashes(page)).toEqual(['#/library']);

      const length = await travel(page);
      held = await dragBy(page, await middle(page, '.mini-open, .pbar-now'), down(-300), { with: way, ms: 300, release: false });
      await at(length - 290);
      await resized(height - 60, length - 290);
      await held.by(down(-20), 60);
      await resized(height, length - 310);
      await held.by(down(-100), 200);
      await at(length - 410);
      await held.release();
      await wholeAndOpen(page);
      expect(await hashes(page)).toEqual(['#/library', '#/player']);
      expect(await calls(page)).toEqual([]);
    });

    test('nothing drags while "which position?" is asked', async ({ page }) => {
      await gotoDemo(page, { scenario: 'conflict' });
      await openBook(page, BOOK);
      await expect(page.getByRole('alertdialog')).toBeVisible();
      await dragBy(page, await middle(page, '.player-cover-wrap'), down(400), { with: way, ms: 200 });
      await page.waitForTimeout(100);
      await wholeAndOpen(page);
      await expect(page.getByRole('alertdialog')).toBeVisible();
    });

    test('the "Moved" bar and the banner over the player drag nothing', async ({ page }) => {
      await gotoDemo(page, { scenario: 'follow' });
      await openBook(page, BOOK);
      await page.evaluate(async () => {
        const path = '/src/ui/stores/app.ts';
        ((await import(/* @vite-ignore */ path)) as { authState: { set(v: string): void } }).authState.set('expired');
      });
      for (const over of ['.banner', '.moved-text']) {
        await expect(page.locator(over)).toBeVisible();
        const held = await dragBy(page, await middle(page, over), down(300), { with: way, ms: 200, release: false });
        await page.waitForTimeout(50);
        await expect(page.locator('.player.moving')).toHaveCount(0);
        await held.release();
        await wholeAndOpen(page);
      }
    });

    test('a low window scrolls; only from its top does a drag collapse it', async ({ page }) => {
      await openPlayer(page);
      // Low and not wide: with the phone on its side it all fits beside the cover (lowWindow.spec.ts).
      await page.setViewportSize({ width: 390, height: 390 });
      const scene = page.locator('.player-scene');
      // The controls showing, where they need the most room.
      await page.mouse.click(Math.round(page.viewportSize()!.width / 2), 100);
      await expect.poll(() => scene.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(20);
      await page.waitForTimeout(700); // the cover size transition is 600 ms
      const from = { x: page.viewportSize()!.width / 2, y: 150 };
      const top = () => scene.evaluate((el) => el.scrollTop);
      if (way === 'touch') {
        await dragBy(page, from, down(-120), { with: way, ms: 300 });
        await expect.poll(top).toBeGreaterThan(20);
        await page.waitForTimeout(300); // no more momentum
        // One pull back past the top: a scroll all the way.
        await dragBy(page, from, down(220), { with: way, ms: 400 });
        await expect.poll(top).toBe(0);
      } else {
        await scene.evaluate((el) => (el.scrollTop = 60));
        await dragBy(page, from, down(220), { with: way, ms: 300 });
        expect(await top()).toBeGreaterThan(0);
        await scene.evaluate((el) => (el.scrollTop = 0));
      }
      await wholeAndOpen(page);
      await dragBy(page, from, down(200), { with: way, ms: 300 });
      await playerSettled(page, 'closed');
      expect(await hash(page)).toBe('#/library');
    });

    test('the resting phone player: a drag that springs back shows no controls, a tap does', async ({ page }, info) => {
      test.skip(info.project.name !== 'phone', 'the resting view');
      await openPlayer(page);
      await watch(page);
      const player = page.locator('.player');
      const from = await middle(page, '.player .ctl-play');
      if (way === 'mouse') {
        await page.mouse.move(from.x, from.y); // which shows them
        await expect(player).toHaveClass(/\brest\b/, { timeout: 8_000 });
      }
      await page.evaluate(() => {
        const w = window as unknown as { woke: number };
        w.woke = 0;
        const el = document.querySelector('.player')!;
        new MutationObserver(() => (w.woke += el.classList.contains('rest') ? 0 : 1)).observe(el, { attributes: true });
      });
      await dragBy(page, from, down(60), { with: way, ms: 500 });
      await playerSettled(page, 'open');
      await page.waitForTimeout(400);
      expect(await page.evaluate(() => (window as unknown as { woke: number }).woke)).toBe(0);
      await expect(player).toHaveClass(/\brest\b/);
      // The tap that shows them lands where Play appears, and does not press it.
      if (way === 'touch') await page.touchscreen.tap(from.x, from.y);
      else await dragBy(page, from, down(0), { with: 'mouse', ms: 40 });
      await expect(player).not.toHaveClass(/\brest\b/);
      await page.waitForTimeout(400);
      expect(await calls(page)).toEqual([]);
    });
  });
}

test('with reduced motion a drag still follows, and its end is immediate', async ({ page }, info) => {
  const way = info.project.name === 'phone' ? 'touch' : 'mouse';
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openPlayer(page);
  const from = await middle(page, '.player-cover-wrap');
  let held = await dragBy(page, from, down(100), { with: way, ms: 600, release: false });
  await expect.poll(async () => Math.abs((await sceneY(page)) - 90)).toBeLessThanOrEqual(2);
  await held.release();
  await wholeAndOpen(page);
  // Open at once, so the end of the press comes to an open player: still no tap.
  if (way === 'touch') await expect(page.locator('.player')).toHaveClass(/\brest\b/);
  held = await dragBy(page, from, down(400), { with: way, ms: 300, release: false });
  await held.release();
  await playerSettled(page, 'closed');
});

test('caught on its way, the player goes where the finger takes it', async ({ page }, info) => {
  const way = info.project.name === 'phone' ? 'touch' : 'mouse';
  await smallPlayer(page);
  await watch(page);
  await slowly(page);
  await page.getByRole('button', { name: `Open player for ${BOOK}` }).click();
  await expect(page.locator('.player.settling')).toHaveCount(1);
  await expect.poll(() => sceneY(page)).toBeLessThan(300);
  const x = page.viewportSize()!.width / 2;
  const held = await dragBy(page, { x, y: 400 }, down(100), { with: way, ms: 200, release: false });
  await expect(page.locator('.player.settling')).toHaveCount(0);
  await expect(page.locator('.player.moving')).toHaveCount(1);
  const y = await sceneY(page);
  await held.by(down(80), 200);
  await expect.poll(async () => Math.abs((await sceneY(page)) - (y + 80))).toBeLessThanOrEqual(2);
  await held.by(down(200), 200);
  await held.release();
  await expect(page.locator('.player')).toHaveCount(0, { timeout: 15_000 });
  await expect.poll(() => hashes(page)).toEqual(['#/player', '#/library']);
});

/** Movements take 12 times as long, or they are over before the next press. */
const slowly = (page: Page) =>
  page.evaluate(() => {
    const real = performance.now.bind(performance);
    const t0 = real();
    performance.now = () => t0 + (real() - t0) / 12;
    const timer = window.setTimeout.bind(window);
    window.setTimeout = ((fn: () => void, ms = 0) => timer(fn, ms * 12)) as typeof window.setTimeout;
  });

test('the window gets lower and higher while the player opens: it goes on opening', async ({ page }) => {
  await smallPlayer(page);
  await watch(page);
  await slowly(page);
  await page.getByRole('button', { name: `Open player for ${BOOK}` }).click();
  await expect(page.locator('.player.settling')).toHaveCount(1);
  const { width, height } = page.viewportSize()!;
  for (const h of [height - 60, height]) {
    const before = await sceneY(page);
    await page.setViewportSize({ width, height: h });
    await expect.poll(() => page.evaluate(() => window.innerHeight)).toBe(h);
    await page.waitForTimeout(100);
    await expect(page.locator('.player.settling')).toHaveCount(1);
    expect(await sceneY(page)).toBeGreaterThan(0);
    expect(await sceneY(page)).toBeLessThan(before + 60);
  }
  await expect(page.locator('.app-shell.player-open')).toHaveCount(1, { timeout: 15_000 });
  await wholeAndOpen(page);
  expect(await hashes(page)).toEqual(['#/player']);
  expect(await calls(page)).toEqual([]);
});

test('no slider seeks once the player is closing, by key or by the mouse that holds it', async ({ page }) => {
  await openPlayer(page);
  await wakePhone(page);
  await watch(page);
  await slowly(page);
  const back = async () => {
    await page.evaluate(() => history.back());
    await expect(page.locator('.player.settling')).toHaveCount(1);
  };
  const forward = async () => {
    await page.evaluate(() => history.forward());
    await expect(page.locator('.app-shell.player-open')).toHaveCount(1, { timeout: 15_000 });
  };
  for (const name of ['Chapter position', 'Book position']) {
    const slider = page.getByRole('slider', { name });
    await slider.focus();
    const was = await slider.inputValue();
    await back();
    for (const key of ['ArrowRight', 'End', 'PageDown']) await page.keyboard.press(key);
    expect(await slider.inputValue()).toBe(was);
    await forward(); // it turns round
    await expect(slider).toBeFocused();
    const b = await boxOf(page, name === 'Book position' ? '.player .bp-slider' : '.player .cp-slider');
    const held = await dragBy(page, { x: b.x + b.width * 0.3, y: b.cy }, { x: b.width * 0.3, y: 0 }, { with: 'mouse', ms: 100, release: false });
    await back();
    await held.by({ x: 20, y: 0 }, 32);
    await held.release();
    expect(await slider.inputValue()).toBe(was);
    await forward();
  }
  expect(await calls(page)).toEqual([]);
});

test("the bar's slider taken back to where it was lets the time go on", async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'the bar is for wide screens');
  await smallPlayer(page);
  await watch(page);
  const slider = page.getByRole('slider', { name: 'Seek' });
  const b = await boxOf(page, '.pbar-scrub input');
  const share = await slider.evaluate((el: HTMLInputElement) => Number(el.value) / Number(el.max));
  const from = { x: b.x + 8 + (b.width - 16) * share, y: b.cy };
  const was = await slider.inputValue();
  const held = await dragBy(page, from, { x: 150, y: 0 }, { with: 'mouse', ms: 200, release: false });
  expect(await slider.inputValue()).not.toBe(was);
  await held.by({ x: -150, y: 0 }, 200);
  await held.release();
  expect(await calls(page)).toEqual([]); // no seek, so no `change` either
  await page.locator('.pbar').getByRole('button', { name: /^Skip forward/ }).click();
  await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(Number(was) + 9_000);
  // Let go elsewhere, it seeks as ever.
  const there = Number(await slider.inputValue());
  await dragBy(page, { x: b.x + b.width * 0.3, y: b.cy }, { x: b.width * 0.55, y: 0 }, { with: 'mouse', ms: 200 });
  await expect.poll(() => calls(page)).toContain('seekBook');
  await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(there);
});

test('caught after a drag up and flicked up, it opens', async ({ page }, info) => {
  const way = info.project.name === 'phone' ? 'touch' : 'mouse';
  await smallPlayer(page);
  await watch(page);
  await slowly(page);
  await dragBy(page, await middle(page, '.mini-open, .pbar-now'), down(-400), { with: way, ms: 300 });
  await expect(page.locator('.player.settling')).toHaveCount(1);
  const x = page.viewportSize()!.width / 2;
  const held = await dragBy(page, { x, y: 500 }, down(60), { with: way, ms: 200, release: false });
  await expect(page.locator('.player.settling')).toHaveCount(0);
  await held.by(down(-80), 80);
  await held.release();
  await expect(page.locator('.app-shell.player-open')).toHaveCount(1, { timeout: 15_000 });
  await wholeAndOpen(page);
  expect(await hashes(page)).toEqual(['#/player']);
});

test('a prompt that comes during a drag ends it at once', async ({ page }, info) => {
  const way = info.project.name === 'phone' ? 'touch' : 'mouse';
  await openPlayer(page);
  const held = await dragBy(page, { x: page.viewportSize()!.width / 2, y: 200 }, down(300), { with: way, ms: 200, release: false });
  await expect(page.locator('.player.moving')).toHaveCount(1);
  await page.evaluate(async () => {
    const path = '/src/ui/stores/app.ts';
    const m = await import(/* @vite-ignore */ path);
    const record = { bookPositionMs: 1000, updatedAt: '2026-01-01T00:00:00Z', deviceId: 'x', deviceName: 'Other' };
    m.openResult.set({ kind: 'other-device', local: record, remote: record });
  });
  await wholeAndOpen(page); // the finger is still down
  await held.by(down(100), 60);
  await held.release();
  await page.waitForTimeout(300);
  await wholeAndOpen(page);
});

test('a tap that shows the controls presses none of them, wherever it lands', async ({ page }, info) => {
  test.slow();
  test.skip(info.project.name !== 'phone', 'the resting view, by touch');
  await gotoDemo(page);
  await page.clock.install();
  await openBook(page, BOOK);
  await watch(page);
  await wakePhone(page);
  const player = page.locator('.player');
  for (const sel of ['.cp-slider', '.bp-slider', '.player-pill', '.tool-row .tb[aria-label^="Speed"]', '.ctl-play', '.player-chapters']) {
    // Where it stands, and where it comes in from: at rest it lies 24 px off.
    for (const place of ['shown', 'at rest']) {
      const spot = async () => {
        const b = await boxOf(page, `.player ${sel}`);
        return { x: b.cx + (sel.endsWith('slider') ? b.width * 0.2 : 0), y: b.cy };
      };
      const shown = await spot();
      await page.clock.fastForward(5000);
      await expect(player, sel).toHaveClass(/\brest\b/);
      await page.waitForTimeout(700); // the cover's move
      const at = place === 'shown' ? shown : await spot();
      await page.touchscreen.tap(at.x, at.y);
      await expect(player, sel).not.toHaveClass(/\brest\b/);
      await page.waitForTimeout(700);
      expect(await calls(page), `${sel} ${place}`).toEqual([]);
      await expect(page.getByRole('dialog'), `${sel} ${place}`).toHaveCount(0);
    }
  }
  // The next one does.
  const pill = await middle(page, '.player .player-pill');
  await page.touchscreen.tap(pill.x, pill.y);
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('Play pressed right after the tap that showed it works, once', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'the resting view, by touch');
  await openPlayer(page);
  await watch(page);
  await page.evaluate(() => {
    const w = window as unknown as { taps: number[] };
    w.taps = [];
    window.addEventListener('pointerup', (e) => w.taps.push(e.timeStamp), true);
  });
  await page.touchscreen.tap(195, 120);
  await expect(page.locator('.player')).not.toHaveClass(/\brest\b/);
  await page.waitForTimeout(150);
  const play = await middle(page, '.player .ctl-play');
  await page.touchscreen.tap(play.x, play.y);
  await expect.poll(() => playing(page)).toBe(true);
  const [first, second] = await page.evaluate(() => (window as unknown as { taps: number[] }).taps);
  expect(second! - first!).toBeLessThan(350); // or it proves nothing
  await page.waitForTimeout(300);
  expect((await calls(page)).filter((c) => c === 'togglePlay')).toHaveLength(1);
});

test('with the controls set to Hidden, taps still reach the header and close a sheet', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'by touch');
  await openPlayer(page);
  await page.evaluate(async () => {
    const path = '/src/ui/stores/playerPrefs.ts';
    (await import(/* @vite-ignore */ path)).controlsMode.set('hide');
  });
  await expect(page.locator('.player')).toHaveClass(/\bhidemode\b/);
  const tap = async (sel: string) => {
    const { x, y } = await middle(page, sel);
    await page.touchscreen.tap(x, y);
  };
  await tap('.player-more');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.waitForTimeout(300);
  await page.touchscreen.tap(195, 30);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await tap('.player-collapse');
  await playerSettled(page, 'closed');
});

test('a second finger puts the player back', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'fingers');
  await openPlayer(page);
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...ys: number[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: ys.map((y, id) => ({ x: 150 + 60 * id, y, id })) });
  await touch('touchStart', 200);
  for (let y = 210; y <= 500; y += 15) await touch('touchMove', y);
  await expect(page.locator('.player.moving')).toHaveCount(1);
  await touch('touchStart', 500, 300);
  await touch('touchMove', 700, 500);
  await touch('touchEnd');
  await wholeAndOpen(page);
  await expect(page.locator('.player')).toHaveClass(/\brest\b/);
});

test.describe('crossing 900 px', () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== 'desktop', 'sets both widths itself'));

  test('with a drag held, down and up, ends it where the address says', async ({ page }) => {
    await openPlayer(page);
    await watch(page);
    let held = await dragBy(page, await middle(page, '.player-cover-wrap'), down(400), { with: 'mouse', ms: 300, release: false });
    await expect(page.locator('.player.moving')).toHaveCount(1);
    await page.setViewportSize({ width: 700, height: 800 });
    await expect(page.locator('.mini')).toHaveCount(1);
    await wholeAndOpen(page);
    await held.by(down(100), 60);
    await held.release();
    await page.waitForTimeout(500);
    await wholeAndOpen(page);

    await page.evaluate(() => history.back());
    await playerSettled(page, 'closed');
    held = await dragBy(page, await middle(page, '.mini-open'), down(-400), { with: 'mouse', ms: 300, release: false });
    await expect(page.locator('.player.moving')).toHaveCount(1);
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(page.locator('.pbar')).toBeVisible();
    await playerSettled(page, 'closed');
    await held.release();
    await page.waitForTimeout(500);
    await playerSettled(page, 'closed');
    expect(await hashes(page)).toEqual(['#/library']);
    expect(await calls(page)).toEqual([]);
  });

  test('with the player open, it stays open with one set of controls', async ({ page }) => {
    await openPlayer(page);
    for (const [width, bar] of [[700, '.mini'], [1280, '.pbar']] as const) {
      await page.setViewportSize({ width, height: 800 });
      await expect(page.locator(bar)).toHaveCount(1);
      await wholeAndOpen(page);
    }
  });

  test('while it settles, it is there at once', async ({ page }) => {
    await smallPlayer(page);
    await page.evaluate(() => {
      const w = window as unknown as { phases: string[] };
      w.phases = [];
      const shell = document.querySelector('.app-shell')!;
      window.addEventListener('resize', () => setTimeout(() => w.phases.push(shell.classList.contains('player-open') ? 'open' : 'not'), 0));
      // It would take for ever by itself.
      const t0 = performance.now();
      performance.now = () => t0;
    });
    await page.locator('.pbar-now').click();
    await expect(page.locator('.player.settling')).toHaveCount(1);
    await page.setViewportSize({ width: 700, height: 800 });
    await wholeAndOpen(page);
    expect(await page.evaluate(() => (window as unknown as { phases: string[] }).phases[0])).toBe('open');
  });
});

test.describe('collapsing lands on the screen that lies underneath', () => {
  for (const how of ['the button', 'a drag'] as const) {
    const collapse = async (page: Page, info: TestInfo) => {
      if (how === 'the button') await page.getByRole('button', { name: 'Collapse player' }).evaluate((el: HTMLElement) => el.click());
      else {
        const way = info.project.name === 'phone' ? 'touch' : 'mouse';
        // Not from the cover: after a reload no book is open.
        await dragBy(page, { x: page.viewportSize()!.width / 2, y: 150 }, down(500), { with: way, ms: 300 });
      }
      await playerSettled(page, 'closed');
    };

    test(`${how}: after Back from another screen`, async ({ page }, info) => {
      await openPlayer(page);
      await page.evaluate(() => (location.hash = '#/series'));
      await playerSettled(page, 'closed');
      await page.evaluate(() => history.back());
      await playerSettled(page, 'open');
      await collapse(page, info);
      await expect.poll(() => hash(page)).toBe('#/series');
      await page.waitForTimeout(200);
      expect(await hash(page)).toBe('#/series');
    });

    test(`${how}: leaves no player behind to go back to`, async ({ page }, info) => {
      await openPlayer(page);
      const series = await page.evaluate(async () => {
        const path = '/src/ui/stores/app.ts';
        const m = await import(/* @vite-ignore */ path);
        let id = '';
        m.library.subscribe((l: { series: object }) => (id = Object.keys(l.series)[0]!))();
        return `#/series/${id}`;
      });
      await page.evaluate((h) => (location.hash = h), series);
      await playerSettled(page, 'closed');
      await page.evaluate(() => history.back());
      await playerSettled(page, 'open');
      await collapse(page, info);
      await expect.poll(() => hash(page)).toBe(series);
      await page.locator('.series-screen .back').click();
      await expect.poll(() => hash(page)).toBe('#/library');
      await page.waitForTimeout(200);
      await playerSettled(page, 'closed');
      await expect(page.locator('.tile').first()).toBeVisible();
    });

    test(`${how}: back in history when it came from there, also after Forward`, async ({ page }, info) => {
      await openPlayer(page);
      const length = await page.evaluate(() => history.length);
      await page.evaluate(() => history.back());
      await playerSettled(page, 'closed');
      await page.evaluate(() => history.forward());
      await playerSettled(page, 'open');
      await collapse(page, info);
      await expect.poll(() => hash(page)).toBe('#/library');
      expect(await page.evaluate(() => history.length)).toBe(length);
      await page.evaluate(() => history.forward()); // the player is still ahead
      await playerSettled(page, 'open');
    });

    test(`${how}: started on the player, then by way of Library`, async ({ page }, info) => {
      await gotoDemo(page, { hash: '#/player' });
      await playerSettled(page, 'open');
      await page.evaluate(() => (location.hash = '#/library'));
      await playerSettled(page, 'closed');
      await page.evaluate(() => history.back());
      await playerSettled(page, 'open');
      await collapse(page, info);
      await expect.poll(() => hash(page)).toBe('#/library');
      await expect(page.locator('.library-screen')).toBeVisible();
    });

    test(`${how}: after a reload on the player`, async ({ page }, info) => {
      await openPlayer(page);
      await page.reload();
      await playerSettled(page, 'open');
      await collapse(page, info);
      await expect.poll(() => hash(page)).toBe('#/'); // Home lies there, not Library
      await expect(page.locator('.library-screen')).toBeVisible();
    });
  }
});

test('two presses on Collapse in one go leave once', async ({ page }) => {
  await gotoDemo(page);
  await page.evaluate(() => (location.hash = '#/settings'));
  await openBook(page, BOOK); // by way of Library
  await watch(page);
  await page.getByRole('button', { name: 'Collapse player' }).evaluate((el: HTMLElement) => (el.click(), el.click()));
  await playerSettled(page, 'closed');
  await page.waitForTimeout(300);
  expect(await hashes(page)).toEqual(['#/library']);
});
