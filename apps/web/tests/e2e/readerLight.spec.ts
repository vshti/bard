/** The button at the foot of a book: the light and the dark of the chosen theme, at one tap. */
import { expect, test } from '@playwright/test';
import { gotoDemo } from './helpers';
import { openEbook, showBars } from './readerHelpers';

test('it keeps the theme, and the next opening has it too', async ({ page }) => {
  await gotoDemo(page);
  await openEbook(page, 'The Paper Compass');
  await showBars(page);
  const ground = () => page.locator('.reader').evaluate((el) => getComputedStyle(el).backgroundColor);
  await page.getByRole('button', { name: 'How the page looks' }).click();
  await page.getByRole('tab', { name: 'Colours' }).click();
  await page.getByRole('button', { name: 'Sepia' }).or(page.getByRole('radio', { name: 'Sepia' })).first().click();
  const dark = await ground();
  await page.keyboard.press('Escape');
  await expect(page.locator('.sheet')).toHaveCount(0);
  await page.getByRole('button', { name: 'Light page' }).click();
  await expect(page.locator('.reader')).toHaveClass(/light/);
  const light = await ground();
  expect(light).not.toBe(dark);
  expect(light).not.toBe('rgb(255, 255, 255)');
  await page.getByRole('button', { name: 'Close book' }).click();
  await openEbook(page, 'The Paper Compass');
  await expect.poll(ground).toBe(light);
  await showBars(page);
  await page.getByRole('button', { name: 'Dark page' }).click();
  expect(await ground()).toBe(dark);
});
