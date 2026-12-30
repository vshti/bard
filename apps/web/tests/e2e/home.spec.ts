/** Plan 7: Home's shelves. */
import { expect, test, type Page } from '@playwright/test';
import { gotoDemo } from './helpers';

const shelf = (page: Page, name: string) => page.getByRole('region', { name });

test('a shelf is one row that scrolls sideways; the page does not', async ({ page }) => {
  await gotoDemo(page);
  const added = shelf(page, 'Recently added');
  await expect(added.locator('.tile')).toHaveCount(8);
  await expect(added.locator('.tile').first()).toHaveAccessibleName(/Frost/); // what came last
  await expect(added.locator('.tile').nth(1)).toHaveAccessibleName(/^Tidewater/);
  const covers = await added.locator('.cover').evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map(({ top, height }) => ({ top, height })));
  for (const c of covers) {
    expect(c.top).toBeCloseTo(covers[0]!.top, 0);
    expect(c.height).toBeCloseTo(covers[0]!.height, 0);
  }
  const wide = await page.evaluate(() => {
    const el = document.querySelector('[aria-labelledby="shelf-added"] .shelf-row')!;
    return { row: el.scrollWidth - el.clientWidth, page: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  });
  expect(wide.row).toBeGreaterThan(50);
  expect(wide.page).toBeLessThanOrEqual(0); // an empty scrollbar gutter counts
});

test('with a mouse, arrows bring the rest of a shelf', async ({ page }, info) => {
  await gotoDemo(page);
  const added = shelf(page, 'Recently added');
  const more = added.getByRole('button', { name: 'More: Recently added' });
  if (info.project.name === 'phone') {
    await expect(added.locator('.tile').first()).toBeVisible();
    await expect(more).toBeHidden(); // a finger does it
    return;
  }
  await expect(added.getByRole('button', { name: 'Back: Recently added' })).toHaveAttribute('aria-disabled', 'true');
  await more.click();
  await expect(more).toHaveAttribute('aria-disabled', 'true');
  await expect(added.locator('.tile').last()).toBeInViewport({ ratio: 1 });
  await added.getByRole('button', { name: 'Back: Recently added' }).click();
  await expect(added.locator('.tile').first()).toBeInViewport({ ratio: 1 });
});

test('a tile of a shelf has its menu, and See all leads to all of them', async ({ page }) => {
  await gotoDemo(page);
  await shelf(page, 'Finished').getByRole('link', { name: 'See all: Finished' }).click();
  await expect(page).toHaveURL(/#\/finished$/);
  await page.goBack();
  await shelf(page, 'Finished').getByRole('button', { name: /^Salt and Starlight/ }).click({ button: 'right' });
  await page.getByRole('button', { name: 'Mark unfinished' }).click();
  await expect(shelf(page, 'Finished')).toHaveCount(0);
});
