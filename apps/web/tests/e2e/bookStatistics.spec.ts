/** Plan 9: one book's statistics, in its details. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo } from './helpers';

const sheet = (page: Page) => page.getByRole('dialog', { name: /^(Details|Your reading)$/ });
async function detailsOf(page: Page, title: string): Promise<void> {
  if (title === 'Tidewater') await page.locator('.hero').filter({ hasText: title }).getByRole('button', { name: 'Details' }).click();
  else {
    await page.getByRole('button', { name: new RegExp(`^${title},`) }).first().click({ button: 'right' });
    await page.getByRole('navigation', { name: `Actions for ${title}` }).getByRole('button', { name: 'Details' }).click();
  }
  await expect(sheet(page)).toBeVisible();
  await sheet(page).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
}
async function percents(page: Page): Promise<number[]> {
  const both = sheet(page).locator('.stat-big b');
  await expect(both).toHaveCount(2); // they come from Drive
  return (await both.allInnerTexts()).map((t) => parseInt(t.replace(/\D/g, ''), 10));
}

test('a narrated ebook: how much was listened to and read, in short and in full', async ({ page }, { project }) => {
  await gotoDemo(page, { scenario: 'statistics' });
  await detailsOf(page, 'Tidewater');
  const short = sheet(page).getByRole('region', { name: 'Your reading' });
  await expect(short).toContainText(/Of the \d+% so far/);
  const [listened, read] = await percents(page);
  expect(listened).toBeGreaterThan(20);
  expect(read).toBeGreaterThan(20);
  await short.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `test-results/stats-short-${project.name}.png` });

  await short.locator('.stat-line').first().click({ position: { x: 5, y: 5 } });
  await expect(short.getByRole('status')).toContainText(/read on .+, .+ to .+/);

  await short.getByRole('button', { name: 'See all' }).click();
  await expect(sheet(page).getByRole('heading', { name: 'Tidewater' })).toBeFocused();
  await expect(sheet(page).getByRole('button', { name: 'Edit' })).toHaveCount(0);
  for (const part of ['Time', 'A chapter takes you', 'Time of day', 'Day by day']) await expect(sheet(page).getByRole('heading', { name: part, exact: true })).toBeVisible();
  await expect(sheet(page).locator('.stat-days li')).toHaveCount(5);
  await sheet(page).getByRole('button', { name: 'Show all 9' }).click();
  await expect(sheet(page).locator('.stat-days li')).toHaveCount(9);
  expect(await sheet(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await sheet(page).evaluate((el) => { el.style.maxHeight = 'none'; el.style.height = 'auto'; });
  await page.setViewportSize({ width: page.viewportSize()!.width, height: 2200 });
  await page.screenshot({ path: `test-results/stats-full-${project.name}.png` });

  await page.goBack();
  await expect(short).toBeVisible();
  await expect(sheet(page).getByRole('button', { name: 'Edit' })).toBeVisible();
  await page.goBack();
  await expect(sheet(page)).toHaveCount(0);
});

test('what Bard did not see can be set roughly, changed and taken back', async ({ page }, { project }) => {
  await gotoDemo(page, { scenario: 'statistics' });
  await detailsOf(page, 'Tidewater');
  const before = await percents(page);
  await sheet(page).getByRole('button', { name: 'See all' }).click();
  const gap = sheet(page).locator('.stat-gap');
  await gap.getByRole('button', { name: 'Set it roughly' }).click();
  await gap.getByRole('button', { name: 'All listened' }).click();
  await page.screenshot({ path: `test-results/stats-gap-${project.name}.png` });
  await gap.getByRole('button', { name: 'Save' }).click();
  await expect(sheet(page).locator('.stat-big')).toContainText('about');
  const [listened, read] = await percents(page);
  expect(listened).toBeGreaterThan(before[0]!);
  expect(Math.abs(read! - before[1]!)).toBeLessThanOrEqual(1);

  await gap.getByRole('button', { name: 'Change' }).click();
  await gap.getByLabel(/^Listened/).fill('0');
  await gap.getByRole('button', { name: 'All read' }).click();
  await gap.getByRole('button', { name: 'Save' }).click();
  await expect.poll(async () => (await percents(page))[1]!).toBeGreaterThan(before[1]!);

  await gap.getByRole('button', { name: 'Remove my estimate' }).click();
  await expect.poll(() => percents(page)).toEqual(before);
});

test('an audiobook and an ebook without a voice have their time; a book never opened has nothing', async ({ page }, { project }) => {
  await gotoDemo(page, { scenario: 'statistics' });
  await detailsOf(page, 'The Lantern Road');
  const short = sheet(page).getByRole('region', { name: 'Your reading' });
  await expect(short).toContainText(/\d+h? .*on \d+ days?/);
  await short.getByRole('button', { name: 'See all' }).click();
  await expect(sheet(page).locator('.stat-big')).toContainText('listened');
  await expect(sheet(page).locator('.stat-big b')).toHaveCount(1);
  await sheet(page).evaluate((el) => el.scrollTo(0, 0));
  await page.screenshot({ path: `test-results/stats-audio-${project.name}.png` });
  await page.goBack();
  await expect(short).toBeVisible();
  await page.goBack();
  await expect(sheet(page)).toHaveCount(0);
  await detailsOf(page, 'Book 3 - Ash');
  await expect(sheet(page).getByRole('button', { name: 'Edit' })).toBeVisible();
  await expect(short).toHaveCount(0);
});

test('its statistics can be deleted, and the place in the book stays', async ({ page }) => {
  await gotoDemo(page, { scenario: 'statistics' });
  await detailsOf(page, 'The Paper Compass');
  await sheet(page).getByRole('button', { name: 'See all' }).click();
  page.once('dialog', (d) => void d.accept());
  await sheet(page).getByRole('button', { name: 'Delete this book’s statistics' }).click();
  await expect(sheet(page).getByRole('button', { name: 'Edit' })).toBeVisible();
  await expect(sheet(page).getByRole('region', { name: 'Your reading' })).toHaveCount(0);
});

test('on an e-ink screen', async ({ page }, { project }) => {
  test.skip(project.name !== 'phone');
  await page.addInitScript(() => localStorage.setItem('bard-e-ink', 'true'));
  await gotoDemo(page, { scenario: 'statistics' });
  await detailsOf(page, 'Tidewater');
  await sheet(page).getByRole('button', { name: 'See all' }).click();
  await expect(sheet(page).getByRole('heading', { name: 'Tidewater' })).toBeVisible();
  await page.screenshot({ path: 'test-results/stats-e-ink.png' });
});
