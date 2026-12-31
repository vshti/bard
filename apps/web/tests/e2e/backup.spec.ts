/** A backup is saved as a file, and what Drive has lost comes back from it. */
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { gotoDemo } from './helpers';

test('saves a file, and brings back what is missing', async ({ page }, info) => {
  await gotoDemo(page, { hash: '#/settings' });
  await expect(page.getByText('Not saved on this device yet')).toBeVisible();
  const coming = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save a backup' }).click();
  const download = await coming;
  expect(download.suggestedFilename()).toMatch(/^Bard backup \d{4}-\d\d-\d\d\.json$/);
  await expect(page.getByText(/is saved\.$/)).toBeVisible();
  await expect(page.getByText(/^Last saved .+ on this device$/)).toBeVisible();
  const backup = JSON.parse(await readFile(await download.path(), 'utf8')) as { files: Record<string, string> };
  const places = Object.keys(backup.files).filter((name) => name.startsWith('progress/'));
  expect(places.length).toBeGreaterThan(1);

  const pick = (text: string) => page.getByLabel('Backup file').setInputFiles({ name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await pick(JSON.stringify(backup));
  await expect(page.getByText('Everything in it is in Bard already.')).toBeVisible();

  // One place later than Bard's, one earlier.
  const [later, earlier] = places.slice(0, 2).map((name) => ({ name, place: JSON.parse(backup.files[name]!) }));
  for (const [it, at] of [[later, '2099-01-01T00:00:00.000Z'], [earlier, '2001-01-01T00:00:00.000Z']] as const) {
    backup.files[it!.name] = JSON.stringify({ ...it!.place, updatedAt: at, listenedAt: at });
  }
  await pick(JSON.stringify(backup));
  await expect(page.getByText('Your place in 1 book', { exact: true })).toBeVisible();
  await page.locator('section.card', { hasText: 'Restore from a backup' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('found.png') });
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(page.getByText('Your backup is back in Bard.')).toBeVisible();
  await pick(JSON.stringify(backup));
  await expect(page.getByText('Everything in it is in Bard already.')).toBeVisible();

  await pick('not a backup');
  await expect(page.getByRole('alert')).toHaveText('This file isn’t a backup from Bard.');
});
