/**
 * Plan 1.3 fixes F6–F10: does the player *look* like the approved mockups?
 * The earlier tests checked that things exist, are centred and hide; none
 * checked that the scene fills the screen or where the controls sit.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { gotoDemo, openBook, samplePixels, wakePhone } from './helpers';

const BOOK = 'The Lantern Road';
const box = async (l: Locator) => (await l.boundingBox())!;
const centreX = async (l: Locator) => {
  const b = await box(l);
  return b.x + b.width / 2;
};

async function openPlayer(page: Page): Promise<void> {
  await gotoDemo(page);
  await openBook(page, BOOK);
}

test.describe('phone', () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== 'phone', 'phone look'));

  test('the player fills the screen exactly (F6)', async ({ page }) => {
    await openPlayer(page);
    for (const state of ['rest', 'controls']) {
      if (state === 'controls') await wakePhone(page);
      expect(await box(page.locator('.player')), state).toEqual({ x: 0, y: 0, width: 390, height: 844 });
      expect(await box(page.locator('.player-backdrop')), state).toEqual({ x: 0, y: 0, width: 390, height: 844 });
      const over = await page.locator('.player-scene').evaluate((el) => el.scrollHeight - el.clientHeight);
      expect(over, state).toBeLessThanOrEqual(0);
    }
  });

  test('a small phone does not scroll either (F6)', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await openPlayer(page);
    const over = () => page.locator('.player-scene').evaluate((el) => el.scrollHeight - el.clientHeight);
    expect(await over()).toBeLessThanOrEqual(0);
    await wakePhone(page);
    expect(await over()).toBeLessThanOrEqual(0);
    const title = await box(page.locator('.player-title'));
    expect(title.y + title.height).toBeLessThanOrEqual((await box(page.locator('.ctl-group'))).y);
  });

  test('collapse sits left, chapters and ⋮ right (F8)', async ({ page }) => {
    await openPlayer(page);
    await wakePhone(page);
    expect(await centreX(page.getByRole('button', { name: 'Collapse player' }))).toBeLessThan(390 / 4);
    expect(await centreX(page.getByRole('button', { name: 'Book menu' }))).toBeGreaterThan((390 * 3) / 4);
    expect(await centreX(page.getByRole('button', { name: 'Chapter list' }))).toBeGreaterThan(390 / 2);
  });

  test('the controls sit at the bottom of the screen (F8)', async ({ page }) => {
    await openPlayer(page);
    await wakePhone(page);
    const row = await box(page.locator('.tool-row'));
    expect(844 - (row.y + row.height)).toBeGreaterThanOrEqual(0);
    expect(844 - (row.y + row.height)).toBeLessThanOrEqual(48);
  });

  test('the title stays centred, at rest and with the controls', async ({ page }) => {
    await openPlayer(page);
    // Where the glyphs are, not where the block is.
    const text = () =>
      page.locator('.player-title').evaluate((el) => {
        const r = document.createRange();
        r.selectNodeContents(el);
        const b = r.getBoundingClientRect();
        return b.left + b.width / 2;
      });
    expect(Math.abs((await text()) - 195)).toBeLessThanOrEqual(2);
    await wakePhone(page);
    expect(Math.abs((await text()) - 195)).toBeLessThanOrEqual(2);
    expect(Math.abs((await centreX(page.locator('.player-pill'))) - 195)).toBeLessThanOrEqual(2);
  });

  // The owner's report: a fixed cover pinned to the top left all the spare
  // height in one hole above the controls.
  for (const [width, height] of [[375, 667], [390, 844], [430, 932], [671, 877]] as const) {
    test(`with controls the cover fills the space at ${width}×${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await openPlayer(page);
      const rest = await box(page.locator('.player-cover'));
      await wakePhone(page);
      const top = await box(page.locator('.player-top'));
      const cover = await box(page.locator('.player-cover'));
      const title = await box(page.locator('.player-title'));
      const controls = await box(page.locator('.player-controls'));
      const above = cover.y - (top.y + top.height);
      const below = controls.y - (title.y + title.height);
      expect(cover.width, 'the cover still shrinks to make room').toBeLessThan(rest.width);
      expect(above).toBeGreaterThanOrEqual(0);
      expect(below).toBeGreaterThanOrEqual(8);
      expect(below, 'no hole above the controls').toBeLessThanOrEqual(0.15 * height);
      expect(Math.abs(above - below), 'the spare height is shared').toBeLessThanOrEqual(40);
      const over = await page.locator('.player-scene').evaluate((el) => el.scrollHeight - el.clientHeight);
      expect(over).toBeLessThanOrEqual(0);
    });
  }

  test('the cover is square', async ({ page }) => {
    await openPlayer(page);
    const c = await box(page.locator('.player-cover'));
    expect(Math.abs(c.width - c.height)).toBeLessThanOrEqual(0.5);
  });

  test('at rest the cover starts at 15 to 20% of the height (F8)', async ({ page }) => {
    await openPlayer(page);
    const y = (await box(page.locator('.player-cover-wrap'))).y;
    expect(y / 844).toBeGreaterThanOrEqual(0.15);
    expect(y / 844).toBeLessThanOrEqual(0.2);
  });
});

test.describe('desktop', () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== 'desktop', 'desktop look'));

  test('the background and the wave span the whole window (F7)', async ({ page }) => {
    await openPlayer(page);
    expect(await box(page.locator('.player-backdrop'))).toEqual({ x: 0, y: 0, width: 1280, height: 800 });
    const wave = await box(page.locator('.audio-wave'));
    expect([wave.x, wave.width, Math.round(wave.y + wave.height)]).toEqual([0, 1280, 800]);
    expect(wave.height / 800).toBeCloseTo(0.28, 2);
  });

  test('in focus view nothing marks where the sidebar and panel were (F7)', async ({ page }) => {
    await openPlayer(page);
    await expect(page.locator('.sidebar')).toHaveClass(/chrome-hidden/, { timeout: 5000 });
    await page.waitForTimeout(600); // the 450 ms fade
    const ys = [150, 400, 650];
    const px = await samplePixels(page, ys.flatMap((y): Array<[number, number]> => [[59, y], [69, y], [1211, y], [1221, y]]));
    for (let i = 0; i < px.length; i += 2) {
      for (let c = 0; c < 3; c++) expect(Math.abs(px[i]![c]! - px[i + 1]![c]!), `pair ${i / 2} channel ${c}`).toBeLessThan(12);
    }
  });

  test('the rail has no background of its own on the player and is still clickable (Plan 1.4)', async ({ page }) => {
    await openPlayer(page);
    const bar = page.locator('.sidebar');
    await expect(bar).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(bar).toHaveCSS('border-right-width', '0px');
    await page.getByRole('link', { name: 'Library' }).click();
    await expect(page.locator('.player')).toHaveCount(0);
  });

  test('the page behind the player does not get the player\'s open list (Plan 1.4)', async ({ page }) => {
    await openPlayer(page);
    await page.getByRole('button', { name: 'Chapter list' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.goBack();
    await expect(page.locator('.tile').first()).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('a menu opens over the scene (F7)', async ({ page }) => {
    await openPlayer(page);
    for (const name of ['Book menu', 'Volume']) {
      await page.getByRole('button', { name, exact: true }).click();
      const pop = page.locator('.popover');
      const b = await box(pop);
      const onTop = await pop.evaluate(
        (el, [x, y]) => el.contains(document.elementFromPoint(x!, y!)),
        [b.x + b.width - 6, b.y + b.height / 2],
      );
      expect(onTop, name).toBe(true);
      await page.keyboard.press('Escape');
      await expect(pop).toHaveCount(0);
    }
  });

  test('the wave canvas follows a window resize (F10)', async ({ page }) => {
    await openPlayer(page);
    await page.setViewportSize({ width: 1600, height: 900 });
    const size = () => page.locator('.audio-wave').evaluate((c: HTMLCanvasElement) => [c.width / devicePixelRatio, c.height / devicePixelRatio]);
    await expect.poll(size).toEqual([1600, 252]);
  });

  test('rail names are centred on their icons (F9)', async ({ page }) => {
    await openPlayer(page);
    for (const link of await page.locator('.nav-item').all()) {
      const off = await link.evaluate((el) => {
        const t = el.querySelector('.nav-label')!.getBoundingClientRect();
        const i = el.querySelector('svg')!.getBoundingClientRect();
        return Math.abs(t.top + t.height / 2 - (i.top + i.height / 2));
      });
      expect(off).toBeLessThanOrEqual(1.5);
    }
  });
});

test('a playing wave is faint behind the controls, and all there without them', async ({ page }) => {
  await gotoDemo(page);
  await openBook(page, BOOK, { plays: false });
  await wakePhone(page);
  await page.mouse.move(300, 300);
  const wave = page.locator('.audio-wave');
  await expect(page.locator('.ctl-group')).not.toHaveClass(/ctl-hidden/);
  await expect(wave).toHaveCSS('opacity', '0.35');
  await expect(page.locator('.ctl-group')).toHaveClass(/ctl-hidden/, { timeout: 8000 });
  await expect(wave).toHaveCSS('opacity', '1');
});

test('progress labels sit under full-width bars (F9)', async ({ page }) => {
  await openPlayer(page);
  await wakePhone(page);
  const column = await box(page.locator('.ctl-group'));
  for (const name of ['Book position', 'Chapter position']) {
    const slider = page.getByRole('slider', { name });
    const bar = await box(slider);
    expect(bar.width, name).toBeCloseTo(column.width, 0);
    const [left, mid, right] = await Promise.all(
      [0, 1, 2].map((i) => box(slider.locator('xpath=ancestor::*[@data-progress]').locator('.pl-label').nth(i))),
    );
    for (const l of [left!, mid!, right!]) expect(l.y, name).toBeGreaterThanOrEqual(bar.y + bar.height / 2);
    expect(left!.x, name).toBeCloseTo(column.x, 0);
    expect(Math.abs(mid!.x + mid!.width / 2 - (column.x + column.width / 2)), name).toBeLessThanOrEqual(1.5);
    expect(right!.x + right!.width, name).toBeCloseTo(column.x + column.width, 0);
  }
});

test('the skip seconds are readable inside a circular arrow (F9)', async ({ page }) => {
  await openPlayer(page);
  await wakePhone(page);
  for (const name of [/Skip back/, /Skip forward/]) {
    const svg = page.getByRole('button', { name }).locator('svg');
    const m = await svg.evaluate((el) => {
      const num = el.querySelector('text')!.getBoundingClientRect();
      const ring = el.querySelector('path')!.getBoundingClientRect();
      const px = parseFloat(getComputedStyle(el.querySelector('text')!).fontSize) * (el.getBoundingClientRect().width / 24);
      return { px, num, ring };
    });
    expect(m.px).toBeGreaterThanOrEqual(9.5);
    expect(m.num.left).toBeGreaterThan(m.ring.left + 2);
    expect(m.num.right).toBeLessThan(m.ring.right - 2);
    expect(Math.abs(m.num.left + m.num.width / 2 - (m.ring.left + m.ring.width / 2))).toBeLessThanOrEqual(1);
  }
});

test('collapse and ⋮ are drawn icons, not text glyphs (F9)', async ({ page }) => {
  await openPlayer(page);
  for (const name of ['Collapse player', 'Book menu']) {
    const b = page.getByRole('button', { name });
    await expect(b.locator('svg')).toHaveCount(1);
    expect((await b.textContent())!.trim()).toBe('');
  }
  // The three dots stand on top of each other.
  const dots = await page
    .getByRole('button', { name: 'Book menu' })
    .locator('path')
    .evaluateAll((ps) => ps.map((p) => (p as SVGPathElement).getBBox()).map((b) => [b.x + b.width / 2, b.y]));
  expect(new Set(dots.map(([x]) => x)).size).toBe(1);
  expect(new Set(dots.map(([, y]) => y)).size).toBe(3);
});

test('the play button keeps its accent under the pointer', async ({ page }, info) => {
  await openPlayer(page);
  if (info.project.name === 'phone') await wakePhone(page);
  else await page.mouse.move(640, 300);
  const play = page.locator('.player .ctl-play');
  const bg = () => play.evaluate((el) => getComputedStyle(el).backgroundColor);
  await page.waitForTimeout(700); // the cover tint fades in over 600 ms
  const before = await bg();
  await play.hover();
  expect(await bg()).toBe(before);
});
