// @vitest-environment jsdom
/** A tap on the book that plays shows it, and does not stop it (owner, 2026-12-25). */
import { get } from 'svelte/store';
import { afterEach, expect, test, vi } from 'vitest';
import { controllerState, library, openAndShow, resetAppContext } from '../../src/ui/stores/app';
import { BOOK, bootDevice, type Device } from './devices';
import { ids } from '../fixtures/library-tree';
import { FakeDrive, MY_DRIVE_ID } from './fakeDrive';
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

test('a book tapped by mistake, just before another one, makes no sound: its place here may be old', async () => {
  location.hash = '#/library';
  const app = await bootDevice(new FakeDrive(), { kv: new Kv(), name: 'PC' } as unknown as Device);
  await app.ctx.index.ensure(app.ctx.books.rawBook(BOOK)!);
  const { sync, index } = app.ctx;
  const open = sync.open.bind(sync);
  /** Waits until it is let go, however often it is asked for. */
  const gate = () => {
    let go!: () => void;
    const run = new Promise<void>((resolve) => (go = resolve));
    return { run, go, asked: false };
  };
  const [look, read] = [gate(), gate()];
  sync.open = (async (id: string) => {
    if (id === BOOK) await ((look.asked = true), look.run);
    return open(id);
  }) as typeof sync.open;
  const { ensure } = index;
  index.ensure = async (book) => {
    if (book.id === 'f-wok-file') await ((read.asked = true), read.run);
    return ensure.call(index, book);
  };
  const mistake = openAndShow(books()[BOOK]!);
  await vi.waitFor(() => expect(look.asked).toBe(true));
  const meant = openAndShow(books()['f-wok-file']!);
  await vi.waitFor(() => expect(read.asked).toBe(true));
  look.go();
  await mistake;
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect([app.player.calls.includes('play'), location.hash]).toEqual([false, '#/library']);
  read.go();
  await meant;
  await vi.waitFor(() => expect(app.player.calls).toContain('play'));
  expect(get(controllerState)!.bookId).toBe('f-wok-file');
});

test.each(['while its files are read', 'while its place is asked for'])('a tapped book whose folder is removed %s does not play or show', async (when) => {
  location.hash = '#/library';
  const drive = new FakeDrive();
  drive.addFolder(MY_DRIVE_ID, 'More books', 'f-second');
  const app = await bootDevice(drive, { kv: new Kv(), name: 'PC' } as unknown as Device);
  await app.ctx.services.addLibraryFolder('f-second');
  let go!: () => void;
  let waits = false;
  const run = new Promise<void>((resolve) => (go = resolve));
  const { index, sync } = app.ctx;
  if (when === 'while its files are read') {
    const { ensure } = index;
    index.ensure = async (book) => ((waits = true), await run, ensure.call(index, book));
  } else {
    const open = sync.open.bind(sync);
    sync.open = (async (id: string) => ((waits = true), await run, open(id))) as typeof sync.open;
  }
  const tapped = openAndShow(books()[BOOK]!);
  await vi.waitFor(() => expect(waits).toBe(true));
  await app.ctx.services.removeLibraryFolder(ids.root);
  expect(books()[BOOK]).toBeUndefined();
  go();
  await tapped;
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect([app.player.calls.includes('play'), location.hash]).toEqual([false, '#/library']);
});
