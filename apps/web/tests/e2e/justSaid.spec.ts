/** Plan 6.3, "What did they just say?": the last sentences of a narrated ebook, in the player. */
import { expect, test } from '@playwright/test';
import { gotoDemo, openBook, playerSettled, wakePhone } from './helpers';
import { openEbook, showBars } from './readerHelpers';

test('shows what was spoken up to now, goes along, and says a sentence again', async ({ page }) => {
  await gotoDemo(page);
  await openEbook(page, 'Tidewater');
  await showBars(page);
  await page.locator('.reader-head .read-listen').getByRole('button', { name: 'Listen' }).click();
  await playerSettled(page, 'open');
  await page.evaluate(async () => {
    const path = '/src/ui/stores/app.ts';
    const { getAppContext } = (await import(/* @vite-ignore */ path)) as typeof import('../../src/ui/stores/app');
    await getAppContext()!.controller.seekBook(30_000);
  });
  await wakePhone(page);
  await page.getByRole('button', { name: 'What did they just say?' }).click();
  const said = page.locator('.just-said .said');
  await expect(said.first()).toBeVisible();
  const now = page.locator('.just-said [aria-current="true"]');
  await expect(now).toHaveCount(1);
  expect((await now.innerText()).length).toBeGreaterThan(3);
  const count = await said.count();
  expect(count).toBeGreaterThan(2);
  const box = (await page.locator('.just-said').boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);

  // It plays on, and the list with it.
  await page.evaluate(async () => {
    const path = '/src/ui/stores/app.ts';
    const { getAppContext } = (await import(/* @vite-ignore */ path)) as typeof import('../../src/ui/stores/app');
    await getAppContext()!.controller.togglePlay();
  });
  await expect.poll(() => said.count(), { timeout: 15_000 }).toBeGreaterThan(count);
  const first = await said.first().innerText();
  await said.first().click();
  await expect(now).toHaveText(first);
  await page.getByRole('button', { name: 'Earlier' }).click();
  await expect(said.first()).not.toHaveText(first);
  await expect(said.first()).toBeInViewport();
  // The voice goes on, and leaves the listener there.
  const older = await said.first().innerText();
  const last = await now.innerText();
  await expect(now).not.toHaveText(last, { timeout: 15_000 });
  await expect(said.first()).toHaveText(older);
  await expect(said.first()).toBeInViewport();
});

test('a book of sound alone has no such button', async ({ page }) => {
  await gotoDemo(page);
  await openBook(page, 'The Lantern Road');
  await wakePhone(page);
  await expect(page.getByRole('button', { name: 'What did they just say?' })).toHaveCount(0);
});
