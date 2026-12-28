// @vitest-environment jsdom
/** Plan 4.2 Task 9: an ebook read on two devices, in the real app, with a connection and without. */
import { get } from 'svelte/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { OpenedBook } from '../../src/app/reading';
import { heldKey, type PlaceState } from '../../src/core/reading/readingPlace';
import { PAGE_UNITS, toFilePlace, toTextPlace } from '../../src/core/reading/units';
import type { FilePlace } from '../../src/core/sync/place';
import type { ProgressRecord } from '../../src/core/sync/records';
import { makeEpub } from '../../src/dev/makeEpub';
import { continueBook } from '../../src/ui/libraryView';
import { controllerState, downloadedIds, indexEntries, library, progressByBook } from '../../src/ui/stores/app';
import { ids } from '../fixtures/library-tree';
import { BOOK, bootDevice, newDevice, openPlain, remoteRecord, type Device } from './devices';
import { FakeDrive } from './fakeDrive';
import { freshIndexedDB, type BootedApp } from './harness';

const EBOOK = 'e-emma';
let drive: FakeDrive;
let minute = 0;
const later = (): void => void vi.setSystemTime(Date.parse('2026-12-28T10:00:00Z') + ++minute * 60_000);
beforeEach(async () => {
  freshIndexedDB();
  vi.useFakeTimers({ toFake: ['Date'] });
  minute = 0;
  later();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  drive = new FakeDrive();
  const chapters = ['One', 'Two', 'Three'].map((title) => ({ title, body: `<h1>${title}</h1><p>${`${title} goes on. `.repeat(800)}</p>` }));
  drive.addFile(ids.root, { id: EBOOK, name: 'emma.epub', mimeType: 'application/epub+zip', bytes: await makeEpub({ title: 'Emma', chapters }) });
});
let screen: Screen | null = null;
afterEach(() => {
  screen?.opened.close();
  screen = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** A book that is open on a device, and the page on it. */
interface Screen { app: BootedApp; opened: OpenedBook; page: number; turn(page: number): Promise<void>; state(): PlaceState }
const at = (opened: OpenedBook, page: number): FilePlace => toFilePlace({ chapter: 1, unit: page * PAGE_UNITS }, EBOOK, get(opened.chapters).list);
const pageOf = (opened: OpenedBook, p: FilePlace): number => {
  const { chapter, unit } = toTextPlace(p, EBOOK, get(opened.chapters).list);
  return chapter === 1 ? Math.round(unit / PAGE_UNITS) : -1;
};
async function read(device: Device, app?: BootedApp): Promise<Screen> {
  screen?.opened.close();
  await screen?.app.ctx.sync.flush().catch(() => {});
  app ??= await bootDevice(drive, device);
  const s = { app } as Screen;
  const opened = await app.ctx.reading.open(EBOOK, async (p) => void (s.page = pageOf(opened, p)));
  Object.assign(s, {
    opened,
    page: opened.start ? pageOf(opened, opened.start) : -1,
    state: () => get(opened.place.state),
    turn: async (page: number) => {
      later();
      s.page = page;
      await opened.place.turned({ place: at(opened, page), atEnd: false });
    },
  });
  await vi.waitFor(() => expect(get(opened.chapters).counted).toBe(true));
  return (screen = s);
}
const asked = (s: Screen): Promise<void> => vi.waitFor(() => expect(s.state().drive).toBe('asked'), 4000);
const inDrive = (): ProgressRecord | null => {
  const file = drive.appData(`progress/${EBOOK}.json`);
  return file ? (JSON.parse(file.text) as ProgressRecord) : null;
};
const sent = (page: number): Promise<void> => vi.waitFor(() => expect(inDrive() && pageOf(screen!.opened, inDrive()!)).toBe(page), 5000);

it('read on one device, it goes on at the same page on the other, and on Home', async () => {
  const a = await read(newDevice('A'));
  expect(a.page).toBe(-1);
  await asked(a);
  await a.turn(2);
  await a.turn(3);
  await sent(3); // by itself, three seconds after the last page
  const b = await read(newDevice('B'));
  await asked(b);
  expect(b.page).toBe(3);
  expect(inDrive()).toMatchObject({ partFileId: expect.stringMatching(new RegExp(`^${EBOOK}!`)), finished: false });
  const state = { library: get(library), index: get(indexEntries), progress: get(progressByBook), downloaded: get(downloadedIds), reader: true };
  expect(continueBook(state)!.id).toBe(EBOOK);
  await vi.waitFor(() => expect(get(indexEntries)[EBOOK]!.ebook!.textMs).toBeGreaterThan(0));
});

it('opened and closed without a turn, nothing is written', async () => {
  const a = await read(newDevice('A'));
  await asked(a);
  a.opened.close();
  await a.app.ctx.sync.flush();
  expect(inDrive()).toBeNull();
});

it('a device that was asleep goes to the newer page; Undo brings its own back', async () => {
  const deviceA = newDevice('A');
  const a = await read(deviceA);
  await asked(a);
  await a.turn(1);
  const b = await read(newDevice('B'));
  await asked(b);
  await b.turn(4);
  const again = await read(deviceA);
  await asked(again);
  expect(again.page).toBe(4);
  expect(again.state().bar).toMatchObject({ kind: 'moved' });
  await again.opened.place.undo();
  expect(again.page).toBe(1);
  await again.app.ctx.sync.flush();
  expect(pageOf(again.opened, inDrive()!)).toBe(1);
});

it('pages turned without a connection stay, survive a start, and never bury what was read elsewhere', async () => {
  const deviceA = newDevice('A');
  const a = await read(deviceA);
  await asked(a);
  await a.turn(1);
  await a.app.ctx.sync.flush();
  const b = await read(newDevice('B'));
  await asked(b);
  await b.turn(5);
  await b.app.ctx.sync.flush();

  screen!.opened.close();
  drive.offline = true;
  const offline = await read(deviceA, await bootDevice(drive, deviceA));
  expect(offline.page).toBe(1);
  await offline.turn(2);
  const restarted = await read(deviceA, await bootDevice(drive, deviceA));
  expect(restarted.page).toBe(2);
  drive.offline = false;
  restarted.app.ctx.reading.online();
  await vi.waitFor(() => expect(restarted.state().bar).toMatchObject({ kind: 'elsewhere' }), 4000);
  expect(restarted.page).toBe(2);
  expect(pageOf(restarted.opened, inDrive()!)).toBe(5);
  await restarted.opened.place.stayHere();
  await restarted.app.ctx.sync.flush();
  expect(pageOf(restarted.opened, inDrive()!)).toBe(2);
});

it('an ebook read while an audiobook is open: neither touches the place of the other', async () => {
  const app = await bootDevice(drive, newDevice('A'));
  await openPlain(app);
  await app.ctx.controller.playOpened(BOOK);
  const a = await read({} as Device, app);
  await asked(a);
  await a.turn(3);
  await app.ctx.sync.flush();
  expect(get(controllerState)!.bookId).toBe(BOOK);
  expect(inDrive()!.partFileId).toContain(EBOOK);
  await app.ctx.controller.saveNow();
  await app.ctx.sync.flush();
  expect(remoteRecord(drive)?.partFileId ?? '').not.toContain(EBOOK);
  expect([...drive['files'].values()].filter((f) => f.name.startsWith('progress/')).every((f) => [`progress/${BOOK}.json`, `progress/${EBOOK}.json`].includes(f.name))).toBe(true);
});

it('Mark finished keeps the page; Forget takes the place away, also one that waits here', async () => {
  const device = newDevice('A');
  const a = await read(device);
  await asked(a);
  await a.turn(4);
  a.opened.close();
  const { services, sync } = a.app.ctx;
  await services.markFinished(EBOOK, true);
  await sync.flush();
  expect(inDrive()).toMatchObject({ finished: true });
  expect(pageOf(a.opened, inDrive()!)).toBe(4);
  await services.markFinished(EBOOK, false);
  await device.kv.set(heldKey(EBOOK), { place: at(a.opened, 5), finished: false, at: new Date().toISOString(), on: null });
  await services.forget(EBOOK);
  expect([inDrive(), get(progressByBook)[EBOOK], await device.kv.get(heldKey(EBOOK))]).toEqual([null, undefined, undefined]);
});

it('one never read can be marked finished, and opens at its first page', async () => {
  const device = newDevice('A');
  const app = await bootDevice(drive, device);
  await app.ctx.services.markFinished(EBOOK, true);
  await app.ctx.sync.flush();
  expect(inDrive()).toMatchObject({ finished: true, bookPositionMs: 0 });
  const a = await read(device, app);
  expect(a.opened.start === null || a.opened.start.bookPositionMs === 0).toBe(true);
  await asked(a);
  expect(a.state().bar).toBeNull();
});
