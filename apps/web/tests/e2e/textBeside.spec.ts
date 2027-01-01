/** The cover at the left and the text of an audiobook turning beside it. */
import { expect, test, type Page } from '@playwright/test';
import { chooseText, dragBy, gotoDemo, openBook, playerSettled, wakePhone } from './helpers';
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

/** With its text in sight the title and the author aren't shown; a screen reader still has the title. */
async function untitled(page: Page): Promise<void> {
  await expect(page.locator('.player-title, .player-author')).toHaveCount(0);
  await expect(page.locator('.player').getByRole('heading', { name: 'The Lantern Road', level: 1 })).toHaveCount(1);
}

async function openBeside(page: Page): Promise<void> {
  await gotoDemo(page, { scenario: 'spoken' });
  await openBook(page, 'The Lantern Road');
  await playerSettled(page, 'open');
  await wakePhone(page);
  await page.mouse.move(300, 300); // on a slow start they hide again before the click
  await chooseText(page, 'Beside the cover');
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
  await untitled(page);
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
    expect(other.light).toBeLessThan(now.light * 0.5);
  }
  // Every line is whole.
  expect(await page.locator('.wheel-row').evaluateAll((all) => all.filter((el) => el.scrollWidth > el.clientWidth).length)).toBe(0);

  await gotoDemo(page, { scenario: 'spoken' });
  await openBook(page, 'The Lantern Road');
  await expect(middle(page)).toBeVisible();
  await wakePhone(page);
  await chooseText(page, 'No text');
  await expect(page.locator('.wheel')).toHaveCount(0);
  await expect(page.locator('.player-title')).toHaveText('The Lantern Road');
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
  await expect(page.getByRole('button', { name: 'Text in the player' })).toHaveCount(0);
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

/** The lines under the cover, all in the window and clear of what is below. */
async function under(page: Page): Promise<void> {
  await page.waitForTimeout(800);
  const cover = (await page.locator('.player-cover-wrap').boundingBox())!;
  const wheel = (await page.locator('.wheel').boundingBox())!;
  const size = page.viewportSize()!;
  expect(cover.y).toBeGreaterThanOrEqual(0);
  expect(cover.height).toBeGreaterThan(70);
  expect(wheel.y).toBeGreaterThan(cover.y + cover.height);
  const below = (await page.locator('.player.rest, .player.resting').count()) ? '.fi-chapter' : '.ctl-group';
  expect((await page.locator(below).boundingBox())!.y).toBeGreaterThanOrEqual(wheel.y + wheel.height);
  await untitled(page);
  expect(wheel.x).toBeGreaterThanOrEqual(0);
  expect(wheel.x + wheel.width).toBeLessThanOrEqual(size.width);
  expect(Math.abs(cover.x + cover.width / 2 - wheel.x - wheel.width / 2)).toBeLessThan(2);
  expect(await page.locator('.player-scene').evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);
  expect(await page.locator('.wheel-row').evaluateAll((all) => all.filter((el) => el.scrollWidth > el.clientWidth).length)).toBe(0);
}

test('the text can stand under the cover, and it is remembered', async ({ page }) => {
  await gotoDemo(page, { scenario: 'spoken' });
  await openBook(page, 'The Lantern Road');
  await playerSettled(page, 'open');
  await wakePhone(page);
  await page.mouse.move(300, 300);
  await chooseText(page, 'Under the cover');
  await expect(middle(page)).toBeVisible();
  await expect(page.locator('.player')).not.toHaveClass(/\brest(ing)?\b/);
  await under(page);

  await gotoDemo(page, { scenario: 'spoken' });
  await openBook(page, 'The Lantern Road');
  await playerSettled(page, 'open');
  await expect(middle(page)).toBeVisible();
  await expect(page.locator('.player')).toHaveClass(/\brest(ing)?\b/, { timeout: 10_000 });
  await under(page);
});

test('from the start it fits the screen: under the cover when it is upright, beside it when it is wide', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1180 });
  await gotoDemo(page, { scenario: 'spoken' });
  await openBook(page, 'The Lantern Road');
  await playerSettled(page, 'open');
  await expect(middle(page)).toBeVisible();
  await under(page);
  await page.setViewportSize({ width: 1180, height: 820 });
  await page.waitForTimeout(800);
  const cover = (await page.locator('.player-cover-wrap').boundingBox())!;
  const wheel = (await page.locator('.wheel').boundingBox())!;
  expect(wheel.x).toBeGreaterThan(cover.x + cover.width);
});
