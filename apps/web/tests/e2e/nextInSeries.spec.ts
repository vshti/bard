/** The next book of the series, offered as one ends: in the player, and on an ebook's last page. */
import { expect, test } from '@playwright/test';
import { begin, gotoDemo, playerSettled } from './helpers';
import { closeSide, openEbook, showBars } from './readerHelpers';

test('a book plays to its end, and the next one of the series plays with one tap', async ({ page }) => {
  await gotoDemo(page);
  await page.evaluate(() => (location.hash = '#/library'));
  await page.getByRole('button', { name: 'Open series The Ember Trilogy' }).click();
  await begin(page, page.getByRole('button', { name: /^Book 1, Book 1 - Kindling/ }));
  await playerSettled(page, 'open');
  await page.evaluate(async () => {
    const path = '/src/ui/stores/app.ts';
    const { controllerState, getAppContext } = (await import(/* @vite-ignore */ path)) as typeof import('../../src/ui/stores/app');
    const { controller } = getAppContext()!;
    let book = 0;
    controllerState.subscribe((s) => (book = s?.totalMs ?? 0))();
    await controller.seekBook(book - 1_000);
  });
  const bar = page.getByRole('dialog', { name: 'You finished Book 1 - Kindling' });
  await expect(bar).toContainText('Next in The Ember Trilogy');
  await expect(bar).toContainText('Book 2 - Flame');
  const box = (await bar.getByRole('button', { name: 'Play' }).boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  await bar.getByRole('button', { name: 'Play' }).click();
  await expect(page.locator('.player-title')).toContainText('Book 2 - Flame');
  await expect(page.locator('.player .ctl-play')).toHaveAttribute('aria-label', 'Pause');
  await expect(bar).toHaveCount(0);
});

test('the last page of an ebook offers the next one, which opens for reading', async ({ page }) => {
  await gotoDemo(page);
  await openEbook(page, 'The Paper Compass');
  // The demo's ebooks are in no series: these two are, for this test. Bard shows its own
  // library again when more of it is known, so this is said before each look.
  const makeSeries = () => page.evaluate(async () => {
    const path = '/src/ui/stores/app.ts';
    const { library } = (await import(/* @vite-ignore */ path)) as typeof import('../../src/ui/stores/app');
    library.update((l) => {
      const idOf = (title: string) => Object.values(l.books).find((b) => b.title === title)!.id;
      const ids = [idOf('The Paper Compass'), idOf('Tidewater')];
      const books = { ...l.books };
      ids.forEach((id, i) => (books[id] = { ...books[id]!, seriesId: 'tides', seriesIndex: i + 1 }));
      return { ...l, books, series: { ...l.series, tides: { id: 'tides', title: 'The Tides', bookIds: ids, seriesIds: [] } as never } };
    });
  });
  const bar = page.locator('.reader-bar', { hasText: 'You finished The Paper Compass' });
  const end = page.getByRole('dialog', { name: 'You finished The Paper Compass' });
  await showBars(page);
  await page.getByRole('button', { name: 'Contents', exact: true }).click();
  await page.locator('.reader-row').last().click();
  await closeSide(page);
  await expect(async () => {
    await makeSeries();
    await page.keyboard.press('ArrowRight');
    await expect(bar).toBeVisible({ timeout: 100 });
  }).toPass({ timeout: 20_000, intervals: [50] });
  const box = (await bar.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/reader-${test.info().project.name}.png` });
  await page.keyboard.press('Escape');
  if (await bar.isVisible()) await page.goBack();
  await expect(end).toBeVisible(); // the book is closed, and its ending is there
  await page.waitForTimeout(300);
  await makeSeries();
  await expect(end).toContainText('Tidewater');
  await end.getByRole('button', { name: 'Read' }).click();
  await expect(end).toHaveCount(0);
  await page.getByRole('dialog', { name: 'Tidewater' }).getByRole('button', { name: 'Read' }).click(); // it has a narration too: Bard asks once
  await expect.poll(() => page.evaluate(() => location.hash)).toContain('read');
});
