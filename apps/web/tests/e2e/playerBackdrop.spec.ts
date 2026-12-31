/**
 * Plan 1.3 Task 5: PlayerBackdrop and AudioWave E2E tests.
 *
 * Three tests:
 *  1. "the player background is three blurred cover copies"
 *  2. "with reduced motion the backdrop does not animate"
 *  3. "controls are above the wave"
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { addPicture, contrast, gotoDemo, openBook, pickBackground, playerSettled, samplePixels, wakePhone } from './helpers';

test('the player background is three blurred cover copies', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await openBook(page, 'The Lantern Road');

  // The backdrop should be present with three copies.
  const backdrop = page.locator('.player-backdrop');
  await expect(backdrop).toBeAttached();

  const copies = backdrop.locator('.backdrop-copy');
  await expect(copies).toHaveCount(3);
});

test('with reduced motion the backdrop does not animate', async ({ page }) => {
  // Enable reduced motion.
  await page.emulateMedia({ reducedMotion: 'reduce' });

  await gotoDemo(page, { hash: '#/library' });
  await openBook(page, 'The Lantern Road');

  const copies = page.locator('.player-backdrop .backdrop-copy');
  await expect(copies).toHaveCount(3);

  // With reduced motion, animation-name should be 'none'.
  for (let i = 0; i < 3; i++) {
    const copy = copies.nth(i);
    const animationName = await copy.evaluate((el) => getComputedStyle(el).animationName);
    expect(animationName).toBe('none');
  }
});

test('controls are above the wave', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await openBook(page, 'The Lantern Road');
  await wakePhone(page); // phones open at rest: the hit-test needs live controls

  // Use exact match to avoid matching "Collapse player".
  const playButton = page.getByRole('button', { name: 'Play', exact: true });
  await expect(playButton).toBeAttached();

  // Get the bounding rect of the play button.
  const box = (await playButton.boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  // elementFromPoint at the centre must return the play button or a
  // descendant (its icon path), so walk up to the button that owns the point.
  const cls = await page.evaluate(
    ([x, y]) => {
      const el = document.elementFromPoint(x, y);
      return el ? (el.closest('button')?.className ?? '') : '';
    },
    [cx, cy] as [number, number],
  );

  expect(cls).toContain('ctl-play');
});

// ------------------------------------------------- Plan 1.4 Task 5: three backgrounds

const BACKGROUNDS = ['cover', 'cover-dark', 'minimal'] as const;
const LABELS = { cover: 'Cover colours', 'cover-dark': 'Darker cover colours', minimal: 'Minimal dark' };

/** Opens the book and picks its background in the player, as a person would; a phone rests again after it. */
async function openWith(page: Page, background: (typeof BACKGROUNDS)[number]): Promise<void> {
  await openBook(page, 'The Lantern Road');
  await wakePhone(page);
  await pickBackground(page, LABELS[background]);
  await page.evaluate(() => (location.hash = '#/settings'));
  await playerSettled(page, 'closed');
  await openBook(page, 'The Lantern Road');
  await page.waitForTimeout(700); // the cover tint fades in over 600 ms
}

/**
 * Scene pixels clear of the cover, the wave and every control: beside the
 * cover on desktop; above it on a phone at rest, whose lower scene is nearly
 * black under every setting.
 */
async function scene(page: Page): Promise<number[][]> {
  const { width, height } = page.viewportSize()!;
  const [xs, ys] = width >= 900 ? [[0.08, 0.92], [0.3, 0.45, 0.6]] : [[0.3, 0.5, 0.7], [0.06, 0.12]];
  return samplePixels(page, xs!.flatMap((x) => ys!.map((y): [number, number] => [width * x, height * y])));
}

test('each background is darker than the one before, and minimal is flat near-black', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' }); // the copies hold still
  await gotoDemo(page);
  const brightness: number[] = [];
  for (const background of BACKGROUNDS) {
    await openWith(page, background);
    const px = await scene(page);
    brightness.push(px.flat().reduce((a, b) => a + b, 0) / px.flat().length);
    if (background === 'minimal') for (const c of px.flat()) expect(c).toBeLessThanOrEqual(16);
    await expect(page.locator('.audio-wave'), background).toBeVisible();
  }
  expect(brightness[1]!).toBeLessThan(brightness[0]! - 5);
  expect(brightness[2]!).toBeLessThan(brightness[1]! - 2);
});

/** The colour text really renders in over `bg`: its own alpha times every ancestor's opacity. */
async function drawn(l: Locator, bg: number[]): Promise<number[]> {
  const { rgba, opacity } = await l.evaluate((el) => {
    let opacity = 1;
    for (let n: Element | null = el; n; n = n.parentElement) opacity *= Number(getComputedStyle(n).opacity);
    return { rgba: getComputedStyle(el).color.match(/\d+(\.\d+)?/g)!.map(Number), opacity };
  });
  const alpha = (rgba[3] ?? 1) * opacity;
  return rgba.slice(0, 3).map((c, i) => c * alpha + bg[i]! * (1 - alpha));
}

for (const background of BACKGROUNDS) {
  test(`text over the background meets 4.5:1 with ${LABELS[background]}`, async ({ page }, info) => {
    await gotoDemo(page);
    await openWith(page, background);
    await wakePhone(page);
    if (info.project.name === 'desktop') await page.mouse.move(400, 300);
    await expect(page.locator('.ctl-group')).toHaveCSS('opacity', '1');
    const texts: Record<string, Locator> = {
      title: page.locator('.player-title'),
      'tool label': page.locator('.tool-row .tb-label').first(),
      clock: page.locator('.pl-label').first(),
    };
    if (info.project.name === 'desktop') texts['series line'] = page.locator('.player-series');
    for (const [name, l] of Object.entries(texts)) {
      const box = (await l.boundingBox())!;
      const [bg] = await samplePixels(page, [[Math.max(0, box.x - 6), box.y + box.height / 2]]);
      expect(contrast(await drawn(l, bg!), bg!), name).toBeGreaterThanOrEqual(4.5);
    }
  });
}

test("the book's own picture lies behind the player, dark enough for the text on it however bright it is", async ({ page }, info) => {
  const isPhone = info.project.name === 'phone';
  await gotoDemo(page);
  await openBook(page, 'The Lantern Road');
  await wakePhone(page);
  await page.getByRole('button', { name: 'Book menu' }).click();
  await page.getByRole('button', { name: 'Player background' }).click();
  await page.getByRole('radio', { name: "Book's picture" }).check();
  await expect(page.getByText('This book has no picture')).toBeVisible();
  await expect(page.locator('.backdrop-copy')).toHaveCount(3);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Book menu' }).click();
  await page.getByRole('button', { name: 'Edit book' }).click();
  await addPicture(page, isPhone ? 'Add phone background' : 'Add computer background', isPhone ? 1080 : 1600, isPhone ? 1600 : 1000, '#ffffff');
  await page.getByRole('dialog', { name: 'Edit book' }).getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.backdrop-picture')).toBeVisible();
  await expect(page.locator('.backdrop-copy')).toHaveCount(0);
  await page.waitForTimeout(700);
  await wakePhone(page);
  if (!isPhone) await page.mouse.move(400, 300);
  await expect(page.locator('.ctl-group')).toHaveCSS('opacity', '1');
  const texts: Record<string, Locator> = {
    title: page.locator('.player-title'),
    'tool label': page.locator('.tool-row .tb-label').first(),
    clock: page.locator('.pl-label').first(),
  };
  if (!isPhone) texts['series line'] = page.locator('.player-series');
  if (!isPhone) texts.rail = page.getByRole('link', { name: 'Library', exact: true });
  for (const [name, l] of Object.entries(texts)) {
    const box = (await l.boundingBox())!;
    const [bg] = await samplePixels(page, [[Math.max(0, box.x - 6), box.y + box.height / 2]]);
    expect(contrast(await drawn(l, bg!), bg!), name).toBeGreaterThanOrEqual(4.5);
  }
});

/** Makes the scene as bright as covers get. */
async function paleCover(page: Page): Promise<void> {
  await page.locator('.backdrop-copy').evaluateAll((els) => {
    const pale = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><rect width="9" height="9" fill="#f7f3ea"/></svg>')}`;
    for (const el of els) (el as HTMLImageElement).src = pale;
  });
  await page.waitForTimeout(200);
}

test('over a pale cover the title is as readable as before the theme change', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await gotoDemo(page);
  for (const background of BACKGROUNDS) {
    await openWith(page, background);
    await wakePhone(page);
    await paleCover(page);
    const title = page.locator('.player-title');
    const box = (await title.boundingBox())!;
    const [bg] = await samplePixels(page, [[box.x - 6, box.y + 2]]);
    const now = contrast(await drawn(title, bg!), bg!);
    expect(now, background).toBeGreaterThanOrEqual(contrast([242, 240, 250], bg!) - 0.01);
    if (background !== 'cover') expect(now, background).toBeGreaterThanOrEqual(4.5);
  }
});

test('over a pale cover the rail is as readable as it was on its dark strip', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'the rail is desktop-only');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await gotoDemo(page);
  await openBook(page, 'The Lantern Road');
  await paleCover(page);
  await page.mouse.move(400, 300);
  const link = page.getByRole('link', { name: 'Library', exact: true });
  await expect(page.locator('.sidebar')).toHaveCSS('opacity', '1');
  const box = (await link.boundingBox())!;
  const [bg] = await samplePixels(page, [[box.x + 3, box.y + box.height / 2]]);
  // Plan 1.3: text at 62% on a 30% black strip over the same scene.
  const strip = bg!.map((c) => c * 0.7);
  const before = contrast([242, 240, 250].map((c, i) => c * 0.62 + strip[i]! * 0.38), strip);
  expect(contrast(await drawn(link, bg!), bg!)).toBeGreaterThanOrEqual(before);
});

// ------------------------------------------------- the scene scales with the window

/** A cover with clearly separate colours: dark green, with pink and yellow parts. */
async function colourfulCover(page: Page): Promise<void> {
  await page.locator('.backdrop-copy').evaluateAll((els) => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="#0d4a2c"/>' +
      '<circle cx="78" cy="18" r="24" fill="#f08cae"/><circle cx="14" cy="52" r="18" fill="#f08cae"/>' +
      '<path d="M55 100L100 55V100Z" fill="#f2ea1f"/><rect x="25" y="25" width="30" height="30" fill="#3fae3a"/></svg>';
    for (const el of els) (el as HTMLImageElement).src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  });
  await page.waitForTimeout(200);
}

/** How much the scene's colour (not its brightness) varies, over one part of the window. */
async function colourSpread(page: Page, from: number, to: number): Promise<number> {
  const { width, height } = page.viewportSize()!;
  const points: Array<[number, number]> = [];
  for (let x = 0.08; x < 1; x += 0.12) for (let y = from + 0.03; y < to; y += 0.06) points.push([width * x, height * y]);
  const tones = (await samplePixels(page, points)).map(([r, g, b]) => [r! - g!, b! - g!]);
  const spread = [0, 1].map((i) => {
    const mean = tones.reduce((a, t) => a + t[i]!, 0) / tones.length;
    return tones.reduce((a, t) => a + (t[i]! - mean) ** 2, 0) / tones.length;
  });
  return Math.sqrt(spread[0]! + spread[1]!);
}

test('a tall window shows as many of the cover\'s colours as a wide one', async ({ page }, info) => {
  test.skip(info.project.name !== 'phone', 'sets both window sizes itself');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await gotoDemo(page);
  await openBook(page, 'The Lantern Road');
  await colourfulCover(page);
  // The scene alone: its layers, without the cover, the text and the wave.
  await page.addStyleTag({
    content: '.sidebar, #demo-badge, .player-scene > :not(.player-backdrop, .player-body), .player-body > :not(.player-fade) { visibility: hidden !important }',
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(700);
  const wide = [await colourSpread(page, 0, 0.5), await colourSpread(page, 0.5, 1)];
  for (const [width, height] of [[390, 844], [360, 640], [820, 1180]] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(700);
    // The lower half keeps a light fade under the controls, so it may be calmer.
    const [top, bottom] = [await colourSpread(page, 0, 0.5), await colourSpread(page, 0.5, 1)];
    expect.soft(top, `${width}x${height} top`).toBeGreaterThan(wide[0]! * 0.7);
    expect.soft(bottom, `${width}x${height} bottom`).toBeGreaterThan(wide[1]! * 0.5);
  }
});
