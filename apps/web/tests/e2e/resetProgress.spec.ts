/** Reset progress: from the menu and from Details, with Undo. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo } from './helpers';

const inProgress = (page: Page) =>
  page.evaluate(async () => {
    const paths = ['/src/ui/stores/app.ts', '/src/ui/libraryView.ts'];
    const [app, view] = (await Promise.all(paths.map((p) => import(/* @vite-ignore */ p)))) as [typeof import('../../src/ui/stores/app'), typeof import('../../src/ui/libraryView')];
    let state!: Record<string, never>;
    app.progressByBook.subscribe((s) => (state = s as never))();
    let title = '';
    app.library.subscribe((l) => (title = Object.keys(state).filter((id) => view.isBegun(state[id]) && !(state[id] as { finished: boolean }).finished).map((id) => l.books[id]?.title ?? '').filter(Boolean)[0] ?? ''))();
    return title;
  });

for (const from of ['menu', 'details'] as const) {
  test(`from the ${from}: the book leaves Home, and Undo brings it back`, async ({ page }) => {
    await gotoDemo(page);
    const hero = page.locator('.hero');
    await expect(hero).toBeVisible();
    const title = await inProgress(page);
    expect(title).not.toBe('');
    await page.evaluate(() => (location.hash = '#/library'));
    const tile = page.getByRole('button', { name: new RegExp(`^${title},`) }).first();
    await tile.click({ button: 'right' });
    if (from === 'details') await page.getByRole('button', { name: /^(Details|Book details)$/ }).click();
    if (from === 'details') await page.locator('.book-more').click();
    const reset = page.getByRole('button', { name: 'Reset progress' });
    await expect(reset).toBeInViewport({ ratio: 1 });
    await reset.click();
    const bar = page.locator('.moved-bar');
    await expect(bar).toContainText(`${title} is back to not started`);
    await expect(page.locator('.sheet')).toHaveCount(0);
    if (from === 'details') {
      await expect(page.locator('.book-place')).toContainText('Not started');
      await page.goBack();
    }
    await expect(tile).toHaveAccessibleName(/Not started/);
    await expect(tile.locator('.ring')).toHaveCount(0);
    const box = (await bar.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    await page.evaluate(() => (location.hash = '#/'));
    await expect(page.locator('.home, main').first()).toBeVisible();
    await expect(hero.getByText(title)).toHaveCount(0);
    await bar.getByRole('button', { name: 'Undo' }).click();
    await expect(bar).toHaveCount(0);
    await expect(hero).toContainText(title);
  });
}
