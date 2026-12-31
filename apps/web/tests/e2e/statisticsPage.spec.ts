/** Plan 9: the Statistics page. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo } from './helpers';

const page_ = (page: Page) => page.locator('.stats-screen');
async function open(page: Page): Promise<void> {
  await gotoDemo(page, { scenario: 'statistics' });
  await page.getByRole('link', { name: 'Statistics' }).filter({ visible: true }).click();
  await expect(page_(page).locator('.stats-total')).toBeVisible();
}
const total = (page: Page) => page_(page).locator('.stats-total').innerText();
async function shot(page: Page, name: string): Promise<void> {
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: 1900 });
  await page.screenshot({ path: `test-results/stats-page-${name}.png` });
  await page.setViewportSize(size);
}
const span = (page: Page, name: string) => page_(page).getByRole('group', { name: 'Time span' }).getByRole('button', { name, exact: true });

test('a week: its bars, and one day alone with the times of day', async ({ page }, { project }) => {
  await open(page);
  await expect(page).toHaveURL(/#\/statistics$/);
  const s = page_(page);
  await expect(s.locator('.stats-when')).toContainText('Last 7 days');
  await expect(s.locator('.stats-bars button')).toHaveCount(7);
  await expect(s.getByRole('button', { name: 'Later' })).toBeDisabled();
  await shot(page, `week-${project.name}`);
  const whole = await total(page);
  await s.locator('.stats-bars button').nth(5).click();
  expect(await total(page)).not.toBe(whole);
  await expect(s.getByRole('heading', { name: 'That day' })).toBeVisible();
  await expect(s.locator('.stat-days li').first()).toContainText(/\d+:\d\d .*to \d+:\d\d [AP]M/);
  await shot(page, `day-${project.name}`);
  await s.getByRole('button', { name: 'Show all', exact: true }).click();
  expect(await total(page)).toBe(whole);
  await s.getByRole('button', { name: 'Earlier' }).click();
  await expect(s.locator('.stats-when')).toContainText(' to ');
  await s.getByRole('button', { name: 'Later' }).click();
  await expect(s.locator('.stats-when')).toContainText('Last 7 days');
});

test('a month as a calendar, a year and all of it, with what was finished', async ({ page }, { project }) => {
  await open(page);
  const s = page_(page);
  await span(page, 'Month').click();
  await s.getByRole('button', { name: 'Earlier' }).click();
  await s.locator('.stats-month button:enabled').first().click();
  await expect(s.getByRole('heading', { name: 'That day' })).toBeVisible();
  await s.getByRole('button', { name: 'Show all', exact: true }).click();
  await shot(page, `month-${project.name}`);
  await span(page, 'Year').click();
  await expect(s.locator('.stats-bars button')).toHaveCount(12);
  await span(page, 'All').click();
  await expect(s.locator('.stats-when')).toContainText(/^\s*Since /);
  await expect(s.locator('.stats-finished li').first()).toBeVisible();
  await shot(page, `all-${project.name}`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test('a book leads to its own statistics, and closing leads back', async ({ page }) => {
  await open(page);
  await page_(page).locator('.stats-books').getByRole('button', { name: 'Tidewater' }).click();
  await expect(page).toHaveURL(/#\/book\/demo-tidewater\/reading$/);
  const sheet = page.locator('.book-screen');
  await expect(sheet.getByRole('heading', { name: 'Tidewater' })).toBeVisible();
  await page.goBack();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(/#\/statistics$/);
});

test('hidden books count without their names', async ({ page }) => {
  await open(page);
  await page.evaluate(async () => {
    const path = '/src/ui/stores/app.ts';
    (await import(/* @vite-ignore */ path)).hiddenBooks.set(new Set(['demo-tidewater', 'demo-salt']));
  });
  const s = page_(page);
  await expect(s.locator('.stats-books')).toContainText('Hidden books');
  await span(page, 'All').click();
  await expect(s.locator('.stats-finished li').first()).toBeVisible();
  await span(page, 'Month').click();
  await expect(s).not.toContainText(/Tidewater|Salt and Starlight/);
  expect(await s.locator('.stats-month').innerHTML()).not.toMatch(/Tidewater|Salt and Starlight/);
});

test('how it counts, and its settings', async ({ page }) => {
  await open(page);
  const s = page_(page);
  await s.getByRole('button', { name: 'How Bard counts' }).click();
  await expect(page.getByRole('dialog', { name: 'How Bard counts' })).toContainText('Late nights');
  await page.keyboard.press('Escape');
  await expect(s).toContainText('days in a row');
  await s.getByRole('button', { name: 'Statistics settings' }).click();
  const sheet = page.getByRole('dialog', { name: 'Statistics settings' });
  await sheet.getByLabel('Days in a row').uncheck();
  await expect(s).not.toContainText('days in a row');
  await sheet.getByLabel('Count my reading and listening').uncheck();
  await expect(s).toContainText('Bard isn’t counting now');
  page.once('dialog', (d) => void d.accept());
  await sheet.getByRole('button', { name: 'Delete all statistics' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(s).toContainText('Nothing counted yet');
});

test('on an e-ink screen', async ({ page }, { project }) => {
  test.skip(project.name !== 'phone');
  await page.addInitScript(() => localStorage.setItem('bard-e-ink', 'true'));
  await page.setViewportSize({ width: 632, height: 840 });
  await open(page);
  await shot(page, 'e-ink-week');
  await span(page, 'Month').click();
  await shot(page, 'e-ink-month');
});
