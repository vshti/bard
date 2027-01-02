/** The opening and the credits of a series, said in one book and left out in all of them. */
import { expect, test, type Page } from '@playwright/test';
import { begin, gotoDemo, hush, playerSettled, wakePhone } from './helpers';

/** To so long after the start of the book, or before its end; gives where it is. */
const goTo = (page: Page, ms: number | null = null): Promise<number> => page.evaluate(async (ms) => {
  const path = '/src/ui/stores/app.ts';
  const { controllerState, getAppContext } = (await import(/* @vite-ignore */ path)) as typeof import('../../src/ui/stores/app');
  let [at, total] = [0, 0];
  const read = (): void => controllerState.subscribe((s) => ([at, total] = [s?.bookMs ?? 0, s?.totalMs ?? 0]))();
  read();
  if (ms !== null) await getAppContext()!.controller.seekBook(ms < 0 ? total + ms : ms);
  read();
  return at;
}, ms);

test('said in the first book, the second begins after its opening and ends at its credits', async ({ page }, info) => {
  await gotoDemo(page);
  await page.evaluate(() => (location.hash = '#/library'));
  await page.getByRole('button', { name: 'Open series The Ember Trilogy' }).click();
  await begin(page, page.getByRole('button', { name: /^Book 1, Book 1 - Kindling/ }));
  await playerSettled(page, 'open');
  await hush(page);
  await wakePhone(page);
  await goTo(page, 40_000);
  await page.getByRole('button', { name: 'Book menu' }).click();
  await page.getByRole('button', { name: 'Skip opening and credits' }).click();
  const opening = page.getByRole('region', { name: 'Opening' });
  const credits = page.getByRole('region', { name: 'Credits' });
  await expect(opening).toContainText('Plays');
  await opening.getByRole('button', { name: 'The story starts here' }).click();
  await expect(opening).toContainText('Skips 0:40');
  await opening.getByRole('button', { name: '5 seconds less' }).click();
  await expect(opening).toContainText('Skips 0:35');
  await expect(page.getByText('For all audiobooks in The Ember Trilogy')).toBeVisible();
  await goTo(page, -30_000);
  await credits.getByRole('button', { name: 'The credits start here' }).click();
  await expect(credits).toContainText('Skips 0:30');
  await page.screenshot({ path: info.outputPath('panel.png') });
  await page.keyboard.press('Escape');

  await goTo(page, -33_000);
  await page.locator('.player .ctl-play').dispatchEvent('click');
  const bar = page.getByRole('dialog', { name: 'You finished Book 1 - Kindling' });
  await expect(bar).toBeVisible({ timeout: 15_000 });
  await bar.getByRole('button', { name: 'Play' }).click();
  await expect(page.locator('.player-title')).toContainText('Book 2 - Flame');
  await expect(page.locator('.player .ctl-play')).toHaveAttribute('aria-label', 'Pause');
  await expect.poll(() => goTo(page)).toBeGreaterThan(35_000);
  expect(await goTo(page)).toBeLessThan(45_000);
});
