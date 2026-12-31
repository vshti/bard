/** Plan 1.6 Task 4: the Edit book sheet, in a real layout and with real images. */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { contrast, gotoDemo, openBook, rgbOf, wakePhone } from './helpers';

const BOOK = 'The Quiet Engine';
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Edit book' });
const tile = (page: Page, title: string) => page.getByRole('button', { name: new RegExp(`^${title},`) });

async function openSheet(page: Page, title = BOOK): Promise<void> {
  await tile(page, title).click({ button: 'right' });
  await page.getByRole('button', { name: 'Edit book' }).click();
  await ready(page);
}

async function ready(page: Page): Promise<void> {
  await expect(sheet(page).getByLabel('Title', { exact: true })).toBeVisible();
  await sheet(page).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
}

async function save(page: Page): Promise<void> {
  await sheet(page).getByRole('button', { name: 'Save' }).click();
  await expect(sheet(page)).toHaveCount(0);
}

/** A picture drawn in the page, as a file to choose. */
async function picture(page: Page, width: number, height: number, colour: string): Promise<Buffer> {
  const b64 = await page.evaluate(
    ([w, h, c]) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const g = canvas.getContext('2d')!;
      g.fillStyle = c;
      g.fillRect(0, 0, w, h);
      return canvas.toDataURL('image/png').split(',')[1]!;
    },
    [width, height, colour] as const,
  );
  return Buffer.from(b64, 'base64');
}

const choose = (page: Page, name: string, mimeType: string, buffer: Buffer) =>
  sheet(page).locator('input[type="file"]').setInputFiles({ name, mimeType, buffer });

/** The size and middle pixel of the image an element shows, as `src` or background. */
async function imageOf(l: Locator): Promise<{ width: number; height: number; rgb: number[] }> {
  return l.evaluate(async (el) => {
    const url = el instanceof HTMLImageElement ? el.src : /url\("(.+?)"\)/.exec(getComputedStyle(el).backgroundImage)![1]!;
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const g = canvas.getContext('2d')!;
    g.drawImage(img, 0, 0);
    const at = g.getImageData(img.naturalWidth / 2, img.naturalHeight / 2, 1, 1).data;
    return { width: img.naturalWidth, height: img.naturalHeight, rgb: [...at].slice(0, 3) };
  });
}

const isBlue = ({ rgb }: { rgb: number[] }) => rgb[2]! > 200 && rgb[0]! < 40;

test('title, author and series show in the library', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await openSheet(page);
  await sheet(page).getByLabel('Title', { exact: true }).fill('The Loud Engine');
  await sheet(page).getByLabel('Author', { exact: true }).fill('Ada Steam');
  await sheet(page).getByLabel('Series', { exact: true }).selectOption({ label: 'The Ember Trilogy' });
  await sheet(page).getByLabel('Number in series', { exact: true }).fill('2,5');
  await save(page);

  await expect(tile(page, BOOK)).toHaveCount(0);
  // Its tile went into the series, so focus is on the page and not lost.
  expect(await page.evaluate(() => document.activeElement?.className)).toContain('content');
  await page.getByRole('button', { name: 'Open series The Ember Trilogy' }).click();
  // After book 2 and before book 3.
  await expect(page.locator('.stops .stop')).toHaveText([/Kindling/, /Flame/, /The Loud Engine/, /Ash/]);
  await page.evaluate(() => (location.hash = '#/library'));
  await page.getByRole('searchbox').fill('Ada Steam');
  await expect(tile(page, 'The Loud Engine')).toBeVisible();
});

test('a new series is made at the top level', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await openSheet(page);
  await sheet(page).getByLabel('Series', { exact: true }).selectOption({ label: 'New series…' });
  await sheet(page).getByLabel('Series name', { exact: true }).fill('Engines');
  await save(page);
  await expect(page.getByRole('button', { name: 'Open series Engines' })).toBeVisible();
});

test('a large picture as cover: tile, player and background use it, and Reset undoes it', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  const cover = tile(page, BOOK).locator('.cover');
  await expect(cover).toHaveAttribute('style', /blob:/);
  const original = await imageOf(cover);
  await openSheet(page);
  await choose(page, 'big.png', 'image/png', await picture(page, 3000, 1500, '#0000ff'));
  const preview = sheet(page).getByRole('img', { name: 'Current cover' });
  await expect.poll(async () => isBlue(await imageOf(preview))).toBe(true);
  expect(isBlue(await imageOf(cover))).toBe(false); // not before Save
  await save(page);
  await expect.poll(async () => isBlue(await imageOf(cover))).toBe(true);
  expect(await imageOf(cover)).toMatchObject({ width: 1000, height: 500 });

  await openBook(page, BOOK);
  expect(isBlue(await imageOf(page.locator('img.player-cover')))).toBe(true);
  const tint = () =>
    page.locator('html').evaluate((el) => getComputedStyle(el).getPropertyValue('--book-tint-1').match(/[\d.]+/g)!.slice(0, 3).map(Number));
  await expect.poll(async () => { const [r, , b] = await tint(); return b! > r! * 1.5; }).toBe(true);

  await wakePhone(page);
  await page.getByRole('button', { name: 'Book menu' }).click();
  await page.getByRole('button', { name: 'Edit book' }).click();
  await ready(page);
  await sheet(page).getByRole('button', { name: 'Reset cover' }).click();
  await expect.poll(async () => (await imageOf(preview)).rgb).toEqual(original.rgb);
  await save(page);
  await expect.poll(async () => (await imageOf(page.locator('img.player-cover'))).rgb).toEqual(original.rgb);
});

test('a text file called .jpg: says so and keeps the cover', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await expect(tile(page, BOOK).locator('.cover')).toHaveAttribute('style', /blob:/);
  await openSheet(page);
  const preview = sheet(page).getByRole('img', { name: 'Current cover' });
  const before = await preview.getAttribute('src');
  await choose(page, 'notes.jpg', 'image/jpeg', Buffer.from('just some text'));
  await expect(sheet(page).getByRole('alert')).toHaveText("That image can't be opened. Try a JPG or PNG.");
  expect(await preview.getAttribute('src')).toBe(before);
  await sheet(page).getByRole('button', { name: 'Cancel' }).click(); // and there is nothing to discard
  await expect(sheet(page)).toHaveCount(0);
});

test('the open book, edited while it plays: new title, and it plays on', async ({ page }) => {
  await gotoDemo(page);
  await openBook(page, 'The Lantern Road');
  const audio = () => page.evaluate(() => Number(document.querySelector<HTMLInputElement>('.player input[type="range"]')?.value ?? NaN));
  await wakePhone(page);
  const play = page.locator('.player .ctl-play');
  if ((await play.getAttribute('aria-label')) === 'Play') await play.click();
  await expect(play).toHaveAttribute('aria-label', 'Pause');
  const menu = page.getByRole('button', { name: 'Book menu' });
  await menu.click();
  await page.getByRole('button', { name: 'Edit book' }).click();
  await ready(page);
  await sheet(page).getByLabel('Title', { exact: true }).fill('A Lantern');
  await page.keyboard.press('Space'); // types a space; the player has no say
  const before = await audio();
  await save(page);
  await expect(menu).toBeFocused();
  await expect(page.locator('.player-title')).toHaveText('A Lantern');
  await expect(play).toHaveAttribute('aria-label', 'Pause');
  await expect.poll(audio).toBeGreaterThan(before);
  expect(await audio()).toBeLessThan(before + 15_000);
});

test('Back closes an unchanged sheet, and asks before it drops changes', async ({ page }) => {
  await gotoDemo(page);
  await page.evaluate(() => (location.hash = '#/library'));
  await openSheet(page);
  await page.goBack();
  await expect(sheet(page)).toHaveCount(0);

  await page.evaluate(() => (location.hash = '#/library'));
  await openSheet(page);
  await sheet(page).getByLabel('Title', { exact: true }).fill('Kept');
  const asked: string[] = [];
  page.once('dialog', (d) => { asked.push(d.message()); void d.dismiss(); });
  await page.goBack();
  await expect.poll(() => asked).toEqual(['Discard your changes?']);
  await expect(sheet(page).getByLabel('Title', { exact: true })).toHaveValue('Kept');
});

test('layout: the Resets line up, everything fits and can be touched', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await openSheet(page);
  await sheet(page).getByLabel('Series', { exact: true }).selectOption({ label: 'New series…' });
  await sheet(page).getByLabel('Title', { exact: true }).fill('');
  await sheet(page).getByLabel('Number in series', { exact: true }).fill('x');
  await sheet(page).getByRole('button', { name: 'Save' }).click(); // all messages show
  await expect(sheet(page).getByText('Enter a title.')).toBeVisible();

  for (const width of [page.viewportSize()!.width, 360]) {
    await page.setViewportSize({ width, height: page.viewportSize()!.height });
    // It comes in anew where it changes sides.
    await sheet(page).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const box = async (l: Locator) => (await l.boundingBox())!;
    const resets: Array<{ x: number; width: number; height: number }> = [];
    for (const [name, label] of [['title', 'Title'], ['author', 'Author'], ['narrator', 'Narrator'], ['series', 'Series'], ['number', 'Number in series'], ['year', 'First published']] as const) {
      const button = await box(sheet(page).getByRole('button', { name: `Reset ${name}` }));
      const input = await box(sheet(page).getByLabel(label, { exact: true }));
      expect(button.height, name).toBe(input.height);
      expect(button.y, name).toBe(input.y);
      resets.push({ x: button.x, width: button.width, height: button.height });
    }
    expect(resets).toEqual(resets.map(() => resets[0]));

    const panel = await box(sheet(page));
    expect(await sheet(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    for (const control of await sheet(page).locator('button, input:not([type="file"]), select').all()) {
      const b = await box(control);
      expect(b.height).toBeGreaterThanOrEqual(40);
      expect(b.width).toBeGreaterThanOrEqual(40);
      expect(b.x).toBeGreaterThanOrEqual(panel.x);
      expect(b.x + b.width).toBeLessThanOrEqual(panel.x + panel.width);
    }
  }

  expect((await sheet(page).getByRole('button', { name: /Chapter names/ }).boundingBox())!.height).toBe(48);
  const border = (label: string) => sheet(page).getByLabel(label, { exact: true }).evaluate((el) => getComputedStyle(el).borderColor);
  expect(await border('Title')).not.toBe(await border('Author'));

  const bg = await rgbOf(sheet(page), 'backgroundColor');
  expect(contrast(await rgbOf(sheet(page).getByText('Enter a title.'), 'color'), bg)).toBeGreaterThanOrEqual(4.5);
  const gold = sheet(page).getByRole('button', { name: 'Save' });
  expect(contrast(await rgbOf(gold, 'color'), await rgbOf(gold, 'backgroundColor'))).toBeGreaterThanOrEqual(4.5);
});

test('text fields are at least 16 px on touch, so iPads do not zoom', async ({ page }, info) => {
  const least = info.project.name === 'phone' ? 16 : 14;
  await gotoDemo(page, { hash: '#/library' });
  await openSheet(page);
  for (const label of ['Title', 'Author', 'Series', 'Number in series', 'Description']) {
    const size = await sheet(page).getByLabel(label, { exact: true }).evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(size, label).toBeGreaterThanOrEqual(least);
  }
});

test('the sheet is on top of everything, and Save stays in reach while the fields scroll', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await openSheet(page);
  for (const name of ['Close', 'Change cover', 'Save', 'Cancel', 'to the end', 'Save', 'Cancel']) {
    if (name === 'to the end') {
      await sheet(page).evaluate((el) => (el.scrollTop = el.scrollHeight));
      continue;
    }
    const button = sheet(page).getByRole('button', { name, exact: true });
    expect(
      await button.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }),
      name,
    ).toBe(true);
  }
});

/** Plan 4.1 Task 8: the ways to another cover, with a made-up Open Library. */
test.describe('another cover', () => {
  const view = (page: Page) => page.getByRole('dialog', { name: 'Change cover' });
  const result = (page: Page, n: number) => view(page).getByRole('button', { name: `Cover ${n}, Ann Author, ${1990 + n}` });
  const preview = (page: Page) => view(page).getByRole('img', { name: 'Current cover' });

  /** Pictures are blue and tall; `refuses`: the site lets no page read them. */
  async function openLibrary(page: Page, opts: { results?: number; refuses?: boolean; status?: number } = {}) {
    const asked: Array<{ url: string; headers: Record<string, string> }> = [];
    const blue = await picture(page, 200, 300, '#0000ff');
    const cors = { 'access-control-allow-origin': '*' };
    const refusal = { 'access-control-allow-origin': 'https://openlibrary.org' }; // without any, Playwright allows it
    await page.route(/openlibrary\.org/, async (route) => {
      const url = route.request().url();
      asked.push({ url, headers: await route.request().allHeaders() });
      if (url.includes('/search.json')) {
        const docs = Array.from({ length: opts.results ?? 12 }, (_, i) => ({ cover_i: i + 1, title: `Cover ${i + 1}`, author_name: ['Ann Author'], first_publish_year: 1991 + i }));
        await route.fulfill({ status: opts.status ?? 200, headers: cors, json: { docs } });
      } else await route.fulfill({ contentType: 'image/png', body: blue, headers: opts.refuses || url.endsWith('-M.jpg') ? refusal : cors });
    });
    return asked;
  }
  async function openCovers(page: Page, title = BOOK): Promise<void> {
    await openSheet(page, title);
    await sheet(page).getByRole('button', { name: 'Change cover' }).click();
    await expect(view(page)).toBeVisible();
  }
  const search = (page: Page) => view(page).getByRole('button', { name: 'Search', exact: true }).click();

  test('found, chosen and saved: it is on the tile, and the site was told no more than the words', async ({ page }) => {
    await gotoDemo(page, { hash: '#/library' });
    const asked = await openLibrary(page);
    await openCovers(page);
    expect(asked).toEqual([]);
    await view(page).getByRole('searchbox').fill('quiet engine');
    await view(page).getByRole('searchbox').press('Enter');
    await expect(result(page, 1)).toBeVisible();
    await expect(result(page, 1).locator('img')).toHaveJSProperty('naturalWidth', 200); // though the site doesn't allow reading it
    await result(page, 2).click();
    await expect.poll(async () => isBlue(await imageOf(preview(page)))).toBe(true);
    await expect(result(page, 2)).toBeFocused();
    await view(page).getByRole('button', { name: 'Save' }).click();
    await expect(view(page)).toHaveCount(0);
    await expect.poll(async () => isBlue(await imageOf(tile(page, BOOK).locator('.cover')))).toBe(true);
    expect(new URL(asked[0]!.url).searchParams.get('q')).toBe('quiet engine');
    expect(asked.filter((a) => a.headers.referer || a.headers.cookie)).toEqual([]);
  });

  test('a picture that the site keeps to itself opens in a tab of its own', async ({ page, context }) => {
    await gotoDemo(page, { hash: '#/library' });
    await openLibrary(page, { refuses: true });
    await openCovers(page);
    await search(page);
    await result(page, 1).click();
    await expect(view(page).getByRole('alert')).toContainText("This picture can't be saved from here. Open it, copy it, then choose Paste image.");
    await context.route(/openlibrary\.org/, (route) => route.fulfill({ contentType: 'text/html', body: '<p id="opener"></p>' }));
    const [tab] = await Promise.all([context.waitForEvent('page'), view(page).getByRole('link', { name: 'Open the picture' }).click()]);
    await tab.waitForLoadState();
    expect(tab.url()).toBe('https://covers.openlibrary.org/b/id/1-L.jpg');
    expect(await tab.evaluate(() => [window.opener, document.referrer])).toEqual([null, '']);
    await expect(view(page)).toBeVisible();
  });

  test('a copied picture: with Paste image, and with Ctrl+V', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await gotoDemo(page, { hash: '#/library' });
    const copy = (colour: string | null) =>
      page.evaluate(async (c) => {
        if (!c) return navigator.clipboard.writeText('words');
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 60;
        const g = canvas.getContext('2d')!;
        g.fillStyle = c;
        g.fillRect(0, 0, 60, 60);
        const blob = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), 'image/png'));
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      }, colour);
    await openCovers(page);
    await copy(null);
    await view(page).getByRole('button', { name: 'Paste image' }).click();
    await expect(view(page).getByRole('alert')).toHaveText('No picture to paste. Copy one first, or choose From device.');
    await copy('#0000ff');
    await view(page).getByRole('button', { name: 'Paste image' }).click();
    await expect.poll(async () => isBlue(await imageOf(preview(page)))).toBe(true);
    await expect(view(page).getByRole('alert')).toHaveCount(0);
    await copy('#ff0000');
    await page.keyboard.press('Control+V');
    await expect.poll(async () => (await imageOf(preview(page))).rgb[0]).toBeGreaterThan(200);
  });

  for (const title of [BOOK, 'Tidewater']) test(`layout for ${title}: everything fits, and nothing moves while the pictures come`, async ({ page }) => {
    await gotoDemo(page, { hash: '#/library' });
    await openLibrary(page, { refuses: true });
    await openCovers(page, title);
    const height = page.viewportSize()!.height;
    for (const width of [page.viewportSize()!.width, 360]) {
      await page.setViewportSize({ width, height });
      await search(page);
      await expect(result(page, 1)).toBeVisible();
      const first = (await result(page, 1).boundingBox())!;
      expect(first.height / first.width).toBeCloseTo(1.5, 1);
      await expect(result(page, 1).locator('img')).toHaveJSProperty('naturalWidth', 200);
      expect(await result(page, 1).boundingBox()).toEqual(first);
      expect(await view(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
      const panel = (await view(page).boundingBox())!;
      for (const control of await view(page).locator('button:visible, .cover-ways a:visible, input:visible').all()) {
        const b = (await control.boundingBox())!;
        expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(40);
        expect(b.x).toBeGreaterThanOrEqual(panel.x);
        expect(b.x + b.width).toBeLessThanOrEqual(panel.x + panel.width);
        expect(await control.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      }
      const inSight = () => view(page).evaluate((el) => el.scrollHeight - el.clientHeight);
      expect(await inSight()).toBeLessThanOrEqual(0); // Save too
      await result(page, 1).click();
      await expect(view(page).getByRole('alert')).toContainText("can't be saved from here");
      expect(await inSight()).toBeLessThanOrEqual(0);
    }
  });

  test('with the keyboard open, field and results can be reached', async ({ page }) => {
    await gotoDemo(page, { hash: '#/library' });
    await openLibrary(page);
    await openCovers(page);
    await search(page);
    await expect(result(page, 1)).toBeVisible();
    await page.setViewportSize({ width: 360, height: 340 });
    await view(page).getByRole('searchbox').focus();
    await expect(view(page).getByRole('searchbox')).toBeInViewport({ ratio: 1 });
    await result(page, 12).click();
    await expect.poll(async () => isBlue(await imageOf(preview(page)))).toBe(true);
    await view(page).getByRole('button', { name: 'Save' }).click();
    await expect(view(page)).toHaveCount(0);
  });
});

/** The module itself, through the dev server: both ways of decoding, in a real browser. */
test.describe('prepareCover', () => {
  type Kind = 'wide' | 'small' | 'dot' | 'clear' | 'turned' | 'svg' | 'text' | 'empty';
  async function prepare(page: Page, kind: Kind, viaImg: boolean) {
    return page.evaluate(
      async ([kind, viaImg]) => {
        if (viaImg) (window as { createImageBitmap?: unknown }).createImageBitmap = undefined;
        const draw = async (w: number, h: number, type: string, paint: (g: CanvasRenderingContext2D) => void): Promise<Blob> => {
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          paint(canvas.getContext('2d')!);
          return new Promise((r) => canvas.toBlob((b) => r(b!), type, 1));
        };
        const fill = (g: CanvasRenderingContext2D, c: string, x: number, y: number, w: number, h: number) => {
          g.fillStyle = c;
          g.fillRect(x, y, w, h);
        };
        let file: Blob;
        if (kind === 'wide') file = await draw(2400, 1200, 'image/png', (g) => fill(g, '#00f', 0, 0, 2400, 1200));
        else if (kind === 'small') file = await draw(300, 200, 'image/png', (g) => fill(g, '#00f', 0, 0, 300, 200));
        else if (kind === 'dot') file = await draw(1, 1, 'image/png', (g) => fill(g, '#00f', 0, 0, 1, 1));
        else if (kind === 'clear') file = await draw(100, 100, 'image/png', () => {});
        else if (kind === 'turned') {
          // Left half red, right half blue, and "turn a quarter clockwise": red ends on top.
          const plain = await draw(200, 100, 'image/jpeg', (g) => {
            fill(g, '#f00', 0, 0, 100, 100);
            fill(g, '#00f', 100, 0, 100, 100);
          });
          const exif = [0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];
          const b = new Uint8Array(await plain.arrayBuffer());
          file = new Blob([b.slice(0, 2), new Uint8Array(exif), b.slice(2)], { type: 'image/jpeg' });
        } else if (kind === 'svg')
          file = new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="blue"/></svg>'], { type: 'image/svg+xml' });
        else file = new Blob(kind === 'text' ? ['just some text'] : [], { type: 'image/jpeg' });

        const path = '/src/platform/web/coverImage.ts';
        const { prepareCover } = (await import(/* @vite-ignore */ path)) as {
          prepareCover(file: Blob): Promise<{ mime: string; data: Uint8Array<ArrayBuffer> }>;
        };
        try {
          const { mime, data } = await prepareCover(file);
          const bmp = await createImageBitmap2(new Blob([data], { type: mime }));
          const canvas = document.createElement('canvas');
          canvas.width = bmp.naturalWidth;
          canvas.height = bmp.naturalHeight;
          const g = canvas.getContext('2d')!;
          g.drawImage(bmp, 0, 0);
          const px = (y: number) => [...g.getImageData(canvas.width / 2, canvas.height * y, 1, 1).data].slice(0, 3).map((v) => Math.round(v / 255)).join('');
          return { mime, jpeg: data[0] === 0xff && data[1] === 0xd8, size: [canvas.width, canvas.height], top: px(0.25), bottom: px(0.75) };
        } catch {
          return 'threw';
        }
        async function createImageBitmap2(b: Blob): Promise<HTMLImageElement> {
          const img = new Image();
          img.src = URL.createObjectURL(b);
          await img.decode();
          return img;
        }
      },
      [kind, viaImg] as const,
    );
  }

  for (const viaImg of [false, true]) {
    test(viaImg ? 'through <img>' : 'through createImageBitmap', async ({ page }) => {
      await gotoDemo(page);
      const ok = { mime: 'image/jpeg', jpeg: true };
      expect(await prepare(page, 'wide', viaImg)).toEqual({ ...ok, size: [1000, 500], top: '001', bottom: '001' });
      expect(await prepare(page, 'small', viaImg)).toEqual({ ...ok, size: [300, 200], top: '001', bottom: '001' });
      expect(await prepare(page, 'clear', viaImg)).toEqual({ ...ok, size: [100, 100], top: '111', bottom: '111' });
      expect(await prepare(page, 'turned', viaImg)).toEqual({ ...ok, size: [100, 200], top: '100', bottom: '001' });
      expect(await prepare(page, 'svg', viaImg)).toEqual({ ...ok, size: [80, 40], top: '001', bottom: '001' });
      expect(await prepare(page, 'dot', viaImg)).toBe('threw');
      expect(await prepare(page, 'text', viaImg)).toBe('threw');
      expect(await prepare(page, 'empty', viaImg)).toBe('threw');
    });
  }
});
