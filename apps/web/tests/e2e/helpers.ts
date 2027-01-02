/** Shared helpers for the real-layout tests (plan 1.2 Task 1). */
import { expect, type Locator, type Page } from '@playwright/test';

export type Scenario = 'library' | 'empty' | 'first-run' | 'conflict' | 'follow' | 'gone' | 'offline' | 'chapters' | 'statistics' | 'away' | 'sequel' | 'checkup' | 'spoken' | 'paired' | 'phone-writes';

/** Opens demo mode at `hash` and waits until the app has booted. */
export async function gotoDemo(page: Page, opts: { scenario?: Scenario; latency?: number; hash?: string; query?: string } = {}): Promise<void> {
  const params = new URLSearchParams({ demo: opts.scenario ?? 'library', latency: String(opts.latency ?? 0) });
  await page.goto(`/?${params}${opts.query ? `&${opts.query}` : ''}${opts.hash ?? '#/'}`);
  await expect(page.locator('#demo-badge')).toBeAttached();
}

/** A tap on a book shows its page, and the button there begins it: `how` where there is one for each. */
export async function begin(page: Page, tile: Locator, how?: 'Read' | 'Listen'): Promise<void> {
  await tile.click();
  await page.locator('.under .book-start').getByRole('button', { name: how ?? /^(Play|Resume|Read|Listen)/ }).first().click();
}

/**
 * Opens a book over Library, as Resume does over Home: what these tests are about is the player, and the page under it
 * has tiles then. `begin` goes the listener's way. Waits for the full player, and pauses it.
 */
export async function openBook(page: Page, title: string, opts: { plays?: boolean } = {}): Promise<void> {
  await page.evaluate(() => (location.hash = '#/library'));
  await expect(page.getByRole('button', { name: new RegExp(`^${title},`) }).first()).toBeVisible();
  await page.evaluate(async (title) => {
    const { library, openAndShow } = (await import(/* @vite-ignore */ '/src/ui/stores/app.ts' as string)) as typeof import('../../src/ui/stores/app');
    let found: import('../../src/core/types').Book | undefined;
    library.subscribe((lib) => (found = Object.values(lib.books).find((b) => b.title === title)))();
    void openAndShow(found!);
  }, title);
  await playerSettled(page, 'open');
  if (opts.plays !== false) await hush(page);
}

/**
 * A book that is begun plays: pauses it again, without a click that would wake the player or take the focus.
 * Nothing plays while Bard asks for the place.
 */
export async function hush(page: Page): Promise<void> {
  const play = page.locator('.player .ctl-play');
  const question = page.getByRole('alertdialog');
  await expect(page.locator('.player .ctl-play[aria-label="Pause"]').or(question)).toBeVisible();
  if (await question.isVisible()) return;
  await play.dispatchEvent('click');
  await expect(play).toHaveAttribute('aria-label', 'Play');
}

/** Waits until the player has stopped moving: it takes no clicks before that. */
export async function playerSettled(page: Page, end: 'open' | 'closed'): Promise<void> {
  await expect(page.locator('.app-shell.player-open')).toHaveCount(end === 'open' ? 1 : 0);
  await expect(page.locator('.player')).toHaveCount(end === 'open' ? 1 : 0);
}

/**
 * Wakes a phone player that opened at rest (plan 1.3 Task 8): phones open
 * with the controls hidden, and a tap on empty space shows them. No-op on
 * desktop viewports.
 */
export async function wakePhone(page: Page): Promise<void> {
  const vp = page.viewportSize();
  if (!vp || vp.width >= 900) return;
  await page.mouse.click(Math.round(vp.width / 2), 120);
  await expect(page.locator('.ctl-group')).not.toHaveClass(/ctl-hidden/);
  await page.waitForTimeout(700); // the cover size transition is 600 ms
}

/** Samples screenshot pixels at viewport points (decoded on a canvas in the page: no image library). */
export async function samplePixels(page: Page, points: Array<[number, number]>): Promise<number[][]> {
  const png = (await page.screenshot()).toString('base64');
  return page.evaluate(
    async ({ png, points }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${png}`;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const g = canvas.getContext('2d')!;
      g.drawImage(img, 0, 0);
      const scale = img.width / window.innerWidth;
      return points.map(([x, y]) => Array.from(g.getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1).data.slice(0, 3)));
    },
    { png, points },
  );
}

/** WCAG contrast of two opaque colours. */
export function contrast(a: number[], b: number[]): number {
  const lum = (rgb: number[]): number => {
    const f = (c: number) => (c / 255 <= 0.03928 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(rgb[0]!) + 0.7152 * f(rgb[1]!) + 0.0722 * f(rgb[2]!);
  };
  return (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
}

/** A computed colour property as [r, g, b]. */
export async function rgbOf(l: Locator, prop: 'color' | 'backgroundColor'): Promise<number[]> {
  const value = await l.evaluate((el, p) => getComputedStyle(el)[p], prop);
  return value.match(/\d+(\.\d+)?/g)!.slice(0, 3).map(Number);
}

type Point = { x: number; y: number };

/** A finger or mouse button that `dragBy` left down. */
export interface Held {
  by(delta: Point, ms: number): Promise<void>;
  release(): Promise<void>;
}

/**
 * Presses at `from`, moves by `delta` in `ms`, and lets go unless `release` is
 * false. Straight to the browser's input (CDP), so native scrolling takes part.
 * The events carry the intended times: a slow machine does not change the speed.
 */
export async function dragBy(
  page: Page,
  from: Point,
  delta: Point,
  opts: { with: 'touch' | 'mouse'; ms: number; release?: boolean },
): Promise<Held> {
  const cdp = await page.context().newCDPSession(page);
  const at = { ...from };
  let time = Date.now();
  const send = async (what: 'start' | 'move' | 'end'): Promise<void> => {
    const timestamp = time / 1000;
    if (opts.with === 'touch') {
      const type = ({ start: 'touchStart', move: 'touchMove', end: 'touchEnd' } as const)[what];
      await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: what === 'end' ? [] : [at], timestamp });
    } else {
      const type = ({ start: 'mousePressed', move: 'mouseMoved', end: 'mouseReleased' } as const)[what];
      const buttons = what === 'end' ? 0 : 1;
      await cdp.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', buttons, clickCount: 1, timestamp });
    }
  };
  const held: Held = {
    async by(d, ms) {
      const steps = Math.max(2, Math.round(ms / 16));
      const start = { ...at };
      time = Math.max(time, Date.now());
      const began = time;
      for (let i = 1; i <= steps; i++) {
        time = began + (ms * i) / steps;
        await page.waitForTimeout(Math.max(0, time - Date.now()));
        at.x = start.x + (d.x * i) / steps;
        at.y = start.y + (d.y * i) / steps;
        await send('move');
      }
    },
    async release() {
      time += 1;
      await send('end');
      await cdp.detach();
    },
  };
  await send('start');
  await held.by(delta, opts.ms);
  if (opts.release !== false) await held.release();
  return held;
}

/** In Edit book: adds a picture of one colour by the button named `button`. */
export async function addPicture(page: Page, button: string, width: number, height: number, colour: string): Promise<void> {
  const b64 = await page.evaluate(
    ([w, h, c]) => {
      const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
      const g = canvas.getContext('2d')!;
      g.fillStyle = c;
      g.fillRect(0, 0, w, h);
      return canvas.toDataURL('image/png').split(',')[1]!;
    },
    [width, height, colour] as const,
  );
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('dialog', { name: 'Edit book' }).getByRole('button', { name: button }).click();
  await (await chooser).setFiles({ name: 'p.png', mimeType: 'image/png', buffer: Buffer.from(b64, 'base64') });
}

/** Chooses what is behind the open player, in its own menu. */
export async function pickBackground(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'Book menu' }).click();
  await page.getByRole('button', { name: 'Player background' }).click();
  await page.getByRole('radio', { name, exact: true }).check();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('radiogroup', { name: 'Player background' })).toHaveCount(0);
}

/** In the player, with its controls showing: where the text stands. */
export async function chooseText(page: Page, where: 'No text' | 'Beside the cover' | 'Under the cover' | 'To fit the screen'): Promise<void> {
  await page.getByRole('button', { name: 'Text in the player' }).click();
  await page.getByRole('radio', { name: where }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('radio', { name: where })).toHaveCount(0);
}
