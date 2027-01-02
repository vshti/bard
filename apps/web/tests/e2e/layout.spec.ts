/**
 * Real-layout tests (plan 1.2 Task 1). jsdom does no layout, so these run the
 * real app (demo mode) in Chromium at 390×844 and 1280×800. Tests that fail
 * today are `test.fixme` with the task that fixes them.
 */
import { expect, test } from '@playwright/test';
import { begin, gotoDemo, openBook, samplePixels, wakePhone } from './helpers';

// Plan 1.2 Task 9 (H1): the sheet is its own fixed layer above the backdrop.
test('a sheet button is the topmost element and clicking it works', async ({ page }) => {
  await gotoDemo(page);
  await openBook(page, 'The Lantern Road');
  await wakePhone(page); // phones open at rest: wake the controls first
  await page.getByRole('navigation', { name: 'Player options' }).getByRole('button', { name: 'Speed' }).click();
  const sheet = page.getByRole('dialog', { name: 'Speed' });
  const preset = sheet.getByRole('button', { name: '1.5×', exact: true });
  await expect(preset).toBeVisible();
  // The sheet slides up for 200 ms; measure where it comes to rest.
  await sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const box = (await preset.boundingBox())!;
  const topmostIsPreset = await page.evaluate(
    ([x, y]) => {
      const el = document.elementFromPoint(x, y);
      return !!el && (el.textContent ?? '').trim() === '1.5×' && !!el.closest('[role="dialog"]');
    },
    [box.x + box.width / 2, box.y + box.height / 2],
  );
  expect(topmostIsPreset).toBe(true);
  await preset.click();
  await expect(sheet.locator('.sheet-speed span').first()).toHaveText('1.5×');
});

test('opening a sheet does not move the page', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  const tile = page.locator('.tile').first();
  await expect(tile).toBeVisible();
  const before = await tile.boundingBox();
  await tile.click({ button: 'right' });
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(await tile.boundingBox()).toEqual(before);
});

// Plan 1.2 Task 9 (owner report): the desktop bar's ☰ sheet no longer joins the shell's flex row.
test('opening the player bar\'s chapters sheet does not move the books', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'the player bar is desktop-only');
  await gotoDemo(page);
  await openBook(page, 'The Lantern Road');
  await page.evaluate(() => (location.hash = '#/library'));
  const tile = page.locator('.tile').first();
  await expect(tile).toBeVisible();
  const before = await tile.boundingBox();
  await page.getByRole('region', { name: 'Player bar' }).getByRole('button', { name: 'Chapters' }).click();
  await expect(page.getByRole('dialog', { name: 'Chapters' })).toBeVisible();
  expect(await tile.boundingBox()).toEqual(before);
});

// Plan 1.2 Task 9 (L4): the bar's scrubber spans the current chapter.
test('desktop bar scrubber spans the current chapter', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'the player bar is desktop-only');
  await gotoDemo(page);
  await openBook(page, 'The Lantern Road');
  await page.evaluate(() => (location.hash = '#/library'));
  const scrub = page.getByRole('region', { name: 'Player bar' }).getByRole('slider', { name: 'Seek' });
  await expect(scrub).toBeVisible();
  // The Lantern Road is chapters.m4b: three 60 s chapters, 180 s in all.
  const max = Number(await scrub.getAttribute('max'));
  expect(max).toBeGreaterThan(50_000);
  expect(max).toBeLessThan(70_000);
});

// Plan 1.2 Task 10 (M11): series index tiles take the first book's cover, at any depth.
test('series index tiles show cover images', async ({ page }) => {
  await gotoDemo(page, { hash: '#/series' });
  const fronts = page.locator(':is(.series-tile, .series-line) .stack-front');
  await expect(fronts.first()).toBeVisible();
  // Covers arrive one at a time: wait for every tile, not just the first.
  await expect
    .poll(async () =>
      fronts.evaluateAll((els) => els.length > 0 && els.every((el) => getComputedStyle(el).backgroundImage.includes('url('))),
    )
    .toBe(true);
});

// Plan 1.2 Task 10 (L9): Home is the hero plus recent books; Library is the grid.
test('Home and Library are different screens', async ({ page }) => {
  await gotoDemo(page, { hash: '#/' });
  await expect(page.locator('.hero')).toBeVisible();
  await page.evaluate(() => (location.hash = '#/library'));
  await expect(page.locator('.tile').first()).toBeVisible();
  await expect(page.locator('.hero')).toHaveCount(0);
});

// Plan 1.2 Task 10 (owner report): Audiobooks/Tales of the North/Winter Cycle/Book 1 - Frost.
test('a nested book can be opened from Library', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  const north = page.getByRole('button', { name: 'Open series Tales of the North' });
  await expect(north).toContainText('2 books · 1 series');
  await north.click();
  await page.getByRole('link', { name: /Winter Cycle/ }).click();
  await expect(page).toHaveURL(/#\/series\//);
  await begin(page, page.getByRole('button', { name: /^Book 1, Book 1 - Frost,/ }));
  await expect(page.locator('.player')).toBeVisible();
  await expect(page.locator('.player-series')).toContainText('Winter Cycle');
});

// Plan 1.2 Task 8: the first paint comes from the cache, before any Drive response.
test('first library paint happens before the network finishes', async ({ page }) => {
  // Demo mode exposes its FakeDrive; `answered` counts completed Drive responses.
  // Read it in the page as the first tile appears: asking from here takes round
  // trips, and on a busy machine Drive has answered by then.
  await page.addInitScript(() => {
    const w = window as unknown as { __demo: { drive: { answered: number } }; answeredAtPaint?: number };
    const seen = new MutationObserver(() => {
      if (!document.querySelector('.tile')) return;
      seen.disconnect();
      w.answeredAtPaint = w.__demo.drive.answered;
    });
    seen.observe(document, { childList: true, subtree: true });
  });
  await gotoDemo(page, { latency: 300, hash: '#/library' });
  await page.reload();
  await expect(page.locator('.tile').first()).toBeVisible();
  const answered = await page.evaluate(() => (window as unknown as { answeredAtPaint?: number }).answeredAtPaint);
  expect(answered).toBe(0);
});

// Plan 1.3 Task 0: the whole-app tint is gone; only the player uses cover colour.
test('the background takes the cover\'s colour', async ({ page }) => {
  // On Library, the background must NOT follow the cover (fixed Bard palette).
  await gotoDemo(page);
  await openBook(page, 'The Lantern Road'); // cover hue 28°
  await page.waitForTimeout(900); // let any transition settle
  // Navigate away from the player to Library.
  await page.evaluate(() => (location.hash = '#/library'));
  await expect(page.locator('.tile').first()).toBeVisible();
  await page.waitForTimeout(700);
  const vp = page.viewportSize()!;
  const [topLeft, bottomRight] = await samplePixels(page, [
    [4, 4],
    [vp.width - 4, vp.height - 4],
  ]);
  // Plan 1.4: near-black everywhere outside the player.
  for (const px of [topLeft, bottomRight]) {
    expect(Math.max(...px!)).toBeLessThanOrEqual(24);
    expect(Math.max(...px!) - Math.min(...px!)).toBeLessThanOrEqual(6);
  }

  // On #/player, --book-accent resolves to a colour whose hue is within 40° of the cover's dominant hue.
  await page.evaluate(() => (location.hash = '#/library'));
  await begin(page, page.getByRole('button', { name: /^The Lantern Road,/ }).first());
  await expect(page.locator('.player')).toBeVisible();
  await page.waitForTimeout(900);
  const accentColor = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue('--book-accent').trim(),
  );
  expect(accentColor).toBeTruthy();
  // Parse the colour and check its hue.
  const hueCheck = await page.evaluate((color) => {
    const el = document.createElement('div');
    el.style.color = color;
    document.body.appendChild(el);
    const computed = getComputedStyle(el).color;
    document.body.removeChild(el);
    // computed is "rgb(r, g, b)"
    const m = computed.match(/(\d+),\s*(\d+),\s*(\d+)/);
    if (!m) return null;
    const r = Number(m[1]);
    const g = Number(m[2]);
    const b = Number(m[3]);
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    if (max - min < 8) return null; // grey
    const d = max - min;
    let h: number;
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    return (h * 60 + 360) % 360;
  }, accentColor);
  expect(hueCheck).not.toBeNull();
  const dist = Math.abs(hueCheck! - 28) % 360;
  expect(dist > 180 ? 360 - dist : dist).toBeLessThanOrEqual(40);
});
