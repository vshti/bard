/** The story so far: the earlier books of a series, told before the next one is begun. The demo's Gemini has read nothing. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo } from './helpers';

let errors: string[] = [];
test.beforeEach(({ page }) => {
  errors = [];
  page.on('console', (m) => m.type() === 'error' && !/404/.test(m.text()) && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
});
test.afterEach(() => expect(errors).toEqual([]));

async function start(page: Page, hasKey = true): Promise<void> {
  await gotoDemo(page, { scenario: 'sequel', hash: '#/settings' });
  if (!hasKey) return;
  await page.getByLabel('Your Gemini key').fill('a-made-up-key-123');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Your Gemini key is on this device')).toBeVisible();
}
const go = (page: Page, hash: string) => page.evaluate((h) => (location.hash = h), hash);
const asked = (page: Page): Promise<number> => page.evaluate(() => (globalThis as unknown as { __demo: { ai: { asked: Array<{ isNotes: boolean }> } } }).__demo.ai.asked.filter((a) => !a.isNotes).length);

test('on the page of the next book: the last one is told, the one before it when it is opened', async ({ page }) => {
  await start(page);
  await go(page, '#/book/demo-harbour-3');
  await page.getByRole('button', { name: 'The story so far' }).click();
  const sheet = page.getByRole('dialog', { name: 'The story so far' });
  await expect(sheet).toContainText('how the book ended');
  await expect(sheet).toContainText('In The Harbour Books, before');
  await expect(sheet.getByRole('button', { name: /The Night Boats/ })).toHaveAttribute('aria-expanded', 'true');
  expect(await asked(page)).toBe(1);
  await sheet.getByLabel('Your question').fill('Who is Marit?');
  await sheet.getByLabel('Your question').press('Enter');
  await expect(sheet).toContainText('This would be the answer to “Who is Marit?”');
  await sheet.getByRole('button', { name: /Harbour Lights/ }).click();
  await expect(sheet).toContainText('how the book ended');
  expect(await asked(page)).toBe(3);
  await page.screenshot({ path: `test-results/story-${test.info().project.name}.png` });

  await sheet.getByRole('button', { name: /^Read / }).click();
  await expect(page.locator('.reader')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('at the first page, and no longer once the book is begun', async ({ page }) => {
  await start(page);
  await go(page, '#/read/demo-harbour-3');
  const bar = page.getByRole('group', { name: 'Before you begin' });
  await expect(bar).toBeVisible();
  await bar.getByRole('button', { name: 'The story so far' }).click();
  const sheet = page.getByRole('dialog', { name: 'The story so far' });
  await expect(sheet).toContainText('how the book ended');
  await expect(sheet.getByRole('button', { name: /^Read / })).toHaveCount(0);
  await page.goBack();
  await expect(sheet).toHaveCount(0);
  await expect(page.locator('.reader')).toBeVisible();
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(350);
  }
  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);
  await go(page, '#/book/demo-harbour-3');
  await expect(page.getByRole('button', { name: 'Finished' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'The story so far' })).toHaveCount(0);
});

test('nothing is offered without a key, for the first book, or when it is over', async ({ page }) => {
  await start(page, false);
  await go(page, '#/book/demo-harbour-3');
  await expect(page.getByRole('button', { name: 'Finished' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'The story so far' })).toHaveCount(0);
  await start(page);
  for (const id of ['demo-harbour-1', 'demo-harbour-2']) {
    await go(page, `#/book/${id}`);
    await expect(page.getByRole('button', { name: 'Finished' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'The story so far' })).toHaveCount(0);
  }
});
