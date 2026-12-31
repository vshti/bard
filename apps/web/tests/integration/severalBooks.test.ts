// @vitest-environment jsdom
/** Several books at once, in the whole app. Finishing them, and taking that back, writes no place that nobody reached. */
import { get } from 'svelte/store';
import { beforeEach, expect, it, vi } from 'vitest';
import { finishSeveral } from '../../src/ui/severalBooks';
import { library, progressByBook, severalDone } from '../../src/ui/stores/app';
import { BOOK, bootDevice, newDevice, openPlain, remoteRecord, totalMs } from './devices';
import { FakeDrive } from './fakeDrive';

beforeEach(() => severalDone.set(null));

it('marks those that were not finished; Undo leaves every place and the other marks as they were', async () => {
  const drive = new FakeDrive();
  const app = await bootDevice(drive, newDevice('A'));
  await openPlain(app);
  const pos = Math.round(totalMs() * 0.3);
  app.player.emitState('playing');
  await app.ctx.controller.seekBook(pos);
  app.player.emitState('paused');
  await vi.waitFor(() => expect(remoteRecord(drive)?.bookPositionMs).toBe(pos));
  const others = Object.values(get(library).books).filter((b) => b.id !== BOOK).slice(0, 2);
  const books = [get(library).books[BOOK]!, ...others];
  await app.ctx.services.markFinished(others[0]!.id, true);
  const finished = () => books.map((b) => get(progressByBook)[b.id]?.finished ?? false);
  await vi.waitFor(() => expect(finished()).toEqual([false, true, false]));

  await finishSeveral(app.ctx, books, true);
  await vi.waitFor(() => expect(finished()).toEqual([true, true, true]));
  expect(get(severalDone)?.text).toBe('2 books marked finished');
  await vi.waitFor(() => expect(remoteRecord(drive)?.finished).toBe(true));
  expect(remoteRecord(drive)?.bookPositionMs).toBe(pos);

  await get(severalDone)!.undo!();
  await vi.waitFor(() => expect(finished()).toEqual([false, true, false]));
  await vi.waitFor(() => expect(remoteRecord(drive)?.finished).toBe(false));
  expect(remoteRecord(drive)?.bookPositionMs).toBe(pos);
  expect(get(progressByBook)[others[1]!.id]?.bookPositionMs ?? 0).toBe(0);
});
