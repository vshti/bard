/** Plan 6.1: the keyboard, double taps and a held finger on the player. */
import { expect, test, type Page } from '@playwright/test';
import { dragBy, gotoDemo, openBook, playerSettled, wakePhone } from './helpers';

const BOOK = 'The Lantern Road';
type Shot = { bookMs: number; playing: boolean; speed: number };
/** The controller's state, and the rate of the audio itself. */
const now = (page: Page) =>
  page.evaluate(async () => {
    const path = '/src/ui/stores/app.ts';
    const m = await import(/* @vite-ignore */ path);
    let st!: Shot;
    m.controllerState.subscribe((s: Shot) => (st = s))();
    return { bookMs: st.bookMs, playing: st.playing, speed: st.speed };
  });
/** Notes each rate that an audio element gets. */
const watchRates = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as { __rates: number[] };
    w.__rates = [];
    const d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'playbackRate')!;
    Object.defineProperty(HTMLMediaElement.prototype, 'playbackRate', { ...d, set(v) { w.__rates.push(v); d.set!.call(this, v); } });
  });
const rates = (page: Page) => page.evaluate(() => (window as unknown as { __rates: number[] }).__rates);
const still = { x: 0, y: 0 };
const tap = (page: Page, x: number, y: number) => page.touchscreen.tap(x, y);

test('space and the arrows work on the full player and with the small one', async ({ page }) => {
  await gotoDemo(page);
  await openBook(page, BOOK);
  const start = await now(page);
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.pf-right')).toHaveText('+30 s');
  await expect.poll(async () => (await now(page)).bookMs).toBe(start.bookMs + 30_000);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect.poll(async () => (await now(page)).bookMs).toBe(start.bookMs + 90_000);
  await page.keyboard.press('Space');
  await expect.poll(async () => (await now(page)).playing).toBe(true);
  await page.keyboard.press('Space');
  await expect.poll(async () => (await now(page)).playing).toBe(false);
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('.pf-top')).toHaveText('95%');

  await page.evaluate(() => history.back());
  await playerSettled(page, 'closed');
  await page.keyboard.press('Space');
  await expect.poll(async () => (await now(page)).playing).toBe(true);
  await page.keyboard.press('Space');
  await expect.poll(async () => (await now(page)).playing).toBe(false);
});

test('after a click on Skip, space plays instead of skipping again', async ({ page }) => {
  await gotoDemo(page);
  await openBook(page, BOOK);
  await wakePhone(page);
  await page.locator('.player').getByRole('button', { name: /Skip forward/ }).click();
  const { bookMs } = await now(page);
  await page.keyboard.press('Space');
  await expect.poll(async () => (await now(page)).playing).toBe(true);
  expect((await now(page)).bookMs - bookMs).toBeLessThan(10_000);
});

test.describe('by touch', () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== 'phone', 'touch is for the phone'));

  test('a double tap on a side skips, from the resting view too, and presses nothing', async ({ page }) => {
    await gotoDemo(page);
    await openBook(page, BOOK);
    const { bookMs } = await now(page);
    // Low on the right, where the controls come up under the finger.
    await tap(page, 330, 700);
    await tap(page, 330, 700);
    await expect(page.locator('.pf-right')).toHaveText('+30 s');
    await tap(page, 330, 700);
    await expect(page.locator('.pf-right')).toHaveText('+60 s');
    await expect.poll(async () => (await now(page)).bookMs).toBe(bookMs + 60_000);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect((await now(page)).playing).toBe(false);
    await page.waitForTimeout(900);
    await tap(page, 60, 250);
    await tap(page, 60, 250);
    await expect(page.locator('.pf-left')).toContainText('−');
    await expect.poll(async () => (await now(page)).bookMs).toBeLessThan(bookMs + 60_000);
  });

  test('a held finger plays at 2×, moves nothing, and gives the speed back', async ({ page }) => {
    await gotoDemo(page);
    await openBook(page, BOOK, { plays: false });
    await expect.poll(async () => (await now(page)).playing).toBe(true);
    await watchRates(page);
    const finger = await dragBy(page, { x: 300, y: 300 }, still, { with: 'touch', ms: 40, release: false });
    await expect(page.locator('.pf-top')).toHaveText('2× while held');
    expect((await rates(page)).at(-1)).toBe(2);
    await finger.by({ x: 0, y: 200 }, 200);
    await expect(page.locator('.player.moving')).toHaveCount(0);
    expect((await now(page)).speed).toBe(1);
    await finger.release();
    await expect(page.locator('.pf-top')).toHaveCount(0);
    expect((await rates(page)).at(-1)).toBe(1);
    await expect(page.locator('.player.rest')).toHaveCount(1); // and shows no controls
    expect((await now(page)).playing).toBe(true);
  });
});
