/** Bard mode: nothing of it while it is off; while it is on, the app still works under all that goes on. */
import { expect, test, type Page } from '@playwright/test';
import { playerSettled } from './helpers';

const HOME = '/?demo=library&latency=0#/';
const on = (page: Page) => page.addInitScript(() => localStorage.setItem('bard-mode', 'true'));

test('off, nothing of it is there, nor loaded', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', (r) => asked.push(r.url()));
  await page.goto(HOME);
  await expect(page.locator('.hero-play')).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.locator('.bard-live')).toHaveCount(0);
  expect(asked.filter((url) => /bard\/.*\.svelte/.test(url))).toEqual([]);
});

test('Settings switches it on and off again', async ({ page }) => {
  await page.goto('/?demo=library&latency=0#/settings');
  await page.getByRole('checkbox', { name: 'Bring Bard to life' }).check();
  await expect(page.locator('html.bard-mode')).toHaveCount(1);
  await expect(page.locator('.mover.bard')).toHaveCount(1);
  await page.getByRole('checkbox', { name: 'Bring Bard to life' }).uncheck();
  await expect(page.locator('.bard-live')).toHaveCount(0);
  await expect(page.locator('html.bard-mode')).toHaveCount(0);
});

test('on, a book plays, the bard is in the player, and the pages turn', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await on(page);
  await page.goto(HOME);
  await expect(page.locator('.mover.bard')).toHaveCount(1);
  await page.locator('.hero-play').click();
  await expect(page.locator('.app-shell.player-open')).toHaveCount(1);
  await expect(page.locator('.stage .who')).toHaveCount(1);
  await page.goBack();
  await playerSettled(page, 'closed');
  await expect(page.locator('.mover.listener').first()).toBeAttached({ timeout: 8000 });
  // It is over too soon to be asked for: the page keeps watch.
  await page.evaluate(() => {
    new MutationObserver((_, watch) => {
      if (!document.querySelector('.sweep')) return;
      document.documentElement.dataset.swept = 'yes';
      watch.disconnect();
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.getByRole('link', { name: 'Library' }).first().click();
  await expect(page.locator('html[data-swept]')).toHaveCount(1);
  await expect(page.locator('.sweep')).toHaveCount(0);
  await expect(page.locator('.library-screen, #library-search').first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('nothing moves for who asked for less motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await on(page);
  await page.goto(HOME);
  await expect(page.locator('.mover.bard')).toHaveCount(1);
  await page.waitForTimeout(1500);
  const running = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running' && (a as CSSAnimation).effect instanceof KeyframeEffect && ((a.effect as KeyframeEffect).target as Element).closest('.bard-live')).length);
  expect(running).toBe(0);
});

test('not on an e-ink screen', async ({ page }) => {
  await on(page);
  await page.addInitScript(() => localStorage.setItem('bard-e-ink', 'true'));
  await page.goto('/?demo=library&latency=0#/settings');
  await expect(page.locator('.settings-screen')).toBeVisible();
  await page.waitForTimeout(400);
  await expect(page.locator('.bard-live')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Bard mode' })).toHaveCount(0);
});
