/** The cover at the left and the text of an audiobook turning beside it. */
import { expect, test, type Page } from '@playwright/test';
import { dragBy, gotoDemo, openBook, playerSettled, wakePhone } from './helpers';
import { openEbook, showBars } from './readerHelpers';

let errors: string[] = [];
test.beforeEach(({ page }) => {
  errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
});
test.afterEach(() => expect(errors).toEqual([]));

const place = (page: Page): Promise<number> =>
  page.evaluate(async () => {
    const path = '/src/ui/stores/app.ts';
    const { getAppContext } = (await import(/* @vite-ignore */ path)) as typeof import('../../src/ui/stores/app');
    return getAppContext()!.controller.exactly().offsetMs;
  });
const middle = (page: Page) => page.locator('.wheel-row.now');

async function openBeside(page: Page): Promise<void> {
  await gotoDemo(page, { scenario: 'spoken' });
  await openBook(page, 'The Lantern Road');
  await playerSettled(page, 'open');
  await wakePhone(page);
  await page.getByRole('button', { name: 'Text beside the cover' }).click();
  await expect(middle(page)).toBeVisible();
  await page.waitForTimeout(800); // the cover goes to the left in 600 ms
}

test('the cover stands left of the text, with lines before and after, and it is remembered', async ({ page }) => {
  await openBeside(page);
  const cover = (await page.locator('.player-cover-wrap').boundingBox())!;
  const wheel = (await page.locator('.wheel').boundingBox())!;
  const size = page.viewportSize()!;
  expect(cover.x).toBeGreaterThanOrEqual(0);
  expect(wheel.x).toBeGreaterThan(cover.x + cover.width);
  expect(wheel.x + wheel.width).toBeLessThanOrEqual(size.width);
  expect(Math.abs(cover.y + cover.height / 2 - wheel.y - wheel.height / 2)).toBeLessThan(2);
  const title = (await page.locator('.player-title').boundingBox())!;
  expect(title.y).toBeGreaterThanOrEqual(wheel.y + wheel.height);
  // Two before and two after, flat, smaller and dimmer than the one that is read.
  const lines = await page.locator('.wheel-row').evaluateAll((all) =>
    all.map((el) => ({ isNow: el.classList.contains('now'), height: el.getBoundingClientRect().height, light: Number(getComputedStyle(el).opacity), flat: new DOMMatrix(getComputedStyle(el).transform).is2D })));
  const seen = lines.filter((l) => l.light > 0.1);
  expect(seen).toHaveLength(5);
  expect(seen.every((l) => l.flat)).toBe(true);
  const now = seen.find((l) => l.isNow)!;
  for (const other of seen.filter((l) => !l.isNow)) {
    expect(other.height).toBeLessThan(now.height);
    expect(other.height).toBeGreaterThan(now.height * 0.85);
    expect(other.light).toBeLessThan(now.light * 0.8);
    // Dimmer, but not so dim that it looks switched off.
    expect(other.light).toBeGreaterThan(0.5);
  }
  // Every line is whole.
  expect(await page.locator('.wheel-row').evaluateAll((all) => all.filter((el) => el.scrollWidth > el.clientWidth).length)).toBe(0);

  await gotoDemo(page, { scenario: 'spoken' });
  await openBook(page, 'The Lantern Road');
  await expect(middle(page)).toBeVisible();
  await wakePhone(page);
  await page.getByRole('button', { name: 'Text beside the cover' }).click();
  await expect(page.locator('.wheel')).toHaveCount(0);
});

test('it turns with the voice', async ({ page }) => {
  await openBeside(page);
  const first = Number(await middle(page).getAttribute('data-at'));
  await page.locator('.player .ctl-play').dispatchEvent('click');
  await expect.poll(async () => Number(await middle(page).getAttribute('data-at')), { timeout: 10_000 }).toBeGreaterThan(first + 1);
});

test('turned by hand it waits, a tap on a line plays from there, and left alone it goes back', async ({ page }, info) => {
  await openBeside(page);
  const box = (await page.locator('.wheel').boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const was = await place(page);
  const first = Number(await middle(page).getAttribute('data-at'));
  const turn = () => dragBy(page, at, { x: 0, y: 130 }, { with: info.project.name === 'phone' ? 'touch' : 'mouse', ms: 300 });
  await turn();
  await expect(page.getByText('Tap a line to play from there')).toBeVisible();
  await expect.poll(async () => Number(await middle(page).getAttribute('data-at'))).toBeLessThan(first - 1);
  await expect(page.locator('.player')).toBeVisible();
  expect(await place(page)).toBe(was);
  await expect(page.getByText('Tap a line to play from there')).toHaveCount(0, { timeout: 8_000 });
  await expect.poll(async () => Number(await middle(page).getAttribute('data-at'))).toBe(first);

  await turn();
  await page.waitForTimeout(600);
  if (info.project.name === 'phone') await page.touchscreen.tap(at.x, at.y);
  else await page.mouse.click(at.x, at.y);
  await expect.poll(() => place(page)).toBeLessThan(was - 2_000);
  await expect(page.locator('.player .ctl-play')).toHaveAttribute('aria-label', 'Pause');
});

test('a book without text has no such button', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('bard-text-beside-cover', 'true'));
  await gotoDemo(page, { scenario: 'spoken' });
  await openBook(page, 'The Quiet Engine');
  await wakePhone(page);
  await expect(page.getByRole('button', { name: 'Speed' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Text beside the cover' })).toHaveCount(0);
  await expect(page.locator('.wheel')).toHaveCount(0);
});

test('a narrated ebook has it too, with its own text', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('bard-text-beside-cover', 'true'));
  await gotoDemo(page);
  await openEbook(page, 'Tidewater');
  await showBars(page);
  await page.locator('.reader-head .read-listen').getByRole('button', { name: 'Listen' }).click();
  await playerSettled(page, 'open');
  await expect(middle(page)).toBeVisible();
  expect((await page.locator('.wheel-row').allInnerTexts()).join(' ').length).toBeGreaterThan(40);
  await page.waitForTimeout(800);
  const cover = (await page.locator('.player-cover-wrap').boundingBox())!;
  const wheel = (await page.locator('.wheel').boundingBox())!;
  expect(wheel.x).toBeGreaterThan(cover.x + cover.width);
  expect(wheel.x + wheel.width).toBeLessThanOrEqual(page.viewportSize()!.width);
});
