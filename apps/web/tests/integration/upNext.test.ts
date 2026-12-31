// @vitest-environment jsdom
/** The "Up next" list: the same on every device, in the listener's order. */
import { get } from 'svelte/store';
import { expect, test, vi } from 'vitest';
import { upNext, upNextBooks } from '../../src/ui/stores/app';
import { BOOK, bootDevice, newDevice, openPlain, totalMs } from './devices';
import { FakeDrive } from './fakeDrive';

const shown = () => get(upNextBooks).map((b) => b.id);
const [A, B, C] = [BOOK, 'f-tww', 'f-dcc-01'];

test('the list goes to another device, also without a connection there later, and changes on both are kept', async () => {
  const drive = new FakeDrive();
  const [one, two] = [newDevice('A'), newDevice('B')];
  let app = await bootDevice(drive, one);
  await app.ctx.services.setUpNext([A, B, C], true);
  await app.ctx.services.moveUpNext(C, 0);
  expect(shown()).toEqual([C, A, B]);
  await app.ctx.upNext.sync();

  app = await bootDevice(drive, two);
  await vi.waitFor(() => expect(shown()).toEqual([C, A, B]));
  drive.offline = true;
  app = await bootDevice(drive, two);
  expect(shown()).toEqual([C, A, B]);
  await app.ctx.services.moveUpNext(B, 0);

  drive.offline = false;
  app = await bootDevice(drive, one);
  await app.ctx.services.setUpNext([A], false);
  await app.ctx.upNext.sync();
  app = await bootDevice(drive, two);
  await vi.waitFor(() => expect(shown()).toEqual([B, C]));
});

test('a book that is finished leaves it, and may be put there again', async () => {
  const app = await bootDevice(new FakeDrive(), newDevice('A'));
  await app.ctx.services.setUpNext([A, B], true);
  await app.ctx.services.markFinished(A, true);
  await vi.waitFor(() => expect(get(upNext).books[A]!.rank).toBeNull());
  expect(shown()).toEqual([B]);
  await app.ctx.services.setUpNext([A], true);
  expect(shown()).toEqual([B, A]);
});

test('one that is well under way is not next any more', async () => {
  const app = await bootDevice(new FakeDrive(), newDevice('A'));
  await app.ctx.services.setUpNext([A], true);
  await new Promise((r) => setTimeout(r, 5));
  await openPlain(app);
  await app.ctx.controller.seekBook(Math.round(totalMs() * 0.4));
  await app.ctx.controller.saveNow();
  await vi.waitFor(() => expect(shown()).toEqual([]));
});
