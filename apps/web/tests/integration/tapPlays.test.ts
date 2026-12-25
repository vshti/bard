// @vitest-environment jsdom
/** A tap on the book that plays shows it, and does not stop it (owner, 2026-12-25). */
import { get } from 'svelte/store';
import { afterEach, expect, test, vi } from 'vitest';
import { controllerState, library, openAndShow, resetAppContext } from '../../src/ui/stores/app';
import { BOOK, bootDevice, type Device } from './devices';
import { FakeDrive } from './fakeDrive';
import { Kv } from '../core/player/placeDevices';

afterEach(() => resetAppContext());
const books = () => get(library).books;

async function playing() {
  location.hash = '#/library';
  const app = await bootDevice(new FakeDrive(), { kv: new Kv(), name: 'PC' } as unknown as Device);
  await openAndShow(books()[BOOK]!);
  await vi.waitFor(() => expect(app.player.calls).toContain('play'));
  app.player.emitState('playing');
  app.player.calls.length = 0;
  return app;
}

test('the book goes on without a gap', async () => {
  const app = await playing();
  location.hash = '#/library';
  await openAndShow(books()[BOOK]!);
  expect(location.hash).toBe('#/player');
  expect(app.player.calls).toEqual([]);
  expect(get(controllerState)!.playing).toBe(true);
});

test('it also calls off another book that was tapped just before, and is not open yet', async () => {
  const app = await playing();
  const { ensure } = app.ctx.index;
  let go!: () => void;
  let waits = false;
  const read = new Promise<void>((resolve) => (go = resolve));
  app.ctx.index.ensure = async (book) => {
    waits = true;
    await read;
    return ensure.call(app.ctx.index, book);
  };
  const other = openAndShow(books()['f-wok-file']!);
  await vi.waitFor(() => expect(waits).toBe(true));
  await openAndShow(books()[BOOK]!);
  go();
  await other;
  expect([get(controllerState)!.bookId, get(controllerState)!.playing, app.player.calls]).toEqual([BOOK, true, []]);
});
