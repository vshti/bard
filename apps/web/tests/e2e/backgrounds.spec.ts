/** The user's own pictures behind the book on Home. */
import { expect, test, type Page } from '@playwright/test';
import { contrast, gotoDemo } from './helpers';

const isPhone = () => test.info().project.name === 'phone';
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Edit book' });
const behind = (page: Page) => page.locator('.hero-picture');

async function openSheet(page: Page): Promise<void> {
  await page.getByRole('region', { name: /^Continue/ }).getByRole('button', { name: 'Details' }).click();
  await page.locator('.book-more').click();
  await page.getByRole('button', { name: 'Edit book' }).click();
  await expect(sheet(page).getByLabel('Title', { exact: true })).toBeVisible();
}

async function add(page: Page, button: string, width: number, height: number, colour: string): Promise<void> {
  const b64 = await page.evaluate(
    ([w, h, c]) => {
      const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
      const g = canvas.getContext('2d')!;
      g.fillStyle = c;
      g.fillRect(0, 0, w, h);
      return canvas.toDataURL('image/png').split(',')[1]!;
    },
    [width, height, colour] as const,
  );
  const chooser = page.waitForEvent('filechooser');
  await sheet(page).getByRole('button', { name: button }).click();
  await (await chooser).setFiles({ name: 'p.png', mimeType: 'image/png', buffer: Buffer.from(b64, 'base64') });
}

async function save(page: Page): Promise<void> {
  await sheet(page).getByRole('button', { name: 'Save' }).click();
  await expect(sheet(page)).toHaveCount(0);
  await page.goBack(); // from the page of the book
  await expect(page.locator('.hero')).toBeVisible();
}

/** The size of the picture that shows. */
const shown = (page: Page) =>
  behind(page).evaluate(async (el) => {
    const img = new Image();
    img.src = /url\("(.+?)"\)/.exec(getComputedStyle(el).backgroundImage)![1]!;
    await img.decode();
    return [img.naturalWidth, img.naturalHeight];
  });

test('one for each shape of window, one alone for both, and without any the colours of the cover', async ({ page }) => {
  await gotoDemo(page);
  await expect(page.locator('.hero-glow:not(.hero-picture)')).toBeVisible();
  await openSheet(page);
  await expect(sheet(page).getByRole('button', { name: /^Remove .* background/ })).toHaveCount(0);
  await add(page, 'Add computer background', 3000, 1000, '#335577');
  await expect(sheet(page).getByRole('img', { name: 'Computer background' })).toBeVisible();
  await expect(page.locator('.book-picture')).toHaveCount(0); // not before Save
  await sheet(page).getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.book-picture')).toHaveCount(1); // the page of the book has it too
  await page.goBack();
  await expect(behind(page)).toHaveCount(1);
  expect(await shown(page)).toEqual([2560, 853]);

  await openSheet(page);
  await add(page, 'Add phone background', 1080, 1600, '#553322');
  await save(page);
  const [wide, tall] = [[2560, 853], [1080, 1600]];
  await expect.poll(() => shown(page)).toEqual(isPhone() ? tall : wide);
  await page.setViewportSize(isPhone() ? { width: 1280, height: 800 } : { width: 390, height: 844 });
  await expect.poll(() => shown(page)).toEqual(isPhone() ? wide : tall);

  await openSheet(page);
  await expect(sheet(page).getByRole('img', { name: 'Phone background' })).toBeVisible();
  await sheet(page).getByRole('button', { name: 'Remove phone background' }).click();
  await sheet(page).getByRole('button', { name: 'Remove computer background' }).click();
  await save(page);
  await expect(behind(page)).toHaveCount(0);
  await expect(page.locator('.hero-glow')).toBeVisible();
});

test('the title can be read on a white picture, and nothing sticks out of the page', async ({ page }) => {
  await gotoDemo(page);
  await openSheet(page);
  await add(page, isPhone() ? 'Add phone background' : 'Add computer background', 1600, 1600, '#ffffff');
  await save(page);
  await expect(behind(page)).toHaveCount(1);
  for (const width of [page.viewportSize()!.width, ...(isPhone() ? [] : [2200])]) {
    await page.setViewportSize({ width, height: 900 });
    const boxes = await page.locator('.hero-title, .hero-label, .hero-sub, .home-top .shelf h2').evaluateAll((all) => all.map((el) => el.getBoundingClientRect().toJSON() as DOMRect));
    await page.addStyleTag({ content: '.hero-text > *, .home-top > .shelf { visibility: hidden !important }' });
    const png = (await page.screenshot({ scale: 'css' })).toString('base64');
    const pixels = await page.evaluate(
      async ([src, at]) => {
        const img = new Image();
        img.src = `data:image/png;base64,${src}`;
        await img.decode();
        const g = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height }).getContext('2d')!;
        g.drawImage(img, 0, 0);
        return at.map(([x, y]) => [...g.getImageData(x!, y!, 1, 1).data].slice(0, 3));
      },
      [png, boxes.flatMap((b) => [[b.left + 1, b.top + 1], [b.right - 1, b.bottom - 1]])] as const,
    );
    for (const rgb of pixels) expect(contrast([244, 242, 246], rgb as [number, number, number])).toBeGreaterThan(4.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  }
});

test('an e-ink screen has none', async ({ page }) => {
  await gotoDemo(page);
  await openSheet(page);
  await add(page, 'Add computer background', 1600, 600, '#335577');
  await save(page);
  await expect(behind(page)).toHaveCount(1);
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.getByText('E-ink screen').first().click();
  await page.evaluate(() => (location.hash = '#/'));
  await expect(page.locator('.hero')).toBeVisible();
  await expect(behind(page)).toHaveCount(0);
});
