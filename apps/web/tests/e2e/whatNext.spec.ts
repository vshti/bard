/** "What next?": time and mood in, one of the listener's own books out. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo, playerSettled } from './helpers';

const giveMoods = (page: Page, moods: Record<string, string[]>) =>
  page.evaluate(async (moods) => {
    const path = '/src/ui/stores/app.ts';
    const app = (await import(/* @vite-ignore */ path)) as typeof import('../../src/ui/stores/app');
    for (const [id, list] of Object.entries(moods)) await app.getAppContext()!.services.saveBookEdit(id, { moods: { value: list } });
  }, moods);

test('from Home: a mood leads to the books that have it, which stay chosen after a look at one', async ({ page }) => {
  await gotoDemo(page, { scenario: 'statistics' });
  await page.getByRole('link', { name: 'What next?' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'What next?' })).toBeVisible();
  await giveMoods(page, { 'demo-frost': ['dark', 'tense'], 'demo-ember-1': ['hopeful', 'dark'], 'demo-paper-compass': ['funny'] });
  const title = page.locator('.wn-first h2');
  const mood = page.getByRole('group', { name: 'What are you in the mood for?' });
  await mood.getByRole('button', { name: 'Tense' }).click();
  await expect(title).toHaveText('Book 1 - Frost');
  await expect(page.locator('.wn-reason')).toHaveText('Tense');
  await expect(page.locator('.wn-others')).toHaveCount(0);
  await mood.getByRole('button', { name: 'Hopeful' }).click();
  await expect(page.locator('.wn-others li')).toHaveCount(1);
  await title.getByRole('link').click();
  await expect(page.locator('.book-title')).toBeVisible();
  await page.goBack();
  await expect(mood.getByRole('button', { name: 'Tense' })).toHaveAttribute('aria-pressed', 'true');
  const width = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(width[0]).toBeLessThanOrEqual(width[1]!);
  await page.getByRole('button', { name: 'Play' }).first().click();
  await playerSettled(page, 'open');
});

test('Something else goes on to other books, and comes round again', async ({ page }) => {
  await gotoDemo(page, { hash: '#/what-next' });
  const title = page.locator('.wn-first h2');
  await expect(title).toBeVisible();
  const first = await title.textContent();
  const more = page.getByRole('button', { name: 'Something else' });
  await more.click();
  await expect(title).not.toHaveText(first!);
  for (let i = 0; i < 8 && (await title.textContent()) !== first; i++) await more.click();
  await expect(title).toHaveText(first!);
});
