/** Plan 1.4 Task 2: the 64 px icon rail, and its touch version with names. */
import { expect, test, type Locator, type Page } from '@playwright/test';
import { gotoDemo, openBook } from './helpers';

const NAMES = ['Home', 'Library', 'Series', 'Statistics', 'Downloads', 'Finished', 'Settings'];
const opacity = (l: Locator) => l.evaluate((el) => getComputedStyle(el).opacity);
const link = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true });

test.beforeEach(({}, info) => test.skip(info.project.name !== 'desktop', 'the rail is desktop-only'));

test('the rail is 64 px wide and the books start right beside it', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  expect(await page.locator('.sidebar').boundingBox()).toEqual({ x: 0, y: 0, width: 64, height: 800 });
  expect((await page.locator('.tile .cover').first().boundingBox())!.x).toBeLessThanOrEqual(110);
  await openBook(page, 'The Lantern Road');
  expect((await page.locator('.sidebar').boundingBox())!.width).toBe(64);
  await expect(page.locator('.sidebar')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
});

test('every link keeps its name, and Settings sits at the bottom', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  for (const name of NAMES) await expect(link(page, name)).toBeVisible();
  const links = page.locator('.sidebar a');
  expect(await links.count()).toBe(NAMES.length);
  await expect(links.last()).toHaveAttribute('href', '#/settings');
  const last = (await links.last().boundingBox())!;
  expect(last.y + last.height).toBeGreaterThan(800 - 80);
  expect(last.y + last.height).toBeLessThanOrEqual(800);
});

test('the active icon is gold, without a pill', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  await expect(link(page, 'Library')).toHaveCSS('color', 'rgb(240, 214, 142)');
  await expect(link(page, 'Library')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
});

test('a name floats beside its icon on hover and on keyboard focus', async ({ page }) => {
  await gotoDemo(page, { hash: '#/library' });
  const label = link(page, 'Series').locator('.nav-label');
  expect(await opacity(label)).toBe('0');
  await link(page, 'Series').hover();
  await expect.poll(() => opacity(label)).toBe('1');
  const box = (await label.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(48);
  // Drawn over the page, not clipped by the rail or covered by the books.
  const onTop = await label.evaluate((el, [x, y]) => {
    (el as HTMLElement).style.pointerEvents = 'auto';
    const hit = el.contains(document.elementFromPoint(x!, y!));
    (el as HTMLElement).style.pointerEvents = '';
    return hit;
  }, [box.x + box.width - 4, box.y + box.height / 2]);
  expect(onTop).toBe(true);
  await page.mouse.move(700, 600);
  await expect.poll(() => opacity(label)).toBe('0');
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press('Tab');
    if (await page.evaluate(() => document.activeElement?.getAttribute('href') === '#/series')) break;
  }
  await expect(link(page, 'Series')).toBeFocused();
  await expect.poll(() => opacity(label)).toBe('1');
});

test('the library uses the space on a wide window', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await gotoDemo(page, { hash: '#/library' });
  expect((await page.locator('.grid').first().boundingBox())!.width).toBeGreaterThan(1100);
  await page.setViewportSize({ width: 2560, height: 1240 });
  expect((await page.locator('.grid').first().boundingBox())!.width).toBeGreaterThan(2400);
});

test('on a very wide window the first shelf stands beside the book to go on with, and Settings has three columns', async ({ page }) => {
  await gotoDemo(page);
  const [hero, first, second] = [page.locator('.hero'), page.locator('.shelf').nth(0), page.locator('.shelf').nth(1)];
  const box = async (l: typeof hero) => (await l.boundingBox())!;
  await expect(second).toBeVisible();
  expect((await box(first)).y).toBeGreaterThan((await box(hero)).y + (await box(hero)).height - 1);
  await page.setViewportSize({ width: 2560, height: 1240 });
  expect((await box(first)).x).toBeGreaterThan((await box(hero)).x + (await box(hero)).width);
  expect((await box(second)).y).toBeGreaterThan((await box(first)).y + (await box(first)).height);
  expect((await box(second)).width).toBeGreaterThan(2400);
  await page.evaluate(() => (location.hash = '#/settings'));
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
  const lefts = await page.locator('.settings-screen > .card').evaluateAll((all) => all.map((c) => c.getBoundingClientRect().left));
  expect(new Set(lefts).size).toBe(3);
});

test('the player bar floats beside the rail', async ({ page }) => {
  await gotoDemo(page);
  await openBook(page, 'The Lantern Road');
  await page.evaluate(() => (location.hash = '#/library'));
  const bar = page.getByRole('region', { name: 'Player bar' });
  await expect(bar).toBeVisible();
  expect((await bar.boundingBox())!.x).toBe(76);
});

test('on a touch screen this wide the names are always there (iPad sideways)', async ({ browser, baseURL }) => {
  const ctx = await browser.newContext({ baseURL, viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  await gotoDemo(page, { hash: '#/library' });
  const rail = (await page.locator('.sidebar').boundingBox())!;
  expect(rail.width).toBe(76);
  for (const name of NAMES) {
    const box = (await link(page, name).boundingBox())!;
    expect(box.height, name).toBeGreaterThanOrEqual(44);
    const label = link(page, name).locator('.nav-label');
    expect(await opacity(label), name).toBe('1');
    const text = (await label.boundingBox())!;
    expect(text.x, name).toBeGreaterThanOrEqual(0);
    expect(text.x + text.width, name).toBeLessThanOrEqual(76);
    expect(await label.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), name).toBe(true);
  }
  const settings = (await link(page, 'Settings').boundingBox())!;
  expect(settings.y + settings.height).toBeLessThanOrEqual(768);
  await ctx.close();
});
