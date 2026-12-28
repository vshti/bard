/** Plan 4.1 Task 5: covers are shown whole, never cut, in a real layout and with real images. */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { gotoDemo, openBook } from './helpers';

const BOOK = 'The Quiet Engine';
const EDGE = [232, 116, 59];
const MIDDLE = [0, 120, 255];
const tile = (page: Page, title: string) => page.getByRole('button', { name: new RegExp(`^${title},`) });

/** Width by height of the frame it stands in. */
const shapeOf = (cover: Locator) => cover.evaluate((el) => el.clientWidth / el.clientHeight);

/** Gives the book a cover with an edge of one colour, a tenth of it wide, around a middle of another. */
async function giveCover(page: Page, width: number, height: number): Promise<void> {
  const b64 = await page.evaluate(
    ([w, h, edge, middle]) => {
      const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
      const g = canvas.getContext('2d')!;
      g.fillStyle = `rgb(${edge})`;
      g.fillRect(0, 0, w, h);
      g.fillStyle = `rgb(${middle})`;
      g.fillRect(w / 10, h / 10, w * 0.8, h * 0.8);
      return canvas.toDataURL('image/png').split(',')[1]!;
    },
    [width, height, EDGE.join(), MIDDLE.join()] as const,
  );
  await tile(page, BOOK).click({ button: 'right' });
  await page.getByRole('button', { name: 'Edit book' }).click();
  const sheet = page.getByRole('dialog', { name: 'Edit book' });
  await sheet.locator('input[type="file"]').setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: Buffer.from(b64, 'base64') });
  // The sheet shows it whole as well.
  await expect.poll(() => shapeOf(sheet.locator('img.edit-cover'))).toBeCloseTo(Math.min(1, width / height), 2);
  await expectWhole(sheet.getByRole('img', { name: 'Current cover' }), width / height);
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet).toHaveCount(0);
}

interface Drawn {
  middle: { width: number; height: number };
  /** Just inside the frame, halfway along: left, right, top, bottom. */
  edges: number[][];
}

/** What a screenshot shows of a cover. */
async function drawn(cover: Locator): Promise<Drawn> {
  await cover.evaluate((el) => el.scrollIntoView({ block: 'center' })); // not under the bar at the bottom
  const png = (await cover.screenshot({ animations: 'disabled' })).toString('base64');
  return cover.page().evaluate(
    async ([png, middle, edge]) => {
      const img = new Image();
      img.src = `data:image/png;base64,${png}`;
      await img.decode();
      const { naturalWidth: w, naturalHeight: h } = img;
      const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
      const g = canvas.getContext('2d')!;
      g.drawImage(img, 0, 0);
      const at = (x: number, y: number) => [...g.getImageData(x, y, 1, 1).data].slice(0, 3);
      const apart = middle.map((v, i) => v - edge[i]!);
      const length2 = apart.reduce((sum, v) => sum + v * v, 0);
      /** How much of a pixel is of the middle: the borders fall between pixels. The colour beside the cover is a mean, a little off. */
      const share = (x: number, y: number) => {
        const along = at(x, y).reduce((sum, v, i) => sum + (v - edge[i]!) * apart[i]!, 0);
        return along / length2 < 0.05 ? 0 : Math.min(1, along / length2);
      };
      const [cx, cy] = [Math.floor(w / 2), Math.floor(h / 2)];
      let [width, height] = [0, 0];
      for (let x = 0; x < w; x++) width += share(x, cy);
      for (let y = 0; y < h; y++) height += share(cx, y);
      return {
        middle: { width, height },
        edges: [at(2, cy), at(w - 3, cy), at(cx, 2), at(cx, h - 3)],
      };
    },
    [png, MIDDLE, EDGE] as const,
  );
}

/** The whole cover: a tall one up to the edges of a frame of its own shape, a wide one in a square with its edge's colour in the rest. */
async function expectWhole(cover: Locator, ratio: number): Promise<void> {
  const { middle, edges } = await drawn(cover);
  const frame = (await cover.boundingBox())!; // a screenshot has whole pixels only
  expect(Math.abs(frame.width - frame.height * Math.min(1, ratio))).toBeLessThanOrEqual(1);
  const [width, height] = ratio < 1 ? [frame.height * ratio, frame.height] : [frame.width, frame.width / ratio];
  const bent = ratio < 1 ? middle.width - middle.height * ratio : middle.height - middle.width / ratio;
  expect(Math.abs(bent)).toBeLessThanOrEqual(1);
  // Drawn at 44 px, the borders of an image of 1000 px are a little blurred.
  expect(Math.abs(middle.width - width * 0.8)).toBeLessThan(1.5);
  expect(Math.abs(middle.height - height * 0.8)).toBeLessThan(1.5);
  for (const colour of edges) for (const i of [0, 1, 2]) expect(Math.abs(colour[i]! - EDGE[i]!)).toBeLessThan(12);
}

/** Drawn, with what is known of its shape. */
const isDrawn = (cover: Locator, ratio: number) =>
  expect(cover).toHaveAttribute('style', ratio < 1 ? new RegExp(`--shape: ${ratio.toFixed(4)}.*blob:[^,]*$`) : /blob:.*gradient/);

for (const [name, width, height] of [
  ['tall', 400, 600],
  ['wide', 800, 400],
] as const) {
  test(`a ${name} cover is whole in the tile, the hero, the small player and the player`, async ({ page }) => {
    await gotoDemo(page, { hash: '#/library' });
    await giveCover(page, width, height);
    const cover = tile(page, BOOK).locator('.cover');
    await isDrawn(cover, width / height);
    // The status sits on the cover, in a corner of it.
    await expectWhole(cover, width / height);

    await openBook(page, BOOK);
    await page.waitForTimeout(700); // the cover size transition is 600 ms
    await expectWhole(page.getByRole('img', { name: `Cover of ${BOOK}` }), width / height);

    await page.evaluate(() => (location.hash = '#/'));
    await expect(page.locator('.player')).toHaveCount(0);
    await expectWhole(page.locator('.mini-cover, .pbar-cover'), width / height);
    await expect(page.locator('.hero-title')).toHaveText(BOOK);
    await expectWhole(page.locator('.hero-cover'), width / height);
  });
}

/** The tiles' covers by row, with where each title is below its cover. */
const rowsOf = (page: Page) =>
  page.locator('.tile').evaluateAll((tiles) => {
    const byTop = new Map<number, Array<{ left: number; right: number; width: number; height: number; tile: number; title: number }>>();
    for (const el of tiles) {
      const { left, right, top, width, height } = el.querySelector('.cover')!.getBoundingClientRect();
      const title = Math.round(el.querySelector('.tile-title')!.getBoundingClientRect().top - top);
      const row = Math.round(top + scrollY);
      byTop.set(row, [...(byTop.get(row) ?? []), { left, right, width, height, tile: el.getBoundingClientRect().width, title }]);
    }
    return [...byTop.values()];
  });

test('each book is as wide as its cover, and the rows are even and full', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await giveCover(page, 800, 400);
  await isDrawn(tile(page, BOOK).locator('.cover'), 2);
  await isDrawn(tile(page, 'The Paper Compass').locator('.cover'), 2 / 3); // an ebook, its cover is tall
  await expect(tile(page, 'The Lantern Road').locator('.cover')).toHaveClass(/fills/);
  const size = page.viewportSize()!;
  for (const width of [size.width, 360, 600, 1000, 1900]) {
    await page.setViewportSize({ ...size, width });
    const rows = await rowsOf(page);
    const grid = (await page.locator('.grid').boundingBox())!;
    for (const [i, row] of rows.entries()) {
      const at = `row ${i + 1} at ${width} px`;
      for (const [j, one] of row.entries()) {
        expect(Math.abs(one.tile - one.width), at).toBeLessThan(0.5); // nothing kept free beside it
        expect(Math.abs(one.height - row[0]!.height), at).toBeLessThan(0.5);
        expect(Math.abs(one.title - row[0]!.title), at).toBeLessThanOrEqual(1);
        if (j) expect(Math.abs(one.left - row[j - 1]!.right - (row[1]!.left - row[0]!.right)), at).toBeLessThan(0.5);
      }
      if (i < rows.length - 1) expect(Math.abs(row.at(-1)!.right - grid.x - grid.width), at).toBeLessThan(1);
    }
    // The last row's books are not blown up to fill it.
    const heights = rows.map((row) => row[0]!.height);
    expect(Math.max(...heights) / Math.min(...heights), `at ${width} px`).toBeLessThan(1.6);
    // Three ebooks are narrower; all others are square.
    const shapes = rows.flat().map((t) => (t.width / t.height).toFixed(1)).sort();
    expect(shapes.slice(0, 4)).toEqual(['0.7', '0.7', '0.7', '1.0']);
  }
});

test('square covers alone stand in columns', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await page.getByRole('button', { name: 'Audiobooks' }).click();
  await expect(tile(page, 'The Glass Orchard')).toHaveCount(0);
  await expect(page.locator('.tile .cover:not(.fills)')).toHaveCount(0);
  const rows = await rowsOf(page);
  expect(rows.length).toBeGreaterThan(1);
  for (const row of rows) for (const [j, one] of row.entries()) {
    expect(Math.abs(one.left - rows[0]![j]!.left)).toBeLessThan(0.5);
    expect(Math.abs(one.width - rows[0]![0]!.width)).toBeLessThan(0.5);
  }
});

/** Plan 4.3 Task 8 */
test('a narrated ebook has a cover of its own for listening; the lock screen always gets a square one', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await expect(page.getByRole('button', { name: /^Tidewater,.*narration/ })).toBeVisible();
  const artwork = () =>
    page.evaluate(async () => {
      const src = navigator.mediaSession.metadata?.artwork[0]?.src;
      if (!src) return null;
      const img = Object.assign(new Image(), { src });
      // One that was just replaced is gone; the next look has the new one.
      return img.decode().then(() => [img.naturalWidth, img.naturalHeight], () => null);
    });
  const listen = async (): Promise<void> => {
    await tile(page, 'Tidewater').click({ button: 'right' });
    await page.getByRole('button', { name: 'Listen', exact: true }).click();
    await expect(page).toHaveURL(/#\/player$/);
  };
  const edit = async (): Promise<Locator> => {
    await tile(page, 'Tidewater').click({ button: 'right' });
    await page.getByRole('button', { name: 'Edit book' }).click();
    return page.getByRole('dialog');
  };
  await listen();
  await expect.poll(artwork).toEqual([720, 720]); // the book's, with its sides filled
  await page.goBack();
  await expect(page.locator('.player')).toHaveCount(0);

  const b64 = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 300, height: 300 });
    const g = canvas.getContext('2d')!;
    g.fillStyle = 'rgb(200, 60, 40)';
    g.fillRect(0, 0, 300, 300);
    return canvas.toDataURL('image/png').split(',')[1]!;
  });
  const sheet = await edit();
  await expect(sheet.getByRole('img', { name: 'Current audiobook cover' })).toBeVisible();
  if (process.env.SHOTS) await page.waitForTimeout(700).then(() => page.screenshot({ path: `${process.env.SHOTS}/edit-${page.viewportSize()!.width}.png` }));
  await sheet.getByRole('button', { name: 'Change audiobook cover' }).click();
  await sheet.locator('input[type="file"]').setInputFiles({ name: 'cover.png', mimeType: 'image/png', buffer: Buffer.from(b64, 'base64') });
  await expect(sheet.getByText('New cover. Save to keep it.')).toBeVisible();
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet).toHaveCount(0);
  await expect.poll(artwork).toEqual([300, 300]);
  const red = async (cover: Locator) => (await drawn(cover)).edges.every(([r, g]) => r! > 150 && g! < 110);
  expect(await red(page.locator('.mini-cover, .pbar-cover').first())).toBe(true);
  await expect.poll(() => tile(page, 'Tidewater').locator('.cover-art').evaluate((el) => el.getAttribute('style'))).not.toBeNull();
  expect(await red(tile(page, 'Tidewater').locator('.cover-art'))).toBe(false); // the library keeps the book's
  await (await edit()).getByRole('button', { name: 'Reset audiobook cover' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect.poll(artwork).toEqual([720, 720]);
});

test('a tall cover fits into the player at every size, and is no smaller there than a square one', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await giveCover(page, 400, 600);
  await isDrawn(tile(page, BOOK).locator('.cover'), 2 / 3);
  // A long name is no reason to scroll either.
  await tile(page, BOOK).click({ button: 'right' });
  await page.getByRole('button', { name: 'Edit book' }).click();
  const long = `${BOOK} and the Long Way Home`;
  await page.getByRole('dialog').getByRole('textbox', { name: 'Title' }).fill(long);
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await openBook(page, long);
  const now = page.viewportSize()!;
  const sizes = now.width < 900 ? [[390, 844], [360, 800], [430, 932], [674, 896]] : [[1280, 800], [1000, 620], [1600, 1000]];
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width: width!, height: height! });
    for (const withControls of [false, true]) {
      if (withControls) await page.locator('.player').hover({ position: { x: 5, y: 200 } });
      await page.waitForTimeout(700);
      const cover = (await page.locator('.player-cover').boundingBox())!;
      expect(cover.width / cover.height, `${width} x ${height}`).toBeCloseTo(2 / 3, 2);
      expect(cover.height, `${width} x ${height}`).toBeGreaterThanOrEqual(200);
      expect(cover.x).toBeGreaterThanOrEqual(0);
      const over = await page.locator('.player-scene').evaluate((el) => el.scrollHeight - el.clientHeight);
      expect(over, `${width} x ${height} scrolls`).toBeLessThanOrEqual(0);
    }
  }
});
