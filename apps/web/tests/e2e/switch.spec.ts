/** Plan 4.3 Task 7: from the page to the player and back, while the voice goes on. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo, playerSettled, wakePhone } from './helpers';
import { kept, showBars, still } from './readerHelpers';

let errors: string[] = [];
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
  // Whatever could interrupt the sound is counted.
  await page.addInitScript(() => {
    const seen: string[] = ((window as unknown as { touched: string[] }).touched = []);
    const media = HTMLMediaElement.prototype;
    for (const name of ['src', 'currentTime'] as const) {
      const own = Object.getOwnPropertyDescriptor(media, name)!;
      Object.defineProperty(media, name, { ...own, set(v) { seen.push(`${name} ${new Error().stack?.split('\n').slice(2, 6).join(' < ')}`); own.set!.call(this, v); } });
    }
    // How long it has sounded, by its own clock.
    Object.assign(window, { heard: 0 });
    const last = new WeakMap<EventTarget, number>();
    const { play } = media;
    media.play = function (this: HTMLMediaElement) {
      if (!last.has(this)) {
        last.set(this, this.currentTime);
        this.addEventListener('timeupdate', () => {
          const step = this.currentTime - last.get(this)!;
          if (step > 0 && step < 2) (window as unknown as { heard: number }).heard += step;
          last.set(this, this.currentTime);
        });
      }
      return play.call(this);
    };
    for (const name of ['pause', 'load'] as const) {
      const own = media[name];
      media[name] = function (this: HTMLMediaElement) { seen.push(name); own.call(this); };
    }
  });
  await gotoDemo(page);
});
test.afterEach(() => expect(errors).toEqual([]));

const touched = (page: Page) => page.evaluate(() => (window as unknown as { touched: string[] }).touched);
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const tile = (page: Page) => page.getByRole('button', { name: /^Tidewater,/ }).first();
const toRead = (page: Page) => page.locator('.player .read-listen').getByRole('button', { name: 'Read' });
const toListen = (page: Page) => page.locator('.reader-head .read-listen').getByRole('button', { name: 'Listen' });
async function library(page: Page): Promise<void> {
  await page.evaluate(() => (location.hash = '#/library'));
  await expect(page.getByRole('button', { name: /^Tidewater,.*narration/ }).first()).toBeVisible(); // its narration is known
}
const shot = async (page: Page, name: string): Promise<void> => {
  if (!process.env.SHOTS) return;
  await page.waitForTimeout(900);
  await page.screenshot({ path: `${process.env.SHOTS}/${name}-${page.viewportSize()!.width}.png` });
};
async function awake(page: Page): Promise<void> {
  await page.locator('.player').hover({ position: { x: 5, y: 200 } });
  await expect(toRead(page)).toBeVisible();
}

test('asks once, and then opens as it was used last', async ({ page }) => {
  await library(page);
  await tile(page).click();
  await expect(page.locator('.ask-how')).toBeVisible();
  await shot(page, 'ask');
  await page.locator('.ask-how').getByRole('button', { name: 'Listen' }).click();
  await expect(page).toHaveURL(/#\/player$/);
  await expect(page.locator('.player').getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  await playerSettled(page, 'open');
  await wakePhone(page);
  await shot(page, 'player');
  await page.goBack();
  await expect(page).toHaveURL(/#\/library$/);
  await tile(page).click();
  await expect(page).toHaveURL(/#\/player$/);
  await expect(page.locator('.ask-how')).toHaveCount(0);
});

test('ten switches: the sound is not touched, and Back leads to where the first was opened', async ({ page }) => {
  await library(page);
  await tile(page).click();
  await page.locator('.ask-how').getByRole('button', { name: 'Read' }).click();
  await expect(page.locator('.reader-line').first()).toContainText('chapter');
  await still(page);
  await showBars(page);
  await button(page, 'Play narration').click();
  await expect(button(page, 'Pause narration')).toBeVisible();
  await toListen(page).click();
  await expect(page).toHaveURL(/#\/player$/);
  await expect(page.locator('.player').getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  const sounds = () => page.evaluate(() => (window as unknown as { heard: number }).heard);
  await expect.poll(sounds).toBeGreaterThan(0.3); // it is where it was to start
  const before = await touched(page);
  for (let i = 0; i < 5; i++) {
    await awake(page);
    await toRead(page).click();
    await expect(page.locator('.reader-line').first()).toContainText('chapter');
    await still(page);
    await showBars(page);
    await expect(button(page, 'Pause narration')).toBeVisible();
    await toListen(page).click();
    await expect(page).toHaveURL(/#\/player$/);
  }
  expect((await touched(page)).slice(before.length)).toEqual([]);
  expect(await sounds()).toBeGreaterThan(3);
  await expect(page.locator('.player').getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/#\/library$/);
  await expect(page.locator('.player')).toHaveCount(0);
});

test('paused, the page opens where the player was, and the player where the page was', async ({ page }) => {
  await library(page);
  await tile(page).click();
  await page.locator('.ask-how').getByRole('button', { name: 'Listen' }).click();
  await expect(page.locator('.player').getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  await page.waitForTimeout(1500);
  await awake(page);
  await page.locator('.player').getByRole('button', { name: 'Pause', exact: true }).click();
  await awake(page);
  await toRead(page).click();
  await expect(page.locator('.reader-line').first()).toContainText('chapter');
  await showBars(page);
  await expect(button(page, 'Play narration')).toBeVisible();
  const was = await page.locator('.reader-line').first().innerText();
  await page.keyboard.press('PageDown');
  await expect(page.locator('.reader-line').first()).not.toHaveText(was);
  await still(page);
  await expect.poll(async () => (await kept<{ partFileId: string }>(page, 'progress/' + (await page.evaluate(() => location.hash.split('/').pop()))))?.partFileId).toMatch(/html$/);
  await page.goBack();
  await expect(page.locator('.reader')).toHaveCount(0);
  await page.evaluate(() => (location.hash = '#/player'));
  await playerSettled(page, 'open');
  await wakePhone(page);
  await page.locator('.player').getByRole('button', { name: 'Play', exact: true }).click();
  await expect(page.locator('.player').getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
});

test('with nothing spoken, Listen shows the player paused, and so does the way back and forth', async ({ page }) => {
  await library(page);
  await tile(page).click();
  await page.locator('.ask-how').getByRole('button', { name: 'Read' }).click();
  await expect(page.locator('.reader-line').first()).toContainText('chapter');
  await still(page);
  const place = page.locator('.player').getByRole('slider', { name: 'Book position' });
  let last = 0;
  for (let i = 0; i < 2; i++) {
    for (let turn = 0; turn < 5; turn++) {
      await page.keyboard.press('PageDown');
      await still(page);
    }
    const left = (await page.locator('.reader-line').first().innerText()).split(/\d+%/)[0]!.trim();
    expect(left).not.toBe('');
    await showBars(page);
    await toListen(page).click();
    await expect(page).toHaveURL(/#\/player$/);
    await playerSettled(page, 'open');
    await wakePhone(page);
    await expect(page.locator('.player')).toContainText('Tidewater');
    await expect(page.locator('.player').getByRole('button', { name: 'Play', exact: true })).toBeVisible();
    await expect.poll(async () => Number(await place.inputValue())).toBeGreaterThan(last);
    last = Number(await place.inputValue());
    await page.waitForTimeout(1000);
    await shot(page, `listen-paused-${i}`);
    expect(await page.evaluate(() => (window as unknown as { heard: number }).heard)).toBe(0);
    await awake(page);
    await toRead(page).click();
    await expect(page.locator('.reader-line').first()).toContainText(left);
    await still(page);
    await showBars(page);
    await expect(button(page, 'Play narration')).toBeVisible();
  }
  await toListen(page).click();
  await playerSettled(page, 'open');
  await wakePhone(page);
  await page.locator('.player').getByRole('button', { name: 'Play', exact: true }).click();
  await expect(page.locator('.player').getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
});

test('Home has a button for each', async ({ page }) => {
  await library(page);
  await tile(page).click();
  await page.locator('.ask-how').getByRole('button', { name: 'Read' }).click();
  await expect(page.locator('.reader-line').first()).toContainText('chapter');
  await still(page);
  await page.keyboard.press('PageDown');
  await still(page);
  await page.evaluate(() => (location.hash = '#/'));
  const hero = page.locator('.hero');
  await expect(hero).toContainText('Tidewater');
  await shot(page, 'home');
  await hero.getByRole('button', { name: 'Listen', exact: true }).click();
  await expect(page).toHaveURL(/#\/player$/);
  await expect(page.locator('.player').getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
});
