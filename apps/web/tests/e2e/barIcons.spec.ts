import { expect, test } from '@playwright/test';
import { openBook } from './helpers';

// Owner report (2026-12-22): on iPad and Android the bar's ⏮ ⏸ ⏭ were drawn as
// blue emoji. The buttons must hold drawn icons, never symbol characters.
test('the bar under the app draws its buttons with the Bard icons', async ({ page }, info) => {
  await page.goto('/#/library');
  await openBook(page, 'The Lantern Road');
  await page.goto('/#/library');
  const wide = info.project.name === 'desktop';
  const bar = page.locator(wide ? '.pbar' : '.mini');
  await expect(bar).toBeVisible();

  const names = wide
    ? ['Previous chapter', /^Skip back/, /^(Play|Pause)$/, /^Skip forward/, 'Next chapter', /^Sleep timer/, 'Chapters']
    : [/^(Play|Pause)$/];
  for (const name of names) await expect(bar.getByRole('button', { name }).locator('svg')).toHaveCount(1);

  const symbols = () => bar.evaluate((el) => (el.textContent ?? '').match(/\p{Extended_Pictographic}|[↺↻☾☰]/gu) ?? []);
  expect(await symbols()).toEqual([]);

  // Both states of the play button.
  const toggle = bar.getByRole('button', { name: /^(Play|Pause)$/ });
  const before = await toggle.getAttribute('aria-label');
  await toggle.click();
  await expect(toggle).not.toHaveAttribute('aria-label', before!);
  await expect(toggle.locator('svg')).toHaveCount(1);
  expect(await symbols()).toEqual([]);
});

// Owner report (2026-12-22): the bar's pause sign sat low and to the right in its circle.
test('play and pause sit in the middle of their circle', async ({ page }, info) => {
  await page.goto('/#/library');
  await openBook(page, 'The Lantern Road');
  const offsets = (selector: string) =>
    page.locator(selector).evaluate((button) => {
      const b = button.getBoundingClientRect();
      const s = button.querySelector('svg')!.getBoundingClientRect();
      return [s.x + s.width / 2 - (b.x + b.width / 2), s.y + s.height / 2 - (b.y + b.height / 2)].map(Math.abs);
    });
  const both = async (selector: string) => {
    for (let i = 0; i < 2; i++) {
      for (const off of await offsets(selector)) expect(off).toBeLessThanOrEqual(0.5);
      await page.locator(selector).dispatchEvent('click'); // on phones the player's controls may be hidden
    }
  };
  await both('.transport .ctl-play');
  await page.goto('/#/library');
  await both(info.project.name === 'desktop' ? '.pbar .ctl-play' : '.mini-toggle');
});
