/** Plan 4.1 Task 5: covers are shown whole, never cut, in a real layout and with real images. */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { gotoDemo, openBook } from './helpers';

const BOOK = 'The Quiet Engine';
const EDGE = [232, 116, 59];
const MIDDLE = [0, 120, 255];
const tile = (page: Page, title: string) => page.getByRole('button', { name: new RegExp(`^${title},`) });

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
  await expect(sheet.locator('img.edit-cover[style*="gradient"]')).toBeVisible();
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

/** The whole cover, in its own shape, as large as the square frame allows, and its edge's colour in the rest. */
async function expectWhole(cover: Locator, ratio: number): Promise<void> {
  const { middle, edges } = await drawn(cover);
  const frame = (await cover.boundingBox())!; // a screenshot has whole pixels only
  expect(Math.abs(frame.width - frame.height)).toBeLessThanOrEqual(1);
  const [width, height] = ratio < 1 ? [frame.height * ratio, frame.height] : [frame.width, frame.width / ratio];
  const bent = ratio < 1 ? middle.width - middle.height * ratio : middle.height - middle.width / ratio;
  expect(Math.abs(bent)).toBeLessThanOrEqual(1);
  // Drawn at 44 px, the borders of an image of 1000 px are a little blurred.
  expect(Math.abs(middle.width - width * 0.8)).toBeLessThan(1.5);
  expect(Math.abs(middle.height - height * 0.8)).toBeLessThan(1.5);
  for (const colour of edges) for (const i of [0, 1, 2]) expect(Math.abs(colour[i]! - EDGE[i]!)).toBeLessThan(12);
}

/** A placeholder is a gradient too, without an image. */
const hasSides = (cover: Locator) => expect(cover).toHaveAttribute('style', /blob:.*gradient/);

for (const [name, width, height] of [
  ['tall', 400, 600],
  ['wide', 800, 400],
] as const) {
  test(`a ${name} cover is whole in the tile, the hero, the small player and the player`, async ({ page }) => {
    await gotoDemo(page, { hash: '#/library' });
    await giveCover(page, width, height);
    const cover = tile(page, BOOK).locator('.cover');
    await hasSides(cover);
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

test('rows of a grid with tall, wide and square covers stay even', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await giveCover(page, 800, 400);
  await hasSides(tile(page, 'The Paper Compass').locator('.cover')); // an ebook, its cover is tall
  await expect(tile(page, 'The Lantern Road').locator('.cover')).toHaveClass(/fills/);
  const rows = await page.locator('.tile').evaluateAll((tiles) => {
    const byTop = new Map<number, Array<{ cover: number[]; title: number }>>();
    for (const el of tiles) {
      const box = el.querySelector('.cover')!.getBoundingClientRect();
      const top = Math.round(box.top + scrollY);
      const title = Math.round(el.querySelector('.tile-title')!.getBoundingClientRect().top - box.top);
      byTop.set(top, [...(byTop.get(top) ?? []), { cover: [Math.round(box.width), Math.round(box.height)], title }]);
    }
    return [...byTop.values()];
  });
  const perRow = rows[0]!.length;
  expect(perRow).toBeGreaterThan(1);
  for (const row of rows.slice(0, -1)) expect(row).toHaveLength(perRow);
  const all = rows.flat();
  for (const t of all) {
    expect(t).toEqual(all[0]);
    expect(t.cover[0]).toBe(t.cover[1]);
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
      await img.decode();
      return [img.naturalWidth, img.naturalHeight];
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
