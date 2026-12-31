// @vitest-environment jsdom
/** Openings and credits: set in one book of a series, left out in all of them, on every device. */
import { get } from 'svelte/store';
import { expect, test, vi } from 'vitest';
import { bookEdges, controllerState, library } from '../../src/ui/stores/app';
import { bootDevice, newDevice } from './devices';
import { FakeDrive } from './fakeDrive';

test('it counts for the next book of the series, there and on another device', async () => {
  const drive = new FakeDrive();
  let app = await bootDevice(drive, newDevice('A'));
  const { books, series } = get(library);
  const { bookIds } = Object.values(series).find((s) => s.bookIds.filter((id) => !books[id]!.epub).length > 1)!;
  const [one, two] = bookIds.filter((id) => !books[id]!.epub).map((id) => books[id]!);
  await app.ctx.openBook(one!);
  await app.ctx.services.setEdges(one!.id, { openingMs: 1000 });
  await vi.waitFor(() => expect(drive.appData('edges.json')?.text).toContain('1000'));
  app = await bootDevice(drive, newDevice('B'));
  await vi.waitFor(() => expect(get(bookEdges).books[one!.seriesId!]).toBeDefined());
  await app.ctx.openBook(two!);
  expect(get(controllerState)!.totalMs).toBeGreaterThan(3000);
  await app.ctx.controller.togglePlay();
  expect(app.player.calls).toContain('seek:0:1000');
});
